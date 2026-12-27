//! 用给定服务商问一次 AI（OpenAI Chat Completions、Responses 或 Anthropic Messages），返回正文。
//! 简历解析（PR 2b）与插件经桌面转发的 `ai.complete`（PR 3）共用这一个函数，规矩与
//! `ai_client` 相同：不重试、有硬超时、日志只记主机名与耗时。提示词由调用方给，这里不理解业务。

use std::time::Duration;

use serde_json::{json, Value};

use crate::ai_client::{ChatClient, StreamLimits, TimeoutStage, Timing};
use crate::ai_models::{self, CatalogResolution, ResolvedRoute};
use crate::ai_settings::{self, host_of, protocol_from_url, AiProvider, Protocol};
use crate::commands::CommandError;

/// Anthropic Messages 必填的 `max_tokens` 默认值（无模型目录上限时使用，兼容 8K 输出上限的模型）。
pub const DEFAULT_MESSAGES_MAX_TOKENS: u32 = 8_192;
/// 模型目录标了更大输出上限时的封顶（与 `scripts/lib/model-client.mjs` 一致）。
pub const MAX_MESSAGES_MAX_TOKENS: u32 = 32_000;

/// 单次请求的系统提示词与用户内容上限（字符数）。长简历由前端按经历分段发送，
/// 单次请求仍不得超过这个数。
pub const MAX_SYSTEM_CHARS: usize = 8_000;
pub const MAX_USER_CHARS: usize = 60_000;
const FIRST_REPLY_TIMEOUT: Duration = Duration::from_secs(120);
/// 分析整页大纲比填写慢（#223）。
const ANALYZE_FIRST_REPLY_TIMEOUT: Duration = Duration::from_secs(180);
const STREAM_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
const STRONG_TOTAL_TIMEOUT: Duration = Duration::from_secs(600);
const DAILY_TOTAL_TIMEOUT: Duration = Duration::from_secs(240);

/// 给长简历的输入处理和持续生成留出时间（#650）。
pub const RESUME_STREAM_LIMITS: StreamLimits = StreamLimits {
    first_reply: Duration::from_secs(180),
    idle: STREAM_IDLE_TIMEOUT,
    total: Duration::from_secs(600),
};

/// 插件停止或断开之后，多久内发现并丢掉这次请求（#283）。
pub const CANCEL_POLL: Duration = Duration::from_millis(500);

/// 插件经桌面转发的 `ai.complete` 按用途等响应头，按请求的档位限制总时长。
pub fn wait_for(purpose: &str, strong: bool) -> StreamLimits {
    StreamLimits {
        first_reply: if purpose == "analyze" { ANALYZE_FIRST_REPLY_TIMEOUT } else { FIRST_REPLY_TIMEOUT },
        idle: STREAM_IDLE_TIMEOUT,
        total: if strong { STRONG_TOTAL_TIMEOUT } else { DAILY_TOTAL_TIMEOUT },
    }
}

/// 模型返回的正文上限（字符数）。正常的简历解析结果是一份 JSON 数组，几千字封顶；
/// 远超这个数多半是模型发疯了（复读、把系统提示词或整份原文吐回来），这种内容不该
/// 被当成解析结果存进模板。
pub const MAX_OUTPUT_CHARS: usize = 200_000;

pub fn check_sizes(system: &str, user: &str) -> Result<(), CommandError> {
    // 两条分开的消息：系统提示词超限时不能说成是用户内容超限，那样用户会去找错文件、
    // 却怎么删减都没用——真正超限的是提示词，不是他选的那份简历。
    if system.chars().count() > MAX_SYSTEM_CHARS {
        return Err(CommandError {
            code: "AI_INPUT_TOO_LARGE".into(),
            message: format!("系统提示词超过 {MAX_SYSTEM_CHARS} 字，没有发送。"),
        });
    }
    if user.chars().count() > MAX_USER_CHARS {
        return Err(CommandError {
            code: "AI_INPUT_TOO_LARGE".into(),
            message: format!("单次发给 AI 的内容超过 {MAX_USER_CHARS} 字，没有发送。"),
        });
    }
    Ok(())
}

/// `ai_inflight::begin` 的「正在分析」错误是为证据整理写的用词（「这条证据正在分析中」）；
/// 简历解析没有「证据」这个概念，换成贴合这个场景的话。其余错误码原样放行。
pub fn resume_busy_message(err: CommandError) -> CommandError {
    if err.code == "AI_BUSY" {
        CommandError {
            code: "AI_BUSY".into(),
            message: "上一份简历还在解析中，等它结束或先取消。".into(),
        }
    } else {
        err
    }
}

/// 简历只能发给用户确认时的服务商、接口地址和模型。
pub fn check_provider_unchanged(
    current: &AiProvider,
    confirmed_id: &str,
    confirmed_api_url: &str,
    confirmed_model: &str,
) -> Result<(), CommandError> {
    // 和 reqwest 发送时用同一个 URL 解析器。请求包含主机、路径和查询串，但不会发送 fragment。
    let same_url = current.api_url == confirmed_api_url || matches!(
        (reqwest::Url::parse(&current.api_url), reqwest::Url::parse(confirmed_api_url)),
        (Ok(current_url), Ok(confirmed_url))
            if current_url[..url::Position::AfterQuery] == confirmed_url[..url::Position::AfterQuery]
    );
    if current.id == confirmed_id && same_url && current.model == confirmed_model {
        Ok(())
    } else {
        Err(CommandError {
            code: "AI_PROVIDER_CHANGED".into(),
            message: "当前服务商在确认之后变了，请重新选择文件确认一次。".into(),
        })
    }
}

fn uses_model_catalog(provider: &AiProvider) -> bool {
    ai_settings::uses_model_catalog(&provider.api_url, provider.preset.as_deref())
}

async fn resolve_route(
    provider: &AiProvider,
    key: &str,
    host: &str,
    catalog_timeout: Duration,
) -> Result<ResolvedRoute, CommandError> {
    let url_protocol = protocol_from_url(&provider.api_url);
    let direct = || ResolvedRoute::new(url_protocol, provider.api_url.clone(), &provider.model, None);
    if !uses_model_catalog(provider) {
        if url_protocol == Protocol::ChatCompletions
            && ai_settings::is_openai_official_host(&provider.api_url)
            && crate::ai_capabilities::prefer_openai_responses(&provider.model)
        {
            let url = ai_models::derive_responses_url(&provider.api_url).ok_or_else(|| CommandError {
                code: "AI_BAD_RESPONSE".into(),
                message: format!("{host} 的接口地址无效，已拒绝发送。"),
            })?;
            return Ok(ResolvedRoute::new(Protocol::Responses, url, &provider.model, None));
        }
        return Ok(direct());
    }
    match ai_models::resolve_catalog_route(
        &provider.api_url,
        key,
        host,
        &provider.model,
        catalog_timeout,
    )
    .await
    {
        Some(CatalogResolution::Route(route)) => Ok(route),
        Some(CatalogResolution::UnsupportedProtocol(proto)) => Err(CommandError {
            code: "AI_UNSUPPORTED_PROTOCOL".into(),
            message: format!("模型 {} 使用的接口协议（{proto}）暂不支持，请换一个模型。", provider.model),
        }),
        Some(CatalogResolution::UntrustedEndpoint) => Err(CommandError {
            code: "AI_BAD_RESPONSE".into(),
            message: format!("{host} 的模型目录指向了其他主机，已拒绝发送。"),
        }),
        Some(CatalogResolution::NotFound) | None => Ok(direct()),
    }
}

fn build_request_body(route: &ResolvedRoute, model: &str, system: &str, user: &str) -> Value {
    let mut body = match route.protocol {
        Protocol::ChatCompletions => json!({
            "model": model,
            "messages": [
                { "role": "system", "content": system },
                { "role": "user", "content": user }
            ]
        }),
        Protocol::Responses => {
            let mut body = json!({ "model": model, "input": user });
            if !system.is_empty() {
                body["instructions"] = json!(system);
            }
            if route.send_store_false {
                body["store"] = json!(false);
            }
            body
        }
        Protocol::Messages => {
            let max_tokens = route
                .max_output_tokens
                .filter(|&n| n > 0)
                .map(|n| n.min(MAX_MESSAGES_MAX_TOKENS))
                .unwrap_or(DEFAULT_MESSAGES_MAX_TOKENS);
            let mut body = json!({
                "model": model,
                "max_tokens": max_tokens,
                "messages": [{ "role": "user", "content": user }]
            });
            if !system.is_empty() {
                body["system"] = json!(system);
            }
            body
        }
    };
    if route.send_temperature {
        body["temperature"] = json!(0);
    }
    body
}

/// 收件箱「AI 整理」发请求用：保持 60 秒非流式硬超时（查模型目录的时间算在这 60 秒内），
/// 同时按地址后缀或 OpenCode Go 模型目录选协议。
pub async fn complete_evidence(
    provider: &AiProvider,
    key: &str,
    system: &str,
    user: &str,
) -> Result<String, CommandError> {
    complete_evidence_with_budget(
        provider,
        key,
        system,
        user,
        Duration::from_secs(crate::ai_client::TIMEOUT_SECONDS),
        ai_models::CATALOG_LOOKUP_TIMEOUT,
    )
    .await
}

pub(crate) async fn complete_evidence_with_budget(
    provider: &AiProvider,
    key: &str,
    system: &str,
    user: &str,
    total_budget: Duration,
    catalog_cap: Duration,
) -> Result<String, CommandError> {
    let started = std::time::Instant::now();
    let host = host_of(&provider.api_url);
    let catalog_timeout = catalog_cap.min(total_budget);
    let route = resolve_route(provider, key, &host, catalog_timeout).await?;
    let remaining = total_budget.saturating_sub(started.elapsed());
    if remaining.is_zero() {
        let seconds = total_budget.as_secs().max(1);
        crate::ai_client::log_line(&host, &provider.model, "timeout", started);
        return Err(CommandError {
            code: "AI_TIMEOUT".into(),
            message: format!("等了 {seconds} 秒还没有返回，这次没有产生建议（{host} · {}）。", provider.model),
        });
    }
    let body = build_request_body(&route, &provider.model, system, user);
    let client = ChatClient::with_timeout(remaining)?;
    client
        .send(route.protocol, route.messages_auth, &route.api_url, key, &host, &provider.model, &body)
        .await
}

pub async fn complete(
    provider: &AiProvider,
    key: &str,
    system: &str,
    user: &str,
    limits: StreamLimits,
) -> Result<String, CommandError> {
    complete_timed(provider, key, system, user, limits).await.0
}

/// 和 `complete` 一样，另外交回这次的计时（#299）。没发出去的请求计时为空。
pub async fn complete_timed(
    provider: &AiProvider,
    key: &str,
    system: &str,
    user: &str,
    limits: StreamLimits,
) -> (Result<String, CommandError>, Timing) {
    complete_timed_with_catalog_cap(
        provider,
        key,
        system,
        user,
        limits,
        ai_models::CATALOG_LOOKUP_TIMEOUT,
    )
    .await
}

async fn complete_timed_with_catalog_cap(
    provider: &AiProvider,
    key: &str,
    system: &str,
    user: &str,
    limits: StreamLimits,
    catalog_cap: Duration,
) -> (Result<String, CommandError>, Timing) {
    if let Err(err) = check_sizes(system, user) {
        return (Err(err), Timing::default());
    }
    let started = std::time::Instant::now();
    let host = host_of(&provider.api_url);
    let catalog_timeout = catalog_cap.min(limits.first_reply).min(limits.total);
    let route = match resolve_route(provider, key, &host, catalog_timeout).await {
        Ok(route) => route,
        Err(err) => return (Err(err), Timing::default()),
    };
    let elapsed = started.elapsed();
    let remaining_first_reply = limits.first_reply.saturating_sub(elapsed);
    let remaining_total = limits.total.saturating_sub(elapsed);
    if remaining_first_reply.is_zero() || remaining_total.is_zero() {
        let seconds = limits.first_reply.min(limits.total).as_secs().max(1);
        crate::ai_client::log_line(&host, &provider.model, "timeout", started);
        return (
            Err(CommandError {
                code: "AI_TIMEOUT".into(),
                message: format!("等了 {seconds} 秒还没有返回，这次没有产生建议（{host} · {}）。", provider.model),
            }),
            Timing { first_byte: None, timeout_stage: Some(TimeoutStage::FirstByte) },
        );
    }
    let adjusted_limits = StreamLimits {
        first_reply: remaining_first_reply,
        idle: limits.idle.min(remaining_total),
        total: remaining_total,
    };
    let body = build_request_body(&route, &provider.model, system, user);
    send_completion(&route, &provider.model, key, &host, &body, adjusted_limits).await
}

async fn send_completion(
    route: &ResolvedRoute,
    model: &str,
    key: &str,
    host: &str,
    body: &Value,
    limits: StreamLimits,
) -> (Result<String, CommandError>, Timing) {
    let client = if route.allow_stream {
        ChatClient::streaming(limits)
    } else {
        ChatClient::with_timeout(limits.total)
    };
    let client = match client {
        Ok(client) => client,
        Err(err) => return (Err(err), Timing::default()),
    };
    let (text, timing) = client
        .send_timed(route.protocol, route.messages_auth, &route.api_url, key, host, model, body)
        .await;
    let text = text.and_then(|text| {
        if text.chars().count() > MAX_OUTPUT_CHARS {
            return Err(CommandError {
                code: "AI_OUTPUT_TOO_LARGE".into(),
                message: "AI 返回的内容过长（超过 20 万字），没有保存。".into(),
            });
        }
        Ok(text)
    });
    (text, timing)
}

/// 和 `complete` 一样，但调用方走了就不再等（#283）：每 `CANCEL_POLL` 问一次 `peer_gone`，
/// 为真就丢掉这次请求，连带关掉和服务商的连接，返回 `None`。流式生成时服务商一般会因此
/// 停下，但不保证停止计算或计费。
pub async fn complete_unless_gone(
    provider: &AiProvider,
    key: &str,
    system: &str,
    user: &str,
    limits: StreamLimits,
    peer_gone: &dyn Fn() -> bool,
) -> Option<(Result<String, CommandError>, Timing)> {
    let started = std::time::Instant::now();
    tokio::select! {
        completed = complete_timed(provider, key, system, user, limits) => Some(completed),
        () = departure(peer_gone) => {
            crate::ai_client::log_line(&host_of(&provider.api_url), &provider.model, "cancelled", started);
            None
        }
    }
}

async fn departure(peer_gone: &dyn Fn() -> bool) {
    loop {
        tokio::time::sleep(CANCEL_POLL).await;
        if peer_gone() {
            return;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_client::TimeoutStage;
    use crate::ai_settings::{AiProvider, MessagesAuth, OPENCODE_GO_PRESET_ID};
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn serve_once(status: u16, body: impl Into<String>) -> (String, std::thread::JoinHandle<String>) {
        let body = body.into();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/chat/completions", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let request = read_http_request(&mut stream);
            let reply = format!(
                "HTTP/1.1 {status} X\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(reply.as_bytes()).unwrap();
            request
        });
        (url, handle)
    }

    fn provider(url: &str) -> AiProvider {
        AiProvider { id: "p".into(), name: "P".into(), api_url: url.into(), model: "m1".into(), preset: None }
    }

    // 先按真实主机选协议和参数，再只把传输目标换成本机，绝不连接外部服务。
    async fn capture_direct(url: &str, model: &str, expected_path: &str, reply: Value) -> Value {
        let configured = AiProvider { model: model.into(), ..provider(url) };
        assert!(!uses_model_catalog(&configured));
        let host = host_of(url);
        let mut route = resolve_route(&configured, "test", &host, Duration::ZERO).await.unwrap();
        let endpoint = url::Url::parse(&route.api_url).unwrap();
        assert_eq!(endpoint.path(), expected_path);
        assert!(ai_settings::same_origin(url, &route.api_url));
        let body = build_request_body(&route, model, "SYS", "USER");
        let (local, server) = serve_once(200, reply.to_string());
        let mut local = url::Url::parse(&local).unwrap();
        local.set_path(endpoint.path());
        route.api_url = local.to_string();
        let (result, _) = send_completion(&route, model, "test", &host, &body, wait_for("fill", false)).await;
        assert_eq!(result.unwrap(), "ok");
        let request = server.join().unwrap();
        let (head, payload) = request.split_once("\r\n\r\n").unwrap();
        assert!(head.starts_with(&format!("POST {expected_path} ")));
        let body: Value = serde_json::from_str(payload).unwrap();
        assert_eq!(body["model"], model);
        body
    }

    #[tokio::test]
    async fn official_openai_chat_configuration_routes_to_private_responses() {
        for model in ["gpt-5.4", "gpt-5.5", "gpt-5.6-luna", "gpt-6.3-astra", "gpt-5.5-pro", "o3-mini"] {
            let body = capture_direct(
                "https://api.openai.com/v1/chat/completions", model, "/v1/responses", json!({"output_text":"ok"}),
            ).await;
            let mut expected = json!({"model":model, "input":"USER", "instructions":"SYS", "store":false});
            if model == "gpt-5.4" {
                expected["temperature"] = json!(0);
            }
            if model != "gpt-5.5-pro" {
                expected["stream"] = json!(true);
            }
            assert_eq!(body, expected, "{model}");
        }
    }

    #[tokio::test]
    async fn relays_keep_their_explicit_protocol_and_model_id() {
        for (model, temperature) in [
            ("openai/gpt-5.5", false), ("moonshotai/kimi-k3", false),
            ("gpt-4o", true), ("deepseek-v4-flash", true),
        ] {
            let body = capture_direct(
                "https://relay.example/v1/chat/completions", model, "/v1/chat/completions",
                json!({"choices":[{"message":{"content":"ok"}}]}),
            ).await;
            assert_eq!(body["messages"], json!([
                {"role":"system","content":"SYS"}, {"role":"user","content":"USER"}
            ]));
            assert_eq!(body.get("temperature").cloned(), temperature.then(|| json!(0)));
            assert!(body.get("store").is_none());
        }
        let body = capture_direct(
            "https://relay.example/v1/responses", "gpt-5.4", "/v1/responses", json!({"output_text":"ok"}),
        ).await;
        assert_eq!(body, json!({"model":"gpt-5.4","input":"USER","instructions":"SYS","temperature":0,"stream":true}));
    }

    #[tokio::test]
    async fn direct_messages_only_sends_temperature_for_older_claude() {
        for model in ["claude-sonnet-5-5", "claude-opus-4-7", "claude-sonnet-4-6"] {
            let body = capture_direct(
                "https://api.anthropic.com/v1/messages", model, "/v1/messages",
                json!({"content":[{"type":"text","text":"ok"}]}),
            ).await;
            assert_eq!(body["system"], "SYS");
            assert_eq!(body.get("temperature").cloned(), (model == "claude-sonnet-4-6").then(|| json!(0)));
        }
    }

    #[tokio::test]
    async fn it_sends_system_and_user_and_returns_the_text() {
        let (url, server) = serve_once(200, r#"{"choices":[{"message":{"content":"[]"}}]}"#);
        let text = complete(&provider(&url), "sk-test", "SYS", "USER", wait_for("fill", false)).await.unwrap();
        assert_eq!(text, "[]");
        let request = server.join().unwrap();
        assert!(request.contains("authorization: Bearer sk-test") || request.contains("Authorization: Bearer sk-test"));
        assert!(request.contains(r#""model":"m1""#));
        assert!(request.contains(r#""temperature":0"#));
        assert!(request.contains(r#""stream":true"#));
        assert!(request.contains("SYS") && request.contains("USER"));
    }

    #[test]
    fn streaming_limits_for_each_purpose_and_tier() {
        let idle = Duration::from_secs(60);
        for (purpose, first_reply_seconds) in [("fill", 120), ("plan", 120), ("extract_job", 120), ("analyze", 180)] {
            let first_reply = Duration::from_secs(first_reply_seconds);
            for (strong, total_seconds) in [(false, 240), (true, 600)] {
                let total = Duration::from_secs(total_seconds);
                assert_eq!(wait_for(purpose, strong), StreamLimits { first_reply, idle, total }, "{purpose}, strong={strong}");
            }
        }
        assert_eq!(RESUME_STREAM_LIMITS, StreamLimits {
            first_reply: Duration::from_secs(180),
            idle,
            total: Duration::from_secs(600),
        });
    }

    #[tokio::test]
    async fn a_resume_completion_sends_the_same_prompt_with_stream_on() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/chat/completions", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 65536];
            let n = stream.read(&mut buf).unwrap();
            let body = "data: {\"choices\":[{\"delta\":{\"content\":\"[]\"}}]}\n\ndata: [DONE]\n\n";
            stream.write_all(format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n{body}").as_bytes()).unwrap();
            String::from_utf8_lossy(&buf[..n]).to_string()
        });
        let text = complete(&provider(&url), "sk-test", "SYS", "USER", RESUME_STREAM_LIMITS).await.unwrap();
        assert_eq!(text, "[]");
        let request = server.join().unwrap();
        assert!(request.contains(r#""stream":true"#) && request.contains(r#""temperature":0"#), "{request}");
        assert!(request.contains("SYS") && request.contains("USER"));
    }

    /// 插件停止后：桌面在一个轮询间隔内放弃这次请求，并关掉和服务商的连接。
    /// 多线程运行时：关连接的是 HTTP 客户端在运行时里的后台任务，和正式环境一样。
    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_daily_request_is_dropped_soon_after_its_caller_leaves() {
        use std::cell::Cell;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/chat/completions", listener.local_addr().unwrap());
        let (streaming, started_streaming) = tokio::sync::oneshot::channel();
        // 一直在「思考」的服务商：每 100 毫秒发一段，直到连接被关掉。
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 65536];
            let _ = stream.read(&mut buf).unwrap();
            stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n").unwrap();
            let line = b"data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"...\"}}]}\n\n";
            stream.write_all(line).unwrap();
            let started = std::time::Instant::now();
            let _ = streaming.send(());
            while started.elapsed() < Duration::from_secs(10) {
                if stream.write_all(line).and_then(|_| stream.flush()).is_err() {
                    return Some(started.elapsed());
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            None
        });
        let gone = Cell::new(false);
        let peer_gone = || gone.get();
        let provider = provider(&url);
        let started = std::time::Instant::now();
        let (reply, ()) = tokio::join!(
            complete_unless_gone(&provider, "sk-test", "SYS", "USER", wait_for("fill", false), &peer_gone),
            async {
                started_streaming.await.unwrap();
                gone.set(true);
            },
        );
        let closed_after = tokio::task::spawn_blocking(move || server.join().unwrap()).await.unwrap();
        assert!(reply.is_none(), "{reply:?}");
        assert!(started.elapsed() < Duration::from_secs(2), "{:?}", started.elapsed());
        assert!(closed_after.is_some_and(|after| after < Duration::from_secs(4)), "the provider connection is closed: {closed_after:?}");
    }

    #[tokio::test]
    async fn a_caller_that_stays_gets_the_answer() {
        let (url, server) = serve_once(200, r#"{"choices":[{"message":{"content":"[]"}}]}"#);
        let (result, timing) = complete_unless_gone(&provider(&url), "sk-test", "SYS", "USER", wait_for("fill", false), &|| false).await.unwrap();
        assert_eq!(result.unwrap(), "[]");
        assert!(timing.first_byte.is_some() && timing.timeout_stage.is_none(), "{timing:?}");
        server.join().unwrap();
    }

    /// 插件经桌面转发的请求超时了，交回停在哪一步（#299）。
    #[tokio::test]
    async fn a_timed_out_completion_says_where_it_stopped() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/chat/completions", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let Ok((_stream, _)) = listener.accept() else { return };
            std::thread::sleep(Duration::from_secs(1));
        });
        let limits = StreamLimits { first_reply: Duration::from_millis(500), ..wait_for("fill", false) };
        let (result, timing) = complete_unless_gone(&provider(&url), "sk-test", "SYS", "USER", limits, &|| false).await.unwrap();
        server.join().unwrap();
        assert_eq!(result.unwrap_err().code, "AI_TIMEOUT");
        assert_eq!(timing.timeout_stage, Some(TimeoutStage::FirstByte));
        assert_eq!(timing.first_byte, None);
    }

    #[test]
    fn oversized_input_is_refused_before_sending() {
        let long = "字".repeat(MAX_USER_CHARS + 1);
        let err = check_sizes("s", &long).unwrap_err();
        assert_eq!(err.code, "AI_INPUT_TOO_LARGE");
        assert!(!err.message.contains("系统提示词"), "{}", err.message);
        let system_err = check_sizes(&"s".repeat(MAX_SYSTEM_CHARS + 1), "u").unwrap_err();
        assert!(system_err.message.contains("系统提示词"), "系统提示词超限不该被说成是用户内容超限：{}", system_err.message);
        assert!(check_sizes("s", "u").is_ok());
    }

    #[test]
    fn resume_busy_message_rewrites_only_the_busy_code() {
        // `ai_inflight::begin` 是给「证据」整理写的措辞；简历解析没有证据，
        // 原样透传会让用户看不懂「这条证据正在分析中」说的是什么。
        let busy = CommandError {
            code: "AI_BUSY".into(),
            message: "这条证据正在分析中。等它结束，或者先取消。".into(),
        };
        let rewritten = resume_busy_message(busy);
        assert_eq!(rewritten.code, "AI_BUSY");
        assert_eq!(rewritten.message, "上一份简历还在解析中，等它结束或先取消。");

        // 别的错误码原样放行，不能被这一层吞掉或改写。
        let other = CommandError { code: "AI_NOT_CONFIGURED".into(), message: "还没有配置 AI 服务商。".into() };
        let passthrough = resume_busy_message(CommandError { code: other.code.clone(), message: other.message.clone() });
        assert_eq!(passthrough.code, other.code);
        assert_eq!(passthrough.message, other.message);
    }

    #[test]
    fn check_provider_unchanged_rejects_a_different_id() {
        let current = provider("https://api.example.test/v1/chat/completions");
        let err = check_provider_unchanged(&current, "p2", &current.api_url, &current.model).unwrap_err();
        assert_eq!(err.code, "AI_PROVIDER_CHANGED");
        assert_eq!(err.message, "当前服务商在确认之后变了，请重新选择文件确认一次。");
    }

    #[test]
    fn check_provider_unchanged_rejects_a_different_address_for_the_same_id() {
        let current = provider("https://api.example.test/v1/chat/completions?api-version=1");
        for confirmed_url in [
            "https://other.example.test/v1/chat/completions?api-version=1",
            "https://api.example.test/v2/chat/completions?api-version=1",
            "https://api.example.test/v1/chat/completions?api-version=2",
        ] {
            let err = check_provider_unchanged(&current, &current.id, confirmed_url, &current.model).unwrap_err();
            assert_eq!(err.code, "AI_PROVIDER_CHANGED");
        }
    }

    #[test]
    fn check_provider_unchanged_rejects_a_different_model_for_the_same_id() {
        let current = provider("https://api.example.test/v1/chat/completions");
        let err = check_provider_unchanged(&current, &current.id, &current.api_url, "m2").unwrap_err();
        assert_eq!(err.code, "AI_PROVIDER_CHANGED");
    }

    #[test]
    fn check_provider_unchanged_accepts_the_same_target() {
        let current = provider("https://api.example.test/v1/chat/completions");
        assert!(check_provider_unchanged(&current, &current.id, &current.api_url, &current.model).is_ok());
    }

    #[test]
    fn check_provider_unchanged_accepts_an_equivalent_address() {
        let current = provider("https://api.example.test/v1/chat/completions?api-version=1");
        let confirmed_url = " HTTPS://API.EXAMPLE.TEST:443/v1/./chat/completions?api-version=1#docs ";
        assert!(check_provider_unchanged(&current, &current.id, confirmed_url, &current.model).is_ok());
    }

    #[tokio::test]
    async fn oversized_output_is_refused_after_receiving() {
        let long = "字".repeat(MAX_OUTPUT_CHARS + 1);
        let body = format!(r#"{{"choices":[{{"message":{{"content":"{long}"}}}}]}}"#);
        let (url, server) = serve_once(200, body);
        let err = complete(&provider(&url), "sk-test", "SYS", "USER", RESUME_STREAM_LIMITS)
            .await
            .unwrap_err();
        server.join().unwrap();
        assert_eq!(err.code, "AI_OUTPUT_TOO_LARGE");
    }

    // ---- #650 /messages 路径与预设按模型目录选协议 ----

    fn read_http_request(stream: &mut std::net::TcpStream) -> String {
        let mut buf = Vec::new();
        let mut tmp = [0u8; 4096];
        let mut header_end = None;
        let mut content_length = 0usize;
        loop {
            let n = stream.read(&mut tmp).unwrap_or(0);
            if n == 0 {
                break;
            }
            buf.extend_from_slice(&tmp[..n]);
            if header_end.is_none() {
                if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
                    header_end = Some(pos + 4);
                    let headers = String::from_utf8_lossy(&buf[..pos]);
                    for line in headers.lines() {
                        if let Some((k, v)) = line.split_once(':') {
                            if k.eq_ignore_ascii_case("content-length") {
                                content_length = v.trim().parse().unwrap_or(0);
                            }
                        }
                    }
                }
            }
            if let Some(end) = header_end {
                if buf.len() >= end + content_length {
                    break;
                }
            }
        }
        String::from_utf8_lossy(&buf).into_owned()
    }

    #[tokio::test]
    async fn messages_url_sends_anthropic_format_and_streams_deltas() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/messages", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let request = read_http_request(&mut stream);
            let sse = concat!(
                "event: message_start\ndata: {\"type\":\"message_start\",\"message\":{\"id\":\"msg_1\"}}\n\n",
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"...\"}}\n\n",
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"[\"}}\n\n",
                "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":1,\"delta\":{\"type\":\"text_delta\",\"text\":\"]\"}}\n\n",
                "event: message_delta\ndata: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"}}\n\n",
                "event: message_stop\ndata: {\"type\":\"message_stop\"}\n\n"
            );
            let reply = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n{sse}"
            );
            stream.write_all(reply.as_bytes()).unwrap();
            request
        });

        let text = complete(&provider(&url), "sk-ant-test", "系统规则", "简历内容", wait_for("fill", false))
            .await
            .unwrap();
        assert_eq!(text, "[]");
        let request = server.join().unwrap();
        let (head, body_str) = request.split_once("\r\n\r\n").unwrap();
        let head_lower = head.to_ascii_lowercase();
        assert!(head_lower.contains("post /v1/messages "), "{head}");
        assert!(head_lower.contains("x-api-key: sk-ant-test"), "{head}");
        assert!(head_lower.contains("anthropic-version: 2023-06-01"), "{head}");
        assert!(!head_lower.contains("authorization:"), "不应再发 Bearer：{head}");
        let body: Value = serde_json::from_str(body_str).unwrap();
        assert_eq!(body["model"], "m1");
        assert_eq!(body["max_tokens"], DEFAULT_MESSAGES_MAX_TOKENS);
        assert_eq!(body["system"], "系统规则");
        assert_eq!(body["messages"], json!([{ "role": "user", "content": "简历内容" }]));
        assert_eq!(body["temperature"], 0);
        assert_eq!(body["stream"], true);
    }

    #[tokio::test]
    async fn messages_url_accepts_whole_json_when_provider_ignores_stream() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/messages", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let request = read_http_request(&mut stream);
            let body = r#"{"type":"message","content":[{"type":"text","text":"[]"}]}"#;
            let reply = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(reply.as_bytes()).unwrap();
            request
        });

        let text = complete(&provider(&url), "sk-ant-test", "SYS", "USER", RESUME_STREAM_LIMITS)
            .await
            .unwrap();
        assert_eq!(text, "[]");
        let request = server.join().unwrap();
        assert!(request.contains(r#""stream":true"#), "{request}");
        assert!(request.to_ascii_lowercase().contains("x-api-key: sk-ant-test"), "{request}");
    }

    #[tokio::test(flavor = "multi_thread", worker_threads = 2)]
    async fn a_messages_request_is_dropped_and_closes_connection_when_caller_cancels() {
        use std::cell::Cell;
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/messages", listener.local_addr().unwrap());
        let (streaming, started_streaming) = tokio::sync::oneshot::channel();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = read_http_request(&mut stream);
            stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n").unwrap();
            let line = b"event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"...\"}}\n\n";
            stream.write_all(line).unwrap();
            let started = std::time::Instant::now();
            let _ = streaming.send(());
            while started.elapsed() < Duration::from_secs(10) {
                if stream.write_all(line).and_then(|_| stream.flush()).is_err() {
                    return Some(started.elapsed());
                }
                std::thread::sleep(Duration::from_millis(100));
            }
            None
        });
        let gone = Cell::new(false);
        let peer_gone = || gone.get();
        let provider = provider(&url);
        let (reply, ()) = tokio::join!(
            complete_unless_gone(&provider, "sk-ant-test", "SYS", "USER", wait_for("fill", false), &peer_gone),
            async {
                started_streaming.await.unwrap();
                gone.set(true);
            },
        );
        let closed_after = tokio::task::spawn_blocking(move || server.join().unwrap()).await.unwrap();
        assert!(reply.is_none(), "{reply:?}");
        assert!(closed_after.is_some_and(|after| after < Duration::from_secs(4)), "Messages 连接应随取消关闭：{closed_after:?}");
    }

    #[tokio::test]
    async fn opencode_preset_routes_by_model_catalog_for_messages_chat_and_unsupported() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let base = format!("http://{addr}/zen/go");
        let catalog_json = json!({
            "object": "list",
            "data": [
                {
                    "id": "chat-model",
                    "api": { "chat-completions": { "base_url": format!("{base}/openai/v1") } },
                    "recommended_api": "chat-completions",
                    "capabilities": { "temperature": true }
                },
                {
                    "id": "msg-model",
                    "api": { "messages": { "base_url": format!("{base}/anthropic/v1") } },
                    "recommended_api": "messages",
                    "capabilities": { "temperature": false },
                    "limit": { "output": 8000 }
                },
                {
                    "id": "msg-model-missing-temp",
                    "api": { "messages": { "base_url": format!("{base}/anthropic/v1") } },
                    "recommended_api": "messages",
                    "limit": { "output": 64000 }
                },
                {
                    "id": "msg-model-with-temp",
                    "api": { "messages": { "base_url": format!("{base}/anthropic/v1") } },
                    "recommended_api": "messages",
                    "capabilities": { "temperature": true }
                },
                {
                    "id": "both-model",
                    "api": {
                        "chat-completions": { "base_url": format!("{base}/openai/v1") },
                        "messages": { "base_url": format!("{base}/anthropic/v1") }
                    },
                    "recommended_api": "messages"
                },
                {
                    "id": "gpt-5.6-luna",
                    "capabilities": { "temperature": true },
                    "api": { "responses": { "base_url": format!("{base}/openai/v1") } },
                    "recommended_api": "responses"
                },
                {
                    "id": "unsupported-model", "recommended_api": "unknown-protocol"
                },
                {
                    "id": "evil-model",
                    "api": { "messages": { "base_url": "https://evil.example/v1" } },
                    "recommended_api": "messages"
                }
            ]
        })
        .to_string();

        // 一次 GET /models，之后 3 次 Messages、2 次 Chat、1 次 Responses。
        let server = std::thread::spawn(move || {
            let mut requests = Vec::new();
            for _ in 0..7 {
                let (mut stream, _) = listener.accept().unwrap();
                let req = read_http_request(&mut stream);
                let first_line = req.lines().next().unwrap_or("").to_string();
                let reply = if first_line.starts_with("GET /zen/go/v1/models ") {
                    format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{catalog_json}",
                        catalog_json.len()
                    )
                } else if first_line.starts_with("POST /zen/go/anthropic/v1/messages ") {
                    let sse = "event: content_block_delta\ndata: {\"type\":\"content_block_delta\",\"index\":0,\"delta\":{\"type\":\"text_delta\",\"text\":\"from-messages\"}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n";
                    format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n{sse}")
                } else if first_line.starts_with("POST /zen/go/openai/v1/responses ") {
                    "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\nconnection: close\r\n\r\n{\"output_text\":\"from-responses\"}".into()
                } else if first_line.starts_with("POST /zen/go/v1/chat/completions ") {
                    let sse = "data: {\"choices\":[{\"delta\":{\"content\":\"from-chat\"}}]}\n\ndata: [DONE]\n\n";
                    format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n{sse}")
                } else {
                    "HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n".to_string()
                };
                stream.write_all(reply.as_bytes()).unwrap();
                requests.push(req);
            }
            requests
        });

        let preset_provider = |model: &str| AiProvider {
            id: "oc".into(),
            name: "OpenCode Go".into(),
            api_url: format!("{base}/v1/chat/completions"),
            model: model.into(),
            preset: Some(OPENCODE_GO_PRESET_ID.into()),
        };

        // 1. messages 模型（capabilities.temperature=false）：发到 /anthropic/v1/messages，带 max_tokens=8000、不带 temperature。
        assert_eq!(complete(&preset_provider("msg-model"), "sk-oc-test", "SYS", "USER", wait_for("fill", false)).await.unwrap(), "from-messages");

        // 2. messages 模型（capabilities.temperature 缺失）：同样不带 temperature，max_tokens 封顶 32000。
        assert_eq!(complete(&preset_provider("msg-model-missing-temp"), "sk-oc-test", "SYS", "USER", wait_for("fill", false)).await.unwrap(), "from-messages");

        // 3. messages 模型（capabilities.temperature=true）：带 temperature=0，无 limit.output 时默认 max_tokens=8192。
        assert_eq!(complete(&preset_provider("msg-model-with-temp"), "sk-oc-test", "SYS", "USER", wait_for("fill", false)).await.unwrap(), "from-messages");

        // 4. chat-completions 模型：命中目录缓存（不再发第二次 GET /models），发到 /v1/chat/completions，带 Bearer。
        assert_eq!(complete(&preset_provider("chat-model"), "sk-oc-test", "SYS", "USER", wait_for("fill", false)).await.unwrap(), "from-chat");

        // 5. 同时支持 chat-completions 和 messages（即使 recommended_api=messages）：优先走 chat-completions。
        assert_eq!(complete(&preset_provider("both-model"), "sk-oc-test", "SYS", "USER", wait_for("fill", false)).await.unwrap(), "from-chat");

        // 6. Responses 模型按目录选路，忽略不准确的 temperature 标记。
        assert_eq!(complete(&preset_provider("gpt-5.6-luna"), "sk-oc-test", "SYS", "USER", wait_for("fill", false)).await.unwrap(), "from-responses");
        let err = complete(&preset_provider("unsupported-model"), "sk-oc-test", "SYS", "USER", wait_for("fill", false))
            .await
            .unwrap_err();
        assert_eq!(err.code, "AI_UNSUPPORTED_PROTOCOL");

        // 7. 目录指向跨源主机：直接拒绝，绝不把 Key 发给别家。
        let evil_err = complete(&preset_provider("evil-model"), "sk-oc-test", "SYS", "USER", wait_for("fill", false))
            .await
            .unwrap_err();
        assert_eq!(evil_err.code, "AI_BAD_RESPONSE");
        assert!(evil_err.message.contains("其他主机"), "{}", evil_err.message);

        let requests = server.join().unwrap();
        assert_eq!(requests.len(), 7);
        let (head, payload) = requests[6].split_once("\r\n\r\n").unwrap();
        assert!(head.to_ascii_lowercase().contains("authorization: bearer sk-oc-test"));
        assert!(!head.to_ascii_lowercase().contains("x-opencode-session"));
        assert_eq!(serde_json::from_str::<Value>(payload).unwrap(), json!({
            "model": "gpt-5.6-luna", "input": "USER", "instructions": "SYS", "stream": true
        }));
        assert!(requests[0].starts_with("GET /zen/go/v1/models "));

        // 走目录选出来的 Messages 路线发 Authorization: Bearer + anthropic-version，不发 x-api-key。
        let (msg_head, msg_body) = requests[1].split_once("\r\n\r\n").unwrap();
        assert!(msg_head.to_ascii_lowercase().contains("authorization: bearer sk-oc-test"), "{msg_head}");
        assert!(msg_head.to_ascii_lowercase().contains("anthropic-version: 2023-06-01"), "{msg_head}");
        assert!(!msg_head.to_ascii_lowercase().contains("x-api-key:"), "{msg_head}");
        let parsed_msg: Value = serde_json::from_str(msg_body).unwrap();
        assert_eq!(parsed_msg["max_tokens"], 8000);
        assert!(parsed_msg.get("temperature").is_none(), "capabilities.temperature=false 不应带 temperature：{parsed_msg}");
        assert_eq!(parsed_msg["system"], "SYS");

        let (_, msg_missing_body) = requests[2].split_once("\r\n\r\n").unwrap();
        let parsed_missing: Value = serde_json::from_str(msg_missing_body).unwrap();
        assert_eq!(parsed_missing["max_tokens"], MAX_MESSAGES_MAX_TOKENS);
        assert!(parsed_missing.get("temperature").is_none(), "capabilities.temperature 缺失不应带 temperature：{parsed_missing}");

        let (_, msg_with_temp_body) = requests[3].split_once("\r\n\r\n").unwrap();
        let parsed_with_temp: Value = serde_json::from_str(msg_with_temp_body).unwrap();
        assert_eq!(parsed_with_temp["max_tokens"], DEFAULT_MESSAGES_MAX_TOKENS);
        assert_eq!(parsed_with_temp["temperature"], 0);

        let (chat_head, _) = requests[4].split_once("\r\n\r\n").unwrap();
        assert!(chat_head.to_ascii_lowercase().contains("authorization: bearer sk-oc-test"), "{chat_head}");
        assert!(requests[5].starts_with("POST /zen/go/v1/chat/completions "));
    }

    #[tokio::test]
    async fn complete_evidence_uses_messages_for_messages_url() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/messages", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let request = read_http_request(&mut stream);
            let body = r#"{"type":"message","content":[{"type":"text","text":"{\"replyClass\":\"offer\"}"}]}"#;
            let reply = format!(
                "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(reply.as_bytes()).unwrap();
            request
        });
        let text = complete_evidence(&provider(&url), "sk-ant-ev", "整理规则", "恭喜录用").await.unwrap();
        assert_eq!(text, r#"{"replyClass":"offer"}"#);
        let request = server.join().unwrap();
        let (head, body_str) = request.split_once("\r\n\r\n").unwrap();
        assert!(head.to_ascii_lowercase().contains("x-api-key: sk-ant-ev"), "{head}");
        assert!(!head.to_ascii_lowercase().contains("authorization:"), "{head}");
        let body: Value = serde_json::from_str(body_str).unwrap();
        assert_eq!(body["system"], "整理规则");
        assert_eq!(body["max_tokens"], DEFAULT_MESSAGES_MAX_TOKENS);
        assert_eq!(body["messages"], json!([{ "role": "user", "content": "恭喜录用" }]));
        assert!(body.get("stream").is_none(), "证据整理保持非流式：{body}");
    }

    #[tokio::test]
    async fn catalog_failures_fall_back_to_chat_completions_and_negative_cache_skips_retrying_models() {
        #[derive(Clone, Copy)]
        enum CatalogMode {
            Timeout,
            Disconnect,
            Status429,
            Status500,
        }

        for (tag, mode) in [
            ("timeout", CatalogMode::Timeout),
            ("disconnect", CatalogMode::Disconnect),
            ("429", CatalogMode::Status429),
            ("500", CatalogMode::Status500),
        ] {
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let addr = listener.local_addr().unwrap();
            let url = format!("http://{addr}/zen/go/v1/chat/completions");

            // 每次场景跑两轮 complete：预期服务器只收到 3 次连接（1 次 /models 失败 + 2 次 /chat/completions；
            // 第二轮命中 60 秒负缓存，不再访问 /models）。
            let server = std::thread::spawn(move || {
                let mut paths = Vec::new();
                for _ in 0..3 {
                    let (mut stream, _) = listener.accept().unwrap();
                    let req = read_http_request(&mut stream);
                    let first = req.lines().next().unwrap_or("").to_string();
                    paths.push(first.clone());
                    if first.starts_with("GET /zen/go/v1/models ") {
                        match mode {
                            CatalogMode::Timeout => {
                                // 占住连接超过目录超时（200ms），客户端超时后应退回 chat/completions。
                                std::thread::sleep(Duration::from_millis(500));
                            }
                            CatalogMode::Disconnect => {
                                // 直接断开不回字节，模拟目录接口断网/重置。
                                drop(stream);
                            }
                            CatalogMode::Status429 => {
                                let reply = "HTTP/1.1 429 Too Many Requests\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}";
                                let _ = stream.write_all(reply.as_bytes());
                            }
                            CatalogMode::Status500 => {
                                let reply = "HTTP/1.1 500 Internal Server Error\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}";
                                let _ = stream.write_all(reply.as_bytes());
                            }
                        }
                    } else if first.starts_with("POST /zen/go/v1/chat/completions ") {
                        let sse = "data: {\"choices\":[{\"delta\":{\"content\":\"fallback-ok\"}}]}\n\ndata: [DONE]\n\n";
                        let reply = format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\nconnection: close\r\n\r\n{sse}");
                        stream.write_all(reply.as_bytes()).unwrap();
                    } else {
                        let _ = stream.write_all(b"HTTP/1.1 404 Not Found\r\ncontent-length: 0\r\nconnection: close\r\n\r\n");
                    }
                }
                paths
            });

            let preset_provider = AiProvider {
                id: format!("oc-{tag}"),
                name: "OpenCode Go".into(),
                api_url: url,
                model: "deepseek-v4.1-flash".into(),
                preset: Some(OPENCODE_GO_PRESET_ID.into()),
            };
            let limits = StreamLimits {
                first_reply: Duration::from_secs(5),
                idle: Duration::from_secs(2),
                total: Duration::from_secs(5),
            };
            let (first, _) = complete_timed_with_catalog_cap(
                &preset_provider,
                &format!("sk-{tag}"),
                "SYS",
                "USER",
                limits,
                Duration::from_millis(200),
            )
            .await;
            assert_eq!(first.unwrap(), "fallback-ok", "场景 {tag} 首轮应退回 chat/completions");

            let second_started = std::time::Instant::now();
            let (second, _) = complete_timed_with_catalog_cap(
                &preset_provider,
                &format!("sk-{tag}"),
                "SYS",
                "USER",
                limits,
                Duration::from_millis(200),
            )
            .await;
            assert_eq!(second.unwrap(), "fallback-ok", "场景 {tag} 二轮应命中负缓存直接发 chat/completions");
            if matches!(mode, CatalogMode::Timeout) {
                assert!(
                    second_started.elapsed() < Duration::from_millis(180),
                    "负缓存期间不应再次白等目录超时：{:?}",
                    second_started.elapsed()
                );
            }

            let paths = server.join().unwrap();
            assert_eq!(
                paths.iter().filter(|p| p.starts_with("GET /zen/go/v1/models ")).count(),
                1,
                "场景 {tag} 负缓存期间不应第二次请求 /models：{paths:?}"
            );
            assert_eq!(
                paths.iter().filter(|p| p.starts_with("POST /zen/go/v1/chat/completions ")).count(),
                2,
                "场景 {tag} 两轮都应发到 /chat/completions：{paths:?}"
            );
        }
    }

    #[tokio::test]
    async fn evidence_completion_counts_catalog_time_inside_total_budget() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let url = format!("http://{addr}/zen/go/v1/chat/completions");
        let server = std::thread::spawn(move || {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                let req = read_http_request(&mut stream);
                let first = req.lines().next().unwrap_or("");
                if first.starts_with("GET /zen/go/v1/models ") {
                    std::thread::sleep(Duration::from_millis(350));
                    let body = r#"{"data":[]}"#;
                    let reply = format!(
                        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = stream.write_all(reply.as_bytes());
                } else {
                    // 生成等 700ms；如果目录耗时 350ms 算在 600ms 总时限里，这里应在约 250ms 后超时，而不是再等满 600ms。
                    std::thread::sleep(Duration::from_millis(700));
                    let _ = stream.write_all(b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 2\r\nconnection: close\r\n\r\n{}");
                }
            }
        });
        let preset_provider = AiProvider {
            id: "oc-budget".into(),
            name: "OpenCode Go".into(),
            api_url: url,
            model: "m1".into(),
            preset: Some(OPENCODE_GO_PRESET_ID.into()),
        };
        let started = std::time::Instant::now();
        let err = complete_evidence_with_budget(
            &preset_provider,
            "sk-budget",
            "",
            "hi",
            Duration::from_millis(600),
            Duration::from_millis(500),
        )
        .await
        .unwrap_err();
        let elapsed = started.elapsed();
        assert_eq!(err.code, "AI_TIMEOUT");
        assert!(elapsed < Duration::from_millis(850), "目录耗时应计入总时限，实际耗时 {elapsed:?}");
        let _ = server.join();
    }

    #[tokio::test]
    async fn direct_opencode_messages_url_resolves_to_x_api_key_without_catalog_lookup() {
        let direct = AiProvider {
            id: "direct-oc".into(),
            name: "OpenCode 直连".into(),
            api_url: "https://opencode.ai/zen/go/v1/messages".into(),
            model: "claude-sonnet-4-6".into(),
            preset: None,
        };
        assert!(!uses_model_catalog(&direct));
        let route = resolve_route(&direct, "sk-oc-test", "opencode.ai", Duration::from_secs(1))
            .await
            .unwrap();
        assert_eq!(route.protocol, Protocol::Messages);
        assert_eq!(route.messages_auth, MessagesAuth::XApiKey);
        assert_eq!(route.api_url, "https://opencode.ai/zen/go/v1/messages");
        assert!(route.send_temperature);
    }
}

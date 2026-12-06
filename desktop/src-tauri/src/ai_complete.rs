//! 用给定服务商问一次 Chat Completions，返回正文。简历解析（PR 2b）与插件经桌面转发的
//! `ai.complete`（PR 3）共用这一个函数，规矩与 `ai_client` 相同：不重试、有硬超时、
//! 日志只记主机名与耗时。提示词由调用方给，这里不理解业务。

use std::time::Duration;

use serde_json::json;

use crate::ai_client::{ChatClient, StreamLimits, Timing};
use crate::ai_settings::{host_of, AiProvider};
use crate::commands::CommandError;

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
    if let Err(err) = check_sizes(system, user) {
        return (Err(err), Timing::default());
    }
    let body = json!({
        "model": provider.model,
        "temperature": 0,
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": user }
        ]
    });
    let host = host_of(&provider.api_url);
    let client = match ChatClient::streaming(limits) {
        Ok(client) => client,
        Err(err) => return (Err(err), Timing::default()),
    };
    let (text, timing) = client.chat_timed(&provider.api_url, key, &host, &provider.model, &body).await;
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
    use crate::ai_settings::AiProvider;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    fn serve_once(status: u16, body: impl Into<String>) -> (String, std::thread::JoinHandle<String>) {
        let body = body.into();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/chat/completions", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 65536];
            let n = stream.read(&mut buf).unwrap();
            let request = String::from_utf8_lossy(&buf[..n]).to_string();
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
        AiProvider { id: "p".into(), name: "P".into(), api_url: url.into(), model: "m1".into() }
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
}

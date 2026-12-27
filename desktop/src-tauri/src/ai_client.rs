//! 往用户自己配的 AI 接口（OpenAI 兼容 Chat Completions、Responses 或 Anthropic Messages）发一次请求。
//!
//! 规矩写死在这里：**不自动重试**（重试等于重复计费，data-privacy §8）、
//! **有硬超时**（挂死的中转服务不能让按钮永远转圈；流式请求按多久没有新内容
//! 判断卡住，见 `StreamLimits`）、**日志只记状态码和耗时**
//! （§9：正文、Key、完整地址都不许进日志）、**只跟随同源跳转**（跨源的 307/308
//! 会把请求正文——证据或简历全文——原样重发给确认页上没出现过的主机）、
//! **响应边读边限大小**（超大响应不先整块读进内存）。

use std::future::Future;
use std::pin::Pin;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, OnceLock};
use std::task::{Context, Poll};
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::Value;

use crate::ai_settings::{is_opencode_host, MessagesAuth, Protocol};
use crate::commands::CommandError;

/// 15 秒后界面出「还在等」，60 秒硬超时。超时按失败处理，不入库。
pub const SLOW_HINT_SECONDS: u64 = 15;
pub const TIMEOUT_SECONDS: u64 = 60;
/// 一次回答最多读这么多字节。20 万字的中文正文加上 JSON 外壳也就一两 MB，
/// 超过这个数不是正常回答，读到这里就停。
pub const MAX_RESPONSE_BYTES: usize = 4 * 1024 * 1024;
/// 同源跳转最多跟几次，防止来回跳。
const MAX_REDIRECTS: usize = 5;
/// 非 2xx 响应体最多读这么多字节（仅用于在内存里分类错误，绝不进文案或日志）。
const MAX_ERROR_BODY_BYTES: usize = 64 * 1024;
/// 读错误正文最多等这么久，免得对方回完 401/429 后拖着不关连接。
const ERROR_BODY_TIMEOUT: Duration = Duration::from_secs(2);
/// Anthropic Messages 接口版本头（#650）。
pub const ANTHROPIC_VERSION: &str = "2023-06-01";

/// AI 请求都自报产品名（#212）。不设的话 reqwest 不发任何 User-Agent：OpenCode Go 要求
/// 客户端自报名字，Cloudflare 前置的接口也常拦没有 UA 的请求。
pub const USER_AGENT: &str = concat!("wangshen-kuaitian-desktop/", env!("CARGO_PKG_VERSION"));

/// OpenCode（opencode.ai）要求每个对话带稳定的 `x-opencode-session`，用于路由和提示缓存，
/// 缺了会回 400 MissingSessionID（#212）。网申快填没有「对话」，用每次启动随机生成的一个
/// 编号：不含任何用户信息，只发给 OpenCode，别的服务商不带。
fn opencode_session(api_url: &str) -> Option<&'static str> {
    if !is_opencode_host(api_url) {
        return None;
    }
    static SESSION: OnceLock<String> = OnceLock::new();
    Some(SESSION.get_or_init(|| uuid::Uuid::new_v4().to_string()).as_str())
}

/// 协议、主机、有效端口都相同才算同源。
fn same_origin(a: &reqwest::Url, b: &reqwest::Url) -> bool {
    a.scheme() == b.scheme()
        && a.host_str().map(str::to_ascii_lowercase) == b.host_str().map(str::to_ascii_lowercase)
        && a.port_or_known_default() == b.port_or_known_default()
}

/// 流式接收时的三个时限（#283）。持续收到数据时可以继续等，直到总时限。
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct StreamLimits {
    /// 等响应头；服务商不理会 `stream`、照旧整段返回时，也是等整段正文的时限。
    pub first_reply: Duration,
    /// 正文里两次收到数据最多隔多久。推理内容、心跳注释都算收到。
    pub idle: Duration,
    /// 一次生成最长多久，从发出请求算起。防止一直有零星数据却永远生成不完。
    pub total: Duration,
}

/// 这次请求花在哪儿（#299）：多久收到响应头、超时停在哪一步。只有时长和固定的阶段名。
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Timing {
    /// 从发出请求到收到响应头用了多久；没收到响应头就是 `None`。
    pub first_byte: Option<Duration>,
    /// 超时停在哪一步；不是超时就是 `None`。
    pub timeout_stage: Option<TimeoutStage>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TimeoutStage {
    /// 还没连上：域名解析、TCP、TLS 或代理握手没完成。
    Connect,
    /// 连上了、请求发出去了，响应头没回来。非流式时服务商多半要整段生成完才回头。
    FirstByte,
    /// 响应头到了，正文没收完。
    Body,
}

impl TimeoutStage {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Connect => "connect",
            Self::FirstByte => "first_byte",
            Self::Body => "body",
        }
    }
}

/// 建连计数（#299）：连接层每开始一次建连（域名解析、TCP、TLS、代理握手）记一次开始，
/// 连上或失败再记一次结束。建连被中途丢弃（超时）就不会记结束，所以超时之后还有没结束
/// 的建连，就是卡在连接这一步。只有两个计数，不碰连接里的任何内容。
#[derive(Clone, Default)]
struct Connects {
    started: Arc<AtomicUsize>,
    finished: Arc<AtomicUsize>,
}

impl Connects {
    fn pending(&self) -> usize {
        self.started.load(Ordering::SeqCst).saturating_sub(self.finished.load(Ordering::SeqCst))
    }
}

impl<S> tower_layer::Layer<S> for Connects {
    type Service = CountedConnector<S>;

    fn layer(&self, inner: S) -> Self::Service {
        CountedConnector { inner, connects: self.clone() }
    }
}

#[derive(Clone)]
struct CountedConnector<S> {
    inner: S,
    connects: Connects,
}

impl<S, R> tower_service::Service<R> for CountedConnector<S>
where
    S: tower_service::Service<R>,
    S::Future: Send + 'static,
{
    type Response = S::Response;
    type Error = S::Error;
    type Future = Pin<Box<dyn Future<Output = Result<S::Response, S::Error>> + Send>>;

    fn poll_ready(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), S::Error>> {
        self.inner.poll_ready(cx)
    }

    fn call(&mut self, request: R) -> Self::Future {
        self.connects.started.fetch_add(1, Ordering::SeqCst);
        let finished = Arc::clone(&self.connects.finished);
        let connecting = self.inner.call(request);
        Box::pin(async move {
            let connected = connecting.await;
            finished.fetch_add(1, Ordering::SeqCst);
            connected
        })
    }
}

pub struct ChatClient {
    inner: reqwest::Client,
    /// 整段请求的总超时，或流式请求的首次回复时限。用于超时报错。
    timeout: Duration,
    /// 有值时按 SSE 流式接收；这时客户端不设总超时，时限由这里管。
    stream: Option<StreamLimits>,
    /// 这个客户端的建连计数，判断超时停在哪一步用（#299）。
    connects: Connects,
}

impl ChatClient {
    /// 超时可注入：证据整理按总时限剩余时间建客户端，测试里也不用等 60 秒。
    pub fn with_timeout(timeout: Duration) -> Result<Self, CommandError> {
        let connects = Connects::default();
        Ok(Self { inner: build_client(Some(timeout), &connects)?, timeout, stream: None, connects })
    }

    /// 流式接收（#283）：请求带 `stream: true`，按 `limits` 判断超时。
    pub fn streaming(limits: StreamLimits) -> Result<Self, CommandError> {
        let connects = Connects::default();
        Ok(Self { inner: build_client(None, &connects)?, timeout: limits.first_reply, stream: Some(limits), connects })
    }

    /// 发一次 Chat Completions，返回模型输出的正文。
    ///
    /// 出错信息里带主机名和模型名，**不带 Key、不带完整地址、不带请求正文**。
    #[cfg(test)]
    pub async fn chat(
        &self,
        api_url: &str,
        api_key: &str,
        host: &str,
        model: &str,
        body: &Value,
    ) -> Result<String, CommandError> {
        self.send(Protocol::ChatCompletions, MessagesAuth::XApiKey, api_url, api_key, host, model, body)
            .await
    }

    /// 和 `chat` 一样，另外交回这次多久收到响应头、超时停在哪一步（#299）。
    #[cfg(test)]
    pub async fn chat_timed(
        &self,
        api_url: &str,
        api_key: &str,
        host: &str,
        model: &str,
        body: &Value,
    ) -> (Result<String, CommandError>, Timing) {
        self.send_timed(Protocol::ChatCompletions, MessagesAuth::XApiKey, api_url, api_key, host, model, body)
            .await
    }

    /// 按指定协议和 Messages 鉴权方式发一次请求，返回模型输出的正文（#650）。
    ///
    /// 出错信息里带主机名和模型名，**不带 Key、不带完整地址、不带请求正文**。
    #[allow(clippy::too_many_arguments)]
    pub async fn send(
        &self,
        protocol: Protocol,
        messages_auth: MessagesAuth,
        api_url: &str,
        api_key: &str,
        host: &str,
        model: &str,
        body: &Value,
    ) -> Result<String, CommandError> {
        self.send_timed(protocol, messages_auth, api_url, api_key, host, model, body)
            .await
            .0
    }

    /// 和 `send` 一样，另外交回这次多久收到响应头、超时停在哪一步（#299、#650）。
    #[allow(clippy::too_many_arguments)]
    pub async fn send_timed(
        &self,
        protocol: Protocol,
        messages_auth: MessagesAuth,
        api_url: &str,
        api_key: &str,
        host: &str,
        model: &str,
        body: &Value,
    ) -> (Result<String, CommandError>, Timing) {
        let pending_before = self.connects.pending();
        let mut first_byte = None;
        let result = match self.stream {
            Some(limits) => {
                self.send_streamed(protocol, messages_auth, limits, api_url, api_key, host, model, body, &mut first_byte)
                    .await
            }
            None => {
                self.send_whole(protocol, messages_auth, api_url, api_key, host, model, body, &mut first_byte)
                    .await
            }
        };
        let timeout_stage = match &result {
            Err(err) if err.code == "AI_TIMEOUT" => Some(if first_byte.is_some() {
                TimeoutStage::Body
            } else if self.connects.pending() > pending_before {
                TimeoutStage::Connect
            } else {
                TimeoutStage::FirstByte
            }),
            _ => None,
        };
        (result, Timing { first_byte, timeout_stage })
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_whole(
        &self,
        protocol: Protocol,
        messages_auth: MessagesAuth,
        api_url: &str,
        api_key: &str,
        host: &str,
        model: &str,
        body: &Value,
        first_byte: &mut Option<Duration>,
    ) -> Result<String, CommandError> {
        let started = Instant::now();
        let response = self
            .request(protocol, messages_auth, api_url, api_key, body)
            .send()
            .await
            .map_err(|err| self.send_failed(&err, host, model, started))?;
        *first_byte = Some(started.elapsed());
        let response = checked_status(response, None, host, model, started).await?;
        let bytes = read_body(response, None, self.timeout, host, model, started).await?;
        content_of(protocol, &bytes, host)
    }

    #[allow(clippy::too_many_arguments)]
    async fn send_streamed(
        &self,
        protocol: Protocol,
        messages_auth: MessagesAuth,
        limits: StreamLimits,
        api_url: &str,
        api_key: &str,
        host: &str,
        model: &str,
        body: &Value,
        first_byte: &mut Option<Duration>,
    ) -> Result<String, CommandError> {
        let started = Instant::now();
        let start = tokio::time::Instant::now();
        let first_reply_by = start + limits.first_reply;
        let finish_by = start + limits.total;
        let mut body = body.clone();
        body["stream"] = Value::Bool(true);
        let response = match tokio::time::timeout_at(
            first_reply_by,
            self.request(protocol, messages_auth, api_url, api_key, &body).send(),
        )
        .await
        {
            Err(_) => {
                log_line(host, model, "timeout", started);
                return Err(timeout_error(limits.first_reply.as_secs(), host, model));
            }
            Ok(sent) => sent.map_err(|err| self.send_failed(&err, host, model, started))?,
        };
        *first_byte = Some(started.elapsed());
        let response = checked_status(response, Some(first_reply_by), host, model, started).await?;
        if !is_event_stream(&response) {
            // 不支持流式的服务商多半直接忽略 `stream`，照旧回一整段 JSON：按非流式的规矩读。
            let bytes = read_body(response, Some(first_reply_by), limits.first_reply, host, model, started).await?;
            return content_of(protocol, &bytes, host);
        }

        let mut response = response;
        let mut text = StreamText::new(protocol);
        while !text.done {
            let by = (tokio::time::Instant::now() + limits.idle).min(finish_by);
            match tokio::time::timeout_at(by, response.chunk()).await {
                Err(_) if by == finish_by => {
                    log_line(host, model, "stream-total-timeout", started);
                    let total = limits.total.as_secs();
                    let span = if total >= 60 && total % 60 == 0 { format!("{} 分钟", total / 60) } else { format!("{total} 秒") };
                    return Err(CommandError {
                        code: "AI_TIMEOUT".into(),
                        message: format!("生成超过 {span}还没有完成，这次没有产生建议（{host} · {model}）。"),
                    });
                }
                Err(_) => {
                    log_line(host, model, "stream-idle-timeout", started);
                    let seconds = limits.idle.as_secs();
                    return Err(CommandError {
                        code: "AI_TIMEOUT".into(),
                        message: format!("{seconds} 秒没有收到新内容，这次没有产生建议（{host} · {model}）。"),
                    });
                }
                Ok(Ok(Some(chunk))) => {
                    text.feed(&chunk).map_err(|fault| stream_failed(fault, host, model, started))?
                }
                Ok(Ok(None)) => break,
                Ok(Err(_)) => {
                    log_line(host, model, "body-error", started);
                    return Err(network_error(host));
                }
            }
        }
        let content = text.finish().map_err(|fault| stream_failed(fault, host, model, started))?;
        log_line(host, model, "stream-done", started);
        Ok(content)
    }

    fn request(
        &self,
        protocol: Protocol,
        messages_auth: MessagesAuth,
        api_url: &str,
        api_key: &str,
        body: &Value,
    ) -> reqwest::RequestBuilder {
        let mut request = self.inner.post(api_url).json(body);
        request = match (protocol, messages_auth) {
            (Protocol::ChatCompletions | Protocol::Responses, _) => request.bearer_auth(api_key),
            (Protocol::Messages, MessagesAuth::Bearer) => request
                .bearer_auth(api_key)
                .header("anthropic-version", ANTHROPIC_VERSION),
            (Protocol::Messages, MessagesAuth::XApiKey) => request
                .header("x-api-key", api_key)
                .header("anthropic-version", ANTHROPIC_VERSION),
        };
        if let Some(session) = opencode_session(api_url) {
            request = request.header("x-opencode-session", session);
        }
        request
    }

    fn send_failed(&self, err: &reqwest::Error, host: &str, model: &str, started: Instant) -> CommandError {
        if err.is_timeout() {
            log_line(host, model, "timeout", started);
            timeout_error(self.timeout.as_secs(), host, model)
        } else {
            log_line(host, model, "network-error", started);
            network_error(host)
        }
    }
}

fn build_client(timeout: Option<Duration>, connects: &Connects) -> Result<reqwest::Client, CommandError> {
    let redirects = reqwest::redirect::Policy::custom(|attempt| {
        let first = attempt.previous().first().cloned();
        let stays = first.as_ref().is_some_and(|origin| same_origin(origin, attempt.url()));
        if stays && attempt.previous().len() <= MAX_REDIRECTS {
            attempt.follow()
        } else {
            attempt.stop()
        }
    });
    let mut builder = reqwest::Client::builder()
        .user_agent(USER_AGENT)
        .redirect(redirects)
        .retry(reqwest::retry::never())
        .connector_layer(connects.clone());
    if let Some(timeout) = timeout {
        builder = builder.timeout(timeout);
    }
    builder.build().map_err(|e| {
        // 原始错误里有本机的代理与 TLS 配置，写日志够了，不往界面上贴。
        eprintln!("ai: client-init-failed · {e}");
        CommandError {
            code: "AI_CLIENT_INIT_FAILED".into(),
            message: "HTTP 客户端没建起来，这次没有发出去。".into(),
        }
    })
}

fn timeout_error(seconds: u64, host: &str, model: &str) -> CommandError {
    CommandError {
        code: "AI_TIMEOUT".into(),
        message: format!("等了 {seconds} 秒还没有返回，这次没有产生建议（{host} · {model}）。"),
    }
}

fn network_error(host: &str) -> CommandError {
    CommandError {
        code: "AI_NETWORK".into(),
        message: format!("连不上 {host}，这次没有产生建议。"),
    }
}

fn too_large(host: &str) -> CommandError {
    CommandError {
        code: "AI_OUTPUT_TOO_LARGE".into(),
        message: format!("{host} 返回的内容过大（超过 {} MB），这次没有产生建议。", MAX_RESPONSE_BYTES / 1024 / 1024),
    }
}

/// 额度/余额用完的判定：只有明确证据才归 `AI_HTTP_402`，避免把每分钟限流或并发上限误判成额度用完。
/// 服务商正文只在这里做分类，**绝不放进报错文案或日志里**。
struct ErrorPatterns {
    explicit_quota: Regex,
    rate_words: Regex,
}

fn error_patterns() -> &'static ErrorPatterns {
    static PATTERNS: OnceLock<ErrorPatterns> = OnceLock::new();
    PATTERNS.get_or_init(|| ErrorPatterns {
        explicit_quota: Regex::new(
            r"(?i)GoUsageLimitError|credit\s+balance\s+(?:is\s+)?(?:too\s+low|exhausted|depleted|insufficient|zero|empty)|insufficient[ _-]?(?:credit\s+balance|balance|credits?|funds|quota)|out\s+of\s+credits|\b(?:rolling|weekly|monthly)\s+usage\s+limit\b|余额不足|额度(?:已)?(?:用完|用尽|不足)|配额(?:已)?(?:用完|用尽|不足)",
        )
        .expect("explicit quota pattern"),
        rate_words: Regex::new(
            r"(?i)rate[ _-]?limit|too many requests|(?:requests|tokens)\s+per\s+(?:minute|second|hour|min|sec)\b|\b[RT]PM\b",
        )
        .expect("rate words pattern"),
    })
}

fn is_quota_error_code(code: &str) -> bool {
    matches!(
        code,
        "gousagelimiterror"
            | "insufficient_quota"
            | "quota_exceeded"
            | "insufficient_balance"
            | "insufficient_credits"
            | "credit_balance_too_low"
            | "billing_hard_limit_reached"
            | "usage_limit_exceeded"
    )
}

fn has_structured_quota_code(parsed: &Value) -> bool {
    [
        parsed.pointer("/error/code"),
        parsed.pointer("/error/type"),
        parsed.pointer("/code"),
        parsed.pointer("/type"),
        parsed.pointer("/name"),
    ]
    .into_iter()
    .flatten()
    .filter_map(Value::as_str)
    .any(|value| is_quota_error_code(&value.trim().to_ascii_lowercase()))
}

fn looks_like_quota(body: &str) -> bool {
    if let Ok(parsed) = serde_json::from_str::<Value>(body) {
        if has_structured_quota_code(&parsed) {
            return true;
        }
    }
    error_patterns().explicit_quota.is_match(body)
}

async fn read_error_body(mut response: reqwest::Response, by: Option<tokio::time::Instant>) -> String {
    let deadline = {
        let cap = tokio::time::Instant::now() + ERROR_BODY_TIMEOUT;
        match by {
            Some(limit) => cap.min(limit),
            None => cap,
        }
    };
    let mut bytes = Vec::new();
    while bytes.len() < MAX_ERROR_BODY_BYTES {
        match tokio::time::timeout_at(deadline, response.chunk()).await {
            Ok(Ok(Some(chunk))) => {
                let remaining = MAX_ERROR_BODY_BYTES - bytes.len();
                bytes.extend_from_slice(&chunk[..chunk.len().min(remaining)]);
            }
            _ => break,
        }
    }
    String::from_utf8_lossy(&bytes).into_owned()
}

fn http_status_error(status: u16, body: &str, host: &str) -> CommandError {
    // 400/401/403/429 只在结构化额度错误码或明确额度/余额不足文案命中时归 402，其余保持原状态码。
    let quota = matches!(status, 400 | 401 | 403 | 429) && looks_like_quota(body);
    if quota {
        return CommandError {
            code: "AI_HTTP_402".into(),
            message: format!("{host} 提示额度或余额不足（HTTP {status}），请到服务商那边查看。"),
        };
    }
    if status == 400 {
        let parsed = serde_json::from_str::<Value>(body).unwrap_or(Value::Null);
        let field = |path: &str| {
            parsed.pointer(path).and_then(Value::as_str).map(|s| s.trim().to_ascii_lowercase())
        };
        let codes = ["/error/code", "/error/type", "/code", "/type"].map(field);
        let has = |code: &str| codes.iter().any(|value| value.as_deref() == Some(code));
        let is_param = ["/error/param", "/param"].iter().any(|path| {
            matches!(field(path).as_deref(),
                Some("temperature" | "top_p" | "reasoning_effort" | "max_tokens"
                    | "max_completion_tokens" | "max_output_tokens" | "stream"))
        });
        // 只允许固定分类和提示进入 UI 与日志，不能拼接上游返回的字段。
        let (code, message) = if has("unsupported_api_for_model") {
            ("AI_HTTP_400_PROTOCOL", format!("{host} 提示该模型不支持当前接口协议，请核对接口地址或更新桌面端。"))
        } else if has("model_not_found") {
            ("AI_HTTP_400_MODEL", format!("{host} 提示模型名无效或没有权限（HTTP 400），请核对模型名。"))
        } else if has("context_length_exceeded") {
            ("AI_HTTP_400_CONTEXT", format!("发送给 {host} 的内容超过该模型上下文上限，这次没有产生建议。"))
        } else if has("unsupported_parameter") || has("unsupported_value") || is_param {
            ("AI_HTTP_400_PARAM", format!("{host} 拒绝了当前请求参数（HTTP 400），请更新桌面端或更换模型。"))
        } else {
            ("AI_HTTP_400", format!("{host} 返回 HTTP 400，请核对模型名、接口地址或更新桌面端。"))
        };
        return CommandError { code: code.into(), message };
    }
    let hint = match status {
        300..=399 => "，对方要求跳转到另一个地址，为避免把内容发给没确认过的主机，没有跟随",
        401 | 403 => "，多半是 Key 不对或没有权限",
        402 => "，额度或余额不足，请到服务商那边查看",
        404 => "，多半是接口地址或模型名不对",
        429 => "，服务商限流了",
        500..=599 => "，服务商那边出错了",
        _ => "",
    };
    CommandError {
        code: format!("AI_HTTP_{status}"),
        message: format!("{host} 返回 HTTP {status}{hint}。"),
    }
}

fn is_event_stream(response: &reqwest::Response) -> bool {
    response.headers().get(reqwest::header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.trim().to_ascii_lowercase().starts_with("text/event-stream"))
}

async fn checked_status(
    response: reqwest::Response,
    by: Option<tokio::time::Instant>,
    host: &str,
    model: &str,
    started: Instant,
) -> Result<reqwest::Response, CommandError> {
    let status = response.status();
    let code = status.as_u16();
    if !status.is_success() {
        let body = if matches!(code, 400 | 401 | 403 | 429) {
            read_error_body(response, by).await
        } else {
            String::new()
        };
        let err = http_status_error(code, &body, host);
        let outcome = match err.code.as_str() {
            "AI_HTTP_402" if code != 402 => format!("HTTP {code} (quota)"),
            "AI_HTTP_400_PARAM" => "HTTP 400 (param)".into(),
            "AI_HTTP_400_MODEL" => "HTTP 400 (model)".into(),
            "AI_HTTP_400_PROTOCOL" => "HTTP 400 (protocol)".into(),
            "AI_HTTP_400_CONTEXT" => "HTTP 400 (context)".into(),
            _ => format!("HTTP {code}"),
        };
        log_line(host, model, &outcome, started);
        return Err(err);
    }
    log_line(host, model, &format!("HTTP {code}"), started);
    // SSE 的传输长度含推理事件和心跳，只限制单行与累计正文。
    let is_stream = by.is_some() && is_event_stream(&response);
    if !is_stream && response.content_length().is_some_and(|len| len > MAX_RESPONSE_BYTES as u64) {
        log_line(host, model, "body-too-large", started);
        return Err(too_large(host));
    }
    Ok(response)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum BoundedReadError {
    TooLarge,
    Timeout,
    Network,
}

/// 边读边限大小地读完响应体，避免 chunked 响应先把整块读进内存再截（供 `ai_client` 和 `ai_models` 共用）。
pub(crate) async fn read_bounded_bytes(
    mut response: reqwest::Response,
    max_bytes: usize,
    by: Option<tokio::time::Instant>,
) -> Result<Vec<u8>, BoundedReadError> {
    let mut bytes = Vec::new();
    loop {
        let next = match by {
            Some(by) => tokio::time::timeout_at(by, response.chunk()).await.ok(),
            None => Some(response.chunk().await),
        };
        match next {
            Some(Ok(Some(chunk))) => {
                if bytes.len() + chunk.len() > max_bytes {
                    return Err(BoundedReadError::TooLarge);
                }
                bytes.extend_from_slice(&chunk);
            }
            Some(Ok(None)) => return Ok(bytes),
            Some(Err(err)) if !err.is_timeout() => return Err(BoundedReadError::Network),
            Some(Err(_)) | None => return Err(BoundedReadError::Timeout),
        }
    }
}

/// 边读边限大小地读完整段正文。`by` 为空时靠客户端自己的总超时；`seconds` 只用于报错文案。
async fn read_body(
    response: reqwest::Response,
    by: Option<tokio::time::Instant>,
    seconds: Duration,
    host: &str,
    model: &str,
    started: Instant,
) -> Result<Vec<u8>, CommandError> {
    match read_bounded_bytes(response, MAX_RESPONSE_BYTES, by).await {
        Ok(bytes) => Ok(bytes),
        Err(BoundedReadError::TooLarge) => {
            log_line(host, model, "body-too-large", started);
            Err(too_large(host))
        }
        Err(BoundedReadError::Network) => {
            log_line(host, model, "body-error", started);
            Err(network_error(host))
        }
        Err(BoundedReadError::Timeout) => {
            log_line(host, model, "body-timeout", started);
            Err(timeout_error(seconds.as_secs(), host, model))
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum UpstreamKind {
    Auth,
    Forbidden,
    Quota,
    RateLimited,
    Overloaded,
    Other,
}

fn classify_upstream_error(event: &Value) -> UpstreamKind {
    // 先看结构化的 error.type / error.code，额度文案只作兜底。
    let error_type = event
        .pointer("/error/type")
        .or_else(|| event.get("type"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase());
    let error_code = event
        .pointer("/error/code")
        .or_else(|| event.get("code"))
        .and_then(Value::as_str)
        .map(|s| s.trim().to_ascii_lowercase());
    match error_type.as_deref() {
        Some("authentication_error") => return UpstreamKind::Auth,
        Some("permission_error") => return UpstreamKind::Forbidden,
        Some("overloaded_error") => return UpstreamKind::Overloaded,
        Some(t) if is_quota_error_code(t) => return UpstreamKind::Quota,
        Some("rate_limit_error") | Some("rate_limit_exceeded") => {
            if error_code.as_deref().is_some_and(is_quota_error_code) {
                return UpstreamKind::Quota;
            }
            return UpstreamKind::RateLimited;
        }
        _ => {}
    }
    if let Some(code) = error_code.as_deref() {
        if is_quota_error_code(code) {
            return UpstreamKind::Quota;
        }
        if matches!(code, "rate_limit_error" | "rate_limit_exceeded") {
            return UpstreamKind::RateLimited;
        }
    }
    let raw = event.to_string();
    if looks_like_quota(&raw) {
        return UpstreamKind::Quota;
    }
    if error_patterns().rate_words.is_match(&raw) {
        return UpstreamKind::RateLimited;
    }
    UpstreamKind::Other
}

fn upstream_error(kind: UpstreamKind, host: &str) -> CommandError {
    match kind {
        UpstreamKind::Auth => http_status_error(401, "", host),
        UpstreamKind::Forbidden => http_status_error(403, "", host),
        UpstreamKind::Quota => http_status_error(402, "", host),
        UpstreamKind::RateLimited => http_status_error(429, "", host),
        UpstreamKind::Overloaded => http_status_error(529, "", host),
        UpstreamKind::Other => CommandError {
            code: "AI_BAD_RESPONSE".into(),
            message: format!("{host} 在生成途中报错，这次没有产生建议。"),
        },
    }
}

/// Responses 可能同时携带推理摘要、工具调用和可见消息。只拼接消息里的 output_text。
fn responses_text(response: &Value) -> String {
    if let Some(text) = response["output_text"].as_str().filter(|s| !s.trim().is_empty()) {
        return text.to_string();
    }
    let mut text = String::new();
    if let Some(output) = response["output"].as_array() {
        for item in output.iter().filter(|item| item["type"] == "message") {
            if let Some(parts) = item["content"].as_array() {
                for part in parts.iter().filter(|part| part["type"] == "output_text") {
                    if let Some(piece) = part["text"].as_str() {
                        text.push_str(piece);
                    }
                }
            }
        }
    }
    text
}

fn content_of(protocol: Protocol, bytes: &[u8], host: &str) -> Result<String, CommandError> {
    let parsed: Value = serde_json::from_slice(bytes).map_err(|_| CommandError {
        code: "AI_BAD_RESPONSE".into(),
        message: format!("{host} 返回的不是 JSON，这次没有产生建议。"),
    })?;

    let has_payload = parsed.get("choices").is_some() || parsed.get("content").is_some();
    if (!has_payload || protocol == Protocol::Responses) && !parsed["error"].is_null() {
        return Err(upstream_error(classify_upstream_error(&parsed), host));
    }

    let text = match protocol {
        Protocol::ChatCompletions => match parsed.pointer("/choices/0/message/content") {
            Some(Value::String(content)) => Some(content.clone()),
            Some(Value::Array(parts)) => {
                let mut joined = String::new();
                for part in parts {
                    if let Some(piece) = part.as_str().or_else(|| part.get("text").and_then(Value::as_str)) {
                        joined.push_str(piece);
                    }
                }
                Some(joined)
            }
            _ => None,
        },
        Protocol::Responses => match parsed["status"].as_str() {
            Some("failed") => return Err(upstream_error(classify_upstream_error(&parsed), host)),
            Some("incomplete") => return Err(incomplete_reply(host)),
            _ => Some(responses_text(&parsed)),
        },
        Protocol::Messages => parsed.get("content").and_then(Value::as_array).map(|blocks| {
            let mut joined = String::new();
            for block in blocks {
                if block.get("type").and_then(Value::as_str) == Some("text") {
                    if let Some(piece) = block.get("text").and_then(Value::as_str) {
                        joined.push_str(piece);
                    }
                }
            }
            joined
        }),
    };

    text.filter(|content| !content.trim().is_empty())
        .ok_or_else(|| empty_reply(host))
}

fn incomplete_reply(host: &str) -> CommandError {
    CommandError {
        code: "AI_BAD_RESPONSE".into(),
        message: format!("{host} 返回的内容不完整，这次没有产生建议。"),
    }
}

fn empty_reply(host: &str) -> CommandError {
    CommandError {
        code: "AI_BAD_RESPONSE".into(),
        message: format!("{host} 没有返回可用的内容，这次没有产生建议。"),
    }
}

#[derive(Debug, PartialEq, Eq)]
enum StreamFault {
    TooLarge,
    /// 一行 `data:` 不是 JSON。
    Malformed,
    /// 服务商在流里发来了 `error`（生成到一半出错）。
    Upstream(UpstreamKind),
    /// 服务商明确报告生成未完成。
    Incomplete,
    /// 流在协议指定的结束事件之前断开。
    Truncated,
    Empty,
}

fn stream_failed(fault: StreamFault, host: &str, model: &str, started: Instant) -> CommandError {
    match fault {
        StreamFault::TooLarge => {
            log_line(host, model, "body-too-large", started);
            too_large(host)
        }
        StreamFault::Malformed => {
            log_line(host, model, "stream-malformed", started);
            CommandError {
                code: "AI_BAD_RESPONSE".into(),
                message: format!("{host} 返回的流式内容无法解析，这次没有产生建议。"),
            }
        }
        StreamFault::Upstream(kind) => {
            log_line(host, model, "stream-error", started);
            upstream_error(kind, host)
        }
        StreamFault::Incomplete => {
            log_line(host, model, "stream-incomplete", started);
            incomplete_reply(host)
        }
        StreamFault::Truncated => {
            log_line(host, model, "stream-truncated", started);
            CommandError {
                code: "AI_NETWORK".into(),
                message: format!("{host} 在生成途中断开连接，这次没有产生建议。"),
            }
        }
        StreamFault::Empty => {
            log_line(host, model, "stream-empty", started);
            empty_reply(host)
        }
    }
}

/// 把 SSE 流拼回完整正文：
/// - Chat Completions：一行一个 `data: {...}`，以 `data: [DONE]` 结束，只收 `choices[0].delta.content`；
/// - Responses：只收 `response.output_text.delta`，以 `response.completed` 结束；
/// - Anthropic Messages：`message_start` / `content_block_delta` / `message_delta` / `message_stop`，
///   只收 `text_delta`（以及 `content_block_start` 里自带的初始 `text`）。
/// 推理内容（`reasoning_content` / `thinking_delta`）和心跳（`:` / `ping`）只说明服务商还在干活，
/// 不进结果，也不计入正文的大小上限。另有一条内存保护：不论内容是什么，单独一行超过
/// `MAX_RESPONSE_BYTES` 都按过大处理，追加之前就检查。
#[derive(Default)]
struct StreamText {
    protocol: Protocol,
    line: Vec<u8>,
    last_event: Option<String>,
    content: String,
    done: bool,
}

impl StreamText {
    fn new(protocol: Protocol) -> Self {
        Self { protocol, ..Self::default() }
    }

    fn feed(&mut self, mut bytes: &[u8]) -> Result<(), StreamFault> {
        while !self.done {
            let end = bytes.iter().position(|byte| *byte == b'\n');
            let piece = &bytes[..end.unwrap_or(bytes.len())];
            if self.line.len() + piece.len() > MAX_RESPONSE_BYTES {
                return Err(StreamFault::TooLarge);
            }
            self.line.extend_from_slice(piece);
            let Some(at) = end else { break };
            bytes = &bytes[at + 1..];
            let line = std::mem::take(&mut self.line);
            self.take_line(&line)?;
        }
        Ok(())
    }

    fn append_text(&mut self, piece: &str) -> Result<(), StreamFault> {
        if self.content.len() + piece.len() > MAX_RESPONSE_BYTES {
            return Err(StreamFault::TooLarge);
        }
        self.content.push_str(piece);
        Ok(())
    }

    fn take_line(&mut self, line: &[u8]) -> Result<(), StreamFault> {
        if line.trim_ascii().is_empty() {
            self.last_event = None;
            return Ok(());
        }
        if let Some(name) = line.strip_prefix(b"event:") {
            if let Ok(name) = std::str::from_utf8(name.trim_ascii()) {
                self.last_event = Some(name.to_string());
            }
            return Ok(());
        }
        // `:` 心跳、`id:` / `retry:` 这些行都不带正文。
        let Some(data) = line.strip_prefix(b"data:") else { return Ok(()) };
        let data = data.trim_ascii();
        if data.is_empty() {
            return Ok(());
        }
        if data == b"[DONE]" {
            if self.protocol == Protocol::ChatCompletions {
                self.done = true;
            }
            return Ok(());
        }
        let event: Value = serde_json::from_slice(data).map_err(|_| StreamFault::Malformed)?;
        let kind = event.get("type").and_then(Value::as_str).or(self.last_event.as_deref()).unwrap_or("");
        match self.protocol {
            Protocol::ChatCompletions => {
                if event.get("error").is_some_and(|error| !error.is_null()) {
                    return Err(StreamFault::Upstream(classify_upstream_error(&event)));
                }
                if let Some(piece) = event.pointer("/choices/0/delta/content").and_then(Value::as_str) {
                    self.append_text(piece)?;
                }
            }
            Protocol::Responses => match kind {
                "error" => return Err(StreamFault::Upstream(classify_upstream_error(&event))),
                "response.failed" => {
                    let error = event.pointer("/response/error").filter(|v| !v.is_null()).unwrap_or(&event);
                    return Err(StreamFault::Upstream(classify_upstream_error(error)));
                }
                "response.incomplete" => return Err(StreamFault::Incomplete),
                "response.output_text.delta" => {
                    if let Some(piece) = event["delta"].as_str() {
                        self.append_text(piece)?;
                    }
                }
                "response.completed" => {
                    if self.content.is_empty() {
                        self.append_text(&responses_text(&event["response"]))?;
                    }
                    self.done = true;
                }
                _ => {}
            },
            Protocol::Messages => {
                if kind == "error" || event.get("error").is_some_and(|error| !error.is_null()) {
                    return Err(StreamFault::Upstream(classify_upstream_error(&event)));
                }
                match kind {
                    "message_stop" => self.done = true,
                    "content_block_start" => {
                        if event.pointer("/content_block/type").and_then(Value::as_str) == Some("text") {
                            if let Some(piece) = event.pointer("/content_block/text").and_then(Value::as_str) {
                                if !piece.is_empty() {
                                    self.append_text(piece)?;
                                }
                            }
                        }
                    }
                    "content_block_delta" => {
                        if event.pointer("/delta/type").and_then(Value::as_str) == Some("text_delta") {
                            if let Some(piece) = event.pointer("/delta/text").and_then(Value::as_str) {
                                self.append_text(piece)?;
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
        Ok(())
    }

    /// Messages 和 Responses 必须收到协议指定的完成事件，中途 EOF 不交回半截正文。
    fn finish(mut self) -> Result<String, StreamFault> {
        if !self.done && !self.line.is_empty() {
            let line = std::mem::take(&mut self.line);
            self.take_line(&line)?;
        }
        if self.protocol != Protocol::ChatCompletions && !self.done {
            return Err(StreamFault::Truncated);
        }
        if self.content.trim().is_empty() {
            return Err(StreamFault::Empty);
        }
        Ok(self.content)
    }
}

/// 这一行是排障时唯一的线索，也是唯一允许写出去的东西：
/// 主机名、模型名、结果、耗时。**没有正文、没有 Key、没有完整地址**（data-privacy §9）。
pub(crate) fn log_line(host: &str, model: &str, outcome: &str, started: Instant) {
    eprintln!(
        "ai: {host} · {model} · {outcome} · {} ms",
        started.elapsed().as_millis()
    );
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    /// 接受连接但永不回应，逼客户端自己的超时先触发（不依赖服务器配合）。
    /// 连上的 `stream` 必须留在作用域里陪着一起睡：`let _ = listener.accept()`
    /// 会把它当场丢掉，对端看到的是连接被关闭（`IncompleteMessage`），不是超时。
    fn accept_and_hang() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/chat/completions", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            let Ok((_stream, _)) = listener.accept() else { return };
            std::thread::sleep(Duration::from_secs(5));
        });
        url
    }

    /// 回一次固定的原始 HTTP 响应，并把收到的请求原文交回来（没人连就交回空串）。
    fn serve_raw(reply: Vec<u8>) -> (String, std::thread::JoinHandle<String>) {
        use std::io::{Read, Write};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        listener.set_nonblocking(false).unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            listener.set_nonblocking(true).unwrap();
            let started = Instant::now();
            let (mut stream, _) = loop {
                match listener.accept() {
                    Ok(pair) => break pair,
                    Err(_) if started.elapsed() < Duration::from_secs(3) => {
                        std::thread::sleep(Duration::from_millis(20))
                    }
                    Err(_) => return String::new(),
                }
            };
            stream.set_nonblocking(false).unwrap();
            let mut buf = vec![0u8; 65536];
            let n = stream.read(&mut buf).unwrap_or(0);
            let _ = stream.write_all(&reply);
            String::from_utf8_lossy(&buf[..n]).to_string()
        });
        (base, handle)
    }

    fn ok_reply(content: &str) -> Vec<u8> {
        let body = serde_json::json!({ "choices": [{ "message": { "content": content } }] }).to_string();
        format!(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        )
        .into_bytes()
    }

    #[tokio::test]
    async fn a_cross_origin_redirect_is_not_followed_so_the_body_stays_put() {
        let (elsewhere, elsewhere_handle) = serve_raw(ok_reply("leaked"));
        let redirect = format!(
            "HTTP/1.1 307 Temporary Redirect\r\nlocation: {elsewhere}/v1/chat/completions\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
        );
        let (origin, origin_handle) = serve_raw(redirect.into_bytes());
        let client = ChatClient::with_timeout(Duration::from_secs(5)).unwrap();
        let body = serde_json::json!({ "resume": "张三的简历全文" });
        let err = client
            .chat(&format!("{origin}/v1/chat/completions"), "sk-test", "origin", "m1", &body)
            .await
            .unwrap_err();
        assert_eq!(err.code, "AI_HTTP_307");
        assert!(err.message.contains("跳转"), "{}", err.message);
        origin_handle.join().unwrap();
        assert_eq!(elsewhere_handle.join().unwrap(), "", "简历不该被重发到另一个来源");
    }

    #[tokio::test]
    async fn a_same_origin_redirect_is_followed() {
        use std::io::{Read, Write};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let moved = format!(
            "HTTP/1.1 308 Permanent Redirect\r\nlocation: {base}/v2/chat/completions\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
        );
        let handle = std::thread::spawn(move || {
            for reply in [moved.into_bytes(), ok_reply("[]")] {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = vec![0u8; 65536];
                let _ = stream.read(&mut buf).unwrap();
                stream.write_all(&reply).unwrap();
            }
        });
        let client = ChatClient::with_timeout(Duration::from_secs(5)).unwrap();
        let text = client
            .chat(&format!("{base}/v1/chat/completions"), "sk-test", "h", "m1", &Value::Null)
            .await
            .unwrap();
        assert_eq!(text, "[]");
        handle.join().unwrap();
    }

    #[tokio::test]
    async fn requests_name_the_product_and_other_providers_get_no_opencode_header() {
        let (base, handle) = serve_raw(ok_reply("[]"));
        let client = ChatClient::with_timeout(Duration::from_secs(5)).unwrap();
        client.chat(&format!("{base}/v1/chat/completions"), "sk-test", "h", "m1", &Value::Null).await.unwrap();
        let request = handle.join().unwrap().to_ascii_lowercase();
        assert!(request.contains(&format!("user-agent: {}", USER_AGENT)), "{request}");
        assert!(!request.contains("x-opencode-session"), "{request}");
    }

    #[test]
    fn only_opencode_gets_a_session_and_it_stays_the_same_for_the_run() {
        let first = opencode_session("https://opencode.ai/zen/go/v1/chat/completions").unwrap();
        assert!(uuid::Uuid::parse_str(first).is_ok(), "{first}");
        assert_eq!(opencode_session("https://OPENCODE.AI/zen/v1/chat/completions"), Some(first));
        for other in [
            "https://api.deepseek.com/v1/chat/completions",
            "https://opencode.ai.relay.example/zen/go/v1/chat/completions",
            "https://relay.example/opencode.ai/v1/chat/completions",
            "not a url",
        ] {
            assert_eq!(opencode_session(other), None, "{other}");
        }
        assert!(USER_AGENT.starts_with("wangshen-kuaitian-desktop/"));
    }

    #[tokio::test]
    async fn an_oversized_response_is_refused_while_reading() {
        let big = "x".repeat(MAX_RESPONSE_BYTES + 1);
        // 不带 content-length（分块），逼客户端边读边数，而不是看头就拒。
        let reply = format!(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ntransfer-encoding: chunked\r\nconnection: close\r\n\r\n{:x}\r\n{big}\r\n0\r\n\r\n",
            big.len()
        );
        let (base, handle) = serve_raw(reply.into_bytes());
        let client = ChatClient::with_timeout(Duration::from_secs(5)).unwrap();
        let err = client
            .chat(&format!("{base}/v1/chat/completions"), "sk-test", "h", "m1", &Value::Null)
            .await
            .unwrap_err();
        assert_eq!(err.code, "AI_OUTPUT_TOO_LARGE");
        let _ = handle.join();
    }

    #[tokio::test]
    async fn the_timeout_message_names_the_timeout_this_client_was_built_with() {
        let url = accept_and_hang();
        // 用一个明显不是默认值（60 秒）的超时构造客户端：报错文案要说这个数，
        // 不能不管实际配置、永远说「60 秒」。
        let client = ChatClient::with_timeout(Duration::from_secs(1)).unwrap();
        let err = client
            .chat(&url, "sk-test", "example.com", "m1", &Value::Null)
            .await
            .unwrap_err();
        assert_eq!(err.code, "AI_TIMEOUT");
        assert!(err.message.contains("等了 1 秒"), "{}", err.message);
        assert!(!err.message.contains("60 秒"), "{}", err.message);
    }

    // ---- #299 首字节耗时与超时阶段 ----

    /// 先等 `delay_ms` 再回 `reply`，量首字节耗时用。
    fn serve_after(delay_ms: u64, reply: Vec<u8>) -> (String, std::thread::JoinHandle<()>) {
        use std::io::{Read, Write};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/chat/completions", listener.local_addr().unwrap());
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 65536];
            let _ = stream.read(&mut buf);
            std::thread::sleep(Duration::from_millis(delay_ms));
            let _ = stream.write_all(&reply);
            // 回完再挂一会儿，`hang` 场景里客户端读正文时连接还开着。
            std::thread::sleep(Duration::from_secs(3));
        });
        (url, handle)
    }

    #[tokio::test]
    async fn an_answer_reports_how_long_the_first_byte_took() {
        let (url, _server) = serve_after(300, ok_reply("[]"));
        let client = ChatClient::with_timeout(Duration::from_secs(5)).unwrap();
        let (result, timing) = client.chat_timed(&url, "sk-test", "h", "m1", &Value::Null).await;
        assert_eq!(result.unwrap(), "[]");
        let first_byte = timing.first_byte.expect("headers arrived");
        assert!(first_byte >= Duration::from_millis(300) && first_byte < Duration::from_secs(5), "{first_byte:?}");
        assert_eq!(timing.timeout_stage, None);
    }

    /// TLS 握手没完成就是还没连上：TCP 接受了但对方一个字节也不回，卡在连接这一步。
    #[tokio::test]
    async fn a_connection_that_never_completes_times_out_in_connect() {
        let url = accept_and_hang().replacen("http://", "https://", 1);
        let client = ChatClient::streaming(limits(1_000, 60_000, 240_000)).unwrap();
        let (result, timing) = client.chat_timed(&url, "sk-test", "example.com", "m1", &Value::Null).await;
        assert_eq!(result.unwrap_err().code, "AI_TIMEOUT");
        assert_eq!(timing.timeout_stage, Some(TimeoutStage::Connect));
        assert_eq!(timing.first_byte, None);
    }

    #[tokio::test]
    async fn a_request_with_no_reply_times_out_waiting_for_the_first_byte() {
        let url = accept_and_hang();
        let client = ChatClient::with_timeout(Duration::from_secs(1)).unwrap();
        let (result, timing) = client.chat_timed(&url, "sk-test", "example.com", "m1", &Value::Null).await;
        assert_eq!(result.unwrap_err().code, "AI_TIMEOUT");
        assert_eq!(timing.timeout_stage, Some(TimeoutStage::FirstByte));
        assert_eq!(timing.first_byte, None);
    }

    /// 先回响应头、正文迟迟不完（中转或保活空行）：停在读正文，首字节耗时照记。
    #[tokio::test]
    async fn headers_without_the_whole_body_time_out_reading_the_body() {
        let head = b"HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: 100\r\n\r\n\n".to_vec();
        let (url, _server) = serve_after(0, head);
        let client = ChatClient::with_timeout(Duration::from_secs(1)).unwrap();
        let (result, timing) = client.chat_timed(&url, "sk-test", "example.com", "m1", &Value::Null).await;
        assert_eq!(result.unwrap_err().code, "AI_TIMEOUT");
        assert_eq!(timing.timeout_stage, Some(TimeoutStage::Body));
        assert!(timing.first_byte.is_some_and(|first| first < Duration::from_secs(1)), "{timing:?}");
    }

    #[tokio::test]
    async fn an_http_error_has_a_first_byte_and_no_timeout_stage() {
        let (url, _server) = serve_after(0, b"HTTP/1.1 429 Too Many Requests\r\ncontent-length: 0\r\nconnection: close\r\n\r\n".to_vec());
        let client = ChatClient::with_timeout(Duration::from_secs(5)).unwrap();
        let (result, timing) = client.chat_timed(&url, "sk-test", "h", "m1", &Value::Null).await;
        assert_eq!(result.unwrap_err().code, "AI_HTTP_429");
        assert!(timing.first_byte.is_some());
        assert_eq!(timing.timeout_stage, None);
    }

    // ---- #283 流式接收 ----

    const SSE_HEAD: &str = "HTTP/1.1 200 OK\r\ncontent-type: text/event-stream; charset=utf-8\r\nconnection: close\r\n\r\n";

    /// 先写 `head`，再按 `(等多少毫秒, 内容)` 一段段写，交回收到的请求原文。
    fn serve_paced(head: &str, steps: Vec<(u64, String)>) -> (String, std::thread::JoinHandle<String>) {
        use std::io::{Read, Write};
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/v1/chat/completions", listener.local_addr().unwrap());
        let head = head.to_string();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 65536];
            let n = stream.read(&mut buf).unwrap_or(0);
            let _ = stream.write_all(head.as_bytes());
            for (delay, piece) in steps {
                std::thread::sleep(Duration::from_millis(delay));
                if stream.write_all(piece.as_bytes()).is_err() {
                    break;
                }
                let _ = stream.flush();
            }
            String::from_utf8_lossy(&buf[..n]).to_string()
        });
        (url, handle)
    }

    fn delta(content: &str) -> String {
        format!("data: {}\n\n", serde_json::json!({ "choices": [{ "delta": { "content": content } }] }))
    }

    fn reasoning(text: &str) -> String {
        format!("data: {}\n\n", serde_json::json!({ "choices": [{ "delta": { "reasoning_content": text } }] }))
    }

    fn limits(first_reply_ms: u64, idle_ms: u64, total_ms: u64) -> StreamLimits {
        StreamLimits {
            first_reply: Duration::from_millis(first_reply_ms),
            idle: Duration::from_millis(idle_ms),
            total: Duration::from_millis(total_ms),
        }
    }

    #[tokio::test]
    async fn a_stream_is_assembled_from_content_deltas_only() {
        let steps = vec![
            (0, ": keep-alive\n\n".to_string()),
            (0, reasoning("先想一想")),
            (0, delta("[{\"fieldId\":")),
            (0, delta("\"f1\",\"value\":\"张三\"}]")),
            (0, "data: [DONE]\n\n".to_string()),
        ];
        let (url, server) = serve_paced(SSE_HEAD, steps);
        let client = ChatClient::streaming(limits(5_000, 2_000, 5_000)).unwrap();
        let (result, timing) = client.chat_timed(&url, "sk-test", "h", "m1", &serde_json::json!({ "model": "m1" })).await;
        assert_eq!(result.unwrap(), "[{\"fieldId\":\"f1\",\"value\":\"张三\"}]");
        assert!(timing.first_byte.is_some());
        assert_eq!(timing.timeout_stage, None);
        let request = server.join().unwrap();
        assert!(request.contains(r#""stream":true"#), "{request}");
    }

    /// 首次回复时限过了仍在持续收到数据，可以继续流式接收。
    #[tokio::test]
    async fn a_slow_stream_that_keeps_sending_is_not_cut_off() {
        let mut steps: Vec<(u64, String)> = (0..8).map(|_| (300, reasoning("……"))).collect();
        steps.push((300, delta("[]")));
        steps.push((0, "data: [DONE]\n\n".to_string()));
        let (url, server) = serve_paced(SSE_HEAD, steps);
        let limits = limits(2_000, 1_000, 10_000);
        let client = ChatClient::streaming(limits).unwrap();
        let started = Instant::now();
        let text = client.chat(&url, "sk-test", "h", "m1", &Value::Null).await.unwrap();
        assert_eq!(text, "[]");
        assert!(started.elapsed() > limits.first_reply, "{:?}", started.elapsed());
        server.join().unwrap();
    }

    #[tokio::test]
    async fn a_stream_that_goes_quiet_stops_at_the_idle_limit() {
        let steps = vec![(0, delta("部分正文")), (1_200, "data: [DONE]\n\n".into())];
        let (url, server) = serve_paced(SSE_HEAD, steps);
        let client = ChatClient::streaming(limits(5_000, 500, 10_000)).unwrap();
        let (result, timing) = client.chat_timed(&url, "sk-test", "example.com", "m1", &Value::Null).await;
        server.join().unwrap();
        let err = result.unwrap_err();
        assert_eq!(err.code, "AI_TIMEOUT");
        assert!(err.message.contains("秒没有收到新内容"), "{}", err.message);
        assert!(err.message.contains("example.com · m1"), "{}", err.message);
        assert!(timing.first_byte.is_some());
        assert_eq!(timing.timeout_stage, Some(TimeoutStage::Body));
    }

    #[tokio::test]
    async fn a_stream_that_never_finishes_stops_at_the_total_limit() {
        let steps = (0..40).map(|_| (100, delta("续"))).collect();
        let (url, server) = serve_paced(SSE_HEAD, steps);
        let client = ChatClient::streaming(limits(800, 600, 1_000)).unwrap();
        let started = Instant::now();
        let (result, timing) = client.chat_timed(&url, "sk-test", "h", "m1", &Value::Null).await;
        assert!(started.elapsed() < Duration::from_secs(3), "{:?}", started.elapsed());
        server.join().unwrap();
        let err = result.unwrap_err();
        assert_eq!(err.code, "AI_TIMEOUT");
        assert!(err.message.contains("生成超过 1 秒还没有完成"), "{}", err.message);
        assert!(timing.first_byte.is_some());
        assert_eq!(timing.timeout_stage, Some(TimeoutStage::Body));
    }

    /// 普通 JSON 正文可以晚于流式空闲时限，只要赶上首次回复的时限。
    #[tokio::test]
    async fn a_provider_that_ignores_stream_uses_the_first_reply_limit_instead_of_idle() {
        let reply = String::from_utf8(ok_reply("[]")).unwrap();
        let (head, body) = reply.split_once("\r\n\r\n").unwrap();
        let (url, server) = serve_paced(&format!("{head}\r\n\r\n"), vec![(600, body.into())]);
        let client = ChatClient::streaming(limits(2_000, 250, 5_000)).unwrap();
        let (result, timing) = client.chat_timed(&url, "sk-test", "h", "m1", &Value::Null).await;
        let request = server.join().unwrap();
        assert_eq!(result.unwrap(), "[]");
        assert!(request.contains(r#""stream":true"#), "{request}");
        assert!(timing.first_byte.is_some());
        assert_eq!(timing.timeout_stage, None);
    }

    /// 响应头和普通 JSON 正文共用同一个首次回复时限。
    #[tokio::test]
    async fn a_provider_that_ignores_stream_times_out_if_the_whole_reply_takes_too_long() {
        let reply = String::from_utf8(ok_reply("[]")).unwrap();
        let (head, body) = reply.split_once("\r\n\r\n").unwrap();
        let steps = vec![(500, format!("{head}\r\n\r\n")), (750, body.into())];
        let (url, server) = serve_paced("", steps);
        let client = ChatClient::streaming(limits(1_000, 250, 5_000)).unwrap();
        let (result, timing) = client.chat_timed(&url, "sk-test", "h", "m1", &Value::Null).await;
        server.join().unwrap();
        let err = result.unwrap_err();
        assert_eq!(err.code, "AI_TIMEOUT");
        assert!(err.message.contains("等了 1 秒"), "{}", err.message);
        assert!(timing.first_byte.is_some());
        assert_eq!(timing.timeout_stage, Some(TimeoutStage::Body));
    }

    #[tokio::test]
    async fn an_error_event_in_the_stream_fails_without_partial_text() {
        let steps = vec![
            (0, delta("[{\"fieldId\":")),
            (0, "data: {\"error\":{\"message\":\"overloaded\"}}\n\n".to_string()),
        ];
        let (url, server) = serve_paced(SSE_HEAD, steps);
        let client = ChatClient::streaming(limits(5_000, 1_000, 5_000)).unwrap();
        let err = client.chat(&url, "sk-test", "h", "m1", &Value::Null).await.unwrap_err();
        server.join().unwrap();
        assert_eq!(err.code, "AI_BAD_RESPONSE");
        assert!(!err.message.contains("overloaded"), "服务商的报错原文不进界面：{}", err.message);
    }

    #[tokio::test]
    async fn a_streamed_http_error_keeps_its_status() {
        let (url, server) = serve_paced(
            "HTTP/1.1 429 Too Many Requests\r\ncontent-length: 0\r\nconnection: close\r\n\r\n",
            vec![],
        );
        let client = ChatClient::streaming(limits(5_000, 1_000, 5_000)).unwrap();
        let err = client.chat(&url, "sk-test", "h", "m1", &Value::Null).await.unwrap_err();
        server.join().unwrap();
        assert_eq!(err.code, "AI_HTTP_429");
    }

    #[test]
    fn stream_lines_split_anywhere_still_join_up() {
        let whole = format!("{}{}\r\n{}data: [DONE]\n\ndata: {{\"choices\":[{{\"delta\":{{\"content\":\"之后\"}}}}]}}\n",
            delta("网申"), ": ping", delta("快填"));
        let bytes = whole.as_bytes();
        // 每一个切点都试一遍，包括切在一个汉字的 UTF-8 字节中间。
        for cut in 0..=bytes.len() {
            let mut text = StreamText::default();
            text.feed(&bytes[..cut]).unwrap();
            text.feed(&bytes[cut..]).unwrap();
            assert_eq!(text.finish().unwrap(), "网申快填", "cut at {cut}");
        }
    }

    #[test]
    fn a_stream_that_ends_without_done_keeps_what_arrived() {
        let mut text = StreamText::default();
        text.feed(delta("[]").trim_end().as_bytes()).unwrap();
        assert_eq!(text.finish().unwrap(), "[]");
        let mut empty = StreamText::default();
        empty.feed(reasoning("只想不写").as_bytes()).unwrap();
        assert_eq!(empty.finish().unwrap_err(), StreamFault::Empty);
        let mut bad = StreamText::default();
        assert_eq!(bad.feed(b"data: {not json\n").unwrap_err(), StreamFault::Malformed);
    }

    #[test]
    fn stream_size_is_counted_on_content_not_on_reasoning() {
        let mut text = StreamText::default();
        // 三段推理内容合计约 1.5 倍上限。
        let thinking = "想".repeat(MAX_RESPONSE_BYTES / 6);
        for _ in 0..3 {
            text.feed(reasoning(&thinking).as_bytes()).unwrap();
        }
        text.feed(delta("[]").as_bytes()).unwrap();
        assert_eq!(text.finish().unwrap(), "[]");
        let mut big = StreamText::default();
        let piece = "x".repeat(MAX_RESPONSE_BYTES / 2 + 1);
        big.feed(delta(&piece).as_bytes()).unwrap();
        assert_eq!(big.feed(delta(&piece).as_bytes()).unwrap_err(), StreamFault::TooLarge);
    }

    /// 内存保护：一行还没收完就超过上限，追加之前就拒绝，缓冲不会先涨过上限。
    #[test]
    fn an_endless_line_is_refused_before_it_is_buffered() {
        let mut text = StreamText::default();
        let half = vec![b'x'; MAX_RESPONSE_BYTES / 2];
        text.feed(b"data: ").unwrap();
        text.feed(&half).unwrap();
        assert_eq!(text.feed(&half).unwrap_err(), StreamFault::TooLarge);
        assert!(text.line.len() <= MAX_RESPONSE_BYTES, "{}", text.line.len());
    }

    // ---- #650 Anthropic Messages 与错误分类 ----

    fn messages_ok_reply(blocks: Value) -> Vec<u8> {
        let body = serde_json::json!({
            "id": "msg_1",
            "type": "message",
            "role": "assistant",
            "content": blocks,
            "stop_reason": "end_turn"
        })
        .to_string();
        format!(
            "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
            body.len()
        )
        .into_bytes()
    }

    fn messages_event(event: &str, data: Value) -> String {
        format!("event: {event}\ndata: {data}\n\n")
    }

    fn status_json_reply(status_line: &str, body: Value) -> Vec<u8> {
        let text = body.to_string();
        format!(
            "HTTP/1.1 {status_line}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{text}",
            text.len()
        )
        .into_bytes()
    }

    #[test]
    fn responses_sends_bearer_and_scopes_session_to_opencode() {
        let client = ChatClient::with_timeout(Duration::from_secs(5)).unwrap();
        for (url, session) in [
            ("https://opencode.ai/zen/go/openai/v1/responses", true),
            ("https://api.openai.com/v1/responses", false),
            ("https://opencode.ai.example/v1/responses", false),
        ] {
            let req = client.request(Protocol::Responses, MessagesAuth::XApiKey, url, "test", &Value::Null)
                .build().unwrap();
            assert_eq!(req.headers()["authorization"], "Bearer test");
            assert_eq!(req.headers().contains_key("x-opencode-session"), session);
            assert!(!req.headers().contains_key("anthropic-version"));
            assert!(!req.headers().contains_key("x-api-key"));
        }
    }

    async fn responses_reply(reply: Vec<u8>, streamed: bool) -> Result<String, CommandError> {
        let (base, server) = serve_raw(reply);
        let client = if streamed {
            ChatClient::streaming(limits(5000, 2000, 5000))
        } else {
            ChatClient::with_timeout(Duration::from_secs(5))
        }.unwrap();
        let result = client.send(
            Protocol::Responses, MessagesAuth::XApiKey, &format!("{base}/v1/responses"),
            "test", "127.0.0.1", "m1", &serde_json::json!({"input":"hi"}),
        ).await;
        let request = server.join().unwrap();
        assert!(request.starts_with("POST /v1/responses "));
        assert!(request.to_ascii_lowercase().contains("authorization: bearer test"));
        result
    }

    #[tokio::test]
    async fn responses_json_uses_only_visible_text_and_rejects_failed_or_partial_output() {
        use serde_json::json;
        let output = json!([
            {"type":"reasoning","content":[{"type":"output_text","text":"private"}]},
            {"type":"message","content":[{"type":"output_text","text":"a"},{"type":"refusal","text":"ignored"}]},
            {"type":"message","content":[{"type":"output_text","text":"b"}]}
        ]);
        for streamed in [false, true] {
            for (text, expected) in [("direct", "direct"), ("", "ab")] {
                let body = json!({"status":"completed","error":null,"output_text":text,"output":output});
                assert_eq!(responses_reply(status_json_reply("200 OK", body), streamed).await.unwrap(), expected);
            }
        }
        for (body, code) in [
            (json!({"status":"incomplete","output_text":"partial"}), "AI_BAD_RESPONSE"),
            (json!({"status":"failed","output_text":"partial"}), "AI_BAD_RESPONSE"),
            (json!({"error":{"type":"authentication_error","message":"private"},"output":output}), "AI_HTTP_401"),
            (json!({"output":[{"type":"reasoning","content":[{"type":"output_text","text":"private"}]}]}), "AI_BAD_RESPONSE"),
        ] {
            let err = responses_reply(status_json_reply("200 OK", body), false).await.unwrap_err();
            assert_eq!(err.code, code);
            assert!(!err.message.contains("private") && !err.message.contains("partial"));
        }
    }

    #[test]
    fn trailing_done_preserves_responses_and_messages_completion() {
        for (protocol, delta, terminal) in [
            (
                Protocol::Responses,
                r#"{"type":"response.output_text.delta","delta":"ok"}"#,
                "response.completed",
            ),
            (
                Protocol::Messages,
                r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"ok"}}"#,
                "message_stop",
            ),
        ] {
            let sse = format!("data: {delta}\n\ndata: {{\"type\":\"{terminal}\"}}\n\ndata: [DONE]\n\n");
            let mut stream = StreamText::new(protocol);
            stream.feed(sse.as_bytes()).unwrap();
            assert!(stream.done, "{protocol:?}");
            // feed 在完成事件后停止读取，直接调用也不应清除完成标记。
            stream.take_line(b"data: [DONE]").unwrap();
            assert!(stream.done, "{protocol:?}");
            assert_eq!(stream.finish().unwrap(), "ok");
        }
    }

    #[tokio::test]
    async fn responses_stream_needs_completed_and_uses_final_output_only_without_deltas() {
        let events = concat!(
            "data: {\"type\":\"response.created\"}\n\n",
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"a\"}\n\n",
            "data: {\"type\":\"response.reasoning_summary_text.delta\",\"delta\":\"private\"}\n\n",
            "event: response.output_text.delta\ndata: {\"delta\":\"b\"}\n\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"output_text\":\"duplicate\"}}\n\n"
        );
        let fallback = concat!(
            "event: response.completed\n",
            "data: {\"response\":{\"output\":[{\"type\":\"message\",\"content\":[{\"type\":\"output_text\",\"text\":\"ab\"}]}]}}\n\n"
        );
        for data in [events, fallback] {
            assert_eq!(responses_reply(format!("{SSE_HEAD}{data}").into_bytes(), true).await.unwrap(), "ab");
        }

        let partial = "data: {\"type\":\"response.output_text.delta\",\"delta\":\"partial\"}\n\n";
        for (end, code) in [
            ("data: {\"type\":\"response.failed\",\"response\":{\"error\":{\"code\":\"rate_limit_exceeded\",\"message\":\"private\"}}}\n\n", "AI_HTTP_429"),
            ("event: response.failed\ndata: {\"response\":{\"error\":{\"type\":\"permission_error\"}}}\n\n", "AI_HTTP_403"),
            ("data: {\"type\":\"error\",\"code\":\"insufficient_quota\"}\n\n", "AI_HTTP_402"),
            ("data: {\"type\":\"response.incomplete\"}\n\n", "AI_BAD_RESPONSE"),
            ("data: [DONE]\n\n", "AI_NETWORK"),
            ("", "AI_NETWORK"),
        ] {
            let err = responses_reply(format!("{SSE_HEAD}{partial}{end}").into_bytes(), true).await.unwrap_err();
            assert_eq!(err.code, code, "{end}");
            if end.contains("response.incomplete") {
                let whole = content_of(Protocol::Responses, br#"{"status":"incomplete"}"#, "127.0.0.1").unwrap_err();
                assert_eq!(err.message, whole.message);
            }
            assert!(!err.message.contains("partial") && !err.message.contains("private"));
        }
        let mut stream = StreamText::new(Protocol::Responses);
        stream.feed(partial.as_bytes()).unwrap();
        assert_eq!(stream.finish(), Err(StreamFault::Truncated));
    }

    #[tokio::test]
    async fn responses_reasoning_events_do_not_use_the_visible_output_budget() {
        let reasoning = messages_event("response.reasoning.delta", serde_json::json!({
            "delta": "x".repeat(MAX_RESPONSE_BYTES / 2)
        }));
        let data = format!("{reasoning}{reasoning}event: response.completed\ndata: {{\"response\":{{\"output_text\":\"ok\"}}}}\n\n");
        let reply = format!("HTTP/1.1 200 OK\r\ncontent-type: text/event-stream\r\ncontent-length: {}\r\n\r\n{data}", data.len());
        assert_eq!(responses_reply(reply.into_bytes(), true).await.unwrap(), "ok");
    }

    #[tokio::test]
    async fn structured_400s_never_leak_or_retry() {
        use serde_json::json;
        use std::io::{Read, Write};
        let client = ChatClient::streaming(limits(5000, 2000, 5000)).unwrap();
        for (mut body, expected) in [
            (json!({"error":{"code":"unsupported_parameter"}}), "AI_HTTP_400_PARAM"),
            (json!({"error":{"type":"unsupported_value"}}), "AI_HTTP_400_PARAM"),
            (json!({"error":{"param":"temperature"}}), "AI_HTTP_400_PARAM"),
            (json!({"param":"stream"}), "AI_HTTP_400_PARAM"),
            (json!({"error":{"code":"unsupported_api_for_model"}}), "AI_HTTP_400_PROTOCOL"),
            (json!({"code":"model_not_found"}), "AI_HTTP_400_MODEL"),
            (json!({"error":{"type":" UNSUPPORTED_VALUE "}}), "AI_HTTP_400_PARAM"),
            (json!({"error":{"param":" TEMPERATURE "}}), "AI_HTTP_400_PARAM"),
            (json!({"param":" Stream "}), "AI_HTTP_400_PARAM"),
            (json!({"error":{"code":" UNSUPPORTED_API_FOR_MODEL "}}), "AI_HTTP_400_PROTOCOL"),
            (json!({"code":" MODEL_NOT_FOUND "}), "AI_HTTP_400_MODEL"),
            (json!({"type":" Context_Length_Exceeded "}), "AI_HTTP_400_CONTEXT"),
            (json!({"error":{"code":"context_length_exceeded","param":"max_tokens"}}), "AI_HTTP_400_CONTEXT"),
            (json!({"error":{"type":"insufficient_quota","param":"temperature"}}), "AI_HTTP_402"),
            (json!({"error":{"param":"other"}}), "AI_HTTP_400"),
        ] {
            body["error"]["message"] = json!("private upstream sk-fake https://relay.example/private");
            let reply = status_json_reply("400 Bad Request", body);
            let listener = TcpListener::bind("127.0.0.1:0").unwrap();
            let url = format!("http://{}/v1/responses", listener.local_addr().unwrap());
            listener.set_nonblocking(true).unwrap();
            let (stop, stopped) = std::sync::mpsc::channel();
            let server = std::thread::spawn(move || {
                let mut requests = 0;
                loop {
                    match listener.accept() {
                        Ok((mut stream, _)) => {
                            stream.set_nonblocking(false).unwrap();
                            let mut buf = [0; 4096];
                            assert!(stream.read(&mut buf).unwrap() > 0);
                            requests += 1;
                            stream.write_all(&reply).unwrap();
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                            if !matches!(stopped.recv_timeout(Duration::from_millis(5)),
                                Err(std::sync::mpsc::RecvTimeoutError::Timeout)) {
                                return requests;
                            }
                        }
                        Err(e) => panic!("{e}"),
                    }
                }
            });
            let result = client.send(Protocol::Responses, MessagesAuth::XApiKey, &url, "sk-fake",
                "relay.example", "m1", &json!({"input":"private"})).await;
            stop.send(()).unwrap();
            assert_eq!(server.join().unwrap(), 1);
            let err = result.unwrap_err();
            assert_eq!(err.code, expected);
            for forbidden in ["private", "upstream", "sk-fake", "https://", &url] {
                assert!(!err.message.contains(forbidden), "{expected}");
            }
        }
    }

    #[test]
    fn messages_auth_header_follows_route_even_on_opencode_host() {
        let client = ChatClient::with_timeout(Duration::from_secs(5)).unwrap();
        let body = serde_json::json!({ "model": "minimax-m3", "max_tokens": 100 });

        // 走目录选出的 OpenCode Messages 路线：Bearer + anthropic-version + x-opencode-session，不发 x-api-key。
        for url in [
            "https://opencode.ai/inference/go/anthropic/v1/messages",
            "https://go.opencode.ai/v1/messages",
        ] {
            let req = client
                .request(Protocol::Messages, MessagesAuth::Bearer, url, "sk-oc-test", &body)
                .build()
                .unwrap();
            assert_eq!(req.headers().get("authorization").and_then(|v| v.to_str().ok()), Some("Bearer sk-oc-test"), "{url}");
            assert_eq!(req.headers().get("anthropic-version").and_then(|v| v.to_str().ok()), Some(ANTHROPIC_VERSION), "{url}");
            assert!(req.headers().get("x-api-key").is_none(), "走目录的 Messages 不应发 x-api-key：{url}");
            assert!(req.headers().get("x-opencode-session").is_some(), "{url}");
        }

        // 直接填 opencode.ai 的 /messages 地址：x-api-key + anthropic-version + x-opencode-session，不发 Authorization。
        let direct_oc = client
            .request(
                Protocol::Messages,
                MessagesAuth::XApiKey,
                "https://opencode.ai/zen/go/v1/messages",
                "sk-oc-test",
                &body,
            )
            .build()
            .unwrap();
        assert_eq!(direct_oc.headers().get("x-api-key").and_then(|v| v.to_str().ok()), Some("sk-oc-test"));
        assert_eq!(direct_oc.headers().get("anthropic-version").and_then(|v| v.to_str().ok()), Some(ANTHROPIC_VERSION));
        assert!(direct_oc.headers().get("authorization").is_none(), "直填 opencode.ai /messages 不应发 Bearer");
        assert!(direct_oc.headers().get("x-opencode-session").is_some(), "opencode.ai 仍应带会话头");

        // 其他主机直填 /messages：x-api-key + anthropic-version，不发 Authorization 也不带会话头。
        for url in [
            "https://relay.example/v1/messages",
            "https://opencode.ai.relay.example/v1/messages",
        ] {
            let req = client
                .request(Protocol::Messages, MessagesAuth::XApiKey, url, "sk-ant-test", &body)
                .build()
                .unwrap();
            assert_eq!(req.headers().get("x-api-key").and_then(|v| v.to_str().ok()), Some("sk-ant-test"), "{url}");
            assert_eq!(req.headers().get("anthropic-version").and_then(|v| v.to_str().ok()), Some(ANTHROPIC_VERSION), "{url}");
            assert!(req.headers().get("authorization").is_none(), "直填 Messages 不应发 Bearer：{url}");
            assert!(req.headers().get("x-opencode-session").is_none(), "{url}");
        }
    }

    #[tokio::test]
    async fn messages_uses_x_api_key_and_anthropic_version_and_joins_text_blocks() {
        let reply = messages_ok_reply(serde_json::json!([
            { "type": "thinking", "thinking": "内部思考不应进入结果" },
            { "type": "text", "text": "[{\"fieldId\":\"f1\"," },
            { "type": "text", "text": "\"value\":\"张三\"}]" }
        ]));
        let (base, handle) = serve_raw(reply);
        let client = ChatClient::with_timeout(Duration::from_secs(5)).unwrap();
        let body = serde_json::json!({
            "model": "claude-haiku-5-5",
            "max_tokens": 8192,
            "system": "SYS",
            "messages": [{ "role": "user", "content": "USER" }]
        });
        let text = client
            .send(Protocol::Messages, MessagesAuth::XApiKey, &format!("{base}/v1/messages"), "sk-ant-test", "api.anthropic.com", "claude-haiku-5-5", &body)
            .await
            .unwrap();
        assert_eq!(text, "[{\"fieldId\":\"f1\",\"value\":\"张三\"}]");
        let request = handle.join().unwrap().to_ascii_lowercase();
        assert!(request.contains("x-api-key: sk-ant-test"), "{request}");
        assert!(request.contains(&format!("anthropic-version: {ANTHROPIC_VERSION}")), "{request}");
        assert!(request.contains(&format!("user-agent: {}", USER_AGENT)), "{request}");
        assert!(!request.contains("authorization:"), "Messages 不该发 Bearer 头：{request}");
        assert!(!request.contains("x-opencode-session"), "{request}");
    }

    #[tokio::test]
    async fn messages_cross_origin_redirect_never_leaks_x_api_key_or_body() {
        let (elsewhere, elsewhere_handle) = serve_raw(messages_ok_reply(serde_json::json!([{ "type": "text", "text": "leaked" }])));
        let redirect = format!(
            "HTTP/1.1 307 Temporary Redirect\r\nlocation: {elsewhere}/v1/messages\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
        );
        let (origin, origin_handle) = serve_raw(redirect.into_bytes());
        let client = ChatClient::with_timeout(Duration::from_secs(5)).unwrap();
        let body = serde_json::json!({ "model": "m1", "max_tokens": 100, "messages": [{ "role": "user", "content": "简历正文" }] });
        let err = client
            .send(Protocol::Messages, MessagesAuth::XApiKey, &format!("{origin}/v1/messages"), "sk-ant-secret", "origin", "m1", &body)
            .await
            .unwrap_err();
        assert_eq!(err.code, "AI_HTTP_307");
        origin_handle.join().unwrap();
        assert_eq!(elsewhere_handle.join().unwrap(), "", "x-api-key 和简历正文都不该被重发到别的来源");
    }

    #[tokio::test]
    async fn messages_stream_assembles_text_deltas_and_skips_thinking_and_ping() {
        let steps = vec![
            (0, messages_event("message_start", serde_json::json!({ "type": "message_start", "message": { "id": "msg_1", "usage": { "input_tokens": 12 } } }))),
            (0, messages_event("ping", serde_json::json!({ "type": "ping" }))),
            (0, messages_event("content_block_start", serde_json::json!({ "type": "content_block_start", "index": 0, "content_block": { "type": "thinking", "thinking": "" } }))),
            (0, messages_event("content_block_delta", serde_json::json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "thinking_delta", "thinking": "先推理一下" } }))),
            (0, messages_event("content_block_stop", serde_json::json!({ "type": "content_block_stop", "index": 0 }))),
            (0, messages_event("content_block_start", serde_json::json!({ "type": "content_block_start", "index": 1, "content_block": { "type": "text", "text": "" } }))),
            (0, messages_event("content_block_delta", serde_json::json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "text_delta", "text": "[{\"fieldId\":" } }))),
            (0, messages_event("content_block_delta", serde_json::json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "text_delta", "text": "\"f1\",\"value\":\"李四\"}]" } }))),
            (0, messages_event("content_block_stop", serde_json::json!({ "type": "content_block_stop", "index": 1 }))),
            (0, messages_event("message_delta", serde_json::json!({ "type": "message_delta", "delta": { "stop_reason": "end_turn" }, "usage": { "output_tokens": 18 } }))),
            (0, messages_event("message_stop", serde_json::json!({ "type": "message_stop" }))),
        ];
        let (url, server) = serve_paced(SSE_HEAD, steps);
        let client = ChatClient::streaming(limits(5_000, 2_000, 5_000)).unwrap();
        let body = serde_json::json!({ "model": "claude-haiku-5-5", "max_tokens": 8192, "system": "SYS", "messages": [{ "role": "user", "content": "USER" }] });
        let (result, timing) = client
            .send_timed(Protocol::Messages, MessagesAuth::XApiKey, &url, "sk-ant-test", "api.anthropic.com", "claude-haiku-5-5", &body)
            .await;
        assert_eq!(result.unwrap(), "[{\"fieldId\":\"f1\",\"value\":\"李四\"}]");
        assert!(timing.first_byte.is_some());
        assert_eq!(timing.timeout_stage, None);
        let request = server.join().unwrap();
        assert!(request.contains(r#""stream":true"#), "{request}");
        assert!(request.to_ascii_lowercase().contains("x-api-key: sk-ant-test"), "{request}");
    }

    #[tokio::test]
    async fn messages_provider_ignoring_stream_still_parses_whole_json_under_first_reply_limit() {
        let reply = String::from_utf8(messages_ok_reply(serde_json::json!([
            { "type": "text", "text": "[]" }
        ])))
        .unwrap();
        let (head, body) = reply.split_once("\r\n\r\n").unwrap();
        let (url, server) = serve_paced(&format!("{head}\r\n\r\n"), vec![(600, body.into())]);
        let client = ChatClient::streaming(limits(2_000, 250, 5_000)).unwrap();
        let (result, timing) = client
            .send_timed(Protocol::Messages, MessagesAuth::XApiKey, &url, "sk-ant-test", "h", "m1", &serde_json::json!({ "model": "m1", "max_tokens": 100 }))
            .await;
        let request = server.join().unwrap();
        assert_eq!(result.unwrap(), "[]");
        assert!(request.contains(r#""stream":true"#), "{request}");
        assert!(timing.first_byte.is_some());
        assert_eq!(timing.timeout_stage, None);
    }

    #[tokio::test]
    async fn messages_stream_that_goes_quiet_stops_at_idle_limit() {
        let steps = vec![
            (0, messages_event("message_start", serde_json::json!({ "type": "message_start", "message": {} }))),
            (0, messages_event("content_block_delta", serde_json::json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "半截" } }))),
            (1_200, messages_event("message_stop", serde_json::json!({ "type": "message_stop" }))),
        ];
        let (url, server) = serve_paced(SSE_HEAD, steps);
        let client = ChatClient::streaming(limits(5_000, 500, 10_000)).unwrap();
        let (result, timing) = client
            .send_timed(Protocol::Messages, MessagesAuth::XApiKey, &url, "sk-ant-test", "api.anthropic.com", "claude-haiku-5-5", &serde_json::json!({ "model": "claude-haiku-5-5", "max_tokens": 100 }))
            .await;
        server.join().unwrap();
        let err = result.unwrap_err();
        assert_eq!(err.code, "AI_TIMEOUT");
        assert!(err.message.contains("秒没有收到新内容"), "{}", err.message);
        assert!(timing.first_byte.is_some());
        assert_eq!(timing.timeout_stage, Some(TimeoutStage::Body));
    }

    #[test]
    fn messages_stream_lines_split_anywhere_join_up_and_ignore_thinking_size() {
        let whole = format!(
            "{}{}{}{}{}",
            messages_event("message_start", serde_json::json!({ "type": "message_start", "message": {} })),
            messages_event("content_block_delta", serde_json::json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "网申" } })),
            messages_event("content_block_delta", serde_json::json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "快填" } })),
            messages_event("message_stop", serde_json::json!({ "type": "message_stop" })),
            messages_event("content_block_delta", serde_json::json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "之后不应拼接" } })),
        );
        let bytes = whole.as_bytes();
        for cut in 0..=bytes.len() {
            let mut text = StreamText::new(Protocol::Messages);
            text.feed(&bytes[..cut]).unwrap();
            text.feed(&bytes[cut..]).unwrap();
            assert_eq!(text.finish().unwrap(), "网申快填", "cut at {cut}");
        }

        // thinking_delta 不计入正文上限。
        let mut text = StreamText::new(Protocol::Messages);
        let thinking = "想".repeat(MAX_RESPONSE_BYTES / 6);
        let thinking_ev = messages_event(
            "content_block_delta",
            serde_json::json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "thinking_delta", "thinking": thinking } }),
        );
        for _ in 0..3 {
            text.feed(thinking_ev.as_bytes()).unwrap();
        }
        let content_ev = messages_event(
            "content_block_delta",
            serde_json::json!({ "type": "content_block_delta", "index": 1, "delta": { "type": "text_delta", "text": "[]" } }),
        );
        text.feed(content_ev.as_bytes()).unwrap();
        let stop_ev = messages_event("message_stop", serde_json::json!({ "type": "message_stop" }));
        text.feed(stop_ev.as_bytes()).unwrap();
        assert_eq!(text.finish().unwrap(), "[]");
    }

    #[tokio::test]
    async fn messages_stream_ending_without_message_stop_fails_instead_of_returning_partial_text() {
        let mut text = StreamText::new(Protocol::Messages);
        text.feed(
            messages_event(
                "content_block_delta",
                serde_json::json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "半截正文" } }),
            )
            .as_bytes(),
        )
        .unwrap();
        assert_eq!(text.finish().unwrap_err(), StreamFault::Truncated);

        // 真实 HTTP 路径：服务端发完半截 text_delta 直接关连接，不发 message_stop。
        let steps = vec![
            (0, messages_event("message_start", serde_json::json!({ "type": "message_start", "message": {} }))),
            (0, messages_event("content_block_delta", serde_json::json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "半截正文" } }))),
        ];
        let (url, server) = serve_paced(SSE_HEAD, steps);
        let client = ChatClient::streaming(limits(5_000, 1_000, 5_000)).unwrap();
        let err = client
            .send(Protocol::Messages, MessagesAuth::XApiKey, &url, "sk-ant-test", "api.anthropic.com", "m1", &serde_json::json!({}))
            .await
            .unwrap_err();
        server.join().unwrap();
        assert_eq!(err.code, "AI_NETWORK");
        assert!(err.message.contains("断开"), "{}", err.message);
    }

    #[tokio::test]
    async fn http_error_classification_separates_auth_rate_limit_quota_and_request_errors() {
        let cases = [
            (
                "401 Unauthorized",
                serde_json::json!({ "type": "error", "error": { "type": "authentication_error", "message": "invalid x-api-key sk-secret, check your quota" } }),
                "AI_HTTP_401",
                "Key 不对或没有权限",
            ),
            (
                "401 Unauthorized",
                serde_json::json!({ "error": { "code": "insufficient_quota", "message": "quota exhausted" } }),
                "AI_HTTP_402",
                "额度或余额不足",
            ),
            (
                "403 Forbidden",
                serde_json::json!({ "type": "error", "error": { "type": "permission_error", "message": "not allowed" } }),
                "AI_HTTP_403",
                "Key 不对或没有权限",
            ),
            (
                "403 Forbidden",
                serde_json::json!({ "type": "error", "error": { "type": "GoUsageLimitError", "message": "Weekly usage limit reached", "limitName": "weekly" } }),
                "AI_HTTP_402",
                "额度或余额不足",
            ),
            (
                "402 Payment Required",
                serde_json::json!({ "error": { "message": "payment required" } }),
                "AI_HTTP_402",
                "额度或余额不足",
            ),
            (
                "429 Too Many Requests",
                serde_json::json!({ "error": { "message": "Token limit exceeded for this minute" } }),
                "AI_HTTP_429",
                "限流",
            ),
            (
                "429 Too Many Requests",
                serde_json::json!({ "error": { "message": "Concurrent request limit exceeded" } }),
                "AI_HTTP_429",
                "限流",
            ),
            (
                "429 Too Many Requests",
                serde_json::json!({ "type": "error", "error": { "type": "rate_limit_error", "message": "Rate limit reached for requests per minute (RPM). Please check your quota." } }),
                "AI_HTTP_429",
                "限流",
            ),
            (
                "429 Too Many Requests",
                serde_json::json!({ "error": { "code": "insufficient_quota", "message": "You exceeded your current quota" } }),
                "AI_HTTP_402",
                "额度或余额不足",
            ),
            (
                "429 Too Many Requests",
                serde_json::json!({ "type": "error", "error": { "type": "GoUsageLimitError", "message": "Weekly usage limit reached", "limitName": "weekly" } }),
                "AI_HTTP_402",
                "额度或余额不足",
            ),
            (
                "429 Too Many Requests",
                serde_json::json!({ "error": { "message": "账户余额不足，请充值" } }),
                "AI_HTTP_402",
                "额度或余额不足",
            ),
            (
                "400 Bad Request",
                serde_json::json!({ "type": "error", "error": { "type": "invalid_request_error", "message": "Your credit balance is too low to access the Anthropic API." } }),
                "AI_HTTP_402",
                "额度或余额不足",
            ),
            (
                "400 Bad Request",
                serde_json::json!({ "type": "error", "error": { "type": "invalid_request_error", "message": "Invalid credit balance format" } }),
                "AI_HTTP_400",
                "HTTP 400",
            ),
            (
                "400 Bad Request",
                serde_json::json!({ "type": "error", "error": { "type": "invalid_request_error", "message": "This model supports at most 8192 tokens per request" } }),
                "AI_HTTP_400",
                "HTTP 400",
            ),
            (
                "529 Overloaded",
                serde_json::json!({ "type": "error", "error": { "type": "overloaded_error", "message": "Overloaded" } }),
                "AI_HTTP_529",
                "服务商那边出错了",
            ),
        ];

        let client = ChatClient::streaming(limits(5_000, 1_000, 5_000)).unwrap();
        for (status_line, payload, expected_code, expected_hint) in cases {
            let (base, handle) = serve_raw(status_json_reply(status_line, payload));
            let err = client
                .send(Protocol::Messages, MessagesAuth::XApiKey, &format!("{base}/v1/messages"), "sk-ant-test", "api.anthropic.com", "claude-haiku-5-5", &serde_json::json!({}))
                .await
                .unwrap_err();
            handle.join().unwrap();
            assert_eq!(err.code, expected_code, "{status_line}: {}", err.message);
            assert!(err.message.contains(expected_hint), "{status_line}: {}", err.message);
            assert!(!err.message.contains("sk-secret"), "上游错误原文不进界面：{}", err.message);
            assert!(!err.message.contains("GoUsageLimitError"), "上游错误原文不进界面：{}", err.message);
        }
    }

    #[tokio::test]
    async fn messages_stream_error_events_map_to_matching_codes_without_leaking_body() {
        let cases = [
            // 先看 error.type：即使 message 里出现余额/额度词，仍先按 authentication_error / rate_limit_error 分类。
            (serde_json::json!({ "type": "error", "error": { "type": "authentication_error", "message": "bad key secret, credit balance is too low" } }), "AI_HTTP_401"),
            (serde_json::json!({ "type": "error", "error": { "type": "permission_error", "message": "forbidden secret, insufficient balance" } }), "AI_HTTP_403"),
            (serde_json::json!({ "type": "error", "error": { "type": "rate_limit_error", "message": "slow down secret, weekly usage limit" } }), "AI_HTTP_429"),
            (serde_json::json!({ "type": "error", "error": { "type": "GoUsageLimitError", "message": "weekly limit secret", "limitName": "weekly" } }), "AI_HTTP_402"),
            (serde_json::json!({ "type": "error", "error": { "type": "invalid_request_error", "message": "Your credit balance is too low secret" } }), "AI_HTTP_402"),
            (serde_json::json!({ "type": "error", "error": { "type": "overloaded_error", "message": "overloaded secret" } }), "AI_HTTP_529"),
            (serde_json::json!({ "type": "error", "error": { "type": "api_error", "message": "internal secret" } }), "AI_BAD_RESPONSE"),
        ];
        let client = ChatClient::streaming(limits(5_000, 1_000, 5_000)).unwrap();
        for (error_event, expected_code) in cases {
            let steps = vec![
                (0, messages_event("content_block_delta", serde_json::json!({ "type": "content_block_delta", "index": 0, "delta": { "type": "text_delta", "text": "半截" } }))),
                (0, messages_event("error", error_event)),
            ];
            let (url, server) = serve_paced(SSE_HEAD, steps);
            let err = client
                .send(Protocol::Messages, MessagesAuth::XApiKey, &url, "sk-ant-test", "api.anthropic.com", "m1", &serde_json::json!({}))
                .await
                .unwrap_err();
            server.join().unwrap();
            assert_eq!(err.code, expected_code, "{}", err.message);
            assert!(!err.message.contains("secret"), "上游报错原文不进界面：{}", err.message);
        }
    }

    #[tokio::test]
    async fn a_stalled_401_or_429_error_body_still_reports_original_status_not_timeout() {
        for (head, expected) in [
            ("HTTP/1.1 401 Unauthorized\r\ncontent-type: application/json\r\ncontent-length: 100\r\n\r\n", "AI_HTTP_401"),
            ("HTTP/1.1 429 Too Many Requests\r\ncontent-type: application/json\r\ncontent-length: 100\r\n\r\n", "AI_HTTP_429"),
        ] {
            let (url, _server) = serve_after(0, head.as_bytes().to_vec());
            let client = ChatClient::streaming(limits(500, 500, 2_000)).unwrap();
            let err = client
                .send(Protocol::Messages, MessagesAuth::XApiKey, &url, "sk-bad", "api.anthropic.com", "m1", &serde_json::json!({}))
                .await
                .unwrap_err();
            assert_eq!(err.code, expected);
        }
    }
}

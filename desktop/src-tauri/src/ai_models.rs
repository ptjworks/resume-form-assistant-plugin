//! 模型列表拉取与模型目录路由：往所填接口地址对应的 `/models` 发一次只带 Key 的 GET。
//!
//! 规则（沿用 0.4.0 插件 `ai-models.js` 的口径，#650 起同时支持 Anthropic `/messages`）：
//! - 已经指向 `/chat/completions`、`/messages` 或 `/responses` 的地址，把后缀换成 `/models`；
//! - 看着像 base（空路径、`/v1` 这类版本段、`/openai`）的，补上 `/models`；
//! - 别的路径原样不动，也推断不出模型列表地址——直接手填模型名，不瞎猜。
//! - `/messages` 端点用 `x-api-key` + `anthropic-version`，其余用 `Authorization: Bearer`。
//! - 只显示看着像对话模型且协议受支持的，别的（embedding、语音、画图）藏起来计数。
//! - OpenCode Go 预设发请求前按 `/models` 目录里每个模型的 `api` / `recommended_api` 选协议并做同源校验。
//!
//! 日志和报错里只出现主机名，不出现 Key 和完整地址（data-privacy §9）。

use std::collections::{BTreeMap, HashMap};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use regex::Regex;
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::ai_capabilities;
use crate::ai_client::{read_bounded_bytes, BoundedReadError};
use crate::ai_settings::{self, MessagesAuth, Protocol};
use crate::commands::CommandError;

/// 插件那边也是 15 秒：`/models` 只是读配置，不值得等一分钟。
pub const MODELS_TIMEOUT_SECONDS: u64 = 15;
/// 运行时查模型目录的超时上限（5 秒），并计入调用方总时限内（#650）。
pub const CATALOG_LOOKUP_TIMEOUT: Duration = Duration::from_secs(5);

/// 正常模型列表才几 KB：超过这个数的一律当指错了地址，不读进内存。
const MAX_MODELS_BODY_BYTES: u64 = 1024 * 1024;
/// 同源跳转最多跟几次，防止来回跳（跨源跳转一律停下，避免 `x-api-key` 或 `Bearer` 泄漏）。
const MAX_REDIRECTS: usize = 5;
/// 进程内模型目录缓存有效期：避免每次补填/分段解析都重复拉 `/models`。
const CATALOG_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
/// 目录拉取失败时的负缓存时长（60 秒），避免短时间内每次请求都白等一次超时。
const CATALOG_FAILURE_TTL: Duration = Duration::from_secs(60);
/// 查不到某个模型时，至少隔这么久才重拉一次目录。
const CATALOG_MISS_REFRESH_AFTER: Duration = Duration::from_secs(60);
const MAX_CACHED_CATALOGS: usize = 16;

pub struct ResolvedEndpoints {
    // 保存时补全地址另有一套老的 `normalize_api_url`（含无 scheme 的脏输入），
    // 这里只给 `/models` 用，chat_url 留给单测钉住和插件一致的口径。
    #[allow(dead_code)]
    pub chat_url: String,
    pub models_url: Option<String>,
    pub protocol: Protocol,
}

/// 地址能不能用来拉模型列表。`None` 表示连解析都过不了。
pub fn resolve_endpoints(input: &str) -> Option<ResolvedEndpoints> {
    let text = input.trim();
    let url = url::Url::parse(text).ok()?;
    if url.scheme() != "http" && url.scheme() != "https" {
        return None;
    }
    let path = url.path().trim_end_matches('/').to_string();
    let path_lower = path.to_ascii_lowercase();

    for (suffix, protocol) in [
        ("/chat/completions", Protocol::ChatCompletions),
        ("/messages", Protocol::Messages),
        ("/responses", Protocol::Responses),
    ] {
        if path_lower.ends_with(suffix) {
            let base = &path[..path.len() - suffix.len()];
            return Some(ResolvedEndpoints {
                chat_url: text.to_string(),
                models_url: Some(with_path(&url, &format!("{base}/models"))),
                protocol,
            });
        }
    }

    if path.is_empty() || is_base_path(&path) {
        let base = if path.is_empty() { "/v1".to_string() } else { path };
        return Some(ResolvedEndpoints {
            chat_url: with_path(&url, &format!("{base}/chat/completions")),
            models_url: Some(with_path(&url, &format!("{base}/models"))),
            protocol: Protocol::ChatCompletions,
        });
    }

    Some(ResolvedEndpoints {
        chat_url: text.to_string(),
        models_url: None,
        protocol: Protocol::ChatCompletions,
    })
}

/// 和 `withPath` 一个意思：只换路径，查询串留着（有些中转要 `?api-version=`），
/// fragment 不要（它本来也不该进请求）。
fn with_path(url: &url::Url, pathname: &str) -> String {
    let mut next = url.clone();
    next.set_fragment(None);
    // 地址里的 userinfo 本来就该在命令层被 `checked_url` 拦下；
    // 这里再清一次，拼出来的请求地址不可能夹带凭据，将来复用也不怕。
    let _ = next.set_username("");
    let _ = next.set_password(None);
    next.set_path(pathname);
    next.to_string()
}

/// 最后一个分段是版本段（`/v1`、`/api/v3`、`/v1beta`）或 `openai` 时，
/// 这个路径自己不可能是 chat 端点，只能是 base。口径和插件的 `isBasePath` 一致：
/// `/^v\d+[a-z0-9]*$/iu`（大小写不敏感，`V2` 也算，见单测）。
fn is_base_path(path: &str) -> bool {
    let last = path.rsplit('/').next().unwrap_or("");
    last.eq_ignore_ascii_case("openai") || crate::ai_settings::is_version_segment(last)
}

/// `/models` 返回的形状：裸数组，或包在 `data` 里。条目是字符串或带 `id` 的对象。
/// 去重并排序；形状不对返回 `None`。空列表是合法的（`Some(vec![])`）。
pub fn parse_model_list(body: &Value) -> Option<Vec<String>> {
    let entries = if let Some(items) = body.as_array() {
        items
    } else if let Some(items) = body.get("data").and_then(Value::as_array) {
        items
    } else {
        return None;
    };
    let mut ids: Vec<String> = entries
        .iter()
        .map(|entry| {
            if let Some(name) = entry.as_str() {
                name.trim().to_string()
            } else if let Some(id) = entry.get("id").and_then(Value::as_str) {
                id.trim().to_string()
            } else {
                String::new()
            }
        })
        .filter(|id| !id.is_empty())
        .collect();
    ids.sort_by(|a, b| {
        a.to_lowercase()
            .cmp(&b.to_lowercase())
            .then_with(|| a.cmp(b))
    });
    ids.dedup();
    Some(ids)
}

/// 过滤词的唯一正本（字符串形态）。0.4.1 起插件不再获取模型列表（#130），这里是唯一实现
/// （含 `asr` 无前缀、`audio` 刻意放行以保住 gpt-4o-audio-preview 之类的注释口径）。
fn pattern_sources() -> Vec<String> {
    const SEP: &str = r"(?:^|[/_.:\s-])";
    const END: &str = r"(?:$|[/_.:\s-])";
    [
        "embed".to_string(),
        "rerank".to_string(),
        format!("{SEP}bge{END}"),
        format!("{SEP}ttsd?{END}"),
        format!("asr{END}"),
        "whisper".to_string(),
        "transcribe".to_string(),
        "dall-e".to_string(),
        format!("{SEP}image{END}"),
        "moderation".to_string(),
        format!("{SEP}flux{END}"),
        "stable-diffusion|sdxl".to_string(),
        "kolors".to_string(),
        "cosyvoice".to_string(),
        "sensevoice".to_string(),
        "fish-speech".to_string(),
        format!("{SEP}[ti]2v{END}"),
    ]
    .into_iter()
    .collect()
}

fn non_chat_patterns() -> &'static Vec<Regex> {
    static PATTERNS: OnceLock<Vec<Regex>> = OnceLock::new();
    PATTERNS.get_or_init(|| {
        pattern_sources()
            .into_iter()
            .map(|pattern| Regex::new(&format!("(?i){pattern}")).expect("model filter pattern"))
            .collect()
    })
}

/// 看着像对话模型的留下，embedding、语音、画图之类的藏起来计数。
/// 返回 `(chat, hidden)`。隐藏只是建议：输入框永远可以手填。
pub fn filter_chat_models(ids: &[String]) -> (Vec<String>, Vec<String>) {
    let patterns = non_chat_patterns();
    let mut chat = Vec::new();
    let mut hidden = Vec::new();
    for id in ids {
        if patterns.iter().any(|pattern| pattern.is_match(id)) {
            hidden.push(id.clone());
        } else {
            chat.push(id.clone());
        }
    }
    (chat, hidden)
}

/// 下拉的过滤发生在前端（`ai-settings.ts` 的 `matchModels`，有自己的单测）。
/// 这里不留第二份实现：测 Rust 副本拦不住 TS 漂移，反而多一份要同步的词表。
#[derive(Debug, Clone)]
pub struct ModelList {
    pub models: Vec<String>,
    pub hidden_count: usize,
    /// 模型目录明确只支持暂未接入的协议而被隐藏的数量。
    pub unsupported_count: usize,
}

/// 模型目录里单个模型的协议与能力元数据（如 OpenCode Go 的 `/models`，#650）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CatalogModel {
    pub id: String,
    pub recommended_api: Option<String>,
    pub apis: BTreeMap<String, Option<String>>,
    pub max_output_tokens: Option<u32>,
    pub supports_temperature: Option<bool>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ResolvedRoute {
    pub protocol: Protocol,
    /// Messages 协议的鉴权头方式：走模型目录选出的路线发 Bearer，直填 `/messages` 地址一律发 `x-api-key`。
    pub messages_auth: MessagesAuth,
    pub api_url: String,
    pub max_output_tokens: Option<u32>,
    pub send_temperature: bool,
    pub allow_stream: bool,
    pub send_store_false: bool,
}

impl ResolvedRoute {
    pub fn new(protocol: Protocol, api_url: String, model: &str, entry: Option<&CatalogModel>) -> Self {
        // 直填地址默认允许 temperature，目录缺失该字段时按协议选择默认值。
        let temperature = entry.map_or(Some(true), |model| model.supports_temperature);
        Self {
            protocol,
            messages_auth: if protocol == Protocol::Messages && entry.is_some() {
                MessagesAuth::Bearer
            } else {
                MessagesAuth::XApiKey
            },
            max_output_tokens: entry.and_then(|model| model.max_output_tokens),
            send_temperature: ai_capabilities::resolve_send_temperature(model, protocol, temperature),
            allow_stream: ai_capabilities::allows_streaming(model),
            send_store_false: protocol == Protocol::Responses && ai_settings::is_openai_official_host(&api_url),
            api_url,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CatalogResolution {
    Route(ResolvedRoute),
    UnsupportedProtocol(String),
    UntrustedEndpoint,
    NotFound,
}

/// 从 `/models` 响应体里解析模型目录元数据（`api`、`recommended_api`、`limit.output`、`capabilities.temperature`）。
pub fn parse_model_catalog(body: &Value) -> Option<HashMap<String, CatalogModel>> {
    let entries = if let Some(items) = body.as_array() {
        items
    } else if let Some(items) = body.get("data").and_then(Value::as_array) {
        items
    } else {
        return None;
    };
    let mut map = HashMap::new();
    for entry in entries {
        let Some(id) = entry.get("id").and_then(Value::as_str).map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let recommended_api = entry
            .get("recommended_api")
            .and_then(Value::as_str)
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let mut apis = BTreeMap::new();
        if let Some(obj) = entry.get("api").and_then(Value::as_object) {
            for (name, value) in obj {
                if value.is_null() || value.as_bool() == Some(false) {
                    continue;
                }
                let base_url = value
                    .get("base_url")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string);
                apis.insert(name.clone(), base_url);
            }
        }
        let max_output_tokens = entry
            .pointer("/limit/output")
            .and_then(Value::as_u64)
            .and_then(|n| u32::try_from(n).ok())
            .filter(|&n| n > 0);
        let supports_temperature = entry
            .pointer("/capabilities/temperature")
            .and_then(Value::as_bool);
        map.insert(
            id.to_string(),
            CatalogModel {
                id: id.to_string(),
                recommended_api,
                apis,
                max_output_tokens,
                supports_temperature,
            },
        );
    }
    Some(map)
}

fn supported_protocol_name(name: &str) -> Option<Protocol> {
    match name {
        "chat-completions" => Some(Protocol::ChatCompletions),
        "messages" => Some(Protocol::Messages),
        "responses" => Some(Protocol::Responses),
        _ => None,
    }
}

fn derive_endpoint(provider_api_url: &str, suffix: &str) -> Option<String> {
    if ai_settings::credential_in_url(provider_api_url).is_some() {
        return None;
    }
    let url = url::Url::parse(provider_api_url.trim()).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let path = url.path().trim_end_matches('/');
    let lower = path.to_ascii_lowercase();
    let target = if let Some(prefix) = lower.strip_suffix("/chat/completions") {
        format!("{}{suffix}", &path[..prefix.len()])
    } else if lower.ends_with(suffix) {
        path.to_string()
    } else if path.is_empty() {
        format!("/v1{suffix}")
    } else {
        format!("{path}{suffix}")
    };
    Some(with_path(&url, &target))
}

pub fn derive_responses_url(provider_api_url: &str) -> Option<String> {
    derive_endpoint(provider_api_url, "/responses")
}

fn build_trusted_endpoint(base_url: &str, provider_api_url: &str, suffix: &str) -> Option<String> {
    let trimmed = base_url.trim();
    if ai_settings::credential_in_url(trimmed).is_some() || !ai_settings::same_origin(trimmed, provider_api_url) {
        return None;
    }
    let url = url::Url::parse(trimmed).ok()?;
    if !matches!(url.scheme(), "http" | "https") {
        return None;
    }
    let path = url.path().trim_end_matches('/');
    let target = if path.to_ascii_lowercase().ends_with(suffix) {
        path.to_string()
    } else {
        format!("{path}{suffix}")
    };
    Some(with_path(&url, &target))
}

fn build_trusted_responses_url(base_url: &str, provider_api_url: &str) -> Option<String> {
    build_trusted_endpoint(base_url, provider_api_url, "/responses")
}

/// 仅支持 Responses 的模型优先选目录中的 responses；其余优先保留 chat-completions，
/// 否则选目录推荐的可用协议，再尝试 messages 和 responses。
/// 目录提供的端点只允许同源、不含凭据的地址。
pub fn resolve_model_from_catalog(
    catalog: &HashMap<String, CatalogModel>,
    provider_api_url: &str,
    model_id: &str,
) -> CatalogResolution {
    let Some(entry) = catalog.get(model_id.trim()) else {
        return CatalogResolution::NotFound;
    };
    let protocol = if !entry.apis.is_empty() {
        if ai_capabilities::is_responses_only(model_id) && entry.apis.contains_key("responses") {
            Protocol::Responses
        } else if entry.apis.contains_key("chat-completions") {
            Protocol::ChatCompletions
        } else if let Some(proto) = entry
            .recommended_api
            .as_deref()
            .filter(|name| entry.apis.contains_key(*name))
            .and_then(supported_protocol_name)
        {
            proto
        } else if entry.apis.contains_key("messages") {
            Protocol::Messages
        } else if entry.apis.contains_key("responses") {
            Protocol::Responses
        } else {
            let unsupported = entry
                .recommended_api
                .clone()
                .or_else(|| entry.apis.keys().next().cloned())
                .unwrap_or_else(|| "unknown".into());
            return CatalogResolution::UnsupportedProtocol(unsupported);
        }
    } else if let Some(rec) = entry.recommended_api.as_deref() {
        match supported_protocol_name(rec) {
            Some(proto) => proto,
            None => return CatalogResolution::UnsupportedProtocol(rec.to_string()),
        }
    } else {
        ai_settings::protocol_from_url(provider_api_url)
    };

    let base = |name: &str| entry.apis.get(name).and_then(|value| value.as_deref());
    let api_url = match protocol {
        Protocol::ChatCompletions => Some(provider_api_url.to_string()),
        Protocol::Messages => match base("messages") {
            Some(url) => build_trusted_endpoint(url, provider_api_url, "/messages"),
            None => derive_endpoint(provider_api_url, "/messages"),
        },
        Protocol::Responses => match base("responses") {
            Some(url) => build_trusted_responses_url(url, provider_api_url),
            None => derive_responses_url(provider_api_url),
        },
    };
    match api_url {
        Some(url) => CatalogResolution::Route(ResolvedRoute::new(protocol, url, model_id, Some(entry))),
        None => CatalogResolution::UntrustedEndpoint,
    }
}

/// 固定地址（不走目录路线）时，判断模型目录里某一条是否支持当前固定协议：
/// - 目录未声明 `api` / `recommended_api`（普通 `/models` 列表）：视为支持；
/// - 声明了 `api`：含当前协议键才支持；
/// - 未声明 `api` 但声明了 `recommended_api`：与当前协议一致才支持；
/// - 不检查 `base_url` 是否同源（经中转/代理填固定地址时不会改用目录里的 `base_url`）。
fn catalog_model_supports_fixed_protocol(entry: &CatalogModel, protocol: Protocol) -> bool {
    let target = match protocol {
        Protocol::ChatCompletions => "chat-completions",
        Protocol::Messages => "messages",
        Protocol::Responses => "responses",
    };
    if !entry.apis.is_empty() {
        return entry.apis.contains_key(target);
    }
    if let Some(rec) = entry.recommended_api.as_deref() {
        return supported_protocol_name(rec) == Some(protocol);
    }
    true
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct CatalogCacheKey {
    models_url: String,
    key_hash: [u8; 32],
}

fn catalog_cache_key(models_url: &str, api_key: &str) -> CatalogCacheKey {
    let digest = Sha256::digest(api_key.trim().as_bytes());
    let mut key_hash = [0u8; 32];
    key_hash.copy_from_slice(&digest);
    CatalogCacheKey {
        models_url: models_url.to_string(),
        key_hash,
    }
}

#[derive(Clone)]
enum CachedCatalog {
    Ready {
        models: HashMap<String, CatalogModel>,
        fetched_at: Instant,
        last_refresh_failed_at: Option<Instant>,
    },
    Failed {
        failed_at: Instant,
    },
}

impl CachedCatalog {
    fn timestamp(&self) -> Instant {
        match self {
            Self::Ready { fetched_at, .. } => *fetched_at,
            Self::Failed { failed_at } => *failed_at,
        }
    }
}

enum CatalogLookup {
    Ready {
        models: HashMap<String, CatalogModel>,
        age: Duration,
        refresh_cooling_down: bool,
    },
    Failed,
}

fn catalog_cache() -> &'static Mutex<HashMap<CatalogCacheKey, CachedCatalog>> {
    static CACHE: OnceLock<Mutex<HashMap<CatalogCacheKey, CachedCatalog>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn insert_cache_entry(key: CatalogCacheKey, entry: CachedCatalog) {
    if let Ok(mut cache) = catalog_cache().lock() {
        if cache.len() >= MAX_CACHED_CATALOGS && !cache.contains_key(&key) {
            if let Some(oldest_key) = cache
                .iter()
                .min_by_key(|(_, item)| item.timestamp())
                .map(|(k, _)| k.clone())
            {
                cache.remove(&oldest_key);
            }
        }
        cache.insert(key, entry);
    }
}

/// 成功拉到目录后整份替换旧缓存（即使是空目录也覆盖，不残留旧条目）。
fn store_cached_catalog(models_url: &str, api_key: &str, models: HashMap<String, CatalogModel>) {
    insert_cache_entry(
        catalog_cache_key(models_url, api_key),
        CachedCatalog::Ready {
            models,
            fetched_at: Instant::now(),
            last_refresh_failed_at: None,
        },
    );
}

/// 仅在当前不存在未过期的 `Ready` 目录缓存时才写负缓存；
/// 刷新已有目录失败时保留仍有效的 `Ready` 目录（仅记录刷新冷却时间），避免冲掉已知模型的路由。
fn store_failed_catalog(models_url: &str, api_key: &str) {
    let key = catalog_cache_key(models_url, api_key);
    if let Ok(mut cache) = catalog_cache().lock() {
        if let Some(CachedCatalog::Ready { fetched_at, last_refresh_failed_at, .. }) = cache.get_mut(&key) {
            if fetched_at.elapsed() < CATALOG_CACHE_TTL {
                *last_refresh_failed_at = Some(Instant::now());
                return;
            }
        }
        if cache.len() >= MAX_CACHED_CATALOGS && !cache.contains_key(&key) {
            if let Some(oldest_key) = cache
                .iter()
                .min_by_key(|(_, item)| item.timestamp())
                .map(|(k, _)| k.clone())
            {
                cache.remove(&oldest_key);
            }
        }
        cache.insert(key, CachedCatalog::Failed { failed_at: Instant::now() });
    }
}

fn lookup_cached_catalog(models_url: &str, api_key: &str) -> Option<CatalogLookup> {
    let cache = catalog_cache().lock().ok()?;
    let entry = cache.get(&catalog_cache_key(models_url, api_key))?;
    match entry {
        CachedCatalog::Ready { models, fetched_at, last_refresh_failed_at } => {
            let age = fetched_at.elapsed();
            (age < CATALOG_CACHE_TTL).then(|| CatalogLookup::Ready {
                models: models.clone(),
                age,
                refresh_cooling_down: last_refresh_failed_at
                    .is_some_and(|failed_at| failed_at.elapsed() < CATALOG_FAILURE_TTL),
            })
        }
        CachedCatalog::Failed { failed_at } => {
            (failed_at.elapsed() < CATALOG_FAILURE_TTL).then_some(CatalogLookup::Failed)
        }
    }
}

/// 模型目录/列表的跳转校验：
/// - 同源（同协议、同主机、同端口）允许跟随；
/// - 同主机且双方都是各自默认端口（80 -> 443）的 `http -> https` 升级也允许跟随；
/// - 其余跨主机、跨端口或 `https -> http` 降级一律停下，避免 Key 泄漏。
fn allow_models_redirect(origin: &url::Url, target: &url::Url) -> bool {
    let same_host = match (origin.host_str(), target.host_str()) {
        (Some(a), Some(b)) => a.eq_ignore_ascii_case(b),
        _ => false,
    };
    if !same_host {
        return false;
    }
    let same_origin = origin.scheme() == target.scheme()
        && origin.port_or_known_default() == target.port_or_known_default();
    let http_to_https_upgrade = origin.scheme() == "http"
        && target.scheme() == "https"
        && origin.port_or_known_default() == Some(80)
        && target.port_or_known_default() == Some(443);
    same_origin || http_to_https_upgrade
}

fn build_models_client(timeout: Duration) -> Result<reqwest::Client, CommandError> {
    // 只跟随同源或同主机默认端口 http->https 升级跳转，其余一律停下，确保 Key 不泄漏给别的主机。
    let redirects = reqwest::redirect::Policy::custom(|attempt| {
        let allowed = !attempt.previous().is_empty()
            && attempt.previous().iter().all(|prev| allow_models_redirect(prev, attempt.url()));
        if allowed && attempt.previous().len() <= MAX_REDIRECTS {
            attempt.follow()
        } else {
            attempt.stop()
        }
    });
    reqwest::Client::builder()
        .user_agent(crate::ai_client::USER_AGENT)
        .redirect(redirects)
        .retry(reqwest::retry::never())
        .timeout(timeout)
        .build()
        .map_err(|e| {
            eprintln!("ai-models: client-init-failed · {e}");
            CommandError {
                code: "AI_CLIENT_INIT_FAILED".into(),
                message: "HTTP 客户端没建起来，这次没有发出去。".into(),
            }
        })
}

fn models_request(
    client: &reqwest::Client,
    models_url: &str,
    api_key: &str,
    protocol: Protocol,
) -> reqwest::RequestBuilder {
    let request = client.get(models_url);
    let key = api_key.trim();
    match protocol {
        Protocol::ChatCompletions | Protocol::Responses => request.bearer_auth(key),
        // `/messages` 推出来的 `/models` 一律走 `x-api-key` + `anthropic-version`（含 `opencode.ai`）。
        Protocol::Messages => request
            .header("x-api-key", key)
            .header("anthropic-version", crate::ai_client::ANTHROPIC_VERSION),
    }
}

/// 运行时为预设服务商（OpenCode Go）查模型目录并解析该模型的协议与目标地址（带按 Key 散列隔离的进程内缓存）。
/// 目录拉取的任何失败（超时、断网、任意非 2xx、返回过大、格式不对等）都记录短时负缓存并返回 `None`，
/// 由调用方退回按配置地址定协议继续发送。
pub async fn resolve_catalog_route(
    provider_api_url: &str,
    api_key: &str,
    host: &str,
    model_id: &str,
    timeout: Duration,
) -> Option<CatalogResolution> {
    let models_url = resolve_endpoints(provider_api_url).and_then(|e| e.models_url)?;
    match lookup_cached_catalog(&models_url, api_key) {
        Some(CatalogLookup::Failed) => return None,
        Some(CatalogLookup::Ready { models: cached, age, refresh_cooling_down }) => {
            let resolved = resolve_model_from_catalog(&cached, provider_api_url, model_id);
            if resolved != CatalogResolution::NotFound
                || age < CATALOG_MISS_REFRESH_AFTER
                || refresh_cooling_down
            {
                return Some(resolved);
            }
        }
        None => {}
    }
    if timeout.is_zero() {
        return None;
    }

    let started = Instant::now();
    let deadline = tokio::time::Instant::now() + timeout;
    let Ok(client) = build_models_client(timeout) else {
        store_failed_catalog(&models_url, api_key);
        return None;
    };
    let response = match tokio::time::timeout_at(
        deadline,
        models_request(&client, &models_url, api_key, Protocol::ChatCompletions).send(),
    )
    .await
    {
        Ok(Ok(response)) => response,
        Ok(Err(err)) if !err.is_timeout() => {
            eprintln!("ai-models: {host} · catalog-network-error · {} ms", started.elapsed().as_millis());
            store_failed_catalog(&models_url, api_key);
            return None;
        }
        Ok(Err(_)) | Err(_) => {
            eprintln!("ai-models: {host} · catalog-timeout · {} ms", started.elapsed().as_millis());
            store_failed_catalog(&models_url, api_key);
            return None;
        }
    };

    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        eprintln!("ai-models: {host} · catalog-HTTP {status} · {} ms", started.elapsed().as_millis());
        store_failed_catalog(&models_url, api_key);
        return None;
    }
    if response.content_length().is_some_and(|len| len > MAX_MODELS_BODY_BYTES) {
        eprintln!("ai-models: {host} · catalog-body-too-large · {} ms", started.elapsed().as_millis());
        store_failed_catalog(&models_url, api_key);
        return None;
    }
    let bytes = match read_bounded_bytes(response, MAX_MODELS_BODY_BYTES as usize, Some(deadline)).await {
        Ok(bytes) => bytes,
        Err(reason) => {
            let tag = match reason {
                BoundedReadError::TooLarge => "catalog-body-too-large",
                BoundedReadError::Timeout => "catalog-body-timeout",
                BoundedReadError::Network => "catalog-body-error",
            };
            eprintln!("ai-models: {host} · {tag} · {} ms", started.elapsed().as_millis());
            store_failed_catalog(&models_url, api_key);
            return None;
        }
    };
    let Some(body) = serde_json::from_slice::<Value>(&bytes).ok() else {
        store_failed_catalog(&models_url, api_key);
        return None;
    };
    let Some(catalog) = parse_model_catalog(&body) else {
        store_failed_catalog(&models_url, api_key);
        return None;
    };
    let resolved = resolve_model_from_catalog(&catalog, provider_api_url, model_id);
    store_cached_catalog(&models_url, api_key, catalog);
    Some(resolved)
}

/// 拉一次模型列表。调用前地址里的凭据、`models_url` 推不出来、Key 为空这三件事
/// 应该已经在命令层拦过——这里再各守一道，方便单测。
pub async fn fetch_model_list_for_protocol(
    models_url: &str,
    api_key: &str,
    host: &str,
    protocol: Protocol,
    uses_catalog: bool,
) -> Result<ModelList, CommandError> {
    fetch_model_list_with_protocol_and_timeout(
        models_url,
        api_key,
        host,
        protocol,
        uses_catalog,
        Duration::from_secs(MODELS_TIMEOUT_SECONDS),
    )
    .await
}

#[cfg(test)]
pub async fn fetch_model_list_with_timeout(
    models_url: &str,
    api_key: &str,
    host: &str,
    timeout: Duration,
) -> Result<ModelList, CommandError> {
    fetch_model_list_with_protocol_and_timeout(
        models_url,
        api_key,
        host,
        Protocol::ChatCompletions,
        false,
        timeout,
    )
    .await
}

pub async fn fetch_model_list_with_protocol_and_timeout(
    models_url: &str,
    api_key: &str,
    host: &str,
    protocol: Protocol,
    uses_catalog: bool,
    timeout: Duration,
) -> Result<ModelList, CommandError> {
    if models_url.trim().is_empty()
        || url::Url::parse(models_url)
            .map(|url| url.scheme() != "http" && url.scheme() != "https")
            .unwrap_or(true)
    {
        return Err(CommandError {
            code: "AI_MODELS_BAD_URL".into(),
            message: "API URL 格式不对，请填写以 http:// 或 https:// 开头的地址。".into(),
        });
    }
    if api_key.trim().is_empty() {
        return Err(CommandError {
            code: "AI_MODELS_MISSING_KEY".into(),
            message: "请先填写 API Key，再获取模型。".into(),
        });
    }

    let started = Instant::now();
    let deadline = tokio::time::Instant::now() + timeout;
    let client = build_models_client(timeout)?;
    let response = models_request(&client, models_url, api_key, protocol)
        .send()
        .await
        .map_err(|err| {
            if err.is_timeout() {
                let seconds = timeout.as_secs().max(1);
                eprintln!(
                    "ai-models: {host} · timeout · {} ms",
                    started.elapsed().as_millis()
                );
                CommandError {
                    code: "AI_MODELS_TIMEOUT".into(),
                    message: format!(
                        "请求超时（{seconds} 秒无响应）：连不上该地址或服务过慢，请检查网络或代理。"
                    ),
                }
            } else {
                eprintln!(
                    "ai-models: {host} · network-error · {} ms",
                    started.elapsed().as_millis()
                );
                CommandError {
                    code: "AI_MODELS_NETWORK".into(),
                    message: format!("连不上 {host}：请检查网络、代理，以及 API URL 的域名拼写。"),
                }
            }
        })?;

    let status = response.status().as_u16();
    if !(200..300).contains(&status) {
        // 非 2xx 只按状态码分类，不读取服务商正文；正文可能包含完整地址或 Key。
        eprintln!("ai-models: {host} · HTTP {status} · {} ms", started.elapsed().as_millis());
        if status == 401 || status == 403 {
            return Err(CommandError {
                code: "AI_MODELS_AUTH".into(),
                message: format!("{host} 拒绝了这个 Key（HTTP {status}）：请检查密钥是否正确、是否有效。"),
            });
        }
        if matches!(status, 404 | 405 | 501) {
            return Err(CommandError {
                code: "AI_MODELS_NOT_FOUND".into(),
                message: format!(
                    "{host} 没有返回模型列表（HTTP {status}）。可能是地址不对（常见：漏了 /v1），也可能是该接口不提供模型列表，可直接手填模型名称。"
                ),
            });
        }
        if status == 429 {
            return Err(CommandError {
                code: "AI_MODELS_HTTP_429".into(),
                message: format!("{host} 限流了（HTTP 429），请稍后再试，也可直接手填模型名称。"),
            });
        }
        return Err(CommandError {
            code: format!("AI_MODELS_HTTP_{status}"),
            message: format!("从 {host} 获取模型失败（HTTP {status}），可直接手填模型名称。"),
        });
    }
    // 边读边限大小（`Content-Length` 提前拦一次，chunked 也边读边算上限），不把超大响应先读进内存。
    if response.content_length().is_some_and(|len| len > MAX_MODELS_BODY_BYTES) {
        eprintln!(
            "ai-models: {host} · HTTP {status} · body-too-large · {} ms",
            started.elapsed().as_millis()
        );
        return Err(CommandError {
            code: "AI_MODELS_BAD_RESPONSE".into(),
            message: format!("{host} 返回的内容过大（超过 1MB），请检查 API URL 是否指错了地方。"),
        });
    }
    let bytes = read_bounded_bytes(response, MAX_MODELS_BODY_BYTES as usize, Some(deadline))
        .await
        .map_err(|err| match err {
            BoundedReadError::TooLarge => {
                eprintln!(
                    "ai-models: {host} · HTTP {status} · body-too-large · {} ms",
                    started.elapsed().as_millis()
                );
                CommandError {
                    code: "AI_MODELS_BAD_RESPONSE".into(),
                    message: format!("{host} 返回的内容过大（超过 1MB），请检查 API URL 是否指错了地方。"),
                }
            }
            BoundedReadError::Timeout => {
                let seconds = timeout.as_secs().max(1);
                eprintln!(
                    "ai-models: {host} · body-timeout · {} ms",
                    started.elapsed().as_millis()
                );
                CommandError {
                    code: "AI_MODELS_TIMEOUT".into(),
                    message: format!(
                        "请求超时（{seconds} 秒无响应）：连不上该地址或服务过慢，请检查网络或代理。"
                    ),
                }
            }
            BoundedReadError::Network => {
                eprintln!(
                    "ai-models: {host} · body-error · {} ms",
                    started.elapsed().as_millis()
                );
                CommandError {
                    code: "AI_MODELS_NETWORK".into(),
                    message: format!("连不上 {host}：请检查网络、代理，以及 API URL 的域名拼写。"),
                }
            }
        })?;
    eprintln!(
        "ai-models: {host} · HTTP {status} · {} ms",
        started.elapsed().as_millis()
    );
    // `from_slice` 失败（含非 UTF-8 / 二进制）一律是“形状不对”，不再误报断连。
    let body: Option<Value> = serde_json::from_slice(&bytes).ok();

    let all_models = body
        .as_ref()
        .and_then(parse_model_list)
        .ok_or_else(|| CommandError {
            code: "AI_MODELS_BAD_RESPONSE".into(),
            message: format!("{host} 返回的不是模型列表，请检查接口地址，或直接手填模型名称。"),
        })?;
    let catalog = body.as_ref().and_then(parse_model_catalog);
    let (chat_models, hidden) = filter_chat_models(&all_models);
    let mut models = Vec::with_capacity(chat_models.len());
    let mut unsupported_count = 0usize;
    if let Some(catalog) = catalog {
        for id in chat_models {
            let supported = if uses_catalog {
                matches!(
                    resolve_model_from_catalog(&catalog, models_url, &id),
                    CatalogResolution::Route(_) | CatalogResolution::NotFound
                )
            } else {
                catalog
                    .get(&id)
                    .is_none_or(|entry| catalog_model_supports_fixed_protocol(entry, protocol))
            };
            if supported {
                models.push(id);
            } else {
                unsupported_count += 1;
            }
        }
        store_cached_catalog(models_url, api_key, catalog);
    } else {
        models = chat_models;
    }
    // 全量列表只在内部算隐藏数，不出这道门：前端只要能填的 + 藏了几个。
    Ok(ModelList {
        models,
        hidden_count: hidden.len(),
        unsupported_count,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::io::{Read, Write};
    use std::net::TcpListener;

    #[test]
    fn chat_endpoint_swaps_its_suffix_for_models() {
        let resolved =
            resolve_endpoints("https://api.deepseek.com/v1/chat/completions").unwrap();
        assert_eq!(
            resolved.chat_url,
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            resolved.models_url.as_deref(),
            Some("https://api.deepseek.com/v1/models")
        );
    }

    /// 保存时补全地址用 `ai_settings::normalize_api_url`，获取模型用 `resolve_endpoints`。
    /// 两套各自实现、口径本该一致（模块头注释：「规则和插件那边一致」，`normalize_api_url`
    /// 的注释也是「规则和插件那边一致」）——如果对同一个输入吐出两个不同的 chat 端点，
    /// 保存时存的地址和获取模型时用的地址就对不上。这里逐条钉住，任何一行不一致就直接
    /// 报出来是哪一条、期望什么、实际是什么，而不是悄悄让某一边迁就另一边。
    #[test]
    fn normalize_api_url_and_resolve_endpoints_agree_on_the_chat_url() {
        let cases = [
            "https://api.deepseek.com",
            "https://api.deepseek.com/",
            "https://api.deepseek.com/v1",
            "https://api.deepseek.com/v1/",
            "https://open.bigmodel.cn/api/paas/v4",
            "https://gateway.example/openai",
            "https://generativelanguage.googleapis.com/v1beta/openai",
            "https://relay.example/v1/chat/completions?api-version=2024-10-21",
            "https://api.anthropic.com/v1/messages",
            "https://relay.example/anthropic/v1/messages?beta=1",
            "https://relay.example/custom/path",
        ];
        let mut mismatches = Vec::new();
        for input in cases {
            let normalized = crate::ai_settings::normalize_api_url(input, crate::ai_settings::DEFAULT_API_URL);
            let resolved = resolve_endpoints(input).expect("都是合法 http(s) 地址，resolve_endpoints 不该返回 None");
            if normalized != resolved.chat_url {
                mismatches.push(format!(
                    "{input} -> normalize_api_url={normalized:?}, resolve_endpoints.chat_url={:?}",
                    resolved.chat_url
                ));
            }
        }
        assert!(mismatches.is_empty(), "口径不一致：\n{}", mismatches.join("\n"));
    }

    #[test]
    fn base_addresses_gain_both_endpoints() {
        let resolved = resolve_endpoints("https://api.deepseek.com/v1").unwrap();
        assert_eq!(
            resolved.chat_url,
            "https://api.deepseek.com/v1/chat/completions"
        );
        assert_eq!(
            resolved.models_url.as_deref(),
            Some("https://api.deepseek.com/v1/models")
        );

        let bare = resolve_endpoints("https://api.deepseek.com").unwrap();
        assert_eq!(bare.chat_url, "https://api.deepseek.com/v1/chat/completions");
        assert_eq!(
            bare.models_url.as_deref(),
            Some("https://api.deepseek.com/v1/models")
        );

        let gateway = resolve_endpoints("https://gateway.example/openai").unwrap();
        assert!(gateway.models_url.unwrap().ends_with("/openai/models"));
    }

    #[test]
    fn unrecognised_paths_are_left_alone_with_no_models_url() {
        let resolved = resolve_endpoints("https://proxy.example/some/chat").unwrap();
        assert_eq!(resolved.chat_url, "https://proxy.example/some/chat");
        assert!(resolved.models_url.is_none());
    }

    #[test]
    fn garbage_and_non_http_resolve_to_nothing() {
        assert!(resolve_endpoints("not a url").is_none());
        assert!(resolve_endpoints("ftp://relay.example/v1").is_none());
        assert!(resolve_endpoints("").is_none());
    }

    #[test]
    fn version_segments_follow_the_plugin_rule() {
        for good in ["/v1", "/api/v3", "/v1beta", "/V2", "/openai", "/OPENAI"] {
            assert!(is_base_path(good), "{good} should be a base path");
        }
        for bad in ["/chat", "/v", "/vx", "/v1-beta", "/openai2", "/v1/openai/extra"] {
            assert!(!is_base_path(bad), "{bad} should not be a base path");
        }
    }

    #[test]
    fn model_lists_come_bare_or_wrapped_and_dedupe() {
        let wrapped = json!({"data": [{"id": "b-chat"}, {"id": "a-chat"}, {"id": "a-chat"}, {"id": "  "}, {"id": 7}]});
        assert_eq!(
            parse_model_list(&wrapped).unwrap(),
            vec!["a-chat".to_string(), "b-chat".to_string()]
        );
        let bare = json!(["x", "y"]);
        assert_eq!(
            parse_model_list(&bare).unwrap(),
            vec!["x".to_string(), "y".to_string()]
        );
        assert!(parse_model_list(&json!({"models": []})).is_none());
        assert_eq!(
            parse_model_list(&json!({"data": []})).unwrap(),
            Vec::<String>::new()
        );
    }

    #[test]
    fn non_chat_models_are_hidden_but_counted() {
        let ids = [
            "deepseek-chat",
            "gpt-4o-audio-preview",
            "text-embedding-3-small",
            "whisper-1",
            "Qwen-Image",
            "dall-e-3",
            " Doubao-Seed-1-6-flash ",
        ]
        .into_iter()
        .map(|id| id.trim().to_string())
        .collect::<Vec<_>>();
        let (chat, hidden) = filter_chat_models(&ids);
        assert!(chat.contains(&"deepseek-chat".to_string()));
        assert!(chat.contains(&"gpt-4o-audio-preview".to_string()));
        assert!(chat.contains(&"Doubao-Seed-1-6-flash".to_string()));
        assert_eq!(hidden.len(), 4);
    }

    /// 起一个只回一次的本地 HTTP 服务器，返回它的地址和收到的请求头。
    /// 发请求不走外网；顺带钉住 Key 只走 Authorization 头。
    fn serve_once(status: u16, body: &str) -> (String, std::thread::JoinHandle<String>) {
        serve_once_bytes(status, body.as_bytes())
    }

    fn serve_once_bytes(
        status: u16,
        body: &[u8],
    ) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let header = format!(
            "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            body.len()
        )
        .into_bytes();
        let body = body.to_vec();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let n = stream.read(&mut buf).unwrap_or(0);
            let _ = stream.write_all(&header);
            let _ = stream.write_all(&body);
            String::from_utf8_lossy(&buf[..n]).into_owned()
        });
        (format!("http://{addr}/v1/models"), handle)
    }

    fn serve_once_delayed(
        status: u16,
        body: &str,
        delay: Duration,
    ) -> (String, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let payload = format!(
            "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let n = stream.read(&mut buf).unwrap_or(0);
            if !delay.is_zero() {
                std::thread::sleep(delay);
            }
            let _ = stream.write_all(payload.as_bytes());
            String::from_utf8_lossy(&buf[..n]).into_owned()
        });
        (format!("http://{addr}/v1/models"), handle)
    }

    /// 只发响应头就停住：Content-Length 说后面还有，但 body 永远不来。
    /// 用来走读 body 阶段的超时分支。
    fn serve_stalled_body(status: u16, content_length: usize) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(
                format!(
                    "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {content_length}\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            );
            std::thread::sleep(Duration::from_secs(5));
        });
        (format!("http://{addr}/v1/models"), handle)
    }

    /// 不标 Content-Length、改用 chunked 分块送超大正文：验证读完之后
    /// 的字节数检查照样拒收（只是比看头多花一次缓冲）。
    fn serve_chunked(status: u16, body: &[u8]) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let body = body.to_vec();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(
                format!(
                    "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            );
            for chunk in body.chunks(128 * 1024) {
                let _ = stream.write_all(format!("{:X}\r\n", chunk.len()).as_bytes());
                let _ = stream.write_all(chunk);
                let _ = stream.write_all(b"\r\n");
            }
            let _ = stream.write_all(b"0\r\n\r\n");
        });
        (format!("http://{addr}/v1/models"), handle)
    }

    /// 报一个超大 Content-Length 然后拖着不关：客户端应该看完头就拒掉，
    /// 不会真的读 2MB。
    fn serve_oversized(status: u16) -> (String, std::thread::JoinHandle<()>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(
                format!(
                    "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: 2097152\r\nConnection: close\r\n\r\n"
                )
                .as_bytes(),
            );
            std::thread::sleep(Duration::from_secs(5));
        });
        (format!("http://{addr}/v1/models"), handle)
    }

    /// 占一个端口再放掉：连过去必定被拒绝，用来走 NETWORK 分支，不碰外网。
    fn refused_url() -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        drop(listener);
        format!("http://{addr}/v1/models")
    }

    #[test]
    fn query_string_survives_but_fragment_does_not() {
        let resolved =
            resolve_endpoints("https://relay.example/v1/chat/completions?api-version=2024-10-21#frag")
                .unwrap();
        let models = resolved.models_url.unwrap();
        assert!(models.contains("api-version=2024-10-21"), "{models}");
        assert!(!models.contains("frag"), "{models}");
    }

    #[tokio::test]
    async fn fetch_success_filters_and_counts() {
        let (url, handle) = serve_once(
            200,
            r#"{"data":[{"id":"c-chat"},{"id":"text-embedding-3-small"},{"id":"a-chat"}]}"#,
        );
        let list =
            fetch_model_list_with_timeout(&url, "sk-test", "127.0.0.1", Duration::from_secs(5))
                .await
                .unwrap();
        assert_eq!(list.models, vec!["a-chat".to_string(), "c-chat".to_string()]);
        assert_eq!(list.hidden_count, 1);
        let request = handle.join().unwrap();
        assert!(
            request.contains("authorization: Bearer sk-test"),
            "Key 只许走 Authorization 头：\n{request}"
        );
    }

    #[tokio::test]
    async fn a_slow_server_maps_to_timeout_and_a_dead_port_to_network() {
        let (slow_url, slow) = serve_once_delayed(200, r#"{"data":[]}"#, Duration::from_secs(5));
        let err = fetch_model_list_with_timeout(
            &slow_url,
            "sk-test",
            "127.0.0.1",
            Duration::from_millis(300),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_TIMEOUT");
        slow.join().unwrap();

        let err = fetch_model_list_with_timeout(
            &refused_url(),
            "sk-test",
            "127.0.0.1",
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_NETWORK");
    }

    #[tokio::test]
    async fn a_body_that_never_arrives_is_still_a_timeout() {
        let (url, handle) = serve_stalled_body(200, 64);
        let err = fetch_model_list_with_timeout(
            &url,
            "sk-test",
            "127.0.0.1",
            Duration::from_millis(300),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_TIMEOUT");
        handle.join().unwrap();
    }

    #[tokio::test]
    async fn an_oversized_body_is_refused_from_the_headers() {
        let (url, handle) = serve_oversized(200);
        let err = fetch_model_list_with_timeout(
            &url,
            "sk-test",
            "127.0.0.1",
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_BAD_RESPONSE");
        assert!(err.message.contains("过大"), "{}", err.message);
        handle.join().unwrap();
    }

    #[tokio::test]
    async fn fetch_statuses_map_to_the_documented_failures() {
        let (auth_url, auth) = serve_once(401, r#"{"error":{"message":"bad key https://relay.example?api_key=sk-secret"}}"#);
        let err = fetch_model_list_with_timeout(
            &auth_url,
            "sk-bad",
            "relay.example",
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_AUTH");
        assert!(!err.message.contains("sk-secret"), "{}", err.message);
        assert!(!err.message.contains("bad key"), "{}", err.message);
        auth.join().unwrap();

        let (missing_url, missing) = serve_once(404, "{}");
        let err = fetch_model_list_with_timeout(
            &missing_url,
            "sk-test",
            "relay.example",
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_NOT_FOUND");
        missing.join().unwrap();

        let (shape_url, shape) = serve_once(200, r#"{"models":["a"]}"#);
        let err = fetch_model_list_with_timeout(
            &shape_url,
            "sk-test",
            "relay.example",
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_BAD_RESPONSE");
        shape.join().unwrap();

        let (server_url, server) =
            serve_once(500, r#"{"error":{"message":"upstream https://relay.example?key=sk-secret"}}"#);
        let err = fetch_model_list_with_timeout(&server_url, "sk-test", "relay.example", Duration::from_secs(5))
            .await
            .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_HTTP_500");
        assert!(!err.message.contains("sk-secret"), "{}", err.message);
        server.join().unwrap();
    }

    #[tokio::test]
    async fn error_statuses_win_over_body_problems() {
        // 401 的 body 卡住：分类仍是 AUTH，不是 TIMEOUT。
        let (auth_url, auth) = serve_stalled_body(401, 64);
        let err = fetch_model_list_with_timeout(
            &auth_url,
            "sk-bad",
            "127.0.0.1",
            Duration::from_millis(300),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_AUTH");
        auth.join().unwrap();

        // 404 配超大正文：分类仍是 NOT_FOUND，不是“地址不对”的 BAD_RESPONSE。
        let (missing_url, missing) = serve_oversized(404);
        let err = fetch_model_list_with_timeout(
            &missing_url,
            "sk-test",
            "127.0.0.1",
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_NOT_FOUND");
        missing.join().unwrap();
    }

    #[tokio::test]
    async fn non_utf8_and_oversized_chunked_bodies_are_bad_responses() {
        // 200 配非法 UTF-8：是“形状不对”，不是断连。
        let (bin_url, bin_handle) =
            serve_once_bytes(200, &[0x7b, 0x22, 0xff, 0xfe, 0x7d]);
        let err = fetch_model_list_with_timeout(
            &bin_url,
            "sk-test",
            "127.0.0.1",
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_BAD_RESPONSE");
        bin_handle.join().unwrap();

        // chunked 无头超大正文：读完按字节数拒收，不进解析。
        let big = vec![b'a'; MAX_MODELS_BODY_BYTES as usize + 16];
        let (chunked_url, chunked) = serve_chunked(200, &big);
        let err = fetch_model_list_with_timeout(
            &chunked_url,
            "sk-test",
            "127.0.0.1",
            Duration::from_secs(10),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_BAD_RESPONSE");
        assert!(err.message.contains("过大"), "{}", err.message);
        chunked.join().unwrap();
    }

    #[test]
    fn credentials_in_the_address_never_survive_into_models_url() {
        let resolved = resolve_endpoints("https://user:secret@relay.example/v1").unwrap();
        let models = resolved.models_url.unwrap();
        assert!(!models.contains('@'), "{models}");
        assert!(!models.contains("secret"), "{models}");
        assert!(models.starts_with("https://relay.example/"), "{models}");
    }

    #[test]
    fn non_ascii_version_lookalikes_are_not_base_paths() {
        // JS 的 `\d` 不管带不带 `u` 标志都只认 ASCII 数字，全角数字不算；插件那条正则
        // 因此本来就不会把这类地址当成版本号段。桌面侧的 `is_version_segment` 同样只认
        // ASCII，口径一致，不是刻意的分歧。这类地址不瞎猜，直接走“推不出模型地址”，用户手填。
        assert!(!is_base_path("/v１２"));
        assert!(!is_base_path("/Ｖ1"));
    }

    #[tokio::test]
    async fn fetch_without_a_key_or_url_fails_before_touching_the_network() {
        let err = fetch_model_list_with_timeout(
            "http://127.0.0.1:1/v1/models",
            "  ",
            "127.0.0.1",
            Duration::from_secs(2),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_MISSING_KEY");

        let err = fetch_model_list_with_timeout(
            "not a url",
            "sk-test",
            "nowhere",
            Duration::from_secs(2),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_BAD_URL");
    }

    #[test]
    fn messages_endpoint_swaps_its_suffix_for_models_with_messages_protocol() {
        let resolved = resolve_endpoints("https://api.anthropic.com/v1/messages").unwrap();
        assert_eq!(resolved.chat_url, "https://api.anthropic.com/v1/messages");
        assert_eq!(resolved.models_url.as_deref(), Some("https://api.anthropic.com/v1/models"));
        assert_eq!(resolved.protocol, Protocol::Messages);

        let with_query = resolve_endpoints("https://relay.example/anthropic/v1/messages?beta=1#frag").unwrap();
        assert_eq!(with_query.models_url.as_deref(), Some("https://relay.example/anthropic/v1/models?beta=1"));
        assert_eq!(with_query.protocol, Protocol::Messages);
    }

    #[tokio::test]
    async fn messages_models_fetch_uses_x_api_key_and_handles_missing_endpoint() {
        let (url, handle) = serve_once(200, r#"{"data":[{"id":"claude-haiku-5-5"}]}"#);
        let list = fetch_model_list_with_protocol_and_timeout(
            &url,
            "sk-ant-test",
            "api.anthropic.com",
            Protocol::Messages,
            false,
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        assert_eq!(list.models, vec!["claude-haiku-5-5".to_string()]);
        let request = handle.join().unwrap().to_ascii_lowercase();
        assert!(request.contains("x-api-key: sk-ant-test"), "{request}");
        assert!(
            request.contains(&format!("anthropic-version: {}", crate::ai_client::ANTHROPIC_VERSION)),
            "{request}"
        );
        assert!(!request.contains("authorization:"), "Messages /models 不应发 Bearer：{request}");

        // 有的 Anthropic 兼容端点没有 /models（404 / 501）：明确提示可手填。
        let (not_impl_url, not_impl) = serve_once(501, "{}");
        let err = fetch_model_list_with_protocol_and_timeout(
            &not_impl_url,
            "sk-ant-test",
            "relay.example",
            Protocol::Messages,
            false,
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_NOT_FOUND");
        assert!(err.message.contains("手填"), "{}", err.message);
        not_impl.join().unwrap();
    }

    #[tokio::test]
    async fn fetch_model_list_hides_unsupported_protocol_models_and_counts_them() {
        let catalog_body = json!({
            "data": [
                {
                    "id": "deepseek-v4.1-flash",
                    "api": { "chat-completions": { "base_url": "http://127.0.0.1/openai/v1" } },
                    "recommended_api": "chat-completions"
                },
                {
                    "id": "claude-haiku-5-5",
                    "api": { "messages": { "base_url": "http://127.0.0.1/anthropic/v1" } },
                    "recommended_api": "messages"
                },
                {
                    "id": "gpt-6-luna",
                    "api": { "responses": { "base_url": "http://127.0.0.1/openai/v1" } },
                    "recommended_api": "responses"
                },
                { "id": "other-model", "recommended_api": "unknown-protocol" },
                { "id": "text-embedding-3-small" }
            ]
        });
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        // 让 messages 的 base_url 与本地监听地址同源（包含同一个端口）。
        let body = catalog_body
            .to_string()
            .replace("http://127.0.0.1", &format!("http://{addr}"));
        let payload = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(payload.as_bytes());
        });
        // 走目录路线（OpenCode Go）：同源的三种协议都显示。
        let list = fetch_model_list_with_protocol_and_timeout(
            &format!("http://{addr}/v1/models"),
            "sk-test",
            "127.0.0.1",
            Protocol::ChatCompletions,
            true,
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        handle.join().unwrap();
        assert_eq!(list.models, vec!["claude-haiku-5-5", "deepseek-v4.1-flash", "gpt-6-luna"]);
        assert_eq!(list.hidden_count, 1);
        assert_eq!(list.unsupported_count, 1);
    }

    #[tokio::test]
    async fn fixed_protocol_proxy_models_filter_by_url_protocol_without_origin_check() {
        // 经本地中转/代理访问 OpenCode Go 目录：目录里的 base_url 是 opencode.ai（与 127.0.0.1 不同源）。
        let catalog_body = json!({
            "data": [
                {
                    "id": "minimax-m3",
                    "api": { "messages": { "base_url": "https://opencode.ai/inference/go/anthropic/v1" } },
                    "recommended_api": "messages"
                },
                {
                    "id": "claude-haiku-5-5",
                    "api": { "messages": { "base_url": "https://opencode.ai/inference/go/anthropic/v1" } },
                    "recommended_api": "messages"
                },
                {
                    "id": "dual-model",
                    "api": {
                        "chat-completions": { "base_url": "https://opencode.ai/inference/go/openai/v1" },
                        "messages": { "base_url": "https://opencode.ai/inference/go/anthropic/v1" }
                    },
                    "recommended_api": "messages"
                },
                {
                    "id": "deepseek-v4.1-flash",
                    "api": { "chat-completions": { "base_url": "https://opencode.ai/inference/go/openai/v1" } },
                    "recommended_api": "chat-completions"
                },
                {
                    "id": "gpt-6-luna",
                    "api": { "responses": { "base_url": "https://opencode.ai/inference/go/openai/v1" } },
                    "recommended_api": "responses"
                },
                { "id": "plain-model" }
            ]
        })
        .to_string();

        // 1. 中转地址以 /messages 结尾（固定 Messages，不走目录）：只走 messages、双协议、未写协议的都显示；只走 chat-completions 和 responses 的藏掉。
        let (msg_models_url, msg_handle) = serve_once(200, &catalog_body);
        let msg_list = fetch_model_list_with_protocol_and_timeout(
            &msg_models_url,
            "sk-proxy",
            "127.0.0.1",
            Protocol::Messages,
            false,
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        msg_handle.join().unwrap();
        assert_eq!(
            msg_list.models,
            vec![
                "claude-haiku-5-5".to_string(),
                "dual-model".to_string(),
                "minimax-m3".to_string(),
                "plain-model".to_string(),
            ]
        );
        assert_eq!(msg_list.unsupported_count, 2);

        // 2. 非 OpenCode 的固定 Chat Completions 中转地址：只走 chat-completions、双协议、未写协议的显示；只走 messages 和 responses 的藏掉。
        let (chat_models_url, chat_handle) = serve_once(200, &catalog_body);
        let chat_list = fetch_model_list_with_protocol_and_timeout(
            &chat_models_url,
            "sk-proxy",
            "127.0.0.1",
            Protocol::ChatCompletions,
            false,
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        chat_handle.join().unwrap();
        assert_eq!(
            chat_list.models,
            vec![
                "deepseek-v4.1-flash".to_string(),
                "dual-model".to_string(),
                "plain-model".to_string(),
            ]
        );
        assert_eq!(chat_list.unsupported_count, 3);
    }

    #[test]
    fn models_request_uses_x_api_key_for_messages_even_on_opencode_host() {
        let client = build_models_client(Duration::from_secs(5)).unwrap();

        // `/messages` 推出来的 `/models` 一律走 x-api-key + anthropic-version（opencode.ai 也一样）。
        for url in [
            "https://opencode.ai/zen/go/v1/models",
            "https://go.opencode.ai/v1/models",
            "https://relay.example/v1/models",
        ] {
            let req = models_request(&client, url, "sk-msg-test", Protocol::Messages).build().unwrap();
            assert_eq!(req.headers().get("x-api-key").and_then(|v| v.to_str().ok()), Some("sk-msg-test"), "{url}");
            assert_eq!(
                req.headers().get("anthropic-version").and_then(|v| v.to_str().ok()),
                Some(crate::ai_client::ANTHROPIC_VERSION),
                "{url}"
            );
            assert!(req.headers().get("authorization").is_none(), "Messages /models 不应发 Bearer：{url}");
        }

        // 非 `/messages`（Chat Completions 与 OpenCode Go 预设）走 Bearer。
        let oc_chat = models_request(&client, "https://opencode.ai/zen/go/v1/models", "sk-oc-test", Protocol::ChatCompletions)
            .build()
            .unwrap();
        assert_eq!(oc_chat.headers().get("authorization").and_then(|v| v.to_str().ok()), Some("Bearer sk-oc-test"));
        assert!(oc_chat.headers().get("x-api-key").is_none());
    }

    #[test]
    fn responses_uses_the_same_models_cache_and_bearer_auth_as_chat() {
        let chat = "https://relay.example/Proxy/v1/chat/completions?region=x#ui";
        let responses = "https://relay.example/Proxy/v1/Responses/?region=x";
        let endpoints = resolve_endpoints(responses).unwrap();
        assert_eq!(endpoints.protocol, Protocol::Responses);
        assert_eq!(endpoints.chat_url, responses);
        let models = endpoints.models_url.unwrap();
        assert_eq!(models, "https://relay.example/Proxy/v1/models?region=x");
        let from_chat = resolve_endpoints(chat).unwrap().models_url.unwrap();
        assert_eq!(catalog_cache_key(&models, "test"), catalog_cache_key(&from_chat, "test"));
        assert_eq!(derive_responses_url(chat).unwrap(), "https://relay.example/Proxy/v1/responses?region=x");
        let client = build_models_client(Duration::from_secs(5)).unwrap();
        let req = models_request(&client, &models, "test", Protocol::Responses).build().unwrap();
        assert_eq!(req.headers()["authorization"], "Bearer test");
        assert!(req.headers().get("x-api-key").is_none());
    }

    #[test]
    fn responses_catalog_rejects_credentials_and_origin_changes_and_derives_missing_endpoints() {
        let base = "https://opencode.ai/zen/go/v1/chat/completions";
        for target in [
            "https://other.example/v1", "http://opencode.ai/v1", "https://opencode.ai:8443/v1",
            "https://user@opencode.ai/v1", "https://opencode.ai/v1?api-key=fake",
        ] {
            let catalog = parse_model_catalog(&json!([
                {"id":"m","api":{"responses":{"base_url":target}}}
            ])).unwrap();
            assert_eq!(resolve_model_from_catalog(&catalog, base, "m"), CatalogResolution::UntrustedEndpoint);
        }
        let catalog = parse_model_catalog(&json!([
            {"id":"m","recommended_api":"responses"},
            {"id":"gpt-5.6-luna","api":{"responses":true},"capabilities":{"temperature":true}},
            {"id":"chat","api":{"chat-completions":true},"capabilities":{"temperature":false}}
        ])).unwrap();
        for model in ["m", "gpt-5.6-luna"] {
            assert!(catalog_model_supports_fixed_protocol(&catalog[model], Protocol::Responses));
            let CatalogResolution::Route(route) = resolve_model_from_catalog(&catalog, base, model) else {
                panic!("expected Responses");
            };
            assert_eq!(route.protocol, Protocol::Responses);
            assert_eq!(route.api_url, "https://opencode.ai/zen/go/v1/responses");
            assert_eq!(route.send_temperature, model == "m");
            assert!(!route.send_store_false);
        }
        assert!(!catalog_model_supports_fixed_protocol(&catalog["chat"], Protocol::Responses));
        assert!(matches!(resolve_model_from_catalog(&catalog, base, "chat"),
            CatalogResolution::Route(route) if !route.send_temperature));
    }

    #[test]
    fn dual_protocol_catalog_prefers_chat_except_for_responses_only_models() {
        let base = "https://opencode.ai/zen/go/v1/chat/completions";
        let apis = json!({
            "chat-completions": true,
            "responses": { "base_url": "https://opencode.ai/zen/go/openai/v1" }
        });
        let catalog = parse_model_catalog(&json!([
            {"id":"gpt-5.4-pro", "api":apis, "recommended_api":"chat-completions"},
            {"id":"both-prefers-chat", "api":apis, "recommended_api":"responses"}
        ])).unwrap();
        for (id, protocol, url) in [
            ("gpt-5.4-pro", Protocol::Responses, "https://opencode.ai/zen/go/openai/v1/responses"),
            ("both-prefers-chat", Protocol::ChatCompletions, base),
        ] {
            let CatalogResolution::Route(route) = resolve_model_from_catalog(&catalog, base, id) else {
                panic!("missing route for {id}");
            };
            assert_eq!(route.protocol, protocol, "{id}");
            assert_eq!(route.api_url, url, "{id}");
        }
    }

    #[test]
    fn model_catalog_selects_protocol_endpoint_and_rejects_cross_origin_or_unsupported() {
        let base = "https://opencode.ai/zen/go/v1/chat/completions";
        let body = json!({
            "data": [
                {
                    "id": "chat-model",
                    "api": { "chat-completions": { "base_url": "https://opencode.ai/zen/go/openai/v1" } },
                    "recommended_api": "chat-completions",
                    "capabilities": { "temperature": true }
                },
                {
                    "id": "msg-model-no-temp",
                    "api": { "messages": { "base_url": "https://opencode.ai/zen/go/anthropic/v1" } },
                    "recommended_api": "messages",
                    "capabilities": { "temperature": false },
                    "limit": { "output": 8000 }
                },
                {
                    "id": "msg-model-missing-temp",
                    "api": { "messages": { "base_url": "https://opencode.ai/zen/go/anthropic/v1" } },
                    "recommended_api": "messages"
                },
                {
                    "id": "msg-model-with-temp",
                    "api": { "messages": { "base_url": "https://opencode.ai/zen/go/anthropic/v1" } },
                    "recommended_api": "messages",
                    "capabilities": { "temperature": true }
                },
                {
                    "id": "both-prefers-chat",
                    "api": {
                        "chat-completions": { "base_url": "https://opencode.ai/zen/go/openai/v1" },
                        "messages": { "base_url": "https://opencode.ai/zen/go/anthropic/v1" }
                    },
                    "recommended_api": "messages"
                },
                {
                    "id": "resp-model",
                    "api": { "responses": { "base_url": "https://opencode.ai/zen/go/openai/v1" } },
                    "recommended_api": "responses"
                },
                {
                    "id": "evil-model",
                    "api": { "messages": { "base_url": "https://evil.example/v1" } },
                    "recommended_api": "messages"
                }
            ]
        });
        let catalog = parse_model_catalog(&body).unwrap();

        assert_eq!(
            resolve_model_from_catalog(&catalog, base, "chat-model"),
            CatalogResolution::Route(ResolvedRoute {
                protocol: Protocol::ChatCompletions,
                messages_auth: MessagesAuth::XApiKey,
                api_url: base.into(),
                max_output_tokens: None,
                allow_stream: true,
                send_store_false: false,
                send_temperature: true,
            })
        );
        assert_eq!(
            resolve_model_from_catalog(&catalog, base, "msg-model-no-temp"),
            CatalogResolution::Route(ResolvedRoute {
                protocol: Protocol::Messages,
                messages_auth: MessagesAuth::Bearer,
                api_url: "https://opencode.ai/zen/go/anthropic/v1/messages".into(),
                max_output_tokens: Some(8000),
                allow_stream: true,
                send_store_false: false,
                send_temperature: false,
            })
        );
        assert_eq!(
            resolve_model_from_catalog(&catalog, base, "msg-model-missing-temp"),
            CatalogResolution::Route(ResolvedRoute {
                protocol: Protocol::Messages,
                messages_auth: MessagesAuth::Bearer,
                api_url: "https://opencode.ai/zen/go/anthropic/v1/messages".into(),
                max_output_tokens: None,
                allow_stream: true,
                send_store_false: false,
                send_temperature: false,
            })
        );
        assert_eq!(
            resolve_model_from_catalog(&catalog, base, "msg-model-with-temp"),
            CatalogResolution::Route(ResolvedRoute {
                protocol: Protocol::Messages,
                messages_auth: MessagesAuth::Bearer,
                api_url: "https://opencode.ai/zen/go/anthropic/v1/messages".into(),
                max_output_tokens: None,
                allow_stream: true,
                send_store_false: false,
                send_temperature: true,
            })
        );
        assert_eq!(
            resolve_model_from_catalog(&catalog, base, "both-prefers-chat"),
            CatalogResolution::Route(ResolvedRoute {
                protocol: Protocol::ChatCompletions,
                messages_auth: MessagesAuth::XApiKey,
                api_url: base.into(),
                max_output_tokens: None,
                allow_stream: true,
                send_store_false: false,
                send_temperature: true,
            })
        );
        assert_eq!(
            resolve_model_from_catalog(&catalog, base, "resp-model"),
            CatalogResolution::Route(ResolvedRoute {
                protocol: Protocol::Responses,
                messages_auth: MessagesAuth::XApiKey,
                api_url: "https://opencode.ai/zen/go/openai/v1/responses".into(),
                max_output_tokens: None,
                allow_stream: true,
                send_store_false: false,
                send_temperature: true,
            })
        );
        assert_eq!(
            resolve_model_from_catalog(&catalog, base, "evil-model"),
            CatalogResolution::UntrustedEndpoint
        );
        assert_eq!(
            resolve_model_from_catalog(&catalog, base, "missing"),
            CatalogResolution::NotFound
        );
    }

    #[tokio::test]
    async fn models_fetch_stops_cross_origin_redirect_so_x_api_key_never_leaks() {
        let elsewhere = TcpListener::bind("127.0.0.1:0").unwrap();
        elsewhere.set_nonblocking(true).unwrap();
        let elsewhere_addr = elsewhere.local_addr().unwrap();
        let elsewhere_handle = std::thread::spawn(move || {
            let started = Instant::now();
            while started.elapsed() < Duration::from_millis(500) {
                if let Ok((mut stream, _)) = elsewhere.accept() {
                    let mut buf = vec![0u8; 4096];
                    let n = stream.read(&mut buf).unwrap_or(0);
                    return String::from_utf8_lossy(&buf[..n]).into_owned();
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            String::new()
        });

        let origin = TcpListener::bind("127.0.0.1:0").unwrap();
        let origin_addr = origin.local_addr().unwrap();
        let redirect = format!(
            "HTTP/1.1 307 Temporary Redirect\r\nLocation: http://{elsewhere_addr}/v1/models\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
        let origin_handle = std::thread::spawn(move || {
            let (mut stream, _) = origin.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(redirect.as_bytes());
        });

        let err = fetch_model_list_with_protocol_and_timeout(
            &format!("http://{origin_addr}/v1/models"),
            "sk-ant-secret",
            "127.0.0.1",
            Protocol::Messages,
            false,
            Duration::from_secs(5),
        )
        .await
        .unwrap_err();
        assert_eq!(err.code, "AI_MODELS_HTTP_307");
        origin_handle.join().unwrap();
        assert_eq!(elsewhere_handle.join().unwrap(), "", "x-api-key 不该被重发到另一个来源");
    }

    #[test]
    fn catalog_cache_isolates_by_key_hash_and_empty_catalog_replaces_old_entries() {
        let url = "https://cache-unit-test.example/v1/models";
        let mut first = HashMap::new();
        first.insert(
            "m1".into(),
            CatalogModel {
                id: "m1".into(),
                recommended_api: Some("messages".into()),
                apis: BTreeMap::from([("messages".into(), Some("https://cache-unit-test.example/anthropic/v1".into()))]),
                max_output_tokens: None,
                supports_temperature: Some(true),
            },
        );
        store_cached_catalog(url, "sk-key-a", first);

        // 换了 Key 拿不到旧 Key 的目录。
        assert!(lookup_cached_catalog(url, "sk-key-b").is_none());
        assert!(matches!(lookup_cached_catalog(url, "sk-key-a"), Some(CatalogLookup::Ready { models, .. }) if models.contains_key("m1")));

        // 空目录整份替换旧缓存，不残留旧条目。
        store_cached_catalog(url, "sk-key-a", HashMap::new());
        match lookup_cached_catalog(url, "sk-key-a") {
            Some(CatalogLookup::Ready { models, .. }) => assert!(models.is_empty(), "旧条目不应残留：{models:?}"),
            _ => panic!("空目录应写入并替换旧缓存"),
        }
    }

    #[test]
    fn redirect_policy_allows_same_origin_and_default_port_http_to_https_upgrade_only() {
        let parse = |s: &str| url::Url::parse(s).unwrap();
        // 同源、同主机默认端口 http->https 升级允许跟随。
        assert!(allow_models_redirect(
            &parse("http://api.example.com/v1/models"),
            &parse("https://api.example.com/v1/models"),
        ));
        assert!(allow_models_redirect(
            &parse("http://API.EXAMPLE.COM:80/v1/models"),
            &parse("https://api.example.com:443/v2/models"),
        ));
        assert!(allow_models_redirect(
            &parse("https://api.example.com/v1/models"),
            &parse("https://api.example.com/v2/models"),
        ));

        // 跨主机、跨非默认端口、https->http 降级一律停下。
        assert!(!allow_models_redirect(
            &parse("http://api.example.com/v1/models"),
            &parse("https://other.example.com/v1/models"),
        ));
        assert!(!allow_models_redirect(
            &parse("https://api.example.com/v1/models"),
            &parse("http://api.example.com/v1/models"),
        ));
        assert!(!allow_models_redirect(
            &parse("http://api.example.com:8080/v1/models"),
            &parse("https://api.example.com/v1/models"),
        ));
        assert!(!allow_models_redirect(
            &parse("http://api.example.com/v1/models"),
            &parse("https://api.example.com:8443/v1/models"),
        ));
    }

    #[tokio::test]
    async fn failed_refresh_preserves_still_valid_ready_catalog_cache() {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let provider_url = format!("http://{addr}/v1/chat/completions");
        let models_url = format!("http://{addr}/v1/models");
        let api_key = "sk-preserve-ready";

        // 预置一条 70 秒前拉到的有效 Ready 目录（超过 60 秒刷新门槛、未满 10 分钟 TTL）。
        let mut initial = HashMap::new();
        initial.insert(
            "msg-model".into(),
            CatalogModel {
                id: "msg-model".into(),
                recommended_api: Some("messages".into()),
                apis: BTreeMap::from([("messages".into(), Some(format!("http://{addr}/anthropic/v1")))]),
                max_output_tokens: Some(8000),
                supports_temperature: Some(false),
            },
        );
        insert_cache_entry(
            catalog_cache_key(&models_url, api_key),
            CachedCatalog::Ready {
                models: initial,
                fetched_at: Instant::now() - Duration::from_secs(70),
                last_refresh_failed_at: None,
            },
        );

        // 服务器只预期收到 1 次 /models 刷新请求并返回 500。
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut buf = vec![0u8; 4096];
            let _ = stream.read(&mut buf);
            let _ = stream.write_all(b"HTTP/1.1 500 Internal Server Error\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}");
        });

        // 1. 查目录里没有的新模型触发刷新，刷新失败返回 None（由调用方按地址回退）。
        assert_eq!(
            resolve_catalog_route(&provider_url, api_key, "127.0.0.1", "unknown-model", Duration::from_secs(2)).await,
            None
        );
        server.join().unwrap();

        // 2. 未过期的 Ready 目录必须保留：已知的 messages 模型仍能命中缓存走 Messages，且不触发网络请求。
        let known = resolve_catalog_route(&provider_url, api_key, "127.0.0.1", "msg-model", Duration::from_secs(2)).await;
        assert!(
            matches!(known, Some(CatalogResolution::Route(ref r)) if r.protocol == Protocol::Messages),
            "刷新失败不应冲掉未过期的 Ready 目录：{known:?}"
        );

        // 3. 冷却期内再查未知模型也不重复打失败的 /models，直接返回 NotFound 回退按地址发。
        assert_eq!(
            resolve_catalog_route(&provider_url, api_key, "127.0.0.1", "unknown-model", Duration::from_secs(2)).await,
            Some(CatalogResolution::NotFound)
        );
    }

    #[tokio::test]
    async fn catalog_lookup_uses_same_key_scoped_cache_as_models_fetch_and_negative_caches_unreachable() {
        // 1. 同一 URL 下换 Key 会分别查目录，且不共用旧 Key 缓存。
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let provider_url = format!("http://{addr}/v1/chat/completions");
        let models_url = format!("http://{addr}/v1/models");
        let reply_a = json!({
            "data": [{
                "id": "m1",
                "api": { "messages": { "base_url": format!("http://{addr}/anthropic/v1") } },
                "recommended_api": "messages"
            }]
        })
        .to_string();
        let reply_b = json!({
            "data": [{
                "id": "m1",
                "api": { "chat-completions": { "base_url": format!("http://{addr}/openai/v1") } },
                "recommended_api": "chat-completions"
            }]
        })
        .to_string();
        let server = std::thread::spawn(move || {
            for body in [reply_a, reply_b] {
                let (mut stream, _) = listener.accept().unwrap();
                let mut buf = vec![0u8; 4096];
                let _ = stream.read(&mut buf);
                let payload = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = stream.write_all(payload.as_bytes());
            }
        });

        // 设置页（OpenCode Go 目录路线）用 key-a 拉模型列表，应写入 (models_url, hash(key-a)) 缓存。
        let list = fetch_model_list_with_protocol_and_timeout(
            &models_url,
            "sk-key-a",
            "127.0.0.1",
            Protocol::ChatCompletions,
            true,
            Duration::from_secs(5),
        )
        .await
        .unwrap();
        assert_eq!(list.models, vec!["m1".to_string()]);
        // 发请求用 key-a 命中上面写入的缓存（不发新请求），得到 Messages。
        let route_a = resolve_catalog_route(&provider_url, "sk-key-a", "127.0.0.1", "m1", Duration::from_secs(5)).await;
        assert!(matches!(route_a, Some(CatalogResolution::Route(r)) if r.protocol == Protocol::Messages));
        // 换成 key-b 不复用 key-a 的缓存，重新查目录得到 ChatCompletions。
        let route_b = resolve_catalog_route(&provider_url, "sk-key-b", "127.0.0.1", "m1", Duration::from_secs(5)).await;
        assert!(matches!(route_b, Some(CatalogResolution::Route(r)) if r.protocol == Protocol::ChatCompletions));
        server.join().unwrap();

        // 2. 目录端口连不上时返回 None 并负缓存（后续 60 秒内直接返回 None）。
        let closed = TcpListener::bind("127.0.0.1:0").unwrap();
        let closed_addr = closed.local_addr().unwrap();
        drop(closed);
        let dead_url = format!("http://{closed_addr}/v1/chat/completions");
        let dead_models = format!("http://{closed_addr}/v1/models");
        assert_eq!(
            resolve_catalog_route(&dead_url, "sk-dead", "127.0.0.1", "m1", Duration::from_secs(2)).await,
            None
        );
        assert!(matches!(lookup_cached_catalog(&dead_models, "sk-dead"), Some(CatalogLookup::Failed)));
    }
}

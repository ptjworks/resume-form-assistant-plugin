//! 社区远端开关（#606）。
//!
//! 账号和在线社区能不能用，由我们在 Cloudflare 上的一个只回布尔值的小 Worker 说了算
//! （`services/platform-switch/`）。这里负责读它、缓存它、把结果交给 `PlatformAccount`：
//!
//! - 只有设备本地联网选择允许后才查询远端；允许期间可复用可信的本地缓存。
//! - 没有可信缓存、缓存过期或收到不合规响应时关闸；暂时连接失败只保留原有有效缓存。
//! - 缓存 24 小时，从最后一次**成功**读取算起，失败不续期；运行中每 12 小时刷新，
//!   失败后 15 分钟重试、逐次退避到最长 12 小时。
//! - 请求只是一个没有参数、没有 Cookie、没有自定义 UA 的 GET；不带版本、系统和安装编号。
//!   版本只用来在本机选 `stable` 还是 `beta` 那一栏。
//! - 文档里只认布尔值。地址和密钥是编进安装包的，开关改不了它们。

use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use reqwest::{Client, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use url::Url;
use crate::platform_network::{Choice, NetworkGate};

/// TODO(#606)：子域名待维护者确认。改这里要同步改 `services/platform-switch/wrangler.jsonc`
/// 的 `routes`（`switch_url_matches_the_worker_config` 测试会对。）
pub const SWITCH_URL: &str = "https://switch.19991107.xyz/v1/switch";
/// 有效值变化时发给前端的事件。载荷是 [`Flags`]，前端不直接信它，而是重新读 `platform_account_config`。
pub const EVENT: &str = "platform-switch-changed";

const FILE_NAME: &str = "platform-switch.json";
const MAX_BODY_BYTES: usize = 1024;
/// 缓存文件比响应体多一层包装，给个宽松的上限，超了当作坏文件。
const MAX_CACHE_FILE_BYTES: u64 = 4096;
const CACHE_TTL_SECONDS: u64 = 24 * 60 * 60;
const REFRESH_SECONDS: u64 = 12 * 60 * 60;
const RETRY_FIRST_SECONDS: u64 = 15 * 60;
const TOTAL_TIMEOUT: Duration = Duration::from_secs(10);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);

/// 当前版本在本机算出来的有效值。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub struct Flags {
    pub account: bool,
    pub community: bool,
}

impl Flags {
    pub const OFF: Flags = Flags {
        account: false,
        community: false,
    };
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Channel {
    Stable,
    Beta,
}

/// 版本号带 `-beta.N`（N 从 1 起、不带前导零）才算测试版；拿不准一律按稳定版。
pub fn channel_for(version: &str) -> Channel {
    let digits = |text: &str| !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit());
    let Some((core, pre)) = version.split_once('-') else {
        return Channel::Stable;
    };
    let core_ok = {
        let parts: Vec<&str> = core.split('.').collect();
        parts.len() == 3 && parts.iter().all(|part| digits(part))
    };
    let beta_ok = pre
        .strip_prefix("beta.")
        .is_some_and(|n| digits(n) && !n.starts_with('0'));
    if core_ok && beta_ok {
        Channel::Beta
    } else {
        Channel::Stable
    }
}

pub fn build_channel() -> Channel {
    channel_for(env!("CARGO_PKG_VERSION"))
}

/// 严格解析一份开关文档，规则和 `services/platform-switch/src/index.mjs` 的 `parseSwitch`
/// 一致（两边共用 `services/platform-switch/fixtures/cases.json`）：
/// ≤1 KB、必须是 JSON、`v == 1`；`account`、`community` 各是一个带布尔 `stable` 的对象；
/// 测试版读 `beta`，缺了跟随 `stable`；多余字段忽略。社区开着而账号关着，按两者都关处理。
pub fn parse(body: &[u8], channel: Channel) -> Option<Flags> {
    if body.len() > MAX_BODY_BYTES {
        return None;
    }
    let doc: Value = serde_json::from_slice(body).ok()?;
    if doc.get("v")?.as_u64()? != 1 {
        return None;
    }
    let pick = |name: &str| -> Option<bool> {
        let part = doc.get(name)?.as_object()?;
        let stable = part.get("stable")?.as_bool()?;
        match (channel, part.get("beta")) {
            (Channel::Stable, _) | (Channel::Beta, None) => Some(stable),
            (Channel::Beta, Some(beta)) => beta.as_bool(),
        }
    };
    let (account, community) = (pick("account")?, pick("community")?);
    Some(if community && !account {
        Flags::OFF
    } else {
        Flags { account, community }
    })
}

pub type Clock = Arc<dyn Fn() -> u64 + Send + Sync>;

pub fn system_clock() -> Clock {
    Arc::new(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs()
    })
}

#[derive(Clone, Copy)]
struct Cached {
    fetched_at: u64,
    flags: Flags,
}

#[derive(Serialize, Deserialize)]
struct CacheFile {
    fetched_at: u64,
    /// 原样存响应体，读出来时再走一遍严格解析。
    body: String,
}

enum Mode {
    /// 没有任何来源：一直是关。
    Off,
    /// 仅调试构建：环境变量直接指定，不联网。
    Forced(Flags),
    /// 从线上读，本地缓存兜底。
    Remote,
}

struct Inner {
    mode: Mode,
    channel: Channel,
    clock: Clock,
    cache_path: Option<PathBuf>,
    cached: RwLock<Option<Cached>>,
    attempted: AtomicBool,
    account_generation: AtomicU64,
    community_generation: AtomicU64,
}

/// 共享的开关状态。`Clone` 只复制句柄。
#[derive(Clone)]
pub struct PlatformSwitch {
    inner: Arc<Inner>,
}

fn cache_valid(cached: &Cached, now: u64) -> bool {
    cached.fetched_at <= now && now - cached.fetched_at < CACHE_TTL_SECONDS
}

impl PlatformSwitch {
    fn new(mode: Mode, channel: Channel, clock: Clock, cache_path: Option<PathBuf>) -> Self {
        Self {
            inner: Arc::new(Inner {
                mode,
                channel,
                clock,
                cache_path,
                cached: RwLock::new(None),
                attempted: AtomicBool::new(false),
                account_generation: AtomicU64::new(0),
                community_generation: AtomicU64::new(0),
            }),
        }
    }

    pub fn off() -> Self {
        Self::new(Mode::Off, Channel::Stable, system_clock(), None)
    }

    pub fn forced(flags: Flags) -> Self {
        Self::new(Mode::Forced(flags), Channel::Stable, system_clock(), None)
    }

    /// 从线上读。立刻同步读一次缓存文件（毫秒级），读不出可用的就是关。
    pub fn remote(channel: Channel, clock: Clock, data_root: Option<&Path>) -> Self {
        let switch = Self::new(
            Mode::Remote,
            channel,
            clock,
            data_root.map(|root| root.join(FILE_NAME)),
        );
        if let Some(cached) = switch.load_cache() {
            *switch.inner.cached.write().unwrap_or_else(|e| e.into_inner()) = Some(cached);
        }
        switch
    }

    pub fn is_remote(&self) -> bool {
        matches!(self.inner.mode, Mode::Remote)
    }

    pub fn generation(&self, community: bool) -> u64 {
        if community { &self.inner.community_generation } else { &self.inner.account_generation }.load(Ordering::Acquire)
    }

    pub fn check_pending(&self) -> bool {
        self.is_remote() && !self.inner.attempted.load(Ordering::Acquire)
    }

    /// A new device choice must get its own remote result. Old cached flags
    /// never grant permission on their own.
    pub fn invalidate(&self) {
        let mut cached = self.inner.cached.write().unwrap_or_else(|e| e.into_inner());
        *cached = None;
        self.inner.account_generation.fetch_add(1, Ordering::AcqRel);
        self.inner.community_generation.fetch_add(1, Ordering::AcqRel);
        drop(cached);
        self.inner.attempted.store(false, Ordering::Release);
        if let Some(path) = self.inner.cache_path.as_ref() {
            if std::fs::remove_file(path).is_err() && std::fs::symlink_metadata(path).is_ok_and(|metadata| metadata.file_type().is_file()) {
                let _ = std::fs::OpenOptions::new().write(true).truncate(true).open(path).and_then(|file| file.sync_all());
            }
        }
    }

    fn now(&self) -> u64 {
        (self.inner.clock)()
    }

    fn load_cache(&self) -> Option<Cached> {
        let path = self.inner.cache_path.as_ref()?;
        if !std::fs::symlink_metadata(path).ok()?.file_type().is_file() { return None; }
        let file = std::fs::OpenOptions::new().read(true).write(true).open(path).ok()?;
        if file.metadata().ok()?.len() > MAX_CACHE_FILE_BYTES {
            return None;
        }
        let record: CacheFile = serde_json::from_reader(file).ok()?;
        let cached = Cached {
            fetched_at: record.fetched_at,
            flags: parse(record.body.as_bytes(), self.inner.channel)?,
        };
        cache_valid(&cached, self.now()).then_some(cached)
    }

    fn save_cache(&self, fetched_at: u64, body: &[u8]) {
        let (Some(path), Ok(body)) = (self.inner.cache_path.as_ref(), std::str::from_utf8(body)) else {
            return;
        };
        let Ok(text) = serde_json::to_string(&CacheFile {
            fetched_at,
            body: body.to_owned(),
        }) else {
            return;
        };
        // 写不进去只是下次启动没有缓存，不影响这次运行。
        let tmp = path.with_extension("json.tmp");
        if std::fs::write(&tmp, text).is_ok() && std::fs::rename(&tmp, path).is_err() {
            let _ = std::fs::remove_file(&tmp);
        }
    }

    /// 现在的有效值。每次调用都按当前时间判断缓存有没有过期，不靠定时器。
    pub fn flags(&self) -> Flags {
        match &self.inner.mode {
            Mode::Off => Flags::OFF,
            Mode::Forced(flags) => *flags,
            Mode::Remote => {
                let now = self.now();
                self.inner
                    .cached
                    .read()
                    .unwrap_or_else(|e| e.into_inner())
                    .filter(|cached| cache_valid(cached, now))
                    .map_or(Flags::OFF, |cached| cached.flags)
            }
        }
    }

    pub fn account_enabled(&self) -> bool {
        self.flags().account
    }

    pub fn community_enabled(&self) -> bool {
        let flags = self.flags();
        flags.account && flags.community
    }

    /// 缓存里的「开」还能撑多少秒；现在是关就返回 `None`。给刷新循环用，到点要发一次变化事件。
    pub fn seconds_until_expiry(&self) -> Option<u64> {
        if !self.is_remote() {
            return None;
        }
        let now = self.now();
        let cached = (*self.inner.cached.read().unwrap_or_else(|e| e.into_inner()))?;
        (cache_valid(&cached, now) && cached.flags != Flags::OFF)
            .then(|| CACHE_TTL_SECONDS - (now - cached.fetched_at))
    }

    /// 收下一份响应体。合规才生效（并覆盖缓存，不管是开是关），返回是否合规。
    pub fn apply(&self, body: &[u8]) -> bool {
        if !self.is_remote() {
            return false;
        }
        let Some(flags) = parse(body, self.inner.channel) else {
            self.invalidate();
            return false;
        };
        let fetched_at = self.now();
        let mut cached = self.inner.cached.write().unwrap_or_else(|e| e.into_inner());
        let previous = cached.filter(|value| cache_valid(value, fetched_at)).map_or(Flags::OFF, |value| value.flags);
        if previous.account != flags.account { self.inner.account_generation.fetch_add(1, Ordering::AcqRel); }
        if (previous.account && previous.community) != (flags.account && flags.community) {
            self.inner.community_generation.fetch_add(1, Ordering::AcqRel);
        }
        *cached = Some(Cached { fetched_at, flags });
        drop(cached);
        self.save_cache(fetched_at, body);
        true
    }

    /// 暂时无法连接时，保留有效期内已有的可信缓存。收到的不合规响应立刻关闸。
    fn accept_fetch(&self, result: FetchResult) -> bool {
        match result {
            FetchResult::Body(body) => self.apply(&body),
            FetchResult::Untrusted => { self.invalidate(); false },
            FetchResult::TransportFailure => false,
        }
    }

    #[cfg(test)]
    pub async fn refresh(&self, client: &Client, url: &Url) -> bool {
        self.accept_fetch(fetch_body(client, url).await)
    }
}

/// 不跟随重定向、不带 Cookie、不设 UA；总共 10 秒，连接 5 秒。
pub fn build_client(total: Duration, connect: Duration) -> Option<Client> {
    Client::builder()
        .timeout(total)
        .connect_timeout(connect)
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .ok()
}

pub fn default_client() -> Option<Client> {
    build_client(TOTAL_TIMEOUT, CONNECT_TIMEOUT)
}

enum FetchResult { Body(Vec<u8>), Untrusted, TransportFailure }

async fn fetch_body(client: &Client, url: &Url) -> FetchResult {
    let Ok(mut response) = client.get(url.clone()).send().await else { return FetchResult::TransportFailure; };
    if response.status() != StatusCode::OK || response.content_length().is_some_and(|length| length > MAX_BODY_BYTES as u64) {
        return FetchResult::Untrusted;
    }
    let mut body = Vec::new();
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if body.len() + chunk.len() <= MAX_BODY_BYTES => body.extend_from_slice(&chunk),
            Ok(None) => return FetchResult::Body(body),
            _ => return FetchResult::Untrusted,
        }
    }
}

/// 调试用的覆盖地址：本机 http，或带域名的 https。不带账号密码、查询和锚点。
pub fn debug_override_url(raw: &str) -> Option<Url> {
    let url = Url::parse(raw).ok()?;
    let host = url.host_str()?;
    let local = matches!(host, "localhost" | "127.0.0.1" | "[::1]");
    let scheme_ok = url.scheme() == "https" || (url.scheme() == "http" && local);
    (scheme_ok
        && url.username().is_empty()
        && url.password().is_none()
        && url.query().is_none()
        && url.fragment().is_none())
    .then_some(url)
}

/// 第 `failures` 次连续失败之后等多久重试：15 分钟起，每次翻倍，最长 12 小时。
pub fn retry_delay(failures: u32) -> u64 {
    let doublings = failures.saturating_sub(1).min(8);
    (RETRY_FIRST_SECONDS << doublings).min(REFRESH_SECONDS)
}

/// 在 `base` 上下浮动 10%。`unit` 取 -1..=1。
pub fn jittered(base: u64, unit: f64) -> u64 {
    let unit = unit.clamp(-1.0, 1.0);
    (base as f64 * (1.0 + 0.1 * unit)).round() as u64
}

fn random_unit() -> f64 {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .subsec_nanos();
    f64::from(nanos) / 1e9 * 2.0 - 1.0
}

/// 只在有效值真的变了的时候给出新值。
pub struct Announcer {
    last: Flags,
}

impl Announcer {
    pub fn new(initial: Flags) -> Self {
        Self { last: initial }
    }

    pub fn changed(&mut self, now: Flags) -> Option<Flags> {
        (now != self.last).then(|| {
            self.last = now;
            now
        })
    }
}

async fn wait(switch: &PlatformSwitch, delay: u64, announcer: &mut Announcer, emit: &impl Fn(Flags)) {
    let mut left = delay;
    while left > 0 {
        // 缓存里的「开」到期时要醒一次，让前端知道它变成了关。
        let step = match switch.seconds_until_expiry() {
            Some(remaining) => left.min(remaining + 1),
            None => left,
        }
        .max(1);
        tokio::time::sleep(Duration::from_secs(step)).await;
        left = left.saturating_sub(step);
        if let Some(flags) = announcer.changed(switch.flags()) {
            emit(flags);
        }
    }
}

/// 后台刷新循环：启动后立刻读一次，之后每 12 小时（±10%）读一次，失败按退避重试。
#[cfg(test)]
pub async fn run(switch: PlatformSwitch, client: Client, url: Url, emit: impl Fn(Flags)) {
    let mut announcer = Announcer::new(switch.flags());
    let mut failures = 0u32;
    loop {
        let ok = switch.refresh(&client, &url).await;
        failures = if ok { 0 } else { failures.saturating_add(1) };
        if let Some(flags) = announcer.changed(switch.flags()) {
            emit(flags);
        }
        let delay = if ok {
            jittered(REFRESH_SECONDS, random_unit())
        } else {
            retry_delay(failures)
        };
        wait(&switch, delay, &mut announcer, &emit).await;
    }
}

// Production loop waits indefinitely without polling any network when off.
// Every consent generation gets a fresh first attempt and its own retry cycle.
pub async fn run_authorized(
    switch: PlatformSwitch,
    gate: NetworkGate,
    client: Client,
    url: Url,
    emit: impl Fn(Flags),
) {
    loop {
        let permit = gate.wait_for_choice().await;
        let mut announcer = Announcer::new(switch.flags());
        let mut failures = 0u32;
        let mut first = true;
        let emit_current = |flags: Flags| {
            let _ = permit.with_current(|| emit(Flags {
                account: flags.account,
                community: flags.community && permit.choice() == Choice::Online,
            }));
        };
        loop {
            let Some(body) = permit.run(fetch_body(&client, &url)).await else {
                break;
            };
            let Some(ok) = permit.with_current(|| {
                let ok = switch.accept_fetch(body);
                switch.inner.attempted.store(true, Ordering::Release);
                ok
            }) else {
                break;
            };
            failures = if ok { 0 } else { failures.saturating_add(1) };
            if let Some(flags) = announcer.changed(switch.flags()) {
                emit_current(flags);
            } else if first {
                // Also notify a local UI waiting on the initial check when
                // the server says all-off or is unreachable.
                emit_current(switch.flags());
            }
            first = false;
            let delay = if ok {
                jittered(REFRESH_SECONDS, random_unit())
            } else {
                retry_delay(failures)
            };
            if permit.run(wait(&switch, delay, &mut announcer, &emit_current)).await.is_none() {
                break;
            }
        }
    }
}

/// 启动只等待本机联网选择的循环，允许时才发 [`EVENT`] 和网络请求。
pub fn spawn(app: tauri::AppHandle, switch: PlatformSwitch, gate: NetworkGate, url: Url) {
    use tauri::Emitter;
    let Some(client) = default_client() else {
        return;
    };
    tauri::async_runtime::spawn(run_authorized(switch, gate, client, url, move |flags| {
        let _ = app.emit(EVENT, flags);
    }));
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::Mutex;

    const CASES: &str = include_str!("../../../services/platform-switch/fixtures/cases.json");
    const ON: &str =
        r#"{"v":1,"account":{"stable":true,"beta":true},"community":{"stable":true,"beta":true}}"#;
    const OFF: &str =
        r#"{"v":1,"account":{"stable":false,"beta":false},"community":{"stable":false,"beta":false}}"#;
    const T0: u64 = 1_800_000_000;

    fn clock(start: u64) -> (Arc<AtomicU64>, Clock) {
        let time = Arc::new(AtomicU64::new(start));
        let shared = Arc::clone(&time);
        (time, Arc::new(move || shared.load(Ordering::SeqCst)))
    }

    fn remote(dir: Option<&Path>, now: &Clock) -> PlatformSwitch {
        PlatformSwitch::remote(Channel::Stable, Arc::clone(now), dir)
    }

    fn all_on() -> Flags {
        Flags {
            account: true,
            community: true,
        }
    }

    #[test]
    fn channel_follows_beta_suffix_and_defaults_to_stable() {
        for (version, expected) in [
            ("0.5.3", Channel::Stable),
            ("0.5.3-beta.1", Channel::Beta),
            ("0.5.3-beta.12", Channel::Beta),
            ("10.20.30-beta.9", Channel::Beta),
            ("0.5.3-beta.0", Channel::Stable),
            ("0.5.3-beta.01", Channel::Stable),
            ("0.5.3-beta", Channel::Stable),
            ("0.5.3-beta.", Channel::Stable),
            ("0.5.3-beta.1+build", Channel::Stable),
            ("0.5.3-beta.1.2", Channel::Stable),
            ("0.5.3-rc.1", Channel::Stable),
            ("0.5.3-Beta.1", Channel::Stable),
            ("0.5-beta.1", Channel::Stable),
            ("0.5.3.1-beta.1", Channel::Stable),
            ("x.y.z-beta.1", Channel::Stable),
            ("beta.1", Channel::Stable),
            ("-beta.1", Channel::Stable),
            ("", Channel::Stable),
        ] {
            assert_eq!(channel_for(version), expected, "{version}");
        }
        // 当前构建的版本号本身必须读得出渠道（不会 panic）。
        let _ = build_channel();
    }

    fn fixture_body(body: &str) -> String {
        body.replace("@@PAD1024@@", &"x".repeat(1024))
    }

    fn expected(value: &Value) -> Option<Flags> {
        value.as_object().map(|flags| Flags {
            account: flags["account"].as_bool().unwrap(),
            community: flags["community"].as_bool().unwrap(),
        })
    }

    #[test]
    fn parse_follows_the_shared_fixtures_for_both_channels() {
        let cases: Vec<Value> = serde_json::from_str(CASES).unwrap();
        assert!(cases.len() > 20);
        for case in cases {
            let name = case["name"].as_str().unwrap();
            let body = fixture_body(case["body"].as_str().unwrap());
            assert_eq!(parse(body.as_bytes(), Channel::Stable), expected(&case["stable"]), "{name} (stable)");
            assert_eq!(parse(body.as_bytes(), Channel::Beta), expected(&case["beta"]), "{name} (beta)");
        }
    }

    #[test]
    fn parse_enforces_the_size_limit_exactly() {
        let base = r#"{"v":1,"account":{"stable":true},"community":{"stable":true}}"#;
        let exact = format!("{base}{}", " ".repeat(MAX_BODY_BYTES - base.len()));
        assert_eq!(exact.len(), MAX_BODY_BYTES);
        assert_eq!(parse(exact.as_bytes(), Channel::Stable), Some(all_on()));
        assert_eq!(parse(format!("{exact} ").as_bytes(), Channel::Stable), None);
    }

    #[test]
    fn parse_rejects_bytes_that_are_not_a_plain_json_document() {
        let ok = ON.as_bytes();
        assert!(parse(ok, Channel::Stable).is_some());
        let mut with_bom = vec![0xEF, 0xBB, 0xBF];
        with_bom.extend_from_slice(ok);
        assert_eq!(parse(&with_bom, Channel::Stable), None);
        let mut trailing = ok.to_vec();
        trailing.extend_from_slice(b" {}");
        assert_eq!(parse(&trailing, Channel::Stable), None);
        assert_eq!(parse(&[0xff, 0xfe, 0x00], Channel::Stable), None);
        assert_eq!(parse(b"", Channel::Stable), None);
    }

    #[test]
    fn an_empty_switch_is_off_and_cannot_be_applied() {
        assert_eq!(PlatformSwitch::off().flags(), Flags::OFF);
        assert!(!PlatformSwitch::off().apply(ON.as_bytes()));
        assert_eq!(PlatformSwitch::off().flags(), Flags::OFF);
        assert_eq!(PlatformSwitch::forced(all_on()).flags(), all_on());
        assert!(PlatformSwitch::forced(all_on()).community_enabled());
    }

    #[test]
    fn without_a_cache_the_switch_is_off() {
        let dir = tempfile::tempdir().unwrap();
        let (_, now) = clock(T0);
        let switch = remote(Some(dir.path()), &now);
        assert_eq!(switch.flags(), Flags::OFF);
        assert_eq!(switch.seconds_until_expiry(), None);
        assert!(!switch.community_enabled());
    }

    #[test]
    fn a_fetched_document_is_cached_and_survives_a_restart() {
        let dir = tempfile::tempdir().unwrap();
        let (time, now) = clock(T0);
        let switch = remote(Some(dir.path()), &now);
        assert!(switch.apply(ON.as_bytes()));
        assert_eq!(switch.flags(), all_on());
        assert!(dir.path().join(FILE_NAME).exists());
        assert!(!dir.path().join("platform-switch.json.tmp").exists());

        time.store(T0 + 3600, Ordering::SeqCst);
        assert_eq!(remote(Some(dir.path()), &now).flags(), all_on());
    }

    #[test]
    fn the_cache_lasts_24_hours_from_the_last_success() {
        let dir = tempfile::tempdir().unwrap();
        let (time, now) = clock(T0);
        let switch = remote(Some(dir.path()), &now);
        assert!(switch.apply(ON.as_bytes()));
        time.store(T0 + CACHE_TTL_SECONDS - 1, Ordering::SeqCst);
        assert_eq!(switch.flags(), all_on());
        assert_eq!(switch.seconds_until_expiry(), Some(1));
        assert_eq!(remote(Some(dir.path()), &now).flags(), all_on());
        time.store(T0 + CACHE_TTL_SECONDS, Ordering::SeqCst);
        assert_eq!(switch.flags(), Flags::OFF);
        assert_eq!(switch.seconds_until_expiry(), None);
        assert_eq!(remote(Some(dir.path()), &now).flags(), Flags::OFF);
    }

    #[test]
    fn a_cache_stamped_in_the_future_counts_as_off() {
        let dir = tempfile::tempdir().unwrap();
        let (time, now) = clock(T0);
        let switch = remote(Some(dir.path()), &now);
        assert!(switch.apply(ON.as_bytes()));
        // 时钟被往回拨：缓存的时间戳比现在晚。
        time.store(T0 - 1, Ordering::SeqCst);
        assert_eq!(switch.flags(), Flags::OFF);
        assert_eq!(remote(Some(dir.path()), &now).flags(), Flags::OFF);
        assert_eq!(switch.seconds_until_expiry(), None);
    }

    #[test]
    fn broken_cache_files_count_as_off() {
        let (_, now) = clock(T0);
        let good = |body: &str| format!(r#"{{"fetched_at":{T0},"body":{}}}"#, serde_json::to_string(body).unwrap());
        for (name, text) in [
            ("garbage", "not json".to_owned()),
            ("empty", String::new()),
            ("no body", format!(r#"{{"fetched_at":{T0}}}"#)),
            ("body is not a document", good("{}")),
            ("body is not a boolean document", good(r#"{"v":1,"account":{"stable":1},"community":{"stable":0}}"#)),
            ("wrong version", good(r#"{"v":2,"account":{"stable":true},"community":{"stable":true}}"#)),
            ("too big", format!(r#"{{"fetched_at":{T0},"body":"{}"}}"#, "x".repeat(5000))),
        ] {
            let dir = tempfile::tempdir().unwrap();
            std::fs::write(dir.path().join(FILE_NAME), text).unwrap();
            assert_eq!(remote(Some(dir.path()), &now).flags(), Flags::OFF, "{name}");
        }
        // 对照：同样的包装放进合规的文档就是开。
        let dir = tempfile::tempdir().unwrap();
        std::fs::write(dir.path().join(FILE_NAME), good(ON)).unwrap();
        assert_eq!(remote(Some(dir.path()), &now).flags(), all_on());
    }

    #[test]
    fn a_later_off_overrides_a_cached_on() {
        let dir = tempfile::tempdir().unwrap();
        let (time, now) = clock(T0);
        let switch = remote(Some(dir.path()), &now);
        assert!(switch.apply(ON.as_bytes()));
        time.store(T0 + 60, Ordering::SeqCst);
        assert!(switch.apply(OFF.as_bytes()));
        assert_eq!(switch.flags(), Flags::OFF);
        assert_eq!(remote(Some(dir.path()), &now).flags(), Flags::OFF);
    }

    #[test]
    fn an_untrusted_document_closes_and_retires_the_prior_cache() {
        let dir = tempfile::tempdir().unwrap();
        let (time, now) = clock(T0);
        let switch = remote(Some(dir.path()), &now);
        assert!(switch.apply(ON.as_bytes()));
        time.store(T0 + 20 * 3600, Ordering::SeqCst);
        for bad in [&b"nope"[..], b"{}", b"", b"{\"v\":2}"] {
            assert!(switch.apply(ON.as_bytes()));
            assert!(!switch.apply(bad));
            assert_eq!(switch.flags(), Flags::OFF);
            assert_eq!(remote(Some(dir.path()), &now).flags(), Flags::OFF);
        }
    }

    #[test]
    fn the_channel_picks_its_column_from_the_same_cache() {
        let body = r#"{"v":1,"account":{"stable":false,"beta":true},"community":{"stable":false,"beta":true}}"#;
        let (_, now) = clock(T0);
        let stable = PlatformSwitch::remote(Channel::Stable, Arc::clone(&now), None);
        let beta = PlatformSwitch::remote(Channel::Beta, Arc::clone(&now), None);
        assert!(stable.apply(body.as_bytes()) && beta.apply(body.as_bytes()));
        assert_eq!(stable.flags(), Flags::OFF);
        assert_eq!(beta.flags(), all_on());
    }

    #[test]
    fn community_without_account_is_treated_as_both_off() {
        let (_, now) = clock(T0);
        let switch = remote(None, &now);
        assert!(switch.apply(
            br#"{"v":1,"account":{"stable":false},"community":{"stable":true}}"#
        ));
        assert_eq!(switch.flags(), Flags::OFF);
        assert!(switch.apply(
            br#"{"v":1,"account":{"stable":true},"community":{"stable":false}}"#
        ));
        assert!(switch.account_enabled() && !switch.community_enabled());
    }

    #[test]
    fn announcer_speaks_only_when_the_value_changes() {
        let mut announcer = Announcer::new(Flags::OFF);
        assert_eq!(announcer.changed(Flags::OFF), None);
        assert_eq!(announcer.changed(all_on()), Some(all_on()));
        assert_eq!(announcer.changed(all_on()), None);
        assert_eq!(announcer.changed(Flags::OFF), Some(Flags::OFF));
        assert_eq!(announcer.changed(Flags::OFF), None);
    }

    #[test]
    fn expiry_is_announced_as_a_change() {
        let (time, now) = clock(T0);
        let switch = remote(None, &now);
        assert!(switch.apply(ON.as_bytes()));
        let mut announcer = Announcer::new(Flags::OFF);
        assert_eq!(announcer.changed(switch.flags()), Some(all_on()));
        time.store(T0 + CACHE_TTL_SECONDS + 1, Ordering::SeqCst);
        assert_eq!(announcer.changed(switch.flags()), Some(Flags::OFF));
    }

    #[test]
    fn retry_backs_off_from_15_minutes_to_12_hours() {
        let expected = [
            (1, 900),
            (2, 1800),
            (3, 3600),
            (4, 7200),
            (5, 14400),
            (6, 28800),
            (7, 43200),
            (8, 43200),
            (1000, 43200),
        ];
        for (failures, seconds) in expected {
            assert_eq!(retry_delay(failures), seconds, "{failures}");
        }
        assert_eq!(retry_delay(0), 900);
    }

    #[test]
    fn jitter_stays_within_ten_percent() {
        assert_eq!(jittered(1000, 0.0), 1000);
        assert_eq!(jittered(1000, 1.0), 1100);
        assert_eq!(jittered(1000, -1.0), 900);
        assert_eq!(jittered(1000, 5.0), 1100);
        assert_eq!(jittered(1000, -5.0), 900);
        for _ in 0..50 {
            let value = jittered(REFRESH_SECONDS, random_unit());
            assert!((REFRESH_SECONDS * 9 / 10..=REFRESH_SECONDS * 11 / 10).contains(&value));
        }
    }

    #[test]
    fn debug_override_urls_are_local_http_or_https() {
        for ok in [
            "http://127.0.0.1:8123/v1/switch",
            "http://localhost:8123/x",
            "http://[::1]:9/x",
            "https://example.test/v1/switch",
        ] {
            assert!(debug_override_url(ok).is_some(), "{ok}");
        }
        for bad in [
            "http://example.test/x",
            "ftp://localhost/x",
            "https://user:pw@example.test/x",
            "https://example.test/x?id=1",
            "https://example.test/x#frag",
            "file:///etc/passwd",
            "not a url",
            "",
        ] {
            assert!(debug_override_url(bad).is_none(), "{bad}");
        }
    }

    #[test]
    fn switch_url_is_the_fixed_https_endpoint_and_matches_the_worker() {
        let url = Url::parse(SWITCH_URL).unwrap();
        assert_eq!(url.scheme(), "https");
        assert!(url.username().is_empty() && url.password().is_none());
        assert!(url.query().is_none() && url.fragment().is_none() && url.port().is_none());
        let config = include_str!("../../../services/platform-switch/wrangler.jsonc");
        assert!(
            config.contains(&format!(r#""pattern": "{}""#, url.host_str().unwrap())),
            "wrangler.jsonc routes 里没有 {}",
            url.host_str().unwrap()
        );
        let worker = include_str!("../../../services/platform-switch/src/index.mjs");
        assert!(worker.contains(&format!(r#"SWITCH_PATH = "{}""#, url.path())));
    }

    // ---- 联网：本机假服务 ----

    /// 起一个只接一次连接的假服务，返回地址和它收到的请求原文。
    fn serve_once(reply: Vec<u8>) -> (Url, std::thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/v1/switch", listener.local_addr().unwrap())).unwrap();
        let handle = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = Vec::new();
            let mut buffer = [0u8; 1024];
            while !request.windows(4).any(|window| window == b"\r\n\r\n") {
                let read = stream.read(&mut buffer).unwrap_or(0);
                if read == 0 {
                    break;
                }
                request.extend_from_slice(&buffer[..read]);
            }
            let _ = stream.write_all(&reply);
            let _ = stream.flush();
            String::from_utf8_lossy(&request).into_owned()
        });
        (url, handle)
    }

    fn http(status: &str, extra: &str, body: &[u8]) -> Vec<u8> {
        let mut reply = format!(
            "HTTP/1.1 {status}\r\n{extra}content-length: {}\r\nconnection: close\r\n\r\n",
            body.len()
        )
        .into_bytes();
        reply.extend_from_slice(body);
        reply
    }

    fn client() -> Client {
        build_client(Duration::from_secs(5), Duration::from_secs(2)).unwrap()
    }

    #[tokio::test]
    #[ignore = "run with node services/platform-switch/scripts/desktop-rehearsal.mjs"]
    async fn worker_beta_rollout() {
        let port: u16 = std::env::var("LOCAL_SWITCH_PORT").unwrap().parse().unwrap();
        let url = Url::parse(&format!("http://127.0.0.1:{port}/v1/switch")).unwrap();
        let client = client();
        let (_, now) = clock(T0);
        let dir = tempfile::tempdir().unwrap();
        let beta_channel = channel_for("0.6.0-beta.1");
        let beta = PlatformSwitch::remote(beta_channel, Arc::clone(&now), Some(dir.path()));
        let stable = remote(None, &now);
        let account_only = Flags { account: true, community: false };
        // Default, account, both, community-only stop, both, full stop, both, invalid binding.
        for expected in [
            Flags::OFF, account_only, all_on(), account_only, all_on(), Flags::OFF, all_on(), Flags::OFF,
        ] {
            assert!(beta.refresh(&client, &url).await);
            assert!(stable.refresh(&client, &url).await);
            assert_eq!(stable.flags(), Flags::OFF);
            assert_eq!(beta.flags(), expected);
            let restarted = PlatformSwitch::remote(beta_channel, Arc::clone(&now), Some(dir.path()));
            assert_eq!(restarted.flags(), expected);
        }
    }

    #[tokio::test]
    async fn refresh_reads_a_good_document() {
        let (_, now) = clock(T0);
        let switch = remote(None, &now);
        let (url, server) = serve_once(http("200 OK", "content-type: application/json\r\n", ON.as_bytes()));
        assert!(switch.refresh(&client(), &url).await);
        assert_eq!(switch.flags(), all_on());
        let request = server.join().unwrap().to_ascii_lowercase();
        assert!(request.starts_with("get /v1/switch http/1.1"), "{request}");
        // 没有查询参数、没有 Cookie、没有自定义 UA、没有任何带标识的头。
        for forbidden in ["cookie:", "user-agent:", "authorization:", "referer:", "x-", "?"] {
            assert!(!request.contains(forbidden), "请求里不该有 {forbidden}：{request}");
        }
    }

    #[tokio::test]
    async fn received_untrusted_responses_close_previous_cache() {
        let (_, now) = clock(T0);
        let switch = remote(None, &now);
        assert!(switch.apply(ON.as_bytes()));
        let bad_replies = [
            http("404 Not Found", "", ON.as_bytes()),
            http("500 Internal Server Error", "", ON.as_bytes()),
            http("503 Service Unavailable", "", b""),
            http("204 No Content", "", b""),
            http("200 OK", "", b"<html>captive portal</html>"),
            http("200 OK", "", b"{}"),
            http("200 OK", "", OFF.replace("false", "\"no\"").as_bytes()),
        ];
        for reply in bad_replies {
            assert!(switch.apply(ON.as_bytes()));
            let (url, server) = serve_once(reply);
            assert!(!switch.refresh(&client(), &url).await);
            let _ = server.join();
            assert_eq!(switch.flags(), Flags::OFF);
        }
    }

    #[tokio::test]
    async fn refresh_does_not_follow_redirects() {
        let (_, now) = clock(T0);
        let switch = remote(None, &now);
        let (url, server) = serve_once(http("302 Found", "location: http://127.0.0.1:9/elsewhere\r\n", b""));
        assert!(!switch.refresh(&client(), &url).await);
        server.join().unwrap();
        assert_eq!(switch.flags(), Flags::OFF);
    }

    #[tokio::test]
    async fn refresh_rejects_oversized_bodies_with_or_without_a_length() {
        let (_, now) = clock(T0);
        let switch = remote(None, &now);
        let padded = format!(r#"{{"v":1,"account":{{"stable":true}},"community":{{"stable":true}},"p":"{}"}}"#, "x".repeat(2000));
        let (url, server) = serve_once(http("200 OK", "", padded.as_bytes()));
        assert!(!switch.refresh(&client(), &url).await);
        let _ = server.join();
        // 没有 content-length、连接关闭才算结束的响应：读到超限就停。
        let mut reply = b"HTTP/1.1 200 OK\r\nconnection: close\r\n\r\n".to_vec();
        reply.extend_from_slice(padded.as_bytes());
        let (url, server) = serve_once(reply);
        assert!(!switch.refresh(&client(), &url).await);
        let _ = server.join();
        assert_eq!(switch.flags(), Flags::OFF);
    }

    #[tokio::test]
    async fn transport_failure_preserves_only_the_existing_unexpired_cache() {
        let (time, now) = clock(T0);
        let switch = remote(None, &now);
        assert!(switch.apply(ON.as_bytes()));
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = Url::parse(&format!("http://{}/v1/switch", listener.local_addr().unwrap())).unwrap();
        let quick = build_client(Duration::from_millis(300), Duration::from_millis(300)).unwrap();
        let hold = std::thread::spawn(move || {
            let (stream, _) = listener.accept().unwrap();
            std::thread::sleep(Duration::from_millis(900));
            drop(stream);
        });
        assert!(!switch.refresh(&quick, &url).await);
        hold.join().unwrap();
        // 端口已经没人听，暂时连接失败不会延长之前的可信缓存。
        assert!(!switch.refresh(&quick, &url).await);
        time.store(T0 + CACHE_TTL_SECONDS - 1, Ordering::SeqCst);
        assert_eq!(switch.flags(), all_on());
        time.store(T0 + CACHE_TTL_SECONDS, Ordering::SeqCst);
        assert_eq!(switch.flags(), Flags::OFF);
    }

    #[tokio::test]
    async fn run_announces_changes_once_and_survives_failures() {
        let (_, now) = clock(T0);
        let switch = remote(None, &now);
        let events: Arc<Mutex<Vec<Flags>>> = Arc::default();
        let sink = Arc::clone(&events);
        let (url, server) = serve_once(http("200 OK", "", ON.as_bytes()));
        let task = tokio::spawn(run(switch.clone(), client(), url, move |flags| {
            sink.lock().unwrap().push(flags);
        }));
        // 不能在这里 join 假服务：测试跑在单线程运行时上，卡住线程就没人去跑刷新任务了。
        for _ in 0..100 {
            if !events.lock().unwrap().is_empty() {
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        task.abort();
        let _ = server.join();
        assert_eq!(*events.lock().unwrap(), vec![all_on()]);
        assert_eq!(switch.flags(), all_on());
    }
}

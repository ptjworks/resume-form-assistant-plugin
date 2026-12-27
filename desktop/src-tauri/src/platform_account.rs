use std::io::Cursor;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::{codecs::png::PngEncoder, imageops::FilterType, ImageDecoder, ImageEncoder};
use reqwest::{header::HeaderValue, Client, Method};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex;
use url::Url;

use crate::platform_switch::{self, Flags, PlatformSwitch};
use crate::platform_network::{Choice, NetworkGate, Permit};
use std::future::Future;

const ACCOUNT: &str = "/functions/v1/platform-account";
const DELETE: &str = "/functions/v1/platform-delete-account";
const MAX_AVATAR_INPUT: usize = 10 * 1024 * 1024;
pub const DISMISS_EVENT: &str = "platform-account-dismiss";

#[derive(Serialize)]
pub struct AccountConfig {
    enabled: bool,
    region: Option<String>,
    community_enabled: bool,
    configured: bool,
    ordinary_available: bool,
    network_choice: Choice,
    switch_pending: bool,
}

#[derive(Serialize)]
pub struct AccountError {
    code: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    word: Option<String>,
}

impl AccountError {
    const fn new(code: &'static str) -> Self {
        Self { code, word: None }
    }
}

type Result<T> = std::result::Result<T, AccountError>;

fn time_now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}

#[derive(Clone, Deserialize, Serialize)]
struct Session {
    access_token: String,
    refresh_token: String,
    #[serde(default)]
    expires_at: u64,
    #[serde(default)]
    expires_in: u64,
}

#[derive(Clone, Deserialize, Serialize)]
struct Profile {
    id: String,
    email: String,
    nickname: String,
    avatar_id: Option<String>,
    avatar_preset: Option<String>,
    banned: bool,
    deleting: bool,
    #[serde(default)]
    policy_confirmation_required: Option<bool>,
    #[serde(default)]
    policy_status: Option<String>,
}

#[derive(Deserialize)]
struct Challenge {
    challenge_id: String,
}

#[derive(Deserialize)]
struct Verified {
    proof: String,
}

struct Draft {
    id: uuid::Uuid,
    email: String,
    challenge: String,
    proof: Option<String>,
}

#[derive(Default)]
struct State {
    session: Option<Session>,
    profile: Option<Profile>,
    registration: Option<Draft>,
    deletion: Option<Draft>,
    credential_cleanup_pending: bool,
    network_generation: u64,
}

impl State {
    fn sync_network_generation(&mut self, generation: u64) {
        if self.network_generation != generation {
            self.network_generation = generation;
            self.profile = None;
            self.registration = None;
            self.deletion = None;
        }
    }

    fn forget_session(&mut self) {
        self.session = None;
        self.profile = None;
        self.deletion = None;
    }
}

pub struct PlatformAccount {
    remote: Option<Remote>,
    /// 账号和社区的开关。没有连接配置时（`remote` 为空）永远是关。
    switch: PlatformSwitch,
    /// 要从线上读开关时的地址；其余情况不联网。
    switch_url: Option<Url>,
    network: NetworkGate,
    state: Mutex<State>,
}

struct Remote {
    base: Url,
    key: HeaderValue,
    region: String,
    client: Client,
    #[cfg(test)]
    fixture_vault: Option<std::sync::Mutex<Option<Session>>>,
}

/// 打进安装包的正式项目：`platform-prod.json`。三项都空 = 还没建正式项目，
/// 正式构建就不挂载账号和社区。填的值全是公开的（项目地址和 publishable key），
/// 不放任何管理员密钥；`check-client-keys.mjs` 会扫这个文件。
const BUILTIN_CONFIG: &str = include_str!("../platform-prod.json");

#[derive(Deserialize, Default)]
#[serde(default)]
struct BuiltinConfig {
    url: String,
    publishable_key: String,
    region: String,
}

impl PlatformAccount {
    pub fn from_env() -> Self {
        let data_root = data_service::HostPaths::resolve().ok().map(|paths| paths.data_root);
        Self::build(
            cfg!(debug_assertions),
            |name| std::env::var(name).ok(),
            BUILTIN_CONFIG,
            data_root.as_deref(),
            platform_switch::system_clock(),
        )
    }

    /// 决定连不连、开关从哪来：
    /// - 调试构建：只认 `RESUME_PLATFORM_TEST_*`，拒绝内嵌正式 Supabase 项目的同一项目编号。
    ///   设了 `RESUME_PLATFORM_TEST_SWITCH_URL` 就从那个本机/测试地址读开关；
    ///   没设就由 `RESUME_PLATFORM_TEST_COMMUNITY=1` 直接决定，不联网。
    /// - 正式构建：忽略所有 `RESUME_PLATFORM_TEST_*`，只用 `platform-prod.json`；没填就不挂载。
    fn build(
        debug: bool,
        env: impl Fn(&str) -> Option<String>,
        builtin: &str,
        data_root: Option<&std::path::Path>,
        clock: platform_switch::Clock,
    ) -> Self {
        let remote_switch = || PlatformSwitch::remote(platform_switch::build_channel(), clock.clone(), data_root);
        let (remote, switch, switch_url) = if debug {
            let override_url = env("RESUME_PLATFORM_TEST_SWITCH_URL");
            let (switch, url) = match override_url.as_deref() {
                // 地址不合规就当作没有开关：关，不退回「强制开」。
                Some(raw) => match platform_switch::debug_override_url(raw) {
                    Some(url) => (remote_switch(), Some(url)),
                    None => (PlatformSwitch::off(), None),
                },
                None => (
                    PlatformSwitch::forced(Flags {
                        account: true,
                        community: env("RESUME_PLATFORM_TEST_COMMUNITY").as_deref() == Some("1"),
                    }),
                    None,
                ),
            };
            let remote = (|| {
                let url = env("RESUME_PLATFORM_TEST_URL")?;
                let key = env("RESUME_PLATFORM_TEST_PUBLISHABLE_KEY")?;
                let region = env("RESUME_PLATFORM_TEST_REGION");
                let remote = Remote::from_parts(&url, &key, region.as_deref(), true)?;
                // Compare the normalized host (the Supabase project reference), not the
                // URL string or key. A different port, case or trailing slash still names
                // the same hosted project. Local/test projects keep their existing rules.
                let production = serde_json::from_str::<Value>(builtin).ok()
                    .and_then(|config| Url::parse(config.get("url")?.as_str()?).ok());
                if remote.base.host_str().is_some_and(|host| {
                    host.ends_with(".supabase.co") && production.as_ref().and_then(Url::host_str) == Some(host)
                }) {
                    return None;
                }
                Some(remote)
            })();
            (remote, switch, url)
        } else {
            let config: BuiltinConfig = serde_json::from_str(builtin).unwrap_or_default();
            let remote = Remote::from_parts(&config.url, &config.publishable_key, Some(&config.region), false);
            match remote {
                Some(remote) => {
                    let url = Url::parse(platform_switch::SWITCH_URL).ok();
                    (Some(remote), remote_switch(), url)
                }
                None => (None, PlatformSwitch::off(), None),
            }
        };
        // 没有连接配置就没有可开关的东西：既不联网也不挂载。
        let (switch, switch_url) = if remote.is_some() {
            (switch, switch_url)
        } else {
            (PlatformSwitch::off(), None)
        };
        let scope = remote.as_ref().map(|remote| {
            format!("{}|{}|{}|{}", debug, remote.base, remote.region,
                switch_url.as_ref().map(Url::as_str).unwrap_or("local-switch"))
        });
        let network = NetworkGate::new(data_root, scope, debug || env!("RESUME_PLATFORM_POLICY_APPROVED") == "1");
        if network.choice() == Choice::Off {
            switch.invalidate();
        }
        Self { remote, switch, switch_url, network, state: Mutex::new(State::default()) }
    }

    /// 在应用的异步运行时里起开关的后台刷新（只有从线上读开关时才会真的起）。
    pub fn start_switch(&self, app: &tauri::AppHandle) {
        if let Some(url) = self.switch_url.clone() {
            platform_switch::spawn(app.clone(), self.switch.clone(), self.network.clone(), url);
        }
    }

    fn config(&self) -> AccountConfig {
        AccountConfig {
            enabled: self.account_remote().is_ok(),
            region: self.remote.as_ref().map(|remote| remote.region.clone()),
            community_enabled: self.community_remote().is_ok(),
            configured: self.network.configured(),
            ordinary_available: self.network.ordinary_available(),
            network_choice: self.network.choice(),
            switch_pending: self.network.choice() != Choice::Off && self.switch.check_pending(),
        }
    }

    /// 账号相关入口的闸：没连接配置，或开关说账号关着，都是 `platform_unavailable`。
    fn account_remote(&self) -> Result<&Remote> {
        if self.network.choice() == Choice::Off {
            return Err(AccountError::new("network_opt_in_required"));
        }
        self.remote.as_ref().filter(|_| self.switch.account_enabled())
            .ok_or(AccountError::new("platform_unavailable"))
    }

    /// 社区入口的闸：开关要两项都开。读的是共享状态，运行中翻转立刻生效。
    fn community_remote(&self) -> Result<&Remote> {
        match self.network.choice() {
            Choice::Off => return Err(AccountError::new("network_opt_in_required")),
            Choice::Rights => return Err(AccountError::new("network_rights_only")),
            Choice::Online => {},
        }
        self.remote.as_ref().filter(|_| self.switch.community_enabled())
            .ok_or(AccountError::new("platform_unavailable"))
    }

    fn permit(&self) -> Result<Permit> {
        self.network.permit().ok_or(AccountError::new("network_opt_in_required"))
    }
}

struct AccessPermit {
    local: Permit,
    switch: PlatformSwitch,
    switch_generation: u64,
    community: bool,
}

impl AccessPermit {
    fn new(local: Permit, switch: PlatformSwitch, community: bool) -> Self {
        let switch_generation = switch.generation(community);
        Self { local, switch, switch_generation, community }
    }
    fn generation(&self) -> u64 {
        self.local.generation()
    }

    fn check(&self) -> Result<()> {
        if !self.local.current() {
            return Err(AccountError::new("network_opt_in_required"));
        }
        let enabled = if self.community {
            self.switch.community_enabled()
        } else {
            self.switch.account_enabled()
        };
        if !enabled || self.switch.generation(self.community) != self.switch_generation {
            return Err(AccountError::new("platform_unavailable"));
        }
        Ok(())
    }

    async fn run<T>(&self, work: impl Future<Output = T>) -> Result<T> {
        self.check()?;
        let result = self.local.run(work).await
            .ok_or(AccountError::new("network_opt_in_required"))?;
        self.check()?;
        Ok(result)
    }
}

fn require_permit(permit: &AccessPermit) -> Result<()> { permit.check() }

impl Remote {
    /// 校验并装好一个 Supabase 项目的连接配置。`allow_local` 只给调试构建：
    /// 允许 `http://localhost`（本机 Supabase）；正式构建只收托管项目的 https 地址。
    fn from_parts(url: &str, key: &str, region: Option<&str>, allow_local: bool) -> Option<Self> {
        let base = Url::parse(url).ok()?;
        let domain = base.host_str()?;
        let local = allow_local && matches!(domain, "localhost" | "127.0.0.1" | "[::1]");
        let hosted = domain.strip_suffix(".supabase.co").is_some_and(|project| {
            project.len() == 20
                && project
                    .bytes()
                    .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
        });
        if !(local && base.scheme() == "http" || hosted && base.scheme() == "https")
            || !base.username().is_empty()
            || base.password().is_some()
            || base.path() != "/"
            || base.query().is_some()
            || base.fragment().is_some()
        {
            return None;
        }
        if !key.starts_with("sb_publishable_") {
            return None;
        }
        let mut header = HeaderValue::from_str(key).ok()?;
        header.set_sensitive(true);
        let region = if local {
            "本机测试"
        } else {
            match region? {
                "singapore" => "新加坡",
                "tokyo" => "东京",
                "seoul" => "首尔",
                _ => return None,
            }
        };
        let client = Client::builder()
            .timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(5))
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .build()
            .ok()?;
        Some(Self {
            base,
            key: header,
            region: region.to_owned(),
            client,
            #[cfg(test)]
            fixture_vault: None,
        })
    }

    fn vault(&self) -> Result<keyring::Entry> {
        keyring::Entry::new(
            crate::ai_credentials::SERVICE,
            &format!("platform-account:{}", self.base),
        )
        .map_err(|_| AccountError::new("credential_unavailable"))
    }

    fn load(&self) -> Result<Option<Session>> {
        #[cfg(test)]
        if let Some(vault) = self.fixture_vault.as_ref() { return Ok(vault.lock().unwrap().clone()); }
        match self.vault()?.get_password() {
            Ok(saved) => serde_json::from_str(&saved)
                .map(Some)
                .map_err(|_| AccountError::new("credential_unavailable")),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(AccountError::new("credential_unavailable")),
        }
    }

    fn save(&self, session: &Session) -> Result<()> {
        #[cfg(test)]
        if let Some(vault) = self.fixture_vault.as_ref() { *vault.lock().unwrap() = Some(session.clone()); return Ok(()); }
        let value = serde_json::to_string(session)
            .map_err(|_| AccountError::new("credential_unavailable"))?;
        self.vault()?
            .set_password(&value)
            .map_err(|_| AccountError::new("credential_unavailable"))
    }

    fn clear(&self) -> Result<()> {
        #[cfg(test)]
        if let Some(vault) = self.fixture_vault.as_ref() { *vault.lock().unwrap() = None; return Ok(()); }
        match self.vault()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(AccountError::new("credential_unavailable")),
        }
    }

    async fn request<T: DeserializeOwned>(&self, permit: &AccessPermit, path: &str, body: Value, session: Option<&Session>) -> Result<T> {
        permit.run(self.request_raw(path, body, session)).await?
    }

    async fn request_raw<T: DeserializeOwned>(
        &self,
        path: &str,
        body: Value,
        session: Option<&Session>,
    ) -> Result<T> {
        let url = self
            .base
            .join(path)
            .map_err(|_| AccountError::new("platform_unavailable"))?;
        let mut request = if body.is_null() {
            self.client.get(url)
        } else {
            self.client.post(url).json(&body)
        }
        .header("apikey", self.key.clone());
        if let Some(session) = session {
            request = request.bearer_auth(&session.access_token);
        }
        let response = request
            .send()
            .await
            .map_err(|_| AccountError::new("network_unavailable"))?;
        let status = response.status();
        if !status.is_success() {
            let body = response.json::<Value>().await.unwrap_or(Value::Null);
            let code = body
                .get("error_code")
                .and_then(Value::as_str)
                .or_else(|| body.get("code").and_then(Value::as_str))
                .or_else(|| body.get("error").and_then(Value::as_str));
            let mut error = AccountError::new(match code {
                _ if status.as_u16() == 429 => "rate_limited",
                _ if status.is_client_error() && path.starts_with("/auth/v1/token") => {
                    "login_required"
                }
                Some("otp_expired" | "invalid_code") => "invalid_code",
                Some("user_not_found" | "signup_disabled" | "otp_disabled") => "account_missing",
                Some("email_registered") => "email_registered",
                Some("invalid_email") => "invalid_email",
                Some("invalid_nickname") => "invalid_nickname",
                Some("invalid_image") => "invalid_image",
                Some("nickname_taken") => "nickname_taken",
                Some("nickname_blocked") => "nickname_blocked",
                Some("registration_blocked") => "registration_blocked",
                Some("registration_paused") => "registration_paused",
                Some("community_paused") => "community_paused",
                Some("policy_review_pending") => "policy_review_pending",
                Some("policy_version_unavailable") => "policy_version_unavailable",
                Some("registration_policy_required") => "registration_policy_required",
                Some("policy_confirmation_stale") => "policy_confirmation_stale",
                Some("policy_confirmation_required") => "policy_confirmation_required",
                Some("account_unavailable") => "account_unavailable",
                Some("account_pending") => "account_pending",
                Some("mail_unavailable") => "mail_unavailable",
                Some("invalid_post") => "invalid_post",
                Some("invalid_comment") => "invalid_comment",
                Some("report_unavailable") => "report_unavailable",
                Some("already_reported") => "already_reported",
                Some("comment_not_found") => "comment_not_found",
                Some("comment_changed") => "comment_changed",
                Some("duplicate_comment") => "duplicate_comment",
                Some("notification_not_found") => "notification_not_found",
                Some("invalid_poll") => "invalid_poll",
                Some("invalid_option") => "invalid_option",
                Some("poll_not_found") => "poll_not_found",
                Some("poll_closed") => "poll_closed",
                Some("interaction_blocked") => "interaction_blocked",
                Some("interaction_paused") => "interaction_paused",
                Some("profile_not_found") => "profile_not_found",
                Some("invalid_interaction") => "invalid_interaction",
                Some("account_unavailable") => "account_unavailable",
                Some("already_voted") => "already_voted",
                Some("post_not_found") => "post_not_found",
                _ if status.as_u16() == 404
                    && path.starts_with("/functions/v1/platform-interactions") =>
                {
                    "interactions_unavailable"
                }
                _ if path.starts_with("/rest/v1/platform_comments")
                    && status.is_client_error()
                    && status.as_u16() != 401 =>
                {
                    "interactions_unavailable"
                }
                _ if status.as_u16() == 404
                    && (path.ends_with("/platform_community_member_state")
                        || path.ends_with("/platform_community_comment_anchor")) =>
                {
                    "interactions_unavailable"
                }
                Some("blocked_word") => "blocked_word",
                Some("personal_information") => "personal_information",
                Some("duplicate_post") => "duplicate_post",
                Some("post_changed") => "post_changed",
                Some("consent_required") => "consent_required",
                _ if status.as_u16() == 401 => "login_required",
                _ => "platform_unavailable",
            });
            if error.code == "blocked_word" {
                error.word = body.get("word").and_then(Value::as_str).map(str::to_owned);
            }
            return Err(error);
        }
        response
            .json::<T>()
            .await
            .map_err(|_| AccountError::new("platform_unavailable"))
    }

    async fn profile(&self, permit: &AccessPermit, session: &Session) -> Result<Profile> {
        self.request(permit, ACCOUNT, json!({"action":"profile"}), Some(session))
            .await
    }

    async fn expire(&self, state: &mut State) -> Result<()> {
        state.forget_session();
        self.clear()
    }

    async fn finish_deletion(&self, permit: &AccessPermit, state: &mut State, body: Value) -> Result<Value> {
        if let Err(error) = self
            .request::<Value>(permit, DELETE, body, state.session.as_ref())
            .await
        {
            state.profile = None;
            return Err(error);
        }
        state.credential_cleanup_pending = self.expire(state).await.is_err();
        Ok(json!({"credential_cleanup_pending": state.credential_cleanup_pending}))
    }

    async fn accept_session(&self, permit: &AccessPermit, state: &mut State, mut session: Session) -> Result<Profile> {
        if session.expires_at == 0 {
            session.expires_at = time_now() + session.expires_in;
        }
        let profile = self.profile(permit, &session).await?;
        permit.local.with_current(|| {
            require_permit(permit)?;
            self.save(&session)?;
            state.credential_cleanup_pending = false;
            state.session = Some(session);
            state.profile = Some(profile.clone());
            state.registration = None;
            Ok(profile)
        }).ok_or(AccountError::new("network_opt_in_required"))?
    }

    async fn restore(&self, permit: &AccessPermit, state: &mut State) -> Result<Option<Profile>> {
        require_permit(permit)?;
        state.sync_network_generation(permit.generation());
        if state.credential_cleanup_pending {
            state.credential_cleanup_pending = self.clear().is_err();
            return Ok(None);
        }
        if state.session.is_none() {
            state.session = self.load()?;
        }
        let Some(session) = state.session.as_ref() else {
            return Ok(None);
        };
        if session.expires_at <= time_now() + 60 {
            // A refresh already sent may rotate the server token. Preserve
            // its returned private credential even if revoked while in flight;
            // never start the next request or expose its stale result.
            require_permit(permit)?;
            let updated = self
                .request_raw::<Session>(
                    "/auth/v1/token?grant_type=refresh_token",
                    json!({"refresh_token":session.refresh_token}),
                    None,
                )
                .await;
            match updated {
                Ok(mut updated) => {
                    if updated.expires_at == 0 {
                        updated.expires_at = time_now() + updated.expires_in;
                    }
                    // Persist the rotated refresh token before any further network work.
                    self.save(&updated)?;
                    state.session = Some(updated);
                    require_permit(permit)?;
                }
                Err(error) if error.code == "login_required" => {
                    require_permit(permit)?;
                    self.expire(state).await?;
                    return Ok(None);
                }
                Err(error) => return Err(error),
            }
        }
        if state.profile.is_none() {
            let session = state.session.as_ref().expect("account session initialized");
            match self.profile(permit, session).await {
                Ok(profile) => state.profile = Some(profile),
                Err(error) if matches!(error.code, "login_required" | "account_unavailable") => {
                    require_permit(permit)?;
                    self.expire(state).await?;
                }
                Err(error) => return Err(error),
            }
        }
        Ok(state.profile.clone())
    }

    async fn signed_image(&self, permit: &AccessPermit, id: uuid::Uuid, session: &Session, bucket: &str) -> Result<String> {
        permit.run(self.signed_image_inner(permit, id, session, bucket)).await?
    }

    async fn signed_image_inner(
        &self,
        permit: &AccessPermit,
        id: uuid::Uuid,
        session: &Session,
        bucket: &str,
    ) -> Result<String> {
        let url = self
            .base
            .join(&format!("/functions/v1/platform-media?id={id}"))
            .map_err(|_| AccountError::new("platform_unavailable"))?;
        let result = self
            .client
            .get(url)
            .header("apikey", self.key.clone())
            .bearer_auth(&session.access_token)
            .send()
            .await
            .map_err(|_| AccountError::new("network_unavailable"))?;
        if result.status().as_u16() == 401 {
            return Err(AccountError::new("login_required"));
        }
        if !result.status().is_success() {
            return Err(AccountError::new("invalid_image"));
        }
        let signed: Value = result
            .json()
            .await
            .map_err(|_| AccountError::new("invalid_image"))?;
        let prefix = format!("/storage/v1/object/sign/{bucket}/{id}?token=");
        let path = signed
            .get("path")
            .and_then(Value::as_str)
            .ok_or(AccountError::new("invalid_image"))?;
        let token = path
            .strip_prefix(&prefix)
            .ok_or(AccountError::new("invalid_image"))?;
        if token.is_empty()
            || !token
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-' | b'.'))
        {
            return Err(AccountError::new("invalid_image"));
        }
        let url = self
            .base
            .join(path)
            .map_err(|_| AccountError::new("invalid_image"))?;
        require_permit(permit)?;
        let result = self
            .client
            .request(Method::GET, url)
            .send()
            .await
            .map_err(|_| AccountError::new("network_unavailable"))?;
        if !result.status().is_success() || result.content_length().is_some_and(|n| n > 524_288) {
            return Err(AccountError::new("invalid_image"));
        }
        let mut result = result;
        let mut bytes = Vec::new();
        while let Some(chunk) = result
            .chunk()
            .await
            .map_err(|_| AccountError::new("invalid_image"))?
        {
            if bytes.len() + chunk.len() > 524_288 {
                return Err(AccountError::new("invalid_image"));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(STANDARD.encode(bytes))
    }
}

fn encode_avatar(bytes: Vec<u8>) -> Result<String> {
    if bytes.len() > MAX_AVATAR_INPUT {
        return Err(AccountError::new("invalid_image"));
    }
    let mut reader = image::ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|_| AccountError::new("invalid_image"))?;
    if !matches!(
        reader.format(),
        Some(image::ImageFormat::Png | image::ImageFormat::Jpeg)
    ) {
        return Err(AccountError::new("invalid_image"));
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(8192);
    limits.max_image_height = Some(8192);
    limits.max_alloc = Some(96 * 1024 * 1024);
    reader.limits(limits);
    let mut decoder = reader
        .into_decoder()
        .map_err(|_| AccountError::new("invalid_image"))?;
    let orientation = decoder
        .orientation()
        .map_err(|_| AccountError::new("invalid_image"))?;
    let mut image = image::DynamicImage::from_decoder(decoder)
        .map_err(|_| AccountError::new("invalid_image"))?;
    image.apply_orientation(orientation);
    let pixels = image
        .resize_to_fill(256, 256, FilterType::Lanczos3)
        .to_rgba8();
    let mut canonical = Vec::new();
    PngEncoder::new(&mut canonical)
        .write_image(pixels.as_raw(), 256, 256, image::ExtendedColorType::Rgba8)
        .map_err(|_| AccountError::new("invalid_image"))?;
    Ok(STANDARD.encode(canonical))
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum AccountAction {
    Restore,
    LoginSend {
        email: String,
    },
    LoginVerify {
        email: String,
        code: String,
    },
    RegistrationPolicy,
    PolicyStatus { owner: uuid::Uuid },
    PolicyWithdraw {
        owner: uuid::Uuid,
        expected_revision: uuid::Uuid,
        request_id: uuid::Uuid,
    },
    PolicyConfirm {
        owner: uuid::Uuid,
        expected_revision: uuid::Uuid,
        policy_epoch: uuid::Uuid,
        request_id: uuid::Uuid,
        registration_confirmation: Value,
    },
    RegisterSend {
        flow: uuid::Uuid,
        email: String,
        consent_version: String,
        registration_confirmation: Value,
    },
    RegisterVerify {
        flow: uuid::Uuid,
        code: String,
    },
    RegisterFinish {
        flow: uuid::Uuid,
        nickname: String,
    },
    Cancel {
        flow: uuid::Uuid,
    },
    Nickname {
        nickname: String,
    },
    Avatar {
        preset: Option<String>,
        bytes: Option<Vec<u8>>,
    },
    ReadAvatar {
        id: uuid::Uuid,
    },
    Logout,
    DeleteSend {
        flow: uuid::Uuid,
    },
    DeleteFinish {
        flow: uuid::Uuid,
        code: String,
    },
    DeleteResume,
}

fn find_draft(draft: Option<&mut Draft>, flow: uuid::Uuid) -> Result<&mut Draft> {
    draft
        .filter(|draft| draft.id == flow)
        .ok_or(AccountError::new("invalid_code"))
}

fn ensure_code(code: &str) -> Result<()> {
    if code.len() == 6 && code.bytes().all(|c| c.is_ascii_digit()) {
        Ok(())
    } else {
        Err(AccountError::new("invalid_code"))
    }
}

#[tauri::command]
pub fn platform_account_config(state: tauri::State<'_, PlatformAccount>) -> AccountConfig {
    state.config()
}

#[tauri::command]
pub fn platform_network_choice(
    app: tauri::AppHandle,
    account: tauri::State<'_, PlatformAccount>,
    choice: Choice,
) -> Result<AccountConfig> {
    use tauri::{Emitter, Manager};
    let result = account.network.set(choice, || account.switch.invalidate());
    let config = account.config();
    let _ = app.emit(platform_switch::EVENT, Flags { account: config.enabled, community: config.community_enabled });
    let handle = app.clone();
    tauri::async_runtime::spawn(async move {
        let account = handle.state::<PlatformAccount>();
        let mut state = account.state.lock().await;
        state.sync_network_generation(account.network.generation());
    });
    result.map_err(AccountError::new)?;
    Ok(account.config())
}

fn rights_account_action(action: &AccountAction) -> bool {
    matches!(action,
        AccountAction::Restore | AccountAction::Logout |
        AccountAction::LoginSend { .. } | AccountAction::LoginVerify { .. } |
        AccountAction::PolicyStatus { .. } | AccountAction::PolicyWithdraw { .. } |
        AccountAction::DeleteSend { .. } | AccountAction::DeleteFinish { .. } |
        AccountAction::DeleteResume | AccountAction::Cancel { .. } |
        AccountAction::Avatar { preset: None, bytes: None }
    )
}

#[tauri::command]
pub async fn platform_account_action(account: tauri::State<'_, PlatformAccount>, action: AccountAction) -> Result<Value> {
    account_action(&account, action).await
}

async fn account_action(account: &PlatformAccount, action: AccountAction) -> Result<Value> {
    let local = account.permit()?;
    if local.choice() == Choice::Rights && !rights_account_action(&action) { return Err(AccountError::new("network_rights_only")); }
    // Both topbar photos and community member photos use the community media
    // endpoint. Fence the signing response before starting a second download.
    let photo = matches!(action, AccountAction::ReadAvatar { .. });
    let permit = AccessPermit::new(local, account.switch.clone(), photo);
    require_permit(&permit)?;
    let result = account_action_inner(account, &permit, action).await;
    require_permit(&permit)?;
    result
}

async fn account_action_inner(account: &PlatformAccount, permit: &AccessPermit, action: AccountAction) -> Result<Value> {
    let remote = account.account_remote()?;
    let mut state = account.state.lock().await;
    require_permit(permit)?;
    state.sync_network_generation(permit.generation());
    match action {
        AccountAction::Restore => {
            return remote
                .restore(permit, &mut state)
                .await
                .map(|profile| json!(profile))
        }
        AccountAction::Logout => {
            remote.clear()?;
            state.forget_session();
            return Ok(Value::Null);
        }
        AccountAction::LoginSend { email } => {
            remote
                .request::<Value>(permit,
                    "/auth/v1/otp",
                    json!({"email":email,"create_user":false}),
                    None,
                )
                .await?;
            return Ok(Value::Null);
        }
        AccountAction::LoginVerify { email, code } => {
            ensure_code(&code)?;
            let session = remote
                .request(permit,
                    "/auth/v1/verify",
                    json!({"email":email,"token":code,"type":"email"}),
                    None,
                )
                .await?;
            return remote
                .accept_session(permit, &mut state, session)
                .await
                .map(|profile| json!(profile));
        }
        AccountAction::RegistrationPolicy => {
            return remote.request(permit, ACCOUNT, json!({"action":"registration_policy"}), None).await;
        }
        AccountAction::RegisterSend {
            flow,
            email,
            consent_version,
            registration_confirmation,
        } => {
            let challenge: Challenge = remote.request(permit, ACCOUNT,
                json!({"action":"register_send","email":email,"consent_version":consent_version,
                    "registration_confirmation":registration_confirmation}), None).await?;
            state.registration = Some(Draft {
                id: flow,
                email,
                challenge: challenge.challenge_id,
                proof: None,
            });
            return Ok(Value::Null);
        }
        AccountAction::RegisterVerify { flow, code } => {
            ensure_code(&code)?;
            let draft = find_draft(state.registration.as_mut(), flow)?;
            let verified: Verified = remote.request(permit, ACCOUNT, json!({
                "action":"register_verify","email":draft.email,"challenge_id":draft.challenge,"code":code,
            }), None).await?;
            draft.proof = Some(verified.proof);
            return Ok(Value::Null);
        }
        AccountAction::RegisterFinish { flow, nickname } => {
            #[derive(Deserialize)]
            struct Registered {
                session: Session,
            }
            let draft = find_draft(state.registration.as_mut(), flow)?;
            let proof = draft
                .proof
                .as_ref()
                .ok_or(AccountError::new("invalid_code"))?;
            let result: Registered = remote.request(permit, ACCOUNT, json!({
                "action":"register_finish","email":draft.email,"challenge_id":draft.challenge,
                "proof":proof,"nickname":nickname,
            }), None).await?;
            return remote
                .accept_session(permit, &mut state, result.session)
                .await
                .map(|profile| json!(profile));
        }
        AccountAction::Cancel { flow } => {
            let draft = if state
                .registration
                .as_ref()
                .is_some_and(|draft| draft.id == flow)
            {
                state.registration.take()
            } else if state
                .deletion
                .as_ref()
                .is_some_and(|draft| draft.id == flow)
            {
                state.deletion.take()
            } else {
                None
            };
            if let Some(draft) = draft {
                drop(state);
                let _ = remote
                    .request::<Value>(permit,
                        ACCOUNT,
                        json!({"action":"cancel","challenge_id":draft.challenge}),
                        None,
                    )
                    .await;
            }
            return Ok(Value::Null);
        }
        _ => {}
    }

    let profile = remote
        .restore(permit, &mut state)
        .await?
        .ok_or(AccountError::new("login_required"))?;
    if let Some((owner, body)) = policy_account_request(&action) {
        if profile.id != owner.to_string() {
            return Err(AccountError::new("login_required"));
        }
        let result: Value = remote.request(permit, ACCOUNT, body, state.session.as_ref()).await?;
        if let Some(status) = result.get("status").and_then(Value::as_str) {
            if let Some(profile) = state.profile.as_mut() {
                profile.policy_status = Some(status.to_owned());
                profile.policy_confirmation_required = Some(status != "current");
            }
        }
        return Ok(result);
    }
    match action {
        AccountAction::ReadAvatar { id } => {
            let session = state
                .session
                .clone()
                .ok_or(AccountError::new("login_required"))?;
            drop(state);
            remote
                .signed_image(permit, id, &session, "platform-avatars")
                .await
                .map(|data| json!(data))
        }
        AccountAction::Nickname { nickname } => {
            let profile: Profile = remote
                .request(permit,
                    ACCOUNT,
                    json!({"action":"nickname","nickname":nickname}),
                    state.session.as_ref(),
                )
                .await?;
            state.profile = Some(profile.clone());
            Ok(json!(profile))
        }
        AccountAction::Avatar { preset, bytes } => {
            if preset.is_some() && bytes.is_some() {
                return Err(AccountError::new("invalid_image"));
            }
            let mut body = json!({"action":"avatar","preset":preset});
            if let Some(bytes) = bytes {
                let data = tauri::async_runtime::spawn_blocking(move || encode_avatar(bytes))
                    .await
                    .map_err(|_| AccountError::new("invalid_image"))??;
                body["png"] = json!(data);
            }
            let profile: Profile = remote
                .request(permit, ACCOUNT, body, state.session.as_ref())
                .await?;
            state.profile = Some(profile.clone());
            Ok(json!(profile))
        }
        AccountAction::DeleteSend { flow } => {
            let challenge: Challenge = remote
                .request(permit, DELETE, json!({"action":"send"}), state.session.as_ref())
                .await?;
            state.deletion = Some(Draft {
                id: flow,
                email: String::new(),
                challenge: challenge.challenge_id,
                proof: None,
            });
            Ok(Value::Null)
        }
        AccountAction::DeleteFinish { flow, code } => {
            let state = &mut *state;
            let draft = find_draft(state.deletion.as_mut(), flow)?;
            if draft.proof.is_none() {
                ensure_code(&code)?;
                let verified: Verified = remote
                    .request(permit,
                        DELETE,
                        json!({
                            "action":"verify","challenge_id":draft.challenge,"code":code,
                        }),
                        state.session.as_ref(),
                    )
                    .await?;
                draft.proof = Some(verified.proof);
            }
            let body = json!({
                "action":"delete","challenge_id":draft.challenge,"proof":draft.proof,
            });
            remote.finish_deletion(permit, state, body).await
        }
        AccountAction::DeleteResume => {
            remote
                .finish_deletion(permit, &mut state, json!({"action":"resume"}))
                .await
        }
        _ => unreachable!("public account action was handled above"),
    }
}

fn policy_account_request(action: &AccountAction) -> Option<(uuid::Uuid, Value)> {
    match action {
        AccountAction::PolicyStatus { owner } => Some((*owner, json!({"action":"policy_status"}))),
        AccountAction::PolicyWithdraw { owner, expected_revision, request_id } => Some((*owner,
            json!({"action":"policy_withdraw","expected_revision":expected_revision,"request_id":request_id}))),
        AccountAction::PolicyConfirm { owner, expected_revision, policy_epoch, request_id, registration_confirmation } => Some((*owner,
            json!({"action":"policy_confirm","expected_revision":expected_revision,"policy_epoch":policy_epoch,
                "request_id":request_id,"registration_confirmation":registration_confirmation}))),
        _ => None,
    }
}

#[derive(Deserialize)]
pub struct CommunityCursor {
    rank: i32,
    time: String,
    id: uuid::Uuid,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum CommunityAction {
    Preview,
    PreviewImage {
        id: uuid::Uuid,
    },
    Feed {
        keyword: String,
        related: bool,
        own: bool,
        cursor: Option<CommunityCursor>,
        author: Option<uuid::Uuid>,
        #[serde(default)]
        following: bool,
    },
    Profile {
        id: uuid::Uuid,
    },
    Connections {
        followers: bool,
        after: Option<uuid::Uuid>,
        #[serde(default)]
        blocked_only: bool,
    },
    Comments {
        id: uuid::Uuid,
        offset: u32,
    },
    CommentAnchor {
        id: uuid::Uuid,
    },
    Notifications {
        offset: u32,
        unread: bool,
    },
    MemberState {
        id: uuid::Uuid,
    },
    Poll {
        id: uuid::Uuid,
    },
    Interact {
        owner: uuid::Uuid,
        interaction: Value,
    },
    Bookmarks {
        company: String,
        cursor: Option<CommunityCursor>,
    },
    PostActions {
        ids: Vec<uuid::Uuid>,
    },
    Favorite {
        owner: uuid::Uuid,
        id: uuid::Uuid,
        active: bool,
    },
    Detail {
        id: uuid::Uuid,
    },
    Image {
        id: uuid::Uuid,
        full: bool,
    },
    Rules {
        owner: uuid::Uuid,
    },
    RequestStatus {
        owner: uuid::Uuid,
        request_id: uuid::Uuid,
    },
    Save {
        owner: uuid::Uuid,
        submission: Value,
    },
    Delete {
        owner: uuid::Uuid,
        id: uuid::Uuid,
    },
}

fn rights_community_action(action: &CommunityAction) -> bool {
    match action {
        CommunityAction::Delete { .. } | CommunityAction::RequestStatus { .. } => true,
        CommunityAction::Interact { interaction, .. } => matches!(interaction.get("operation").and_then(Value::as_str), Some("report" | "comment_delete")),
        _ => false,
    }
}

impl PlatformAccount {
    fn community_action_remote(&self, action: &CommunityAction) -> Result<&Remote> {
        // Known content rights still use the account switch, with backend owner verification.
        if rights_community_action(action) { self.account_remote() } else { self.community_remote() }
    }
}

#[tauri::command]
pub async fn platform_community_action(account: tauri::State<'_, PlatformAccount>, action: CommunityAction) -> Result<Value> {
    community_action(&account, action).await
}

async fn community_action(account: &PlatformAccount, action: CommunityAction) -> Result<Value> {
    let local = account.permit()?;
    let rights = rights_community_action(&action);
    if !rights && local.choice() == Choice::Rights { return Err(AccountError::new("network_rights_only")); }
    let permit = AccessPermit::new(local, account.switch.clone(), !rights);
    require_permit(&permit)?;
    let result = community_action_inner(account, &permit, action).await;
    require_permit(&permit)?;
    result
}

async fn community_action_inner(account: &PlatformAccount, permit: &AccessPermit, action: CommunityAction) -> Result<Value> {
    let remote = account.community_action_remote(&action)?;
    require_permit(permit)?;
    if let CommunityAction::Image { id, full: true } = action {
        let mut state = account.state.lock().await;
        remote.restore(permit, &mut state).await?;
        let session = state
            .session
            .clone()
            .ok_or(AccountError::new("login_required"))?;
        drop(state);
        return remote
            .signed_image(permit, id, &session, "platform-post-images")
            .await
            .map(|data| json!(data));
    }
    let lookup;
    let (path, body, needs_session, owner) = match action {
        CommunityAction::Preview => (
            "/rest/v1/rpc/platform_community_preview",
            json!({}),
            false,
            None,
        ),
        CommunityAction::PreviewImage { id } => (
            "/rest/v1/rpc/platform_community_preview_image",
            json!({"target":id}),
            false,
            None,
        ),
        CommunityAction::Feed {
            keyword,
            related,
            own,
            cursor,
            author,
            following,
        } => {
            let mut filters = json!({
                "keyword": keyword, "sort_order": if related { "related" } else { "latest" },
                "own_only": own, "after_rank": cursor.as_ref().map(|item| item.rank),
                "after_time": cursor.as_ref().map(|item| &item.time),
                "after_id": cursor.as_ref().map(|item| item.id),
            });
            if let Some(author) = author {
                filters["author"] = json!(author);
            }
            if following {
                filters["following_only"] = json!(true);
            }
            ("/rest/v1/rpc/platform_community_feed", filters, true, None)
        }
        CommunityAction::Profile { id } => (
            "/rest/v1/rpc/platform_community_profile",
            json!({"target":id}),
            true,
            None,
        ),
        CommunityAction::Connections {
            followers,
            after,
            blocked_only,
        } => (
            "/rest/v1/rpc/platform_community_connections",
            json!({"followers": followers, "after_id": after, "blocked_only": blocked_only}),
            true,
            None,
        ),
        CommunityAction::Comments { id, offset } => {
            lookup = format!("/rest/v1/platform_comments?select=id,parent_id,reply_to_comment_id,author_id,body,created_at,author:platform_profiles!platform_comments_author_id_fkey(nickname,avatar_preset,avatar:platform_media!platform_media_profile_id_fkey(id)),reply_to:platform_profiles!platform_comments_reply_to_user_id_fkey(nickname)&post_id=eq.{id}&order=created_at.asc,id.asc&limit=100&offset={offset}");
            (lookup.as_str(), Value::Null, true, None)
        }
        CommunityAction::CommentAnchor { id } => (
            "/rest/v1/rpc/platform_community_comment_anchor",
            json!({"target":id}),
            true,
            None,
        ),
        CommunityAction::Notifications { offset, unread } => {
            lookup = format!("/rest/v1/platform_notifications?select=id,event,post_id,comment_id,read_at,created_at,actor:platform_profiles!platform_notifications_actor_id_fkey(id,nickname)&order=created_at.desc,id.desc&limit=100&offset={offset}{}", if unread { "&read_at=is.null" } else { "" });
            (lookup.as_str(), Value::Null, true, None)
        }
        CommunityAction::MemberState { id } => (
            "/rest/v1/rpc/platform_community_member_state",
            json!({"target":id}),
            true,
            None,
        ),
        CommunityAction::Poll { id } => (
            "/rest/v1/rpc/platform_community_poll",
            json!({"target":id}),
            true,
            None,
        ),
        CommunityAction::Interact { owner, interaction } => {
            if !interaction.is_object() {
                return Err(AccountError::new("invalid_comment"));
            }
            (
                "/functions/v1/platform-interactions",
                interaction,
                true,
                Some(owner),
            )
        }
        CommunityAction::Bookmarks { company, cursor } => (
            "/rest/v1/rpc/platform_community_bookmarks",
            json!({"company":company, "after_time":cursor.as_ref().map(|item| &item.time), "after_id":cursor.as_ref().map(|item| item.id)}),
            true,
            None,
        ),
        CommunityAction::PostActions { ids } => (
            "/rest/v1/rpc/platform_community_post_actions",
            json!({"targets":ids}),
            true,
            None,
        ),
        CommunityAction::Favorite { owner, id, active } => (
            "/functions/v1/platform-publish",
            json!({"operation":"favorite","post_id":id,"active":active}),
            true,
            Some(owner),
        ),
        CommunityAction::Detail { id } => (
            "/rest/v1/rpc/platform_community_detail",
            json!({"target":id}),
            true,
            None,
        ),
        CommunityAction::Image { id, .. } => (
            "/rest/v1/rpc/platform_community_image",
            json!({"target":id}),
            true,
            None,
        ),
        CommunityAction::Rules { owner } => (
            "/functions/v1/platform-publish",
            json!({"operation":"rules"}),
            true,
            Some(owner),
        ),
        CommunityAction::RequestStatus { owner, request_id } => (
            "/functions/v1/platform-publish",
            json!({"operation":"request_status","request_id":request_id}),
            true,
            Some(owner),
        ),
        CommunityAction::Save { owner, submission } => (
            "/functions/v1/platform-publish",
            community_save_request(submission),
            true,
            Some(owner),
        ),
        CommunityAction::Delete { owner, id } => (
            "/functions/v1/platform-publish",
            json!({"operation":"delete","post_id":id}),
            true,
            Some(owner),
        ),
    };
    let session = if needs_session {
        let mut state = account.state.lock().await;
        let profile = remote
            .restore(permit, &mut state)
            .await?
            .ok_or(AccountError::new("login_required"))?;
        if owner.is_some_and(|id| profile.id != id.to_string()) {
            return Err(AccountError::new("login_required"));
        }
        state.session.clone()
    } else {
        // Guest RPCs are deliberately anonymous; never let an existing account
        // use them to bypass the authenticated policy gate. A restore failure
        // also denies preview instead of falling back to guest.
        let mut state = account.state.lock().await;
        remote.restore(permit, &mut state).await?;
        if state.session.is_some() {
            return Err(AccountError::new("policy_confirmation_required"));
        }
        None
    };
    remote.request(permit, path, body, session.as_ref()).await
}

pub(crate) fn community_save_request(submission: Value) -> Value {
    // The pre-poll publisher rejects this operation instead of silently dropping the poll.
    let operation = if submission.get("poll").is_some_and(|poll| !poll.is_null()) {
        "save_poll"
    } else {
        "save"
    };
    json!({"operation":operation,"submission":submission})
}

#[derive(Serialize)]
pub struct PreparedCommunityImage {
    image: String,
    thumbnail: String,
}

fn encode_community_jpeg(
    source: &image::DynamicImage,
    side: u32,
    max_bytes: usize,
) -> Result<String> {
    let mut size = side.min(source.width().max(source.height()));
    for quality in [85, 75, 65, 60] {
        let pixels = source.resize(size, size, FilterType::Lanczos3).to_rgb8();
        let mut buffer = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut buffer, quality)
            .encode_image(&pixels)
            .map_err(|_| AccountError::new("invalid_image"))?;
        if buffer.len() <= max_bytes {
            return Ok(STANDARD.encode(buffer));
        }
        size = size * 4 / 5;
    }
    Err(AccountError::new("invalid_image"))
}

#[tauri::command]
pub async fn platform_prepare_community_image(
    account: tauri::State<'_, PlatformAccount>,
    png: String,
) -> Result<PreparedCommunityImage> {
    let local = account.permit()?;
    account.community_remote()?;
    let permit = AccessPermit::new(local, account.switch.clone(), true);
    require_permit(&permit)?;
    if png.len() > 14 * 1024 * 1024 {
        return Err(AccountError::new("invalid_image"));
    }
    let result = tauri::async_runtime::spawn_blocking(move || {
        let bytes = STANDARD
            .decode(png)
            .map_err(|_| AccountError::new("invalid_image"))?;
        let mut reader =
            image::ImageReader::with_format(Cursor::new(bytes), image::ImageFormat::Png);
        let mut limits = image::Limits::default();
        limits.max_image_width = Some(1600);
        limits.max_image_height = Some(1600);
        limits.max_alloc = Some(24 * 1024 * 1024);
        reader.limits(limits);
        let image = reader
            .decode()
            .map_err(|_| AccountError::new("invalid_image"))?;
        Ok(PreparedCommunityImage {
            image: encode_community_jpeg(&image, 1600, 393_216)?,
            thumbnail: encode_community_jpeg(&image, 320, 49_152)?,
        })
    })
    .await
    .map_err(|_| AccountError::new("invalid_image"))?;
    require_permit(&permit)?;
    result
}

#[cfg(test)]
mod community_image_tests {
    use super::*;

    #[test]
    fn community_jpeg_scales_down_without_enlarging_small_sources() {
        let source = image::DynamicImage::new_rgb8(125, 79);
        let encode = |side, max_bytes| {
            let jpeg = encode_community_jpeg(&source, side, max_bytes)
                .ok()
                .expect("encode processed community image");
            let bytes = STANDARD.decode(jpeg).expect("base64 JPEG");
            assert!(bytes.len() <= max_bytes);
            image::load_from_memory(&bytes).expect("decode processed JPEG")
        };
        let full = encode(1600, 393_216);
        assert_eq!((full.width(), full.height()), (125, 79));
        let thumbnail = encode(64, 49_152);
        assert_eq!((thumbnail.width(), thumbnail.height()), (64, 40));
    }
}

#[cfg(test)]
mod switch_gate_tests {
    use super::*;

    const ON: &[u8] = br#"{"v":1,"account":{"stable":true,"beta":true},"community":{"stable":true,"beta":true}}"#;
    const ACCOUNT_ONLY: &[u8] = br#"{"v":1,"account":{"stable":true,"beta":true},"community":{"stable":false,"beta":false}}"#;
    const OFF: &[u8] = br#"{"v":1,"account":{"stable":false,"beta":false},"community":{"stable":false,"beta":false}}"#;
    const EMPTY_BUILTIN: &str = r#"{"url":"","publishable_key":"","region":""}"#;
    const BUILTIN: &str = r#"{"url":"https://abcdefghij0123456789.supabase.co/","publishable_key":"sb_publishable_abcdefghijkl","region":"singapore"}"#;

    fn env(pairs: &'static [(&'static str, &'static str)]) -> impl Fn(&str) -> Option<String> {
        move |name| pairs.iter().find(|(key, _)| *key == name).map(|(_, value)| (*value).to_owned())
    }

    const DEBUG_ENV: &[(&str, &str)] = &[
        ("RESUME_PLATFORM_TEST_URL", "http://127.0.0.1:54321"),
        ("RESUME_PLATFORM_TEST_PUBLISHABLE_KEY", "sb_publishable_testtesttest"),
    ];

    fn build(debug: bool, pairs: &'static [(&'static str, &'static str)], builtin: &str) -> PlatformAccount {
        PlatformAccount::build(debug, env(pairs), builtin, None, platform_switch::system_clock())
    }

    fn gates(account: &PlatformAccount) -> (bool, bool) {
        (account.account_remote().is_ok(), account.community_remote().is_ok())
    }

    #[test]
    fn a_release_build_without_a_builtin_project_mounts_nothing() {
        let account = build(
            false,
            &[
                ("RESUME_PLATFORM_TEST_URL", "http://127.0.0.1:54321"),
                ("RESUME_PLATFORM_TEST_PUBLISHABLE_KEY", "sb_publishable_testtesttest"),
                ("RESUME_PLATFORM_TEST_COMMUNITY", "1"),
                ("RESUME_PLATFORM_TEST_SWITCH_URL", "http://127.0.0.1:8793/v1/switch"),
            ],
            EMPTY_BUILTIN,
        );
        assert!(account.remote.is_none() && account.switch_url.is_none());
        assert_eq!(gates(&account), (false, false));
        let config = account.config();
        assert!(!config.enabled && !config.community_enabled && config.region.is_none());
        for broken in ["", "{", "[]", r#"{"url":"https://abcdefghij0123456789.supabase.co/"}"#] {
            assert!(build(false, &[], broken).remote.is_none(), "{broken}");
        }
    }

    #[test]
    fn a_release_build_ignores_every_test_variable_and_starts_off() {
        let account = build(
            false,
            &[
                ("RESUME_PLATFORM_TEST_URL", "http://127.0.0.1:54321"),
                ("RESUME_PLATFORM_TEST_PUBLISHABLE_KEY", "sb_publishable_testtesttest"),
                ("RESUME_PLATFORM_TEST_COMMUNITY", "1"),
                ("RESUME_PLATFORM_TEST_SWITCH_URL", "http://127.0.0.1:8793/v1/switch"),
            ],
            BUILTIN,
        );
        let remote = account.remote.as_ref().expect("builtin project");
        assert_eq!(remote.base.host_str(), Some("abcdefghij0123456789.supabase.co"));
        assert_eq!(remote.region, "新加坡");
        assert_eq!(account.switch_url.as_ref().map(Url::as_str), Some(platform_switch::SWITCH_URL));
        assert!(account.switch.is_remote());
        // 没读到开关之前一律是关。
        assert_eq!(gates(&account), (false, false));
        assert!(!account.config().enabled);
    }

    #[test]
    fn a_release_build_only_takes_a_hosted_https_project() {
        for url in [
            "http://abcdefghij0123456789.supabase.co/",
            "http://localhost:54321/",
            "https://example.com/",
            "https://abcdefghij0123456789.supabase.co/rest/v1/",
        ] {
            let builtin = format!(r#"{{"url":"{url}","publishable_key":"sb_publishable_abcdefghijkl","region":"tokyo"}}"#);
            assert!(build(false, &[], &builtin).remote.is_none(), "{url}");
        }
        for (key, region) in [("sb_secret_abcdefghijkl", "tokyo"), ("sb_publishable_abcdefghijkl", "beijing"), ("sb_publishable_abcdefghijkl", "")] {
            let builtin = format!(r#"{{"url":"https://abcdefghij0123456789.supabase.co/","publishable_key":"{key}","region":"{region}"}}"#);
            assert!(build(false, &[], &builtin).remote.is_none(), "{key} {region}");
        }
    }

    #[test]
    fn old_remote_flags_never_grant_network_choice_and_rights_respect_account_pause() {
        let dir = tempfile::tempdir().unwrap();
        let account = PlatformAccount::build(false, env(&[]), BUILTIN, Some(dir.path()), platform_switch::system_clock());
        assert!(account.switch.apply(ON));
        assert_eq!(gates(&account), (false, false));
        assert!(account.config().configured);
        if !account.config().ordinary_available {
            assert_eq!(account.network.set(Choice::Online, || account.switch.invalidate()), Err("policy_review_pending"));
        }
        account.network.set(Choice::Rights, || account.switch.invalidate()).unwrap();
        assert_eq!(gates(&account), (false, false));
        assert!(account.switch.apply(ON));
        assert_eq!(gates(&account), (true, false));
        assert!(account.switch.apply(OFF));
        assert_eq!(gates(&account), (false, false));
    }

    #[test]
    fn the_gates_follow_the_switch_while_the_app_runs() {
        let account = build(false, &[], BUILTIN);
        account.network.grant_fixture(Choice::Online);
        assert!(account.switch.apply(ON));
        assert_eq!(gates(&account), (true, true));
        assert!(account.config().enabled && account.config().community_enabled);

        // 社区关、账号留着：社区请求立刻被拒，账号照常。
        assert!(account.switch.apply(ACCOUNT_ONLY));
        assert_eq!(gates(&account), (true, false));
        let config = account.config();
        assert!(config.enabled && !config.community_enabled && config.region.as_deref() == Some("新加坡"));

        assert!(account.switch.apply(OFF));
        assert_eq!(gates(&account), (false, false));
        assert!(!account.config().enabled);

        assert!(account.switch.apply(ON));
        assert_eq!(gates(&account), (true, true));
        // 收到不合规文档立刻关闸。
        assert!(!account.switch.apply(b"garbage"));
        assert_eq!(gates(&account), (false, false));
    }

    #[test]
    fn account_only_allows_known_content_rights_but_not_browsing_or_other_writes() {
        let account = build(false, &[], BUILTIN);
        account.network.grant_fixture(Choice::Rights);
        assert!(account.switch.apply(ACCOUNT_ONLY));
        let owner = uuid::Uuid::new_v4();
        let id = uuid::Uuid::new_v4();
        let delete = CommunityAction::Delete { owner, id };
        let status = CommunityAction::RequestStatus { owner, request_id: id };
        assert!(account.community_action_remote(&delete).is_ok());
        assert!(account.community_action_remote(&status).is_ok());
        for operation in ["report", "comment_delete"] {
            let action = CommunityAction::Interact {
                owner,
                interaction: json!({"operation": operation}),
            };
            assert!(account.community_action_remote(&action).is_ok());
        }
        for operation in ["comment_create", "like", "vote", "follow", "block"] {
            let action = CommunityAction::Interact {
                owner,
                interaction: json!({"operation": operation}),
            };
            assert!(account.community_action_remote(&action).is_err());
        }
        assert!(account.community_action_remote(&CommunityAction::Preview).is_err());
        assert!(account.community_action_remote(&CommunityAction::Detail { id }).is_err());
        assert!(account.switch.apply(OFF));
        assert!(account.community_action_remote(&delete).is_err());
        assert!(account.community_action_remote(&status).is_err());
    }

    #[test]
    fn policy_mutations_bind_the_desktop_owner_without_forwarding_it() {
        let owner = uuid::Uuid::new_v4();
        let revision = uuid::Uuid::new_v4();
        let request = uuid::Uuid::new_v4();
        let epoch = uuid::Uuid::new_v4();
        let evidence = json!({"mode":"formal", "version":"v2", "actions":{}});
        let cases = [
            (AccountAction::PolicyStatus { owner }, json!({"action":"policy_status"})),
            (AccountAction::PolicyWithdraw { owner, expected_revision: revision, request_id: request },
                json!({"action":"policy_withdraw","expected_revision":revision,"request_id":request})),
            (AccountAction::PolicyConfirm { owner, expected_revision: revision, policy_epoch: epoch,
                request_id: request, registration_confirmation: evidence.clone() },
                json!({"action":"policy_confirm","expected_revision":revision,"policy_epoch":epoch,"request_id":request,"registration_confirmation":evidence})),
        ];
        for (action, expected) in cases {
            let (bound_owner, body) = policy_account_request(&action).expect("policy request");
            assert_eq!(bound_owner, owner);
            assert_eq!(body, expected);
            assert!(body.get("owner").is_none());
        }
    }

    #[test]
    fn community_without_account_never_opens_either() {
        let account = build(false, &[], BUILTIN);
        assert!(account.switch.apply(br#"{"v":1,"account":{"stable":false},"community":{"stable":true}}"#));
        assert_eq!(gates(&account), (false, false));
    }

    #[test]
    fn a_debug_build_without_test_variables_mounts_nothing() {
        let account = build(true, &[], BUILTIN);
        assert!(account.remote.is_none());
        assert_eq!(gates(&account), (false, false));
        assert!(account.switch_url.is_none());
    }

    #[test]
    fn debug_variables_decide_directly_without_asking_the_online_switch() {
        let with = |community: &'static [(&'static str, &'static str)]| build(true, community, BUILTIN);
        let off = with(DEBUG_ENV);
        assert!(off.switch_url.is_none() && !off.switch.is_remote());
        assert_eq!(gates(&off), (false, false));
        off.network.grant_fixture(Choice::Online);
        assert_eq!(gates(&off), (true, false));
        assert_eq!(off.config().region.as_deref(), Some("本机测试"));

        static ON_ENV: &[(&str, &str)] = &[
            ("RESUME_PLATFORM_TEST_URL", "http://127.0.0.1:54321"),
            ("RESUME_PLATFORM_TEST_PUBLISHABLE_KEY", "sb_publishable_testtesttest"),
            ("RESUME_PLATFORM_TEST_COMMUNITY", "1"),
        ];
        let on = with(ON_ENV);
        on.network.grant_fixture(Choice::Online);
        assert!(on.switch_url.is_none());
        assert_eq!(gates(&on), (true, true));

        static ZERO_ENV: &[(&str, &str)] = &[
            ("RESUME_PLATFORM_TEST_URL", "http://127.0.0.1:54321"),
            ("RESUME_PLATFORM_TEST_PUBLISHABLE_KEY", "sb_publishable_testtesttest"),
            ("RESUME_PLATFORM_TEST_COMMUNITY", "0"),
        ];
        let zero = with(ZERO_ENV);
        zero.network.grant_fixture(Choice::Online);
        assert_eq!(gates(&zero), (true, false));
        // 强制值不能被远端文档改掉。
        assert!(!on.switch.apply(OFF));
        assert_eq!(gates(&on), (true, true));
    }

    #[test]
    fn a_debug_switch_url_hands_control_to_the_fake_server() {
        static ENV: &[(&str, &str)] = &[
            ("RESUME_PLATFORM_TEST_URL", "http://127.0.0.1:54321"),
            ("RESUME_PLATFORM_TEST_PUBLISHABLE_KEY", "sb_publishable_testtesttest"),
            ("RESUME_PLATFORM_TEST_COMMUNITY", "1"),
            ("RESUME_PLATFORM_TEST_SWITCH_URL", "http://127.0.0.1:8793/v1/switch"),
        ];
        let account = build(true, ENV, BUILTIN);
        account.network.grant_fixture(Choice::Online);
        assert_eq!(account.switch_url.as_ref().map(Url::as_str), Some("http://127.0.0.1:8793/v1/switch"));
        // COMMUNITY=1 在这种模式下不算数，开关说了算；没读到之前是关。
        assert_eq!(gates(&account), (false, false));
        assert!(account.switch.apply(ON));
        assert_eq!(gates(&account), (true, true));
        assert!(account.switch.apply(OFF));
        assert_eq!(gates(&account), (false, false));
    }

    #[test]
    fn a_bad_debug_switch_url_means_off_not_forced_on() {
        static ENV: &[(&str, &str)] = &[
            ("RESUME_PLATFORM_TEST_URL", "http://127.0.0.1:54321"),
            ("RESUME_PLATFORM_TEST_PUBLISHABLE_KEY", "sb_publishable_testtesttest"),
            ("RESUME_PLATFORM_TEST_COMMUNITY", "1"),
            ("RESUME_PLATFORM_TEST_SWITCH_URL", "http://example.test/v1/switch"),
        ];
        let account = build(true, ENV, BUILTIN);
        assert!(account.remote.is_some() && account.switch_url.is_none());
        assert_eq!(gates(&account), (false, false));
    }

    #[test]
    fn debug_never_mounts_the_same_hosted_project_as_the_builtin_config() {
        let test_account = |url: &str, builtin: &str, with_switch: bool| {
            PlatformAccount::build(
                true,
                |name| match name {
                    "RESUME_PLATFORM_TEST_URL" => Some(url.to_owned()),
                    "RESUME_PLATFORM_TEST_PUBLISHABLE_KEY" => Some("sb_publishable_testtesttest".to_owned()),
                    "RESUME_PLATFORM_TEST_REGION" => Some("tokyo".to_owned()),
                    "RESUME_PLATFORM_TEST_COMMUNITY" => Some("1".to_owned()),
                    "RESUME_PLATFORM_TEST_SWITCH_URL" if with_switch => Some("http://127.0.0.1:8793/v1/switch".to_owned()),
                    _ => None,
                },
                builtin,
                None,
                platform_switch::system_clock(),
            )
        };
        for url in [
            "https://abcdefghij0123456789.supabase.co/",
            "https://abcdefghij0123456789.supabase.co",
            "HTTPS://ABCDEFGHIJ0123456789.SUPABASE.CO/",
            "https://abcdefghij0123456789.supabase.co:443/",
            "https://abcdefghij0123456789.supabase.co:9443/",
        ] {
            for with_switch in [false, true] {
                let account = test_account(url, BUILTIN, with_switch);
                assert!(account.remote.is_none() && account.switch_url.is_none(), "{url}");
                assert_eq!(gates(&account), (false, false));
            }
        }
        // The built-in reference still protects the project when its other
        // settings are incomplete. A different hosted reference remains valid.
        let partial = r#"{"url":"https://ABCDEFGHIJ0123456789.SUPABASE.CO","publishable_key":null,"region":17}"#;
        assert!(test_account("https://abcdefghij0123456789.supabase.co/", partial, false).remote.is_none());
        let other = test_account("https://0123456789abcdefghij.supabase.co/", BUILTIN, false);
        other.network.grant_fixture(Choice::Online);
        assert_eq!(gates(&other), (true, true));
        let local = test_account("http://127.0.0.1:54321/", BUILTIN, false);
        local.network.grant_fixture(Choice::Online);
        assert_eq!(gates(&local), (true, true));
        assert!(test_account("https://abcdefghij0123456789.supabase.co/", EMPTY_BUILTIN, false).remote.is_some());
    }

    #[test]
    fn a_hosted_debug_project_still_needs_a_known_region() {
        static ENV: &[(&str, &str)] = &[
            ("RESUME_PLATFORM_TEST_URL", "https://abcdefghij0123456789.supabase.co"),
            ("RESUME_PLATFORM_TEST_PUBLISHABLE_KEY", "sb_publishable_testtesttest"),
        ];
        assert!(build(true, ENV, EMPTY_BUILTIN).remote.is_none());
        static WITH_REGION: &[(&str, &str)] = &[
            ("RESUME_PLATFORM_TEST_URL", "https://abcdefghij0123456789.supabase.co"),
            ("RESUME_PLATFORM_TEST_PUBLISHABLE_KEY", "sb_publishable_testtesttest"),
            ("RESUME_PLATFORM_TEST_REGION", "tokyo"),
        ];
        assert_eq!(build(true, WITH_REGION, EMPTY_BUILTIN).remote.map(|remote| remote.region), Some("东京".to_owned()));
        static SECRET: &[(&str, &str)] = &[
            ("RESUME_PLATFORM_TEST_URL", "http://127.0.0.1:54321"),
            ("RESUME_PLATFORM_TEST_PUBLISHABLE_KEY", "sb_secret_testtesttest"),
        ];
        assert!(build(true, SECRET, EMPTY_BUILTIN).remote.is_none());
    }

    /// 前端（account-ui.ts 的 `AccountConfig`）和事件处理读的键：只加不改名。
    #[test]
    fn the_json_keys_the_frontend_reads_stay_put() {
        let account = build(false, &[], BUILTIN);
        account.network.grant_fixture(Choice::Online);
        assert!(account.switch.apply(ON));
        let config = serde_json::to_value(account.config()).unwrap();
        let mut keys: Vec<&str> = config.as_object().unwrap().keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(keys, ["community_enabled", "configured", "enabled", "network_choice", "ordinary_available", "region", "switch_pending"]);
        assert_eq!(config["enabled"], true);
        assert_eq!(config["community_enabled"], true);
        assert_eq!(config["region"], "新加坡");
        let event = serde_json::to_value(platform_switch::Flags { account: true, community: false }).unwrap();
        assert_eq!(event, serde_json::json!({"account": true, "community": false}));
        assert_eq!(platform_switch::EVENT, "platform-switch-changed");
    }

    #[test]
    fn the_committed_builtin_config_is_empty_or_a_valid_hosted_project() {
        let config: BuiltinConfig = serde_json::from_str(BUILTIN_CONFIG).expect("platform-prod.json parses");
        let empty = config.url.is_empty() && config.publishable_key.is_empty() && config.region.is_empty();
        let account = build(false, &[], BUILTIN_CONFIG);
        assert!(empty || account.remote.is_some(), "platform-prod.json 填了一半或不合规");
        assert!(!BUILTIN_CONFIG.contains("sb_secret_") && !BUILTIN_CONFIG.contains("service_role"));
    }
}

#[cfg(test)]
#[path = "platform_network_loopback_tests.rs"]
mod network_loopback_tests;

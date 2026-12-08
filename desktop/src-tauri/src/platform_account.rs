use std::io::Cursor;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use image::{codecs::png::PngEncoder, imageops::FilterType, ImageDecoder, ImageEncoder};
use reqwest::{header::HeaderValue, Client, Method};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use tokio::sync::Mutex;
use url::Url;

const ACCOUNT: &str = "/functions/v1/platform-account";
const DELETE: &str = "/functions/v1/platform-delete-account";
const CONSENT_VERSION: &str = "overseas-data-v1";
const MAX_AVATAR_INPUT: usize = 10 * 1024 * 1024;
pub const DISMISS_EVENT: &str = "platform-account-dismiss";

#[derive(Serialize)]
pub struct AccountConfig {
    enabled: bool,
    region: Option<String>,
    community_enabled: bool,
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
}

impl State {
    fn forget_session(&mut self) {
        self.session = None;
        self.profile = None;
        self.deletion = None;
    }
}

pub struct PlatformAccount {
    remote: Option<Remote>,
    state: Mutex<State>,
}

struct Remote {
    base: Url,
    key: HeaderValue,
    region: String,
    community_enabled: bool,
    client: Client,
}

impl PlatformAccount {
    pub fn from_env() -> Self {
        let remote = if cfg!(debug_assertions) {
            Remote::from_env()
        } else {
            None
        };
        Self {
            remote,
            state: Mutex::new(State::default()),
        }
    }
}

impl Remote {
    fn from_env() -> Option<Self> {
        let base = Url::parse(&std::env::var("RESUME_PLATFORM_TEST_URL").ok()?).ok()?;
        let domain = base.host_str()?;
        let local = matches!(domain, "localhost" | "127.0.0.1" | "[::1]");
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
        let key = std::env::var("RESUME_PLATFORM_TEST_PUBLISHABLE_KEY").ok()?;
        if !key.starts_with("sb_publishable_") {
            return None;
        }
        let mut header = HeaderValue::from_str(&key).ok()?;
        header.set_sensitive(true);
        let region = if local {
            "本机测试"
        } else {
            match std::env::var("RESUME_PLATFORM_TEST_REGION").ok()?.as_str() {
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
            community_enabled: std::env::var("RESUME_PLATFORM_TEST_COMMUNITY").as_deref()
                == Ok("1"),
            client,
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
        match self.vault()?.get_password() {
            Ok(saved) => serde_json::from_str(&saved)
                .map(Some)
                .map_err(|_| AccountError::new("credential_unavailable")),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(AccountError::new("credential_unavailable")),
        }
    }

    fn save(&self, session: &Session) -> Result<()> {
        let value = serde_json::to_string(session)
            .map_err(|_| AccountError::new("credential_unavailable"))?;
        self.vault()?
            .set_password(&value)
            .map_err(|_| AccountError::new("credential_unavailable"))
    }

    fn clear(&self) -> Result<()> {
        match self.vault()?.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(_) => Err(AccountError::new("credential_unavailable")),
        }
    }

    async fn request<T: DeserializeOwned>(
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
                Some("account_unavailable") => "account_unavailable",
                Some("account_pending") => "account_pending",
                Some("mail_unavailable") => "mail_unavailable",
                Some("invalid_post") => "invalid_post",
                Some("invalid_comment") => "invalid_comment",
                Some("report_unavailable") => "report_unavailable",
                Some("already_reported") => "already_reported",
                Some("report_pending") => "report_pending",
                Some("comment_not_found") => "comment_not_found",
                Some("comment_changed") => "comment_changed",
                Some("duplicate_comment") => "duplicate_comment",
                Some("notification_not_found") => "notification_not_found",
                Some("invalid_poll") => "invalid_poll",
                Some("invalid_option") => "invalid_option",
                Some("poll_not_found") => "poll_not_found",
                Some("poll_closed") => "poll_closed",
                Some("interaction_blocked") => "interaction_blocked",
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

    async fn profile(&self, session: &Session) -> Result<Profile> {
        self.request(ACCOUNT, json!({"action":"profile"}), Some(session))
            .await
    }

    async fn expire(&self, state: &mut State) -> Result<()> {
        state.forget_session();
        self.clear()
    }

    async fn finish_deletion(&self, state: &mut State, body: Value) -> Result<Value> {
        if let Err(error) = self
            .request::<Value>(DELETE, body, state.session.as_ref())
            .await
        {
            state.profile = None;
            return Err(error);
        }
        state.credential_cleanup_pending = self.expire(state).await.is_err();
        Ok(json!({"credential_cleanup_pending": state.credential_cleanup_pending}))
    }

    async fn accept_session(&self, state: &mut State, mut session: Session) -> Result<Profile> {
        if session.expires_at == 0 {
            session.expires_at = time_now() + session.expires_in;
        }
        let profile = self.profile(&session).await?;
        self.save(&session)?;
        state.credential_cleanup_pending = false;
        state.session = Some(session);
        state.profile = Some(profile.clone());
        state.registration = None;
        Ok(profile)
    }

    async fn restore(&self, state: &mut State) -> Result<Option<Profile>> {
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
            let updated = self
                .request::<Session>(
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
                }
                Err(error) if error.code == "login_required" => {
                    self.expire(state).await?;
                    return Ok(None);
                }
                Err(error) => return Err(error),
            }
        }
        if state.profile.is_none() {
            let session = state.session.as_ref().expect("account session initialized");
            match self.profile(session).await {
                Ok(profile) => state.profile = Some(profile),
                Err(error) if matches!(error.code, "login_required" | "account_unavailable") => {
                    self.expire(state).await?;
                }
                Err(error) => return Err(error),
            }
        }
        Ok(state.profile.clone())
    }

    async fn signed_image(
        &self,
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
    RegisterSend {
        flow: uuid::Uuid,
        email: String,
        consent_version: String,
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
    AccountConfig {
        enabled: state.remote.is_some(),
        region: state.remote.as_ref().map(|remote| remote.region.clone()),
        community_enabled: state
            .remote
            .as_ref()
            .is_some_and(|remote| remote.community_enabled),
    }
}

#[tauri::command]
pub async fn platform_account_action(
    account: tauri::State<'_, PlatformAccount>,
    action: AccountAction,
) -> Result<Value> {
    let remote = account
        .remote
        .as_ref()
        .ok_or(AccountError::new("platform_unavailable"))?;
    let mut state = account.state.lock().await;
    match action {
        AccountAction::Restore => {
            return remote
                .restore(&mut state)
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
                .request::<Value>(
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
                .request(
                    "/auth/v1/verify",
                    json!({"email":email,"token":code,"type":"email"}),
                    None,
                )
                .await?;
            return remote
                .accept_session(&mut state, session)
                .await
                .map(|profile| json!(profile));
        }
        AccountAction::RegisterSend {
            flow,
            email,
            consent_version,
        } => {
            if consent_version != CONSENT_VERSION {
                return Err(AccountError::new("consent_required"));
            }
            let challenge: Challenge = remote.request(ACCOUNT,
                json!({"action":"register_send","email":email,"consent_version":consent_version}), None).await?;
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
            let verified: Verified = remote.request(ACCOUNT, json!({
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
            let result: Registered = remote.request(ACCOUNT, json!({
                "action":"register_finish","email":draft.email,"challenge_id":draft.challenge,
                "proof":proof,"nickname":nickname,
            }), None).await?;
            return remote
                .accept_session(&mut state, result.session)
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
                    .request::<Value>(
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

    remote
        .restore(&mut state)
        .await?
        .ok_or(AccountError::new("login_required"))?;
    match action {
        AccountAction::ReadAvatar { id } => {
            let session = state
                .session
                .clone()
                .ok_or(AccountError::new("login_required"))?;
            drop(state);
            remote
                .signed_image(id, &session, "platform-avatars")
                .await
                .map(|data| json!(data))
        }
        AccountAction::Nickname { nickname } => {
            let profile: Profile = remote
                .request(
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
                .request(ACCOUNT, body, state.session.as_ref())
                .await?;
            state.profile = Some(profile.clone());
            Ok(json!(profile))
        }
        AccountAction::DeleteSend { flow } => {
            let challenge: Challenge = remote
                .request(DELETE, json!({"action":"send"}), state.session.as_ref())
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
                    .request(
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
            remote.finish_deletion(state, body).await
        }
        AccountAction::DeleteResume => {
            remote
                .finish_deletion(&mut state, json!({"action":"resume"}))
                .await
        }
        _ => unreachable!("public account action was handled above"),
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
    Save {
        owner: uuid::Uuid,
        submission: Value,
    },
    Delete {
        owner: uuid::Uuid,
        id: uuid::Uuid,
    },
}

#[tauri::command]
pub async fn platform_community_action(
    account: tauri::State<'_, PlatformAccount>,
    action: CommunityAction,
) -> Result<Value> {
    let remote = account
        .remote
        .as_ref()
        .filter(|remote| remote.community_enabled)
        .ok_or(AccountError::new("platform_unavailable"))?;
    if let CommunityAction::Image { id, full: true } = action {
        let mut state = account.state.lock().await;
        remote.restore(&mut state).await?;
        let session = state
            .session
            .clone()
            .ok_or(AccountError::new("login_required"))?;
        drop(state);
        return remote
            .signed_image(id, &session, "platform-post-images")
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
            .restore(&mut state)
            .await?
            .ok_or(AccountError::new("login_required"))?;
        if owner.is_some_and(|id| profile.id != id.to_string()) {
            return Err(AccountError::new("login_required"));
        }
        state.session.clone()
    } else {
        None
    };
    remote.request(path, body, session.as_ref()).await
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
    if !account
        .remote
        .as_ref()
        .is_some_and(|remote| remote.community_enabled)
    {
        return Err(AccountError::new("platform_unavailable"));
    }
    if png.len() > 14 * 1024 * 1024 {
        return Err(AccountError::new("invalid_image"));
    }
    tauri::async_runtime::spawn_blocking(move || {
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
    .map_err(|_| AccountError::new("invalid_image"))?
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

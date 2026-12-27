//! Real native account/client and switch requests against owned loopback HTTP
//! endpoints. No project credentials, OS keychain records or external calls.
use super::*;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Condvar, Mutex as StdMutex,
};
use std::thread;

const BUILTIN: &str = r#"{"url":"","publishable_key":"","region":""}"#;
const FLAGS: &str =
    r#"{"v":1,"account":{"stable":true,"beta":true},"community":{"stable":true,"beta":true}}"#;
const OWNER: &str = "b1000000-0000-4000-8000-000000000001";
const IMAGE: &str = "b1000000-0000-4000-8000-000000000002";
const REVISION: &str = "b1000000-0000-4000-8000-000000000003";

#[derive(Clone, Debug)]
struct Hit {
    path: String,
    body: Value,
}
struct Fixture {
    base: String,
    hits: Arc<StdMutex<Vec<Hit>>>,
    stop: Arc<AtomicBool>,
    slow: Arc<(StdMutex<Option<&'static str>>, Condvar)>,
    acceptor: Option<thread::JoinHandle<()>>,
}

fn read_request(stream: &mut TcpStream) -> Option<Hit> {
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .ok()?;
    stream
        .set_write_timeout(Some(Duration::from_secs(10)))
        .ok()?;
    stream.set_nodelay(true).ok()?;
    let mut data = Vec::new();
    let mut bytes = [0; 4096];
    let header_end = loop {
        let n = stream.read(&mut bytes).ok()?;
        if n == 0 {
            return None;
        }
        data.extend_from_slice(&bytes[..n]);
        if let Some(end) = data.windows(4).position(|chunk| chunk == b"\r\n\r\n") {
            break end + 4;
        }
        if data.len() > 32_768 {
            return None;
        }
    };
    let header = String::from_utf8_lossy(&data[..header_end]);
    let path = header.lines().next()?.split_whitespace().nth(1)?.to_owned();
    let length = header
        .lines()
        .find_map(|line| {
            let (key, value) = line.split_once(':')?;
            key.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse::<usize>().ok())
                .flatten()
        })
        .unwrap_or(0);
    while data.len() < header_end + length {
        let n = stream.read(&mut bytes).ok()?;
        if n == 0 {
            return None;
        }
        data.extend_from_slice(&bytes[..n]);
    }
    let body = if length > 0 {
        serde_json::from_slice(&data[header_end..header_end + length]).ok()?
    } else {
        Value::Null
    };
    Some(Hit { path, body })
}

fn answer(hit: &Hit) -> Value {
    let path = hit.path.as_str();
    if path == "/switch" {
        return serde_json::from_str(FLAGS).unwrap();
    }
    if path == "/auth/v1/verify" {
        return json!({"access_token":"fixture-synthetic-access","refresh_token":"fixture-synthetic-refresh","expires_in":3600});
    }
    if path == ACCOUNT {
        return match hit.body["action"].as_str() {
            Some("profile") => {
                json!({"id":OWNER,"email":"synthetic@example.test","nickname":"合成账号","avatar_id":IMAGE,
                "avatar_preset":null,"banned":false,"deleting":false,"policy_confirmation_required":false,"policy_status":"current"})
            }
            Some("registration_policy") => {
                json!({"registration":{"mode":"test","version":"overseas-data-v1","actions":{}}})
            }
            Some("register_send") => json!({"challenge_id":REVISION}),
            Some("policy_status") => {
                json!({"status":"current","revision":REVISION,"policy_epoch":null,"registration":null})
            }
            Some("policy_withdraw") => {
                json!({"status":"withdrawn","revision":REVISION,"policy_epoch":null,"registration":null})
            }
            _ => json!({}),
        };
    }
    if path.starts_with("/functions/v1/platform-media?") {
        return json!({"path":format!("/storage/v1/object/sign/platform-avatars/{IMAGE}?token=fixture")});
    }
    if path.ends_with("platform_community_preview") {
        return json!({"items":[],"has_more":false});
    }
    if path.ends_with("platform_community_preview_image") {
        return json!("fixture-image");
    }
    json!({})
}

impl Fixture {
    fn new() -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let base = format!("http://{}/", listener.local_addr().unwrap());
        listener.set_nonblocking(true).unwrap();
        let hits = Arc::new(StdMutex::new(Vec::new()));
        let stop = Arc::new(AtomicBool::new(false));
        let slow = Arc::new((StdMutex::new(None), Condvar::new()));
        let (recorded, stopped, delayed) = (hits.clone(), stop.clone(), slow.clone());
        let acceptor = thread::spawn(move || {
            while !stopped.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((mut stream, _)) => {
                        // Darwin may inherit O_NONBLOCK from the acceptor. The
                        // request reader expects blocking I/O with a timeout.
                        stream.set_nonblocking(false).unwrap();
                        let (recorded, delayed) = (recorded.clone(), delayed.clone());
                        thread::spawn(move || {
                            let Some(hit) = read_request(&mut stream) else {
                                return;
                            };
                            recorded.lock().unwrap().push(hit.clone());
                            let (lock, wake) = &*delayed;
                            let mut current = lock.lock().unwrap();
                            while current.is_some_and(|prefix| hit.path.starts_with(prefix)) {
                                current = wake.wait(current).unwrap();
                            }
                            drop(current);
                            let body = answer(&hit).to_string();
                            let response = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body);
                            let _ = stream.write_all(response.as_bytes());
                            let _ = stream.flush();
                        });
                    }
                    Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(3))
                    }
                    Err(_) => break,
                }
            }
        });
        Self {
            base,
            hits,
            stop,
            slow,
            acceptor: Some(acceptor),
        }
    }
    fn account(&self, root: &std::path::Path) -> Arc<PlatformAccount> {
        let mut account = PlatformAccount::build(
            true,
            |name| match name {
                "RESUME_PLATFORM_TEST_URL" => Some(self.base.clone()),
                "RESUME_PLATFORM_TEST_PUBLISHABLE_KEY" => {
                    Some("sb_publishable_fixture_only".into())
                }
                "RESUME_PLATFORM_TEST_SWITCH_URL" => Some(format!("{}switch", self.base)),
                _ => None,
            },
            BUILTIN,
            Some(root),
            platform_switch::system_clock(),
        );
        let remote = account.remote.as_mut().unwrap();
        remote.fixture_vault = Some(StdMutex::new(None));
        // Owned fixture only. Ignore host/system proxies and keep packet timing
        // deterministic even when the rest of the Rust suite exercises HTTP.
        remote.client = Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(20))
            .connect_timeout(Duration::from_secs(10))
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .build()
            .unwrap();
        Arc::new(account)
    }
    fn delay(&self, prefix: Option<&'static str>) {
        *self.slow.0.lock().unwrap() = prefix;
        self.slow.1.notify_all();
    }
    fn recorded(&self) -> Vec<Hit> {
        self.hits.lock().unwrap().clone()
    }
    fn count(&self, prefix: &str) -> usize {
        self.recorded()
            .iter()
            .filter(|hit| hit.path.starts_with(prefix))
            .count()
    }
    async fn wait_for(&self, prefix: &str, count: usize) {
        tokio::time::timeout(Duration::from_secs(8), async {
            while self.count(prefix) < count {
                tokio::time::sleep(Duration::from_millis(5)).await;
            }
        })
        .await
        .expect("loopback request recorded");
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        self.delay(None);
        self.stop.store(true, Ordering::Release);
        if let Some(thread) = self.acceptor.take() {
            let _ = thread.join();
        }
    }
}

fn run_switch(
    account: &PlatformAccount,
    seen: Arc<StdMutex<Vec<Flags>>>,
) -> tokio::task::JoinHandle<()> {
    let switch = account.switch.clone();
    let gate = account.network.clone();
    let url = account.switch_url.clone().unwrap();
    let client = Client::builder()
        .no_proxy()
        .timeout(Duration::from_secs(10))
        .connect_timeout(Duration::from_secs(5))
        .redirect(reqwest::redirect::Policy::none())
        .retry(reqwest::retry::never())
        .build()
        .unwrap();
    tokio::spawn(platform_switch::run_authorized(
        switch,
        gate,
        client,
        url,
        move |flags| seen.lock().unwrap().push(flags),
    ))
}
fn choose(account: &PlatformAccount, choice: Choice) {
    account
        .network
        .set(choice, || account.switch.invalidate())
        .unwrap();
}
async fn ready(account: &PlatformAccount) {
    tokio::time::timeout(Duration::from_secs(8), async {
        while !account.config().enabled {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
    })
    .await
    .expect("remote account switch open");
}
#[track_caller]
fn ok<T>(result: Result<T>) -> T {
    match result {
        Ok(value) => value,
        Err(error) => panic!("unexpected account error {}", error.code),
    }
}
fn denied<T>(result: Result<T>, expected: &str) {
    assert_eq!(result.err().map(|error| error.code), Some(expected));
}

#[tokio::test]
async fn real_native_requests_obey_opt_in_preview_registration_and_rights_only_reconnect() {
    let fixture = Fixture::new();
    let root = tempfile::tempdir().unwrap();
    let account = fixture.account(root.path());
    // Simulate a prior/cache ON response: without an independent local grant it
    // never enables account or community traffic.
    assert!(account.switch.apply(FLAGS.as_bytes()));
    let switch = run_switch(&account, Arc::new(StdMutex::new(Vec::new())));
    denied(
        account_action(&account, AccountAction::RegistrationPolicy).await,
        "network_opt_in_required",
    );
    denied(
        community_action(&account, CommunityAction::Preview).await,
        "network_opt_in_required",
    );
    denied(
        community_action(
            &account,
            CommunityAction::PreviewImage {
                id: IMAGE.parse().unwrap(),
            },
        )
        .await,
        "network_opt_in_required",
    );
    denied(
        account_action(
            &account,
            AccountAction::ReadAvatar {
                id: IMAGE.parse().unwrap(),
            },
        )
        .await,
        "network_opt_in_required",
    );
    tokio::time::sleep(Duration::from_millis(40)).await;
    assert!(fixture.recorded().is_empty());
    choose(&account, Choice::Off); // Decline or a repeated explicit denial.
    tokio::time::sleep(Duration::from_millis(40)).await;
    assert!(fixture.recorded().is_empty());

    choose(&account, Choice::Online);
    ready(&account).await;
    assert_eq!(fixture.recorded().len(), 1);
    assert_eq!(fixture.recorded()[0].path, "/switch");
    ok(community_action(&account, CommunityAction::Preview).await);
    ok(community_action(
        &account,
        CommunityAction::PreviewImage {
            id: IMAGE.parse().unwrap(),
        },
    )
    .await);
    ok(account_action(&account, AccountAction::RegistrationPolicy).await);
    let hits = fixture.recorded();
    assert_eq!(hits[1].path, "/rest/v1/rpc/platform_community_preview");
    assert_eq!(
        hits[2].path,
        "/rest/v1/rpc/platform_community_preview_image"
    );
    assert_eq!(hits[3].body, json!({"action":"registration_policy"}));
    assert!(hits.iter().all(|hit| hit.body.get("email").is_none()));
    let evidence = json!({"mode":"test","version":"overseas-data-v1","actions":{
        "age":{"confirmed":true,"version":"overseas-data-v1","sha256":null},
        "agreement":{"confirmed":true,"version":"overseas-data-v1","sha256":null},
        "privacy":{"confirmed":true,"version":"overseas-data-v1","sha256":null},
        "overseas":{"confirmed":true,"version":"overseas-data-v1","sha256":null}
    }});
    ok(account_action(
        &account,
        AccountAction::RegisterSend {
            flow: uuid::Uuid::new_v4(),
            email: "synthetic@example.test".into(),
            consent_version: "overseas-data-v1".into(),
            registration_confirmation: evidence.clone(),
        },
    )
    .await);
    assert_eq!(
        fixture.recorded()[4].body["registration_confirmation"],
        evidence
    );
    ok(account_action(
        &account,
        AccountAction::LoginSend {
            email: "synthetic@example.test".into(),
        },
    )
    .await);
    ok(account_action(
        &account,
        AccountAction::LoginVerify {
            email: "synthetic@example.test".into(),
            code: "123456".into(),
        },
    )
    .await);

    fixture.delay(Some("/functions/v1/platform-media"));
    let pending = {
        let account = account.clone();
        tokio::spawn(async move {
            account_action(
                &account,
                AccountAction::ReadAvatar {
                    id: IMAGE.parse().unwrap(),
                },
            )
            .await
        })
    };
    fixture.wait_for("/functions/v1/platform-media", 1).await;
    choose(&account, Choice::Off);
    denied(pending.await.unwrap(), "network_opt_in_required");
    fixture.delay(None);
    tokio::time::sleep(Duration::from_millis(30)).await;
    assert_eq!(fixture.count("/storage/v1/object/sign/"), 0);
    let total = fixture.recorded().len();
    denied(
        account_action(&account, AccountAction::Restore).await,
        "network_opt_in_required",
    );
    denied(
        community_action(
            &account,
            CommunityAction::Delete {
                owner: OWNER.parse().unwrap(),
                id: IMAGE.parse().unwrap(),
            },
        )
        .await,
        "network_opt_in_required",
    );
    assert_eq!(fixture.recorded().len(), total);
    assert!(
        ok(account.remote.as_ref().unwrap().load()).is_some(),
        "private session retained"
    );

    choose(&account, Choice::Rights);
    ready(&account).await;
    assert_eq!(fixture.count("/switch"), 2);
    ok(account_action(&account, AccountAction::Restore).await);
    ok(account_action(
        &account,
        AccountAction::PolicyStatus {
            owner: OWNER.parse().unwrap(),
        },
    )
    .await);
    ok(account_action(
        &account,
        AccountAction::PolicyWithdraw {
            owner: OWNER.parse().unwrap(),
            expected_revision: REVISION.parse().unwrap(),
            request_id: uuid::Uuid::new_v4(),
        },
    )
    .await);
    ok(community_action(
        &account,
        CommunityAction::Delete {
            owner: OWNER.parse().unwrap(),
            id: IMAGE.parse().unwrap(),
        },
    )
    .await);
    let after_rights = fixture.recorded().len();
    denied(
        community_action(&account, CommunityAction::Preview).await,
        "network_rights_only",
    );
    denied(
        account_action(&account, AccountAction::RegistrationPolicy).await,
        "network_rights_only",
    );
    denied(
        account_action(
            &account,
            AccountAction::ReadAvatar {
                id: IMAGE.parse().unwrap(),
            },
        )
        .await,
        "network_rights_only",
    );
    denied(
        account_action(
            &account,
            AccountAction::Nickname {
                nickname: "new".into(),
            },
        )
        .await,
        "network_rights_only",
    );
    assert_eq!(fixture.recorded().len(), after_rights);
    switch.abort();
}

#[tokio::test]
async fn revoked_switch_response_cannot_publish_cache_or_emit_stale_open() {
    let fixture = Fixture::new();
    let root = tempfile::tempdir().unwrap();
    let account = fixture.account(root.path());
    let events = Arc::new(StdMutex::new(Vec::new()));
    let switch = run_switch(&account, events.clone());
    fixture.delay(Some("/switch"));
    choose(&account, Choice::Online);
    fixture.wait_for("/switch", 1).await;
    choose(&account, Choice::Off);
    fixture.delay(None);
    tokio::time::sleep(Duration::from_millis(40)).await;
    assert!(!account.config().enabled);
    assert_eq!(account.switch.flags(), Flags::OFF);
    assert!(!root.path().join("platform-switch.json").exists());
    assert!(events.lock().unwrap().is_empty());
    choose(&account, Choice::Rights);
    ready(&account).await;
    assert_eq!(fixture.count("/switch"), 2);
    switch.abort();
}

#[tokio::test]
async fn remote_switch_close_or_off_on_retires_inflight_signed_image_before_download() {
    check_pending_photo(br#"{"v":1,"account":{"stable":false,"beta":false},"community":{"stable":false,"beta":false}}"#).await;
}

const ACCOUNT_ONLY: &[u8] =
    br#"{"v":1,"account":{"stable":true,"beta":true},"community":{"stable":false,"beta":false}}"#;

#[tokio::test]
async fn community_only_close_fences_photo_without_retiring_account() {
    check_pending_photo(ACCOUNT_ONLY).await;
}

async fn check_pending_photo(closed: &[u8]) {
    let fixture = Fixture::new();
    let root = tempfile::tempdir().unwrap();
    let account = fixture.account(root.path());
    let switch = run_switch(&account, Arc::new(StdMutex::new(Vec::new())));
    choose(&account, Choice::Online);
    ready(&account).await;
    ok(account_action(
        &account,
        AccountAction::LoginVerify {
            email: "synthetic@example.test".into(),
            code: "123456".into(),
        },
    )
    .await);
    fixture.delay(Some("/functions/v1/platform-media"));
    let pending = {
        let account = account.clone();
        tokio::spawn(async move {
            account_action(
                &account,
                AccountAction::ReadAvatar {
                    id: IMAGE.parse().unwrap(),
                },
            )
            .await
        })
    };
    fixture.wait_for("/functions/v1/platform-media", 1).await;
    assert!(account.switch.apply(closed));
    assert!(account.switch.apply(FLAGS.as_bytes()));
    fixture.delay(None);
    denied(pending.await.unwrap(), "platform_unavailable");
    assert_eq!(fixture.count("/storage/v1/object/sign/"), 0);
    if closed == ACCOUNT_ONLY {
        assert!(account.switch.apply(ACCOUNT_ONLY));
        let before = fixture.recorded().len();
        denied(
            account_action(&account, AccountAction::ReadAvatar { id: IMAGE.parse().unwrap() }).await,
            "platform_unavailable",
        );
        assert_eq!(fixture.recorded().len(), before);
        ok(account_action(&account, AccountAction::Restore).await);
        ok(account_action(
            &account,
            AccountAction::PolicyStatus { owner: OWNER.parse().unwrap() },
        )
        .await);
        assert_eq!(fixture.count("/functions/v1/platform-media"), 1);
    }
    switch.abort();
}

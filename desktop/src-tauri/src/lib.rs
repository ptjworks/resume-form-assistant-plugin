mod ai_capabilities;
mod ai_client;
mod ai_commands;
mod ai_complete;
#[cfg(test)]
mod ai_commands_tests;
mod ai_credentials;
mod cloud_credentials;
mod platform_account;
mod platform_switch;
mod platform_network;
mod cloud_backup;
mod cloud_backup_commands;
mod cloud_settings;
mod cloud_schedule;
mod ai_models;
mod ai_provider_commands;
mod ai_settings;
mod nm_register;
mod update_check;
mod feedback;
mod telemetry;
mod metrics_acceptance;
#[cfg(test)]
mod nm_register_tests;
mod cli;
mod discovery;
mod discovery_online;
mod discovery_update;
mod commands;
mod evidence_commands;
mod evidence_purge;
mod mail_import;
mod attachment_commands;
mod mailbox_commands;
mod backup_commands;
mod bridge_services;
mod recycle_commands;
mod restore;
mod resume_commands;
mod resume_file_commands;
mod todo_commands;
#[cfg(test)]
mod commands_regression;
mod ipc_client;
mod ipc_server;
mod lifecycle;
mod single_instance_guard;
mod legacy_import_commands;
mod nm;
mod note_commands;
mod plugin_bridge;

use archive_store::ArchiveStore;
use commands::{
    add_note, application_manager_loop, confirm_submit, correct_stage, create_application,
    get_application, list_applications, open_store, query_candidates, record_assessment,
    record_closed, record_interview, record_offer, record_rejected, record_withdrawn, set_recycle,
    update_application, CommandError, CorrectStageArgs, CreateApplicationArgs,
    ListApplicationsArgs, NoteArgs, ProgressEventArgs, SubmitArgs, UpdateApplicationArgs,
};
use data_service::{
    diagnostics_from, probe, write_diagnostics_file, write_log, DataHost, HostErrorDto, HostPaths,
    PairingDraft,
};
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, State};

pub use cli::prepare_stdio;

struct AppState {
    /// Held from a durable explicit quit until the process exits (#210).
    quit_guard: Mutex<Option<data_service::launch_policy::LaunchGuard>>,
    host: Mutex<Option<DataHost>>,
    host_error: Mutex<Option<HostErrorDto>>,
    paths: Mutex<Option<HostPaths>>,
    store: Arc<Mutex<Option<ArchiveStore>>>,
    store_error: Mutex<Option<CommandError>>,
    hidden_launch: bool,
    /// Serving the local endpoint. Held here so it lives exactly as long as the
    /// application does, which is what ties the unique listener to the unique writer.
    ipc: Mutex<Option<ipc_server::IpcService>>,
    /// Set once the main window is built, which happens after the endpoint is serving.
    main_window: lifecycle::MainWindowReady,
    /// The view `ui.open` asked for, until the page takes it.
    requested_view: lifecycle::RequestedView,
    /// D10：把到期登记给操作系统的那一位。整个进程共用一个，退出时要靠它撤销
    /// 全部未触发的计划。它不认识数据库，也不认识待办是什么。
    reminders: Box<dyn reminders::ReminderScheduler>,
    /// D11：桌面这条 AI Key 的存放处。只有发请求时才从这里取，
    /// 没有把 Key 交回界面的命令。
    credentials: Box<dyn ai_credentials::CredentialStore>,
    cloud_credentials: Box<dyn cloud_credentials::CredentialStore>,
    /// Prevent overlapping scheduled/manual scans. User actions use short
    /// SQLite/archive transactions and never wait for mailbox network IO.
    mailbox_gate: Mutex<()>,
    opened_attachments: Mutex<attachment_commands::OpenedAttachments>,
    /// None when workspace or journal startup fails; archive access stays available.
    cloud_backups: Mutex<Option<Arc<cloud_backup::Service>>>,
    /// D11：正在进行的分析请求。按 requestId 取消；同一条证据同时只允许一个，
    /// 不排队也不重试。
    ai_inflight: ai_commands::InflightRegistry,
    /// D13：上一次核对 Native Messaging 注册的结果。启动时算一次，手动重试时更新。
    native_messaging: Mutex<Vec<nm_register::Outcome>>,
    /// D13：上一次查到的可下载版本。「去下载页」开的是它，不是前端传来的任意地址。
    latest_update: Mutex<Option<update_check::UpdateInfo>>,
    /// 已下载并通过 SHA-256 校验的安装包记录。只在用户点「确认并打开安装程序」时打开。
    downloaded_update: Mutex<Option<update_check::VerifiedInstaller>>,
    /// 同一时刻只允许一个安装包下载任务。
    downloading_update: std::sync::atomic::AtomicBool,
}

fn ai_data_root(state: &AppState) -> Result<std::path::PathBuf, CommandError> {
    let guard = state.paths.lock().map_err(|e| CommandError {
        code: "STORE_ERROR".into(),
        message: e.to_string(),
    })?;
    let paths = guard.as_ref().ok_or_else(|| CommandError {
        code: "NO_DATA_DIR".into(),
        message: "还没有定位到用户数据目录，设置没有保存。".into(),
    })?;
    Ok(paths.data_root.clone())
}

/// 发请求之前再看一眼地址。`save` 已经拦过一次，但旧版本存下的配置、用户手改的
/// 文件、恢复回来的备份都可能绕过它——真正要紧的是**别把 Key 发出去**。
fn checked_url(api_url: &str) -> Result<(), CommandError> {
    match ai_settings::credential_in_url(api_url) {
        Some(problem) => Err(CommandError {
            code: "AI_URL_HAS_CREDENTIAL".into(),
            message: problem,
        }),
        None => Ok(()),
    }
}

fn preview_provider(
    data_root: &std::path::Path,
    creds: &dyn ai_credentials::CredentialStore,
) -> Result<ai_settings::AiProvider, CommandError> {
    let (provider, _key) = ai_provider_commands::active_with_key(data_root, creds)?;
    checked_url(&provider.api_url)?;
    Ok(provider)
}

#[cfg(test)]
mod ai_provider_wiring_tests {
    use super::*;

    #[test]
    fn preview_uses_the_current_provider_and_requires_its_key() {
        let dir = tempfile::tempdir().unwrap();
        let creds = ai_credentials::MemoryStore::default();
        let add = |name: &str, url: &str| {
            ai_settings::save_provider(dir.path(), ai_settings::ProviderInput {
                id: None, name: name.into(), api_url: url.into(), model: "m".into(), preset: None,
            }).unwrap().provider_id
        };
        let _first = add("A", "https://a.example/v1");
        let second = add("B", "https://b.example/v1");
        ai_provider_commands::set_active(dir.path(), &creds, &second).unwrap();
        assert_eq!(preview_provider(dir.path(), &creds).unwrap_err().code, "AI_NOT_CONFIGURED");
        ai_provider_commands::set_key(dir.path(), &creds, &second, "sk-b").unwrap();
        assert_eq!(preview_provider(dir.path(), &creds).unwrap().id, second);
    }
}

/// 这台机器上要写哪几份清单。三个平台的位置互不相同，不能共用一套路径。
fn native_messaging_targets(data_root: &std::path::Path) -> Vec<nm_register::Target> {
    #[cfg(windows)]
    {
        nm_register::windows_targets(data_root)
    }
    #[cfg(not(windows))]
    {
        let _ = data_root;
        let Ok(home) = std::env::var("HOME") else {
            return Vec::new();
        };
        let home = std::path::Path::new(&home);
        #[cfg(target_os = "macos")]
        {
            nm_register::mac_targets(home)
        }
        #[cfg(target_os = "linux")]
        {
            nm_register::linux_targets(home)
        }
        // 别的系统我们不发包，也就不知道浏览器读哪里。写一个猜的位置
        // 只会得到一个谁也不读的文件。
        #[cfg(not(any(target_os = "macos", target_os = "linux")))]
        {
            let _ = home;
            Vec::new()
        }
    }
}

fn native_messaging_registry() -> Box<dyn nm_register::Registry> {
    #[cfg(windows)]
    {
        Box::new(nm_register::HkcuRegistry)
    }
    #[cfg(not(windows))]
    {
        Box::new(nm_register::NoRegistry)
    }
}

/// 设成 `1` 时这个进程不写 Native Messaging 清单和注册表。只有开发构建认它。
///
/// 给 `tests/nm_host.rs` 用：那里以临时数据目录启动真桌面端，测完目录就删了。
/// Windows 的注册表键是全机一份，被改指向临时目录后，本机装好的网申快填就连不上浏览器。
/// 不能拿「设了 `RESUMEPRO_DATA_DIR`」当条件：带它的 dev 验收正是靠这次改写把浏览器
/// 接到 dev 桌面端上的。
const SKIP_NM_REGISTRATION_ENV: &str = "RESUMEPRO_SKIP_NM_REGISTRATION";

fn native_messaging_registration_skipped() -> bool {
    cfg!(debug_assertions)
        && std::env::var_os(SKIP_NM_REGISTRATION_ENV).is_some_and(|value| value == "1")
}

/// 核对一次注册，需要就写，并把结果存进状态。
///
/// 启动时跑一次，用户手动重试时再跑一次。写失败不影响应用别的部分：连不上浏览器
/// 是一件要说清楚的事，不是一件要拦住启动的事。
fn refresh_native_messaging(state: &AppState) -> Vec<nm_register::Outcome> {
    if native_messaging_registration_skipped() {
        return Vec::new();
    }
    let data_root = match state.paths.lock() {
        Ok(guard) => guard.as_ref().map(|p| p.data_root.clone()),
        Err(_) => None,
    };
    let Some(data_root) = data_root else {
        return Vec::new();
    };
    let exe = match std::env::current_exe() {
        Ok(exe) => exe,
        Err(err) => {
            return vec![nm_register::Outcome {
                browser: nm_register::Browser::Chrome,
                label: "本机".into(),
                registered: false,
                note: Some(format!("认不出自己的程序路径：{err}")),
            }]
        }
    };
    // 配对草稿里手填的 ID **只在开发构建里**并进清单。
    //
    // 正式构建不看它：那个文件在用户目录下，任何一个本机进程都能往里写；要是
    // 照单全收，写一行就等于给一个扩展永久授权读整本求职档案。正式版靠的是
    // manifest.json 里的公钥——本地 unpacked 和商店版是同一个 ID，本来也不需要填。
    let extra: Vec<String> = if cfg!(debug_assertions) {
        let draft = match state.host.lock() {
            Ok(guard) => guard.as_ref().map(|h| h.load_pairing_draft()),
            Err(_) => None,
        }
        .unwrap_or_default();
        [draft.chrome_extension_id, draft.edge_extension_id]
            .into_iter()
            .filter(|id| !id.trim().is_empty())
            .collect()
    } else {
        Vec::new()
    };
    let ids = nm_register::extension_ids(&extra);

    let targets = native_messaging_targets(&data_root);
    let files = nm_register::RealFiles;
    let registry = native_messaging_registry();
    let receipt_path = nm_register::receipt_path(&data_root);
    let receipt = nm_register::load_receipt(&files, &receipt_path);
    let (outcomes, next) = nm_register::ensure(
        &targets,
        &exe,
        &ids,
        &files,
        registry.as_ref(),
        receipt,
    );
    if let Err(problem) = nm_register::save_receipt(&files, &receipt_path, &next) {
        eprintln!("nm: 回执没写成：{problem}");
    }
    if let Ok(mut slot) = state.native_messaging.lock() {
        *slot = outcomes.clone();
    }
    outcomes
}

fn with_store<T>(
    state: &AppState,
    f: impl FnOnce(&ArchiveStore) -> Result<T, CommandError>,
) -> Result<T, CommandError> {
    let guard = state.store.lock().map_err(|e| CommandError {
        code: "STORE_ERROR".into(),
        message: e.to_string(),
    })?;
    match guard.as_ref() {
        Some(store) => f(store),
        None => Err(state
            .store_error
            .lock()
            .ok()
            .and_then(|slot| slot.clone())
            .unwrap_or(CommandError {
                code: "STORE_UNAVAILABLE".into(),
                message: "申请档案未能打开，未改用临时或内存数据库".into(),
            })),
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RuntimeStatus {
    app_version: String,
    product_name: String,
    identifier: String,
    platform: String,
    arch: String,
    program_dir: Option<String>,
    data_root: String,
    archive_dir: String,
    logs_dir: String,
    cache_dir: String,
    log_file: String,
    current_pointer: String,
    writable: bool,
    unique_writer: bool,
    window_visible: bool,
    hidden_launch: bool,
    autostart_enabled: bool,
    native_messaging_registered: bool,
    /// 每个浏览器注册成了没有、没成是因为什么。界面照这个说话。
    native_messaging: Vec<nm_register::Outcome>,
    /// 这次启动升级过数据库的话，迁移前那份自动备份在哪。没升级就是空。
    migration_backup: Option<String>,
    /// 读不到档案状态时不能把它当成「没有升级」；这个开关让界面如实说。
    migration_backup_unknown: bool,
    reminders_implemented: bool,
    close_window_means: String,
    quit_means: String,
    pairing: PairingDraft,
    error: Option<HostErrorDto>,
    runtime_label: String,
    webview_data_dir: Option<String>,
    webview_data_managed: bool,
    webview_data_note: String,
}

#[tauri::command]
fn get_runtime_status(app: AppHandle, state: State<AppState>) -> Result<RuntimeStatus, String> {
    let window_visible = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let host = state.host.lock().map_err(|e| e.to_string())?;
    let error = state.host_error.lock().map_err(|e| e.to_string())?.clone();
    let store_error = state.store_error.lock().map_err(|e| e.to_string())?.clone();
    let error = error.or_else(|| {
        store_error.map(|e| HostErrorDto {
            code: e.code,
            message: e.message,
            path: None,
            hint: "申请档案未能打开。不会改用临时或内存数据库。".into(),
        })
    });
    let paths = state.paths.lock().map_err(|e| e.to_string())?;
    let unique_writer = host.is_some();
    let pairing = host
        .as_ref()
        .map(|h| h.load_pairing_draft())
        .unwrap_or_default();
    let resolved = paths.clone().or_else(|| HostPaths::resolve().ok());
    // 升级时 archive-store 会在迁移前自动备份一份（D03）。它是「升级失败还有退路」
    // 这句话的凭据，得让用户看得见，而不是只躺在日志里。
    let (migration_backup, migration_backup_unknown) = match state.store.lock() {
        // A store that failed to open is also "unknown", not "no migration".
        Ok(guard) => match guard.as_ref() {
            Some(store) => (
                store
                    .migration_backup
                    .clone()
                    .map(|path| path.display().to_string()),
                false,
            ),
            None => (None, true),
        },
        Err(_) => (None, true),
    };
    // 注册结果是启动时算好的：状态查询不该顺手往盘上写东西。
    let native_messaging = state
        .native_messaging
        .lock()
        .map(|outcomes| outcomes.clone())
        .unwrap_or_default();
    let data_root = resolved
        .as_ref()
        .map(|p| p.data_root.display().to_string())
        .unwrap_or_default();
    let runtime_label = if let Some(err) = &error {
        format!("启动受限 · {}", err.code)
    } else if unique_writer && window_visible {
        "运行中 · 唯一写入者 · 窗口可见".to_string()
    } else if unique_writer {
        "运行中 · 唯一写入者 · 窗口已隐藏".to_string()
    } else {
        "未成为唯一写入者".to_string()
    };
    Ok(RuntimeStatus {
        app_version: app.package_info().version.to_string(),
        product_name: "网申快填".into(),
        identifier: "com.resumepro.desktop".into(),
        platform: std::env::consts::OS.into(),
        arch: std::env::consts::ARCH.into(),
        program_dir: data_service::program_dir().map(|p| p.display().to_string()),
        archive_dir: resolved
            .as_ref()
            .map(|p| p.archive_dir.display().to_string())
            .unwrap_or_default(),
        logs_dir: resolved
            .as_ref()
            .map(|p| p.logs_dir.display().to_string())
            .unwrap_or_default(),
        cache_dir: resolved
            .as_ref()
            .map(|p| p.cache_dir.display().to_string())
            .unwrap_or_default(),
        log_file: resolved
            .as_ref()
            .map(|p| data_service::log_path(p).display().to_string())
            .unwrap_or_default(),
        current_pointer: resolved
            .as_ref()
            .map(|p| p.current_pointer.display().to_string())
            .unwrap_or_default(),
        data_root,
        writable: host.is_some(), // initialization result; status polling must not write probe files
        unique_writer,
        window_visible,
        hidden_launch: state.hidden_launch,
        autostart_enabled: false,
        native_messaging_registered: native_messaging.iter().all(|o| o.registered)
            && !native_messaging.is_empty(),
        native_messaging,
        migration_backup,
        migration_backup_unknown,
        reminders_implemented: false,
        close_window_means: "hide-to-tray".into(),
        quit_means: "explicit-quit".into(),
        pairing,
        error,
        runtime_label,
        webview_data_dir: resolved.as_ref().and_then(|p| {
            data_service::webview_storage(p)
                .webview_data_dir
                .map(|d| d.display().to_string())
        }),
        webview_data_managed: resolved
            .as_ref()
            .map(|p| data_service::webview_storage(p).managed_by_app)
            .unwrap_or(false),
        webview_data_note: resolved
            .as_ref()
            .map(|p| data_service::webview_storage(p).note)
            .unwrap_or_default(),
    })
}

#[tauri::command]
fn export_diagnostics(app: AppHandle, state: State<AppState>) -> Result<serde_json::Value, String> {
    let unique = state.host.lock().map_err(|e| e.to_string())?.is_some();
    let paths = state
        .paths
        .lock()
        .map_err(|e| e.to_string())?
        .clone()
        .or_else(|| HostPaths::resolve().ok())
        .ok_or_else(|| "PATH_INVALID: cannot resolve data directory".to_string())?;
    let visible = app
        .get_webview_window("main")
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false);
    let extra = [
        ("windowVisible", if visible { "true" } else { "false" }),
        (
            "hiddenLaunch",
            if state.hidden_launch { "true" } else { "false" },
        ),
    ];
    let mut body = diagnostics_from(&paths, unique, &extra);
    let available = state.store.lock().map_err(|e| e.to_string())?.is_some();
    let store_error = state.store_error.lock().map_err(|e| e.to_string())?.clone();
    add_archive_diagnostics(&mut body, &paths, available, store_error.as_ref());
    let dest = write_diagnostics_file(&paths, &body).map_err(|e| e.to_string())?;
    let _ = write_log(&paths, "info", "DIAGNOSTICS_EXPORTED", &[("ok", "true")]);
    let mut out = body;
    if let Some(obj) = out.as_object_mut() {
        obj.insert(
            "exportPath".into(),
            serde_json::Value::String(dest.display().to_string()),
        );
    }
    Ok(out)
}

fn add_archive_diagnostics(
    body: &mut serde_json::Value,
    paths: &HostPaths,
    available: bool,
    error: Option<&CommandError>,
) {
    body["archiveAvailable"] = serde_json::json!(available);
    body["archiveError"] = error.map(|e| serde_json::json!({
        "code": e.code,
        "message": data_service::redact_path(&e.message, &data_service::path_replacements(paths))
    })).unwrap_or(serde_json::Value::Null);
}

#[tauri::command]
fn save_pairing_draft(
    state: State<AppState>,
    chrome_extension_id: String,
    edge_extension_id: String,
) -> Result<PairingDraft, String> {
    let host = state.host.lock().map_err(|e| e.to_string())?;
    let host = host
        .as_ref()
        .ok_or_else(|| "INSTANCE_LOCK_FAILED: unique writer is not available".to_string())?;
    let draft = PairingDraft {
        chrome_extension_id: chrome_extension_id.trim().to_string(),
        edge_extension_id: edge_extension_id.trim().to_string(),
        native_messaging_registered: false,
    };
    host.save_pairing_draft(&draft).map_err(|e| e.to_string())?;
    Ok(host.load_pairing_draft())
}

#[tauri::command]
fn list_applications_cmd(
    state: State<AppState>,
    args: ListApplicationsArgs,
) -> Result<archive_store::Page<archive_store::ApplicationSummary>, CommandError> {
    with_store(&state, |store| list_applications(store, args))
}

#[tauri::command]
fn create_application_cmd(
    state: State<AppState>,
    args: CreateApplicationArgs,
) -> Result<commands::CreateApplicationResult, CommandError> {
    with_store(&state, |store| create_application(store, args))
}

#[tauri::command]
fn get_application_cmd(
    state: State<AppState>,
    id: String,
) -> Result<commands::ApplicationView, CommandError> {
    with_store(&state, |store| get_application(store, &id))
}

#[tauri::command]
fn get_snapshot_cmd(
    state: State<AppState>,
    snapshot_id: String,
) -> Result<commands::SnapshotView, CommandError> {
    with_store(&state, |store| commands::get_snapshot(store, &snapshot_id))
}

#[tauri::command]
fn import_evidence_cmd(
    state: State<AppState>,
    args: evidence_commands::ImportArgs,
) -> Result<evidence_commands::ImportReport, CommandError> {
    let bucket = evidence_commands::bucket_now();
    with_store(&state, |store| {
        evidence_commands::import_evidence(store, args.clone(), &bucket)
    })
}

#[tauri::command]
fn list_inbox_cmd(state: State<AppState>) -> Result<Vec<evidence_commands::EvidenceSummary>, CommandError> {
    with_store(&state, evidence_commands::list_inbox)
}

#[tauri::command]
fn list_associated_evidence_cmd(
    state: State<AppState>,
    application_id: Option<String>,
) -> Result<Vec<evidence_commands::AssociatedEvidence>, CommandError> {
    with_store(&state, |store| {
        evidence_commands::list_associated(store, application_id.as_deref())
    })
}

#[tauri::command]
fn list_recycled_evidence_cmd(
    state: State<AppState>,
) -> Result<Vec<evidence_commands::EvidenceSummary>, CommandError> {
    with_store(&state, evidence_commands::list_recycled)
}
#[tauri::command]
fn set_evidence_recycled_cmd(
    state: State<AppState>,
    evidence_id: String,
    recycled: bool,
) -> Result<evidence_commands::EvidenceSummary, CommandError> {
    with_store(&state, |store| evidence_commands::set_recycled(store, &evidence_id, recycled))
}

#[tauri::command]
fn preview_evidence_purge_cmd(state: State<AppState>, evidence_id: String) -> Result<evidence_purge::PurgePreview, CommandError> {
    with_store(&state, |store| evidence_purge::preview(store, &evidence_id))
}

#[tauri::command]
fn purge_recycled_evidence_cmd(state: State<AppState>, target: evidence_purge::PurgeTarget) -> Result<evidence_purge::PurgeResult, CommandError> {
    with_store(&state, |store| evidence_purge::purge(store, target))
}

#[tauri::command]
fn get_evidence_preview_cmd(
    state: State<AppState>,
    evidence_id: String,
) -> Result<evidence_commands::EvidencePreview, CommandError> {
    with_store(&state, |store| {
        evidence_commands::get_preview(store, &evidence_id)
    })
}

#[tauri::command]
fn associate_evidence_cmd(
    state: State<AppState>,
    evidence_id: String,
    application_id: String,
) -> Result<evidence_commands::EvidenceSummary, CommandError> {
    with_store(&state, |store| {
        evidence_commands::associate(store, &evidence_id, &application_id)
    })
}

#[tauri::command]
fn unassociate_evidence_cmd(
    state: State<AppState>,
    evidence_id: String,
) -> Result<evidence_commands::EvidenceSummary, CommandError> {
    with_store(&state, |store| {
        evidence_commands::unassociate(store, &evidence_id)
    })
}

#[tauri::command]
fn classify_evidence_cmd(
    state: State<AppState>,
    evidence_id: String,
    reply_class: String,
    send_mode: String,
) -> Result<evidence_commands::EvidenceSummary, CommandError> {
    with_store(&state, |store| {
        evidence_commands::classify(store, &evidence_id, &reply_class, &send_mode)
    })
}

/// 用系统默认程序打开本机副本。路径在这里解析并核对在档案目录之内，**不经过 WebView**。
#[tauri::command]
fn open_evidence_cmd(
    app: tauri::AppHandle,
    state: State<AppState>,
    evidence_id: String,
) -> Result<(), CommandError> {
    let path = with_store(&state, |store| {
        evidence_commands::stored_path(store, &evidence_id)
    })?;
    tauri_plugin_opener::OpenerExt::opener(&app)
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|err| CommandError {
            code: "OPEN_FAILED".into(),
            message: err.to_string(),
        })
}

/// D12 要用到的那几个路径。从 HostPaths 里取，取不到就说清楚而不是猜一个。
fn restore_paths(state: &AppState) -> Result<restore::RestorePaths, CommandError> {
    let guard = state.paths.lock().map_err(|e| CommandError {
        code: "STORE_ERROR".into(),
        message: e.to_string(),
    })?;
    let paths = guard.as_ref().ok_or_else(|| CommandError {
        code: "NO_DATA_DIR".into(),
        message: "还没有定位到用户数据目录。".into(),
    })?;
    Ok(restore::RestorePaths {
        data_root: paths.data_root.clone(),
        archive_dir: paths.archive_dir.clone(),
        current_pointer: paths.current_pointer.clone(),
        archives_retired_dir: paths.archives_retired_dir.clone(),
        settings_file: paths.settings_file.clone(),
    })
}

#[tauri::command]
async fn set_cloud_backup_credential(
    app: AppHandle,
    connection: cloud_credentials::ConnectionDescriptor,
    kind: cloud_credentials::Kind,
    value: String,
) -> Result<(), CommandError> {
    let value = backup_crypt::SecretString::from(value);
    archive_worker(app, move |state| {
        let binding = cloud_credentials::Binding::checked(&connection)?;
        let service = cloud_backup_commands::service(state)?;
        let _credentials_guard = service.credential_guard()?;
        suspend_cloud_automatic(state)?;
        if matches!(kind, cloud_credentials::Kind::BackupPassphrase) { service.invalidate_passphrase()?; }
        state
            .cloud_credentials
            .set(&binding, kind, value)
            .map_err(CommandError::from)
    })
    .await
}

#[tauri::command]
async fn clear_cloud_backup_credential(
    app: AppHandle,
    connection: cloud_credentials::ConnectionDescriptor,
    kind: cloud_credentials::Kind,
) -> Result<(), CommandError> {
    archive_worker(app, move |state| {
        let binding = cloud_credentials::Binding::checked(&connection)?;
        let service = cloud_backup_commands::service(state).ok();
        cloud_backup_commands::clear_credential(service.as_ref(), kind,
            || suspend_cloud_automatic(state),
            || state.cloud_credentials.clear(&binding, kind).map_err(CommandError::from))
    })
    .await
}

#[tauri::command]
async fn cloud_backup_credential_status(
    app: AppHandle,
    connection: cloud_credentials::ConnectionDescriptor,
) -> Result<cloud_credentials::Status, CommandError> {
    archive_worker(app, move |state| {
        let binding = cloud_credentials::Binding::checked(&connection)?;
        state
            .cloud_credentials
            .status(&binding)
            .map_err(CommandError::from)
    })
    .await
}

// Serialize settings.json mutations with pairing edits through the host mutex.
fn suspend_cloud_automatic(state: &AppState) -> Result<(), CommandError> {
    let host = state.host.lock().map_err(|_| cloud_backup::fail("LOCAL_STATE"))?;
    let host = host.as_ref().ok_or_else(|| cloud_backup::fail("WORKSPACE_UNAVAILABLE"))?;
    cloud_settings::suspend(&host.paths().settings_file)?;
    if let Ok(service) = cloud_backup_commands::service(state) { service.cancel_automatic()?; }
    Ok(())
}
#[tauri::command]
async fn cloud_backup_config(app: AppHandle) -> Result<Option<cloud_settings::Config>, CommandError> {
    archive_worker(app, |state| {
        let host = state.host.lock().map_err(|_| cloud_backup::fail("LOCAL_STATE"))?;
        let host = host.as_ref().ok_or_else(|| cloud_backup::fail("WORKSPACE_UNAVAILABLE"))?;
        cloud_settings::load(&host.paths().settings_file)
    }).await
}
#[tauri::command]
async fn cloud_backup_save_config(app: AppHandle, mut config: cloud_settings::Config) -> Result<(), CommandError> {
    archive_worker(app, move |state| {
        let host = state.host.lock().map_err(|_| cloud_backup::fail("LOCAL_STATE"))?;
        let host = host.as_ref().ok_or_else(|| cloud_backup::fail("WORKSPACE_UNAVAILABLE"))?;
        // Editing connection/policy requires a fresh explicit schedule confirmation.
        if let Ok(service) = cloud_backup_commands::service(state) { service.cancel_automatic()?; }
        config.automatic_enabled = false;
        config.requires_confirmation = false;
        cloud_settings::save(&host.paths().settings_file, &config)
    }).await
}
#[tauri::command]
async fn cloud_backup_schedule_status(app: AppHandle) -> Result<cloud_backup::schedule::Status, CommandError> {
    archive_worker(app, cloud_schedule::status).await
}
#[tauri::command]
async fn cloud_backup_schedule_configure(app: AppHandle, plan: Option<cloud_backup::schedule::Plan>) -> Result<(), CommandError> {
    archive_worker(app, move |state| cloud_schedule::configure(state, plan)).await
}
#[tauri::command]
async fn cloud_backup_test(app: AppHandle, connection: cloud_credentials::ConnectionDescriptor, options: cloud_backup::model::Options) -> Result<(), CommandError> {
    let (service, client) = archive_worker(app, move |state| Ok((cloud_backup_commands::service(state)?, cloud_backup_commands::client(state, &connection)?.0))).await?;
    service.test_connection(&client, &options).await
}
#[tauri::command]
async fn cloud_backup_discover(app: AppHandle, connection: cloud_credentials::ConnectionDescriptor, options: cloud_backup::model::Options) -> Result<cloud_backup::restore_flow::Discovery, CommandError> {
    let (service, client) = archive_worker(app, move |state| Ok((cloud_backup_commands::service(state)?, cloud_backup_commands::client(state, &connection)?.0))).await?;
    service.discover(&client, &options).await
}
#[tauri::command]
async fn cloud_backup_preview(app: AppHandle, connection: cloud_credentials::ConnectionDescriptor, options: cloud_backup::model::Options, entry: cloud_backup::model::Listed) -> Result<cloud_backup::restore_flow::Preview, CommandError> {
    let encrypted = entry.encryption_format == cloud_backup::model::Encryption::AgeV1Scrypt;
    let (service, client, passphrase) = archive_worker(app, move |state| {
        let (client, binding) = cloud_backup_commands::client(state, &connection)?;
        let passphrase = if encrypted { state.cloud_credentials.read(&binding, cloud_credentials::Kind::BackupPassphrase)? } else { None };
        Ok((cloud_backup_commands::service(state)?, client, passphrase))
    }).await?;
    service.download_preview(&client, &options, entry, passphrase).await
}
#[tauri::command]
async fn cloud_backup_clear_preview(app: AppHandle) -> Result<(), CommandError> {
    archive_worker(app, |state| cloud_backup_commands::service(state)?.clear_preview()).await
}
#[tauri::command]
async fn cloud_backup_restore(app: AppHandle, token: String) -> Result<cloud_backup::restore_flow::RestoreOutcome, CommandError> {
    archive_worker(app, move |state| {
        let mut result = cloud_backup_commands::service(state)?.confirm_restore(&token, || suspend_cloud_automatic(state));
        if let Ok(outcome) = result.as_mut() { outcome.refresh_warning = refresh_archive_paths(state).is_err(); }
        result
    }).await
}

#[tauri::command]
async fn cloud_backup_start(
    app: AppHandle,
    connection: cloud_credentials::ConnectionDescriptor,
    options: cloud_backup::model::Options,
) -> Result<cloud_backup::model::Job, CommandError> {
    archive_worker(app, move |state| {
        cloud_backup_commands::start(state, connection, options, false)
    }).await
}
#[tauri::command]
async fn cloud_backup_retry(
    app: AppHandle,
    connection: cloud_credentials::ConnectionDescriptor,
    options: cloud_backup::model::Options,
) -> Result<cloud_backup::model::Job, CommandError> {
    archive_worker(app, move |state| {
        cloud_backup_commands::start(state, connection, options, true)
    }).await
}
#[tauri::command]
async fn cloud_backup_status(app: AppHandle) -> Result<cloud_backup::model::Status, CommandError> {
    archive_worker(app, |state| cloud_backup_commands::service(state)?.status()).await
}
#[tauri::command]
fn cloud_backup_cancel(state: State<AppState>) -> Result<(), CommandError> {
    cloud_backup_commands::service(&state)?.cancel()
}
#[tauri::command]
async fn cloud_backup_discard(app: AppHandle) -> Result<(), CommandError> {
    archive_worker(app, |state| cloud_backup_commands::service(state)?.discard()).await
}
#[tauri::command]
async fn cloud_backup_list(
    app: AppHandle,
    connection: cloud_credentials::ConnectionDescriptor,
    options: cloud_backup::model::Options,
    archive_id: String,
    device_id: String,
    before: Option<String>,
) -> Result<cloud_backup::model::Page, CommandError> {
    let (service, client) = archive_worker(app, move |state| {
        Ok((cloud_backup_commands::service(state)?, cloud_backup_commands::client(state, &connection)?.0))
    }).await?;
    service.list(&client, &options, &archive_id, &device_id, before.as_deref()).await
}
/// The shared store mutex coordinates UI/IPC and archive switches. Disk-heavy
/// jobs run off the WebView thread; callers receive their existing report/error.
async fn archive_worker<T: Send + 'static>(
    app: AppHandle,
    job: impl FnOnce(&AppState) -> Result<T, CommandError> + Send + 'static,
) -> Result<T, CommandError> {
    tauri::async_runtime::spawn_blocking(move || job(&app.state::<AppState>()))
        .await
        .map_err(|_| CommandError {
            code: "BACKUP_JOB_FAILED".into(),
            message: "备份任务异常退出，请检查档案状态后重试。".into(),
        })?
}

fn refresh_archive_paths(state: &AppState) -> Result<(), CommandError> {
    // Match runtime_status's paths -> store lock order; never invert it.
    let mut paths = state.paths.lock().map_err(|_| CommandError {
        code: "STORE_ERROR".into(),
        message: "paths lock poisoned".into(),
    })?;
    let store = state.store.lock().map_err(|_| CommandError {
        code: "STORE_ERROR".into(),
        message: "store lock poisoned".into(),
    })?;
    if let (Some(paths), Some(store)) = (paths.as_mut(), store.as_ref()) {
        paths.archive_dir = store.archive_dir().to_path_buf();
        paths.attachments_dir = paths.archive_dir.join("attachments");
        paths.snapshots_dir = paths.archive_dir.join("snapshots");
        paths.tmp_dir = paths.archive_dir.join("tmp");
        if let Ok(mut error) = state.store_error.lock() {
            *error = None;
        }
    }
    Ok(())
}

#[tauri::command]
async fn export_archive_cmd(
    app: AppHandle,
    destination: String,
) -> Result<backup_commands::ExportReport, CommandError> {
    archive_worker(app, move |state| {
        let paths = restore_paths(state)?;
        let now = time::OffsetDateTime::now_utc()
            .format(&time::format_description::well_known::Rfc3339)
            .unwrap_or_default();
        with_store(state, |store| {
            backup_commands::export(store, &paths, std::path::Path::new(&destination), &now)
        })
    })
    .await
}

#[tauri::command]
async fn preview_restore_cmd(
    app: AppHandle,
    package: String,
) -> Result<backup_commands::RestorePreview, CommandError> {
    archive_worker(app, move |state| {
        let paths = restore_paths(state)?;
        let guard = state.store.lock().map_err(|_| CommandError {
            code: "STORE_ERROR".into(),
            message: "store lock poisoned".into(),
        })?;
        backup_commands::preview_optional(guard.as_ref(), &paths, std::path::Path::new(&package))
    })
    .await
}

#[tauri::command]
async fn restore_archive_cmd(
    app: AppHandle,
    package: String,
) -> Result<restore::RestoreReport, CommandError> {
    archive_worker(app, move |state| {
        suspend_cloud_automatic(state)?;
        let paths = restore_paths(state)?;
        let slot = backup_commands::StoreSlot { slot: &state.store };
        let result = backup_commands::restore(
            &slot,
            &paths,
            std::path::Path::new(&package),
            &time::OffsetDateTime::now_utc()
                .format(&time::format_description::well_known::Rfc3339)
                .unwrap_or_default(),
        );
        if result.is_ok() {
            refresh_archive_paths(state)?;
        }
        result
    })
    .await
}

#[tauri::command]
fn list_rollback_points_cmd(
    state: State<AppState>,
) -> Result<Vec<restore::RollbackPoint>, CommandError> {
    backup_commands::rollback_points(&restore_paths(&state)?)
}

#[tauri::command]
async fn rollback_to_cmd(
    app: AppHandle,
    id: String,
) -> Result<restore::RestoreReport, CommandError> {
    archive_worker(app, move |state| {
        suspend_cloud_automatic(state)?;
        let paths = restore_paths(state)?;
        let slot = backup_commands::StoreSlot { slot: &state.store };
        let result = backup_commands::rollback(
            &slot,
            &paths,
            &id,
            &time::OffsetDateTime::now_utc()
                .format(&time::format_description::well_known::Rfc3339)
                .unwrap_or_default(),
        );
        if result.is_ok() {
            refresh_archive_paths(state)?;
        }
        result
    })
    .await
}

#[tauri::command]
fn list_recycled_cmd(
    state: State<AppState>,
) -> Result<Vec<archive_store::ApplicationSummary>, CommandError> {
    with_store(&state, recycle_commands::list_recycled)
}

#[tauri::command]
fn set_recycled_cmd(
    state: State<AppState>,
    id: String,
    recycled: bool,
) -> Result<(), CommandError> {
    with_store(&state, |store| {
        recycle_commands::set_recycled(store, &id, recycled)
    })
}

#[tauri::command]
fn purge_preview_cmd(
    state: State<AppState>,
    id: String,
) -> Result<recycle_commands::PurgePreview, CommandError> {
    with_store(&state, |store| recycle_commands::purge_preview(store, &id))
}

#[tauri::command]
fn purge_application_cmd(
    state: State<AppState>,
    id: String,
) -> Result<recycle_commands::PurgeResult, CommandError> {
    with_store(&state, |store| {
        recycle_commands::purge(store, store.archive_dir(), &id)
    })
}

#[tauri::command]
fn orphan_report_cmd(
    state: State<AppState>,
) -> Result<recycle_commands::OrphanReport, CommandError> {
    with_store(&state, recycle_commands::orphan_report)
}

#[tauri::command]
fn remove_orphan_cmd(state: State<AppState>, sha256: String) -> Result<(), CommandError> {
    with_store(&state, |store| {
        recycle_commands::remove_orphan(store, store.archive_dir(), &sha256)
    })
}

#[tauri::command]
fn resume_overview_cmd(state: State<AppState>) -> Result<archive_store::ResumeOverview, CommandError> {
    with_store(&state, resume_commands::overview)
}

#[tauri::command]
fn get_resume_template_cmd(state: State<AppState>, id: String) -> Result<resume_commands::TemplateView, CommandError> {
    with_store(&state, |store| resume_commands::get_template_view(store, &id))
}

#[tauri::command]
fn save_resume_template_fields_cmd(
    state: State<AppState>,
    id: String,
    groups: Vec<archive_store::TemplateGroup>,
    base_sha256: String,
) -> Result<resume_commands::TemplateView, CommandError> {
    with_store(&state, move |store| resume_commands::save_template_fields(store, &id, groups, &base_sha256))
}

#[tauri::command]
fn import_resume_template_cmd(
    state: State<AppState>,
    path: String,
    replace_id: Option<String>,
) -> Result<resume_commands::ImportResult, CommandError> {
    // 读文件、解析表格放在档案锁外面，只有落库那一步才占着锁。
    let (name, groups) = resume_commands::read_sheet(std::path::Path::new(&path))?;
    with_store(&state, |store| resume_commands::import_template(store, &name, groups, replace_id.as_deref()))
}

#[tauri::command]
fn export_resume_template_cmd(state: State<AppState>, id: String, path: String) -> Result<(), CommandError> {
    with_store(&state, |store| resume_commands::export_template(store, &id, std::path::Path::new(&path)))
}

/// AI 解析结果还没存成模板时导出成 Excel（#301 U1），不碰档案。返回剔掉的密码类字段数。
#[tauri::command]
fn export_resume_groups_cmd(groups: Vec<archive_store::TemplateGroup>, path: String) -> Result<usize, CommandError> {
    resume_commands::export_groups(groups, std::path::Path::new(&path))
}

#[tauri::command]
fn rename_resume_template_cmd(
    state: State<AppState>,
    id: String,
    name: String,
) -> Result<archive_store::TemplateSummary, CommandError> {
    with_store(&state, |store| resume_commands::rename_template(store, &id, &name))
}

#[tauri::command]
fn delete_resume_template_cmd(state: State<AppState>, id: String) -> Result<archive_store::ResumeOverview, CommandError> {
    with_store(&state, |store| resume_commands::delete_template(store, &id))
}

#[tauri::command]
fn set_active_resume_template_cmd(
    state: State<AppState>,
    id: String,
) -> Result<archive_store::ResumeOverview, CommandError> {
    with_store(&state, |store| resume_commands::set_active_template(store, &id))
}

#[tauri::command]
fn get_profile_cmd(state: State<AppState>) -> Result<archive_store::ProfileRecord, CommandError> {
    with_store(&state, resume_commands::get_profile)
}

#[tauri::command]
fn save_profile_cmd(
    state: State<AppState>,
    profile: serde_json::Value,
    revision: i64,
) -> Result<archive_store::ProfileRecord, CommandError> {
    with_store(&state, move |store| resume_commands::save_profile(store, profile, revision))
}

/// #429：按网站记住的回答。插件在用户确认后写进来，这里只看和删。
#[tauri::command]
fn list_site_answers_cmd(state: State<AppState>) -> Result<Vec<archive_store::SiteAnswer>, CommandError> {
    with_store(&state, |store| store.all_site_answers().map_err(CommandError::from))
}

/// 删一道题；不带 `question` 删掉这个网站的全部回答。返回删完后的全部列表。
#[tauri::command]
fn delete_site_answers_cmd(
    state: State<AppState>,
    site: String,
    question: Option<String>,
) -> Result<Vec<archive_store::SiteAnswer>, CommandError> {
    with_store(&state, |store| {
        match question {
            Some(question) => store.delete_site_answer(&site, &question)?,
            None => store.delete_site(&site)?,
        };
        store.all_site_answers().map_err(CommandError::from)
    })
}

#[tauri::command]
fn list_legacy_imports_cmd(state: State<AppState>) -> Result<Vec<archive_store::LegacyImportPending>, CommandError> {
    with_store(&state, |store| store.list_pending_legacy_imports().map_err(CommandError::from))
}

#[tauri::command]
fn confirm_legacy_import_cmd(
    app: AppHandle,
    state: State<AppState>,
    import_id: String,
    profile_choice: Option<String>,
) -> Result<archive_store::LegacyImportStatus, CommandError> {
    let choice = legacy_import_commands::parse_profile_choice(profile_choice.as_deref())?;
    let services = bridge_services::DesktopBridgeServices::new(app);
    with_store(&state, |store| legacy_import_commands::confirm(store, &services, &import_id, choice).map_err(legacy_import_commands::command_error))
}

#[tauri::command]
fn legacy_import_preview_cmd(state: State<AppState>, import_id: String) -> Result<archive_store::LegacyImportPreview, CommandError> {
    with_store(&state, |store| store.legacy_import_preview(&import_id).map_err(CommandError::from))
}

#[tauri::command]
fn reject_legacy_import_cmd(app: AppHandle, state: State<AppState>, import_id: String) -> Result<archive_store::LegacyImportStatus, CommandError> {
    let services = bridge_services::DesktopBridgeServices::new(app);
    with_store(&state, |store| legacy_import_commands::reject(store, &services, &import_id).map_err(|code| legacy_import_commands::command_error(code.into())))
}

#[tauri::command]
fn create_todo_cmd(
    state: State<AppState>,
    args: todo_commands::NewTodoArgs,
) -> Result<todo_commands::TodoWriteResult, CommandError> {
    let now = time::OffsetDateTime::now_utc();
    let scheduler = state.reminders.as_ref();
    with_store(&state, |store| {
        todo_commands::create_todo(store, scheduler, args.clone(), now)
    })
}

#[tauri::command]
fn edit_todo_cmd(
    state: State<AppState>,
    args: todo_commands::EditTodoArgs,
) -> Result<todo_commands::TodoWriteResult, CommandError> {
    let now = time::OffsetDateTime::now_utc();
    let scheduler = state.reminders.as_ref();
    with_store(&state, |store| {
        todo_commands::edit_todo(store, scheduler, args.clone(), now)
    })
}

#[tauri::command]
fn set_todo_status_cmd(
    state: State<AppState>,
    id: String,
    status: String,
) -> Result<todo_commands::TodoWriteResult, CommandError> {
    let now = time::OffsetDateTime::now_utc();
    let scheduler = state.reminders.as_ref();
    with_store(&state, |store| {
        todo_commands::set_todo_status(store, scheduler, &id, &status, now)
    })
}

#[tauri::command]
fn list_todos_cmd(
    state: State<AppState>,
    application_id: Option<String>,
    status: Option<String>,
) -> Result<Vec<todo_commands::TodoView>, CommandError> {
    with_store(&state, |store| {
        todo_commands::list_todos(store, application_id.as_deref(), status.as_deref())
    })
}

#[tauri::command]
fn overdue_digest_cmd(
    state: State<AppState>,
) -> Result<todo_commands::OverdueDigest, CommandError> {
    let now = time::OffsetDateTime::now_utc();
    with_store(&state, |store| todo_commands::overdue_digest(store, now))
}

#[tauri::command]
fn reminder_capability_cmd(state: State<AppState>) -> todo_commands::ReminderCapability {
    todo_commands::reminder_capability(state.reminders.as_ref())
}

#[tauri::command]
fn update_application_cmd(
    state: State<AppState>,
    args: UpdateApplicationArgs,
) -> Result<archive_store::ApplicationDetail, CommandError> {
    with_store(&state, |store| update_application(store, args))
}

#[tauri::command]
fn add_note_cmd(
    state: State<AppState>,
    args: NoteArgs,
) -> Result<commands::ApplicationView, CommandError> {
    with_store(&state, |store| add_note(store, args))
}

#[tauri::command]
fn confirm_submit_cmd(
    state: State<AppState>,
    args: SubmitArgs,
) -> Result<commands::ApplicationView, CommandError> {
    with_store(&state, |store| confirm_submit(store, args))
}

#[tauri::command]
fn record_assessment_cmd(
    state: State<AppState>,
    args: ProgressEventArgs,
) -> Result<commands::ApplicationView, CommandError> {
    with_store(&state, |store| record_assessment(store, args))
}

#[tauri::command]
fn record_interview_cmd(
    state: State<AppState>,
    args: ProgressEventArgs,
) -> Result<commands::ApplicationView, CommandError> {
    with_store(&state, |store| record_interview(store, args))
}

#[tauri::command]
fn record_offer_cmd(
    state: State<AppState>,
    args: ProgressEventArgs,
) -> Result<commands::ApplicationView, CommandError> {
    with_store(&state, |store| record_offer(store, args))
}

#[tauri::command]
fn record_rejected_cmd(
    state: State<AppState>,
    args: ProgressEventArgs,
) -> Result<commands::ApplicationView, CommandError> {
    with_store(&state, |store| record_rejected(store, args))
}

#[tauri::command]
fn record_withdrawn_cmd(
    state: State<AppState>,
    args: ProgressEventArgs,
) -> Result<commands::ApplicationView, CommandError> {
    with_store(&state, |store| record_withdrawn(store, args))
}

#[tauri::command]
fn record_closed_cmd(
    state: State<AppState>,
    args: ProgressEventArgs,
) -> Result<commands::ApplicationView, CommandError> {
    with_store(&state, |store| record_closed(store, args))
}

#[tauri::command]
fn correct_stage_cmd(
    state: State<AppState>,
    args: CorrectStageArgs,
) -> Result<commands::ApplicationView, CommandError> {
    with_store(&state, |store| correct_stage(store, args))
}

#[tauri::command]
fn set_recycle_cmd(
    state: State<AppState>,
    id: String,
    recycled: bool,
) -> Result<archive_store::ApplicationDetail, CommandError> {
    with_store(&state, |store| set_recycle(store, &id, recycled))
}

#[tauri::command]
fn query_candidates_cmd(
    state: State<AppState>,
    company: String,
    title: String,
    source_url: Option<String>,
) -> Result<archive_store::Candidates, CommandError> {
    with_store(&state, |store| {
        query_candidates(store, &company, &title, source_url.as_deref())
    })
}

#[tauri::command]
fn get_ai_settings_cmd(state: State<AppState>) -> Result<ai_provider_commands::AiSettingsView, CommandError> {
    Ok(ai_provider_commands::settings_view(&ai_data_root(&state)?, state.credentials.as_ref()))
}

#[tauri::command]
fn save_ai_provider_cmd(
    state: State<AppState>,
    provider: ai_provider_commands::ProviderArgs,
    key: Option<String>,
) -> Result<ai_provider_commands::SaveProviderResult, CommandError> {
    ai_provider_commands::save_provider(&ai_data_root(&state)?, state.credentials.as_ref(), provider, key)
}

#[tauri::command]
fn delete_ai_provider_cmd(state: State<AppState>, id: String) -> Result<ai_provider_commands::AiSettingsView, CommandError> {
    ai_provider_commands::delete_provider(&ai_data_root(&state)?, state.credentials.as_ref(), &id)
}

#[tauri::command]
fn set_active_ai_provider_cmd(state: State<AppState>, id: String) -> Result<ai_provider_commands::AiSettingsView, CommandError> {
    ai_provider_commands::set_active(&ai_data_root(&state)?, state.credentials.as_ref(), &id)
}

/// 强模型（#223）。`id` 为空表示不用强模型。
#[tauri::command]
fn set_strong_ai_provider_cmd(state: State<AppState>, id: Option<String>) -> Result<ai_provider_commands::AiSettingsView, CommandError> {
    ai_provider_commands::set_strong(&ai_data_root(&state)?, state.credentials.as_ref(), id.as_deref())
}

/// Key 只进凭据库。这里不写日志、不回显，连长度都不记。
#[tauri::command]
fn set_ai_key_cmd(state: State<AppState>, provider_id: String, key: String) -> Result<ai_provider_commands::AiSettingsView, CommandError> {
    ai_provider_commands::set_key(&ai_data_root(&state)?, state.credentials.as_ref(), &provider_id, &key)
}

#[tauri::command]
fn clear_ai_key_cmd(state: State<AppState>, provider_id: String) -> Result<ai_provider_commands::AiSettingsView, CommandError> {
    ai_provider_commands::clear_key(&ai_data_root(&state)?, state.credentials.as_ref(), &provider_id)
}

/// 设置页给界面的模型列表：只含名字、隐藏数、主机名。**不含 Key，不含完整地址。**
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ModelListView {
    models: Vec<String>,
    hidden_count: usize,
    unsupported_count: usize,
    host: String,
}

/// 用户在设置页主动点一次，才往所填地址对应的 `/models` 发一次只带 Key 的 GET。
#[tauri::command]
async fn list_ai_models_cmd(
    state: State<'_, AppState>,
    provider_id: Option<String>,
    api_url: String,
    key: Option<String>,
    preset: Option<String>,
) -> Result<ModelListView, CommandError> {
    checked_url(&api_url)?;
    let endpoints = ai_models::resolve_endpoints(&api_url).ok_or_else(|| CommandError {
        code: "AI_MODELS_BAD_URL".into(),
        message: "API URL 格式不对，请填写以 http:// 或 https:// 开头的地址。".into(),
    })?;
    let models_url = endpoints.models_url.ok_or_else(|| CommandError {
        code: "AI_MODELS_UNKNOWN_SHAPE".into(),
        message: "无法从这个 API URL 推断模型列表地址（通常以 /v1、/chat/completions 或 /messages 结尾）。可直接手填模型名称。".into(),
    })?;
    let data_root = ai_data_root(&state)?;
    let effective = ai_provider_commands::key_for_models(
        &data_root,
        state.credentials.as_ref(),
        provider_id.as_deref(),
        &api_url,
        key,
    )?;
    let effective_preset = preset.or_else(|| {
        let id = provider_id.as_deref()?;
        let settings = ai_settings::load(&data_root);
        let saved = settings.providers.iter().find(|p| p.id == id)?;
        ai_settings::same_origin(&api_url, &saved.api_url)
            .then(|| saved.preset.clone())
            .flatten()
    });
    let uses_catalog = ai_settings::uses_model_catalog(&api_url, effective_preset.as_deref());
    let host = ai_settings::host_of(&api_url);
    let list = ai_models::fetch_model_list_for_protocol(
        &models_url,
        &effective,
        &host,
        endpoints.protocol,
        uses_catalog,
    )
    .await?;
    Ok(ModelListView {
        models: list.models,
        hidden_count: list.hidden_count,
        unsupported_count: list.unsupported_count,
        host,
    })
}

/// 发送前预览：这次要把什么发出去。**只读，不发请求。**
#[tauri::command]
fn preview_analysis_cmd(
    state: State<AppState>,
    evidence_id: String,
    candidate_ids: Option<Vec<String>>,
) -> Result<ai_commands::OutboundPreview, CommandError> {
    let provider = preview_provider(&ai_data_root(&state)?, state.credentials.as_ref())?;
    with_store(&state, |store| {
        let gathered = ai_commands::gather(
            store,
            store.archive_dir(),
            &evidence_id,
            candidate_ids.as_deref(),
        )?;
        Ok(ai_commands::preview(&gathered, &provider.api_url, &provider.model))
    })
}

/// 分析一份证据，产出一条待确认的建议。
///
/// 项目里第一个异步命令。顺序是「持锁读 → **放锁** → 发请求 → 持锁写」：
/// 请求可能要几十秒，期间不能把档案库锁住，否则插件保存岗位、界面翻列表全都卡住。
#[tauri::command]
async fn analyze_evidence_cmd(
    state: State<'_, AppState>,
    evidence_id: String,
    request_id: String,
    candidate_ids: Option<Vec<String>>,
) -> Result<ai_commands::SuggestionView, CommandError> {
    let (provider, key) = ai_provider_commands::active_with_key(&ai_data_root(&state)?, state.credentials.as_ref())?;
    checked_url(&provider.api_url)?;

    // 第一段：持锁读。`built` 里带着编号与本地 id 的对应关系，解析返回时要用。
    let (gathered, built) = with_store(&state, |store| {
        let gathered = ai_commands::gather(
            store,
            store.archive_dir(),
            &evidence_id,
            candidate_ids.as_deref(),
        )?;
        let built = ai_extract::build_request(
            &provider.api_url,
            &provider.model,
            &gathered.evidence,
            &gathered.candidates,
        );
        Ok((gathered, built))
    })?;

    let cancelled = state.ai_inflight.begin(&evidence_id, &request_id)?;

    // 第二段：锁已经放了。取消就是不再等这个 future，上游是否继续计费我们管不着，
    // 界面文案也是这么说的。
    let outcome = tokio::select! {
        result = ai_complete::complete_evidence(&provider, &key, &built.system, &built.user) => result,
        _ = cancelled => Err(CommandError {
            code: "AI_CANCELLED".into(),
            message: "已取消。取消不保证对方停止计算或停止计费。".into(),
        }),
    };
    state.ai_inflight.finish(&request_id);

    let content = outcome?;
    let extraction = ai_extract::parse_response(&content, &built.context).map_err(|err| {
        CommandError {
            code: err.code().into(),
            message: err.message(),
        }
    })?;

    // 第三段：再持锁写。只写 ai_suggestions，一个正式字段都不动。
    with_store(&state, |store| {
        ai_commands::store_suggestion(store, &gathered, extraction, &built.scope)
    })
}

#[tauri::command]
fn cancel_analysis_cmd(state: State<AppState>, request_id: String) -> Result<bool, CommandError> {
    Ok(state.ai_inflight.cancel(&request_id))
}

/// 用「当前使用」的服务商问一次。只给简历解析用；插件转发在 PR 3 走协议，不走这个命令。
/// 同一时间只允许一个（`ai_inflight` 以 `resume-parse` 占位），可以 `cancel_analysis_cmd` 取消。
#[tauri::command]
async fn ai_complete_cmd(
    state: State<'_, AppState>,
    system: String,
    user: String,
    request_id: String,
    provider_id: String,
    api_url: String,
    model: String,
) -> Result<String, CommandError> {
    ai_complete::check_sizes(&system, &user)?;
    let (provider, key) = ai_provider_commands::active_with_key(&ai_data_root(&state)?, state.credentials.as_ref())?;
    // 核对接下来真正用于发送的服务商、地址和模型。
    ai_complete::check_provider_unchanged(&provider, &provider_id, &api_url, &model)?;
    checked_url(&provider.api_url)?;
    let cancelled = state
        .ai_inflight
        .begin("resume-parse", &request_id)
        .map_err(ai_complete::resume_busy_message)?;
    let outcome = tokio::select! {
        result = ai_complete::complete(&provider, &key, &system, &user, ai_complete::RESUME_STREAM_LIMITS) => result,
        _ = cancelled => Err(CommandError {
            code: "AI_CANCELLED".into(),
            message: "已取消。取消不保证对方停止计算或停止计费。".into(),
        }),
    };
    state.ai_inflight.finish(&request_id);
    outcome
}

#[tauri::command]
fn create_resume_template_cmd(
    state: State<AppState>,
    name: String,
    groups: Vec<archive_store::TemplateGroup>,
) -> Result<resume_commands::ImportResult, CommandError> {
    with_store(&state, move |store| resume_commands::create_from_groups(store, &name, groups))
}

#[tauri::command]
fn list_suggestions_cmd(
    state: State<AppState>,
    evidence_id: String,
) -> Result<Vec<ai_commands::SuggestionView>, CommandError> {
    with_store(&state, |store| {
        ai_commands::list_suggestions(store, &evidence_id)
    })
}

#[tauri::command]
fn confirm_suggestion_cmd(
    state: State<AppState>,
    args: ai_commands::ConfirmArgs,
) -> Result<ai_commands::ConfirmResult, CommandError> {
    let now = time::OffsetDateTime::now_utc();
    let scheduler = state.reminders.as_ref();
    with_store(&state, |store| {
        ai_commands::confirm(store, scheduler, args.clone(), now)
    })
}

#[tauri::command]
fn reject_suggestion_cmd(
    state: State<AppState>,
    suggestion_id: String,
) -> Result<ai_commands::SuggestionView, CommandError> {
    with_store(&state, |store| {
        ai_commands::set_status(store, &suggestion_id, archive_store::SuggestionStatus::Rejected)
    })
}

/// 暂存：这条建议先放着。退出重开之后还在，状态还是待处理。
#[tauri::command]
fn defer_suggestion_cmd(
    state: State<AppState>,
    suggestion_id: String,
) -> Result<ai_commands::SuggestionView, CommandError> {
    with_store(&state, |store| {
        ai_commands::set_status(store, &suggestion_id, archive_store::SuggestionStatus::Deferred)
    })
}

/// 查一次有没有新版本。**只查、只说**，不下载也不安装。
#[tauri::command]
async fn check_update_cmd(
    state: State<'_, AppState>,
    app: AppHandle,
) -> Result<Option<update_check::UpdateInfo>, CommandError> {
    let data_root = ai_data_root(&state).ok();
    // 比自己新才算数：本地跑的可能是没发过的开发版。
    let current = app.package_info().version.to_string();
    let outcome = update_check::fetch_latest()
        .await
        .map(|latest| latest.filter(|info| newer_than(&info.version, &current)));
    // 查过了就记一笔，无论查到没查到——失败也不该让它每次开窗都重试。
    // 查到的版本也记下：同一天重启不再查，主界面还要接着提示。
    if let Some(root) = &data_root {
        let mut pref = update_check::load(root);
        update_check::record_check(
            &mut pref,
            time::OffsetDateTime::now_utc().to_string(),
            &outcome,
        );
        if let Err(problem) = update_check::save(root, &pref) {
            eprintln!("update: 偏好没写成：{problem}");
        }
    }
    let offer = outcome?;
    if let Ok(mut slot) = state.latest_update.lock() {
        *slot = offer.clone();
    }
    if let Ok(mut downloaded) = state.downloaded_update.lock() {
        let keep = match (&*downloaded, &offer) {
            (Some(v), Some(o)) => v.info.version == o.version,
            _ => false,
        };
        if !keep {
            *downloaded = None;
        }
    }
    Ok(offer)
}

fn current_update_offer(
    state: &AppState,
    app: &AppHandle,
) -> Result<update_check::UpdateInfo, CommandError> {
    let current = app.package_info().version.to_string();
    state
        .latest_update
        .lock()
        .ok()
        .and_then(|slot| slot.clone())
        .filter(|info| newer_than(&info.version, &current))
        .or_else(|| {
            ai_data_root(state)
                .ok()
                .and_then(|root| update_check::load(&root).available)
                .filter(|info| newer_than(&info.version, &current))
        })
        .ok_or_else(|| CommandError {
            code: "UPDATE_NOT_CHECKED".into(),
            message: "还没查到可下载的版本。".into(),
        })
}

/// 打开上一次查到的那个下载页。
///
/// 不收前端传来的地址：那等于给界面开了一个「用系统浏览器打开任意 URL」的口子。
/// 这次启动还没查过时，用偏好里记下的那条（同一天重启不再查）；下面照样再核一次地址。
#[tauri::command]
fn open_update_page_cmd(state: State<AppState>, app: AppHandle) -> Result<(), CommandError> {
    let url = current_update_offer(&state, &app)?.url;
    // 和筛选阶段同一把尺子：`https://github.com/` 前缀太松，本仓库以外的
    // Release 页也能过。两处用同一个函数，免得哪天改了一处。
    if !update_check::is_release_page(&url) {
        return Err(CommandError {
            code: "UPDATE_BAD_URL".into(),
            message: format!("这个下载地址不像 Release 页，没有打开：{url}"),
        });
    }
    tauri_plugin_opener::OpenerExt::opener(&app)
        .open_url(url, None::<&str>)
        .map_err(|err| CommandError {
            code: "OPEN_FAILED".into(),
            message: format!("打不开下载页：{err}"),
        })
}

struct DownloadBusyGuard<'a>(&'a std::sync::atomic::AtomicBool);

impl Drop for DownloadBusyGuard<'_> {
    fn drop(&mut self) {
        self.0.store(false, std::sync::atomic::Ordering::Release);
    }
}

/// 在应用内直接下载最新版本的安装包到本地缓存目录，流式推送进度并校验 SHA-256。
///
/// **下载完成后绝不自动运行安装程序**：仅返回已通过 SHA-256 校验的文件摘要，
/// 由前端展示给用户确认；用户显式确认后才调用 `open_downloaded_update_cmd`。
#[tauri::command]
async fn download_update_cmd(
    state: State<'_, AppState>,
    app: AppHandle,
    expected_version: Option<String>,
) -> Result<update_check::DownloadedUpdate, CommandError> {
    if state
        .downloading_update
        .compare_exchange(
            false,
            true,
            std::sync::atomic::Ordering::AcqRel,
            std::sync::atomic::Ordering::Acquire,
        )
        .is_err()
    {
        return Err(CommandError {
            code: "UPDATE_DOWNLOAD_BUSY".into(),
            message: "正在下载更新安装包，请稍候。".into(),
        });
    }
    let _busy = DownloadBusyGuard(&state.downloading_update);

    let info = current_update_offer(&state, &app)?;
    if let Some(expected) = expected_version.as_deref() {
        if info.version != expected {
            return Err(CommandError {
                code: "UPDATE_VERSION_CHANGED".into(),
                message: format!(
                    "待更新版本已变更为 v{}，请先重新检查更新后再下载。",
                    info.version
                ),
            });
        }
    }
    let cache_dir = state
        .paths
        .lock()
        .ok()
        .and_then(|guard| guard.as_ref().map(|p| p.cache_dir.clone()))
        .ok_or_else(|| CommandError {
            code: "NO_DATA_DIR".into(),
            message: "无法定位应用缓存目录，无法下载更新。".into(),
        })?;

    let progress_app = app.clone();
    let verified = update_check::download_installer(&cache_dir, &info, move |progress| {
        let _ = progress_app.emit("update-download-progress", &progress);
    })
    .await?;

    let latest_after = current_update_offer(&state, &app)?;
    if latest_after.version != verified.info.version {
        return Err(CommandError {
            code: "UPDATE_VERSION_CHANGED".into(),
            message: format!(
                "下载期间待更新版本已变更为 v{}，请重新下载最新版本。",
                latest_after.version
            ),
        });
    }

    let summary = verified.info.clone();
    if let Ok(mut slot) = state.downloaded_update.lock() {
        *slot = Some(verified);
    }
    Ok(summary)
}

/// 用户显式确认安装后，复核磁盘上的安装包 SHA-256 并打开安装程序。
///
/// 信任边界与平台残余风险说明：
/// - 本应用的前端是同源打包的内置桌面界面，用户确认弹窗由前端 `openSettingsDialog` 承载；
/// - 后端在此命令中与 `download_update_cmd` 共享 `downloading_update` 互斥守卫（避免下载重命名与打开复核并发竞争），
///   要求前端显式传入期望的 `version` 与 `sha256`，并在 `spawn_blocking` 后台线程中打开只读文件句柄、复核磁盘字节数与 SHA-256；
/// - Windows 下句柄设置 `FILE_SHARE_READ`（不含 `FILE_SHARE_WRITE` / `FILE_SHARE_DELETE`）与 `FILE_FLAG_OPEN_REPARSE_POINT`，
///   在句柄存活至 `open_path` 期间由操作系统阻止其他进程写入或删除该文件；
/// - Unix/macOS 下在 `open_and_sha256_file` 中前后两次核对 `symlink_metadata` 与已打开文件句柄的 `(dev, ino)`，
///   并保持文件句柄存活至 `open_path` 调用完成（受限于系统 opener 按路径启动的机制，Unix 下无法由内核保证路径到启动的绝对原子性）。
#[tauri::command]
async fn open_downloaded_update_cmd(
    state: State<'_, AppState>,
    app: AppHandle,
    version: String,
    sha256: String,
) -> Result<(), CommandError> {
    if state
        .downloading_update
        .compare_exchange(
            false,
            true,
            std::sync::atomic::Ordering::AcqRel,
            std::sync::atomic::Ordering::Acquire,
        )
        .is_err()
    {
        return Err(CommandError {
            code: "UPDATE_DOWNLOAD_BUSY".into(),
            message: "正在下载更新安装包，请等待下载完成后再打开。".into(),
        });
    }
    let _busy = DownloadBusyGuard(&state.downloading_update);

    let verified = state
        .downloaded_update
        .lock()
        .ok()
        .and_then(|slot| slot.clone())
        .ok_or_else(|| CommandError {
            code: "UPDATE_NOT_DOWNLOADED".into(),
            message: "尚未下载更新安装包，请先下载并校验。".into(),
        })?;

    let verified_for_check = verified.clone();
    let version_for_check = version.clone();
    let sha256_for_check = sha256.clone();
    let check_result = tokio::task::spawn_blocking(move || {
        update_check::open_and_verify_ready_installer(
            &verified_for_check,
            &version_for_check,
            &sha256_for_check,
        )
    })
    .await
    .map_err(|e| CommandError {
        code: "UPDATE_FAILED".into(),
        message: format!("校验安装包任务异常：{e}"),
    })?;

    let (path, _locked_file) = match check_result {
        Ok(pair) => pair,
        Err(err) => {
            if err.code == "UPDATE_HASH_MISMATCH"
                || (err.code == "UPDATE_NOT_DOWNLOADED" && verified.info.version == version)
            {
                if let Ok(mut slot) = state.downloaded_update.lock() {
                    *slot = None;
                }
            }
            return Err(err);
        }
    };

    tauri_plugin_opener::OpenerExt::opener(&app)
        .open_path(path.to_string_lossy(), None::<&str>)
        .map_err(|err| CommandError {
            code: "OPEN_FAILED".into(),
            message: format!("打不开安装程序：{err}"),
        })
}

fn newer_than(candidate: &str, current: &str) -> bool {
    let parse = |value: &str| -> Option<Vec<u32>> {
        let parts: Vec<&str> = value.split('.').collect();
        (parts.len() == 3)
            .then(|| parts.iter().map(|p| p.parse::<u32>().ok()).collect())
            .flatten()
    };
    match (parse(candidate), parse(current)) {
        (Some(a), Some(b)) => a > b,
        // 认不出的版本号就别提示升级。
        _ => false,
    }
}

#[tauri::command]
fn get_update_preference_cmd(state: State<AppState>) -> update_check::UpdatePreference {
    match ai_data_root(&state) {
        Ok(root) => update_check::load(&root),
        Err(_) => update_check::UpdatePreference::default(),
    }
}

#[tauri::command]
fn set_update_preference_cmd(
    state: State<AppState>,
    enabled: bool,
) -> Result<update_check::UpdatePreference, CommandError> {
    let root = ai_data_root(&state)?;
    let mut pref = update_check::load(&root);
    pref.enabled = enabled;
    update_check::save(&root, &pref).map_err(|message| CommandError {
        code: "UPDATE_PREF_FAILED".into(),
        message,
    })?;
    Ok(pref)
}

/// 扩展的商店页。URL 只有这一份，前端不另抄：改成别的商店或换 ID 时只改这里。
#[tauri::command]
fn open_extension_store_cmd(app: AppHandle, reviews: Option<bool>) -> Result<(), CommandError> {
    let path = if reviews.unwrap_or(false) {
        "/reviews"
    } else {
        ""
    };
    let url = format!(
        "https://chromewebstore.google.com/detail/{}{path}",
        nm_register::STORE_EXTENSION_ID
    );
    tauri_plugin_opener::OpenerExt::opener(&app)
        .open_url(url, None::<&str>)
        .map_err(|err| CommandError {
            code: "OPEN_FAILED".into(),
            message: format!("打不开商店页：{err}"),
        })
}

/// 打开当前桌面版本的 GitHub Release 页，让用户下载同一页里的插件 zip。
///
/// 地址由本机版本号拼出来，不收前端传来的 URL。
#[tauri::command]
fn open_plugin_release_cmd(app: AppHandle) -> Result<(), CommandError> {
    let url = update_check::desktop_release_tag_url(&app.package_info().version.to_string());
    if !update_check::is_release_page(&url) {
        return Err(CommandError {
            code: "UPDATE_BAD_URL".into(),
            message: format!("这个下载地址不像 Release 页，没有打开：{url}"),
        });
    }
    tauri_plugin_opener::OpenerExt::opener(&app)
        .open_url(url, None::<&str>)
        .map_err(|err| CommandError {
            code: "OPEN_FAILED".into(),
            message: format!("打不开插件下载页：{err}"),
        })
}

/// 手动重试注册。用户装完浏览器、或者上一次因为权限失败时点它。
#[tauri::command]
fn register_native_messaging_cmd(state: State<AppState>) -> Vec<nm_register::Outcome> {
    refresh_native_messaging(&state)
}

#[tauri::command]
fn hide_main_window_cmd(app: AppHandle) -> Result<(), String> {
    lifecycle::hide_main_window(&app);
    Ok(())
}

/// 插件要打开的页面。取走即清掉，同一次请求只切一次（#183）。
#[tauri::command]
fn take_requested_view_cmd(state: State<'_, AppState>) -> Option<String> {
    state.requested_view.take()
}

#[tauri::command]
fn quit_app(app: AppHandle) -> Result<(), String> {
    lifecycle::request_quit(&app, "explicit")
}

fn configure_webview_cache() {
    let Ok(paths) = HostPaths::resolve() else {
        return;
    };
    let info = data_service::webview_storage(&paths);
    let _ = std::fs::create_dir_all(&info.app_cache_dir);
    if info.managed_by_app {
        if let Some(dir) = info.webview_data_dir {
            let _ = std::fs::create_dir_all(&dir);
            #[cfg(windows)]
            std::env::set_var("WEBVIEW2_USER_DATA_FOLDER", &dir);
        }
    }
}

fn run_apps_loop() -> Result<serde_json::Value, CommandError> {
    // Diagnostic/demo data must never enter the configured user archive.
    let base = (0..1000)
        .find_map(|_| {
            let candidate = std::env::temp_dir().join(format!(
                "resumepro-d04-loop-{}-{}",
                std::process::id(),
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ));
            std::fs::create_dir(&candidate).ok().map(|_| candidate)
        })
        .ok_or_else(|| CommandError {
            code: "STORE_OPEN_FAILED".into(),
            message: "Cannot create isolated demo directory".into(),
        })?;
    let archive = base.join("archive");
    let pointer = base.join("current.json");
    std::fs::create_dir_all(&archive).map_err(|e| CommandError {
        code: "STORE_OPEN_FAILED".into(),
        message: e.to_string(),
    })?;
    let first = {
        let store = open_store(&archive, &pointer)?;
        application_manager_loop(&store)?
    };
    let store = open_store(&archive, &pointer)?;
    let id = first
        .get("firstId")
        .and_then(|v| v.as_str())
        .ok_or_else(|| CommandError {
            code: "STORE_ERROR".into(),
            message: "loop missing firstId".into(),
        })?;
    let reopened = get_application(&store, id)?;
    Ok(serde_json::json!({
        "ok": true,
        "isolatedDir": base.display().to_string(),
        "loop": first,
        "reopenedStage": reopened.application.current_stage,
        "reopenedEvents": reopened.events.len(),
        "reopenedTitle": reopened.application.title,
    }))
}

pub fn run() {
    #[cfg(feature = "usage-metrics-acceptance")]
    let context: tauri::Context<tauri::Wry> = tauri::generate_context!();
    #[cfg(feature = "usage-metrics-acceptance")]
    {
        if let Err(message) = metrics_acceptance::prepare(&context.config().identifier) {
            eprintln!("{message}");
            std::process::exit(2);
        }
    }
    #[cfg(feature = "usage-metrics-acceptance")]
    if std::env::args().any(|arg| arg == "--metrics-test-info") {
        let effective_endpoint = HostPaths::resolve().ok()
            .and_then(|paths| metrics_acceptance::configured_endpoint(&paths.data_root));
        println!("{}", serde_json::json!({
            "purpose": "isolated-usage-metrics-acceptance",
            "app_version": env!("CARGO_PKG_VERSION"),
            "identifier": metrics_acceptance::IDENTIFIER,
            "endpoint": effective_endpoint,
            "native_host": nm_register::HOST_NAME,
            "data_root_isolated": metrics_acceptance::effective_isolation(),
            "feedback_disabled": feedback::acceptance_disabled(),
        }));
        return;
    }
    let args = cli::parse();
    if args.help {
        cli::print_help();
        return;
    }
    // Before every branch that prints: --probe and --apps-loop both write to stdout, and
    // stdout in this mode carries protocol frames only.
    if args.nm_host {
        // Pairing is consulted only when there is an origin to authorise. Loading it
        // unconditionally would send the --nm-host test entry point to the real settings
        // file, which is exactly what the isolated data directories are meant to prevent.
        let caller = match args.origin.as_deref() {
            None => {
                eprintln!("nm-host: no caller origin supplied");
                nm::Caller::Unidentified
            }
            Some(origin) => {
                // Read-only: this process is the translator, not the writer, so it must
                // not create the layout or take the lock the application process owns.
                let allowed = match data_service::HostPaths::resolve() {
                    Ok(paths) => nm::allowed_origins_from(&data_service::read_pairing_draft_at(
                        &paths.settings_file,
                    )),
                    Err(err) => {
                        eprintln!(
                            "nm-host: cannot resolve data paths, treating as unpaired: {err:?}"
                        );
                        Vec::new()
                    }
                };
                let caller = nm::authorise(Some(origin), &allowed);
                match &caller {
                    nm::Caller::Authorised(_) => {
                        eprintln!("nm-host: authorised caller {origin}")
                    }
                    _ => eprintln!("nm-host: caller {origin} is not paired with this desktop"),
                }
                caller
            }
        };
        let mut input = std::io::stdin();
        let mut output = std::io::stdout();
        // Anything the host cannot answer alone goes to the application over the local
        // endpoint, started with --hidden if it is not there. Without a resolvable data
        // directory there is nothing to reach, and every such request answers
        // unavailable through the backend's own error path.
        let exit = match (
            data_service::HostPaths::resolve(),
            ipc_client::own_program(),
        ) {
            (Ok(paths), Ok(program)) => {
                let mut backend = nm::AppBackend {
                    data_root: paths.data_root,
                    program,
                };
                nm::serve_with(&caller, &mut input, &mut output, &mut backend)
            }
            (paths, program) => {
                if let Err(err) = paths {
                    eprintln!("nm-host: no data directory to reach the application in: {err:?}");
                }
                if let Err(err) = program {
                    eprintln!("nm-host: cannot identify this executable: {err}");
                }
                nm::serve(&caller, &mut input, &mut output)
            }
        };
        std::process::exit(exit);
    }
    if args.apps_loop {
        match run_apps_loop() {
            Ok(report) => {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&report).unwrap_or_else(|e| e.to_string())
                );
                std::process::exit(0);
            }
            Err(err) => {
                eprintln!(
                    "{}",
                    serde_json::to_string(&err).unwrap_or_else(|_| err.message.clone())
                );
                std::process::exit(2);
            }
        }
    }
    if args.probe {
        let mut report = probe();
        report.app_version = env!("CARGO_PKG_VERSION").to_string();
        match serde_json::to_string_pretty(&report) {
            Ok(text) => println!("{text}"),
            Err(e) => {
                eprintln!("{{\"ok\":false,\"code\":\"LOG_WRITE_FAILED\",\"message\":\"{e}\"}}");
                std::process::exit(2);
            }
        }
        std::process::exit(if report.ok { 0 } else { 2 });
    }

    configure_webview_cache();
    #[cfg(not(feature = "usage-metrics-acceptance"))]
    let context = tauri::generate_context!();

    let hidden_launch = args.hidden;
    let quit_launch = args.quit;
    if !quit_launch {
        // Do this before single-instance dispatch: a manual launch during shutdown
        // waits for the retiring process instead of being swallowed by that instance.
        let allowed = HostPaths::resolve().map_err(|e| e.to_string()).and_then(|paths| {
            let policy = data_service::launch_policy::LaunchGuard::acquire(
                &paths.data_root, std::time::Duration::from_secs(10),
            ).map_err(|e| e.to_string())?;
            if hidden_launch {
                policy.ensure_background_allowed().map_err(|e| e.to_string())
            } else {
                policy.resume().map_err(|e| e.to_string())?;
                let _ = write_log(&paths, "info", "APP_MANUAL_RESUME", &[("reason", "launch")]);
                Ok(())
            }
        });
        if let Err(error) = allowed {
            eprintln!("launch blocked: {error}");
            if !hidden_launch {
                lifecycle::report_launch_failure(context);
            }
            return;
        }
    }
    // Before the single-instance plugin decides: a running instance that has its mutex but not
    // yet its message window would otherwise let this process through as a second first
    // instance (single_instance_guard explains the race). Waiting lets the plugin hand it over.
    let launch_kind = if quit_launch { "quit" } else if hidden_launch { "hidden" } else { "manual" };
    if single_instance_guard::wait_for_running(&context.config().identifier, single_instance_guard::WINDOW_WAIT)
        == single_instance_guard::Running::Unreachable
    {
        eprintln!("launch blocked: another instance holds the single-instance mutex but has no window");
        if let Ok(paths) = HostPaths::resolve() {
            let _ = write_log(&paths, "warn", "SINGLE_INSTANCE_UNREACHABLE", &[("launch", launch_kind)]);
        }
        if quit_launch {
            std::process::exit(1);
        }
        if !hidden_launch {
            lifecycle::report_launch_failure(context);
        }
        return;
    }
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_single_instance::init(|app, argv, _cwd| {
            let wants_hidden = argv.iter().any(|a| a == "--hidden");
            let wants_probe = argv.iter().any(|a| a == "--probe");
            let wants_quit = argv.iter().any(|a| a == "--quit");
            if wants_quit {
                lifecycle::quit_or_report(app, "cli");
                return;
            }
            if !wants_hidden && !wants_probe {
                lifecycle::show_main_window(app);
            }
            if let Some(paths) = app
                .try_state::<AppState>()
                .and_then(|s| s.paths.lock().ok().and_then(|p| p.clone()))
            {
                let _ = write_log(
                    &paths,
                    "info",
                    "INSTANCE_REACTIVATED",
                    &[("hidden", if wants_hidden { "true" } else { "false" })],
                );
            }
        }))
        .manage(platform_account::PlatformAccount::from_env())
        .manage(note_commands::NoteEditing::default())
        .manage(note_commands::NoteDrops::default())
        .manage(AppState {
            quit_guard: Mutex::new(None),
            host: Mutex::new(None),
            ipc: Mutex::new(None),
            main_window: lifecycle::MainWindowReady::default(),
            requested_view: lifecycle::RequestedView::default(),
            host_error: Mutex::new(None),
            paths: Mutex::new(HostPaths::resolve().ok()),
            store: Arc::new(Mutex::new(None)),
            store_error: Mutex::new(None),
            hidden_launch,
            reminders: reminders::scheduler(),
            credentials: Box::new(ai_credentials::KeyringStore),
            cloud_credentials: Box::new(cloud_credentials::KeyringStore),
            mailbox_gate: Mutex::new(()),
            opened_attachments: Mutex::new(attachment_commands::OpenedAttachments::default()),
            cloud_backups: Mutex::new(None),
            ai_inflight: ai_commands::InflightRegistry::default(),
            native_messaging: Mutex::new(Vec::new()),
            latest_update: Mutex::new(None),
            downloaded_update: Mutex::new(None),
            downloading_update: std::sync::atomic::AtomicBool::new(false),
        })
        .setup(move |app| {
            if single_instance_guard::fell_through(&app.config().identifier) {
                // The plugin let a second process through without a message window of its own.
                // As the writer it could never be reached again, and a `--quit` here would quit
                // only itself and report success while the running instance carries on.
                eprintln!("launch blocked: let through by the single-instance plugin without a window of its own");
                if let Ok(paths) = HostPaths::resolve() {
                    let _ = write_log(&paths, "warn", "SINGLE_INSTANCE_FELL_THROUGH", &[("launch", launch_kind)]);
                }
                if quit_launch {
                    app.handle().cleanup_before_exit();
                    std::process::exit(1);
                }
                app.handle().exit(0);
                return Ok(());
            }
            if quit_launch {
                // No writer/window exists in this first-instance CLI path. Unlike a
                // running application's failed quit, the command must fail and exit
                // rather than leave an inaccessible, windowless process behind.
                if let Err(message) = lifecycle::request_quit(app.handle(), "cli") {
                    eprintln!("{message}");
                    // Wry 2.11.4 turns RequestExit(code) into ControlFlow::Exit,
                    // losing the failure code on Windows. No writer or window has
                    // started here, so clean up and return the CLI status directly.
                    app.handle().cleanup_before_exit();
                    std::process::exit(1);
                }
                return Ok(());
            }
            // Recheck under the launch gate after single-instance arbitration. Keep
            // it through opening the writer and endpoint, closing the delayed-child race.
            let paths = HostPaths::resolve()?;
            let reporter = feedback::Reporter::new(paths.data_root.clone());
            reporter.install_panic_hook();
            app.manage(reporter);
            let startup_policy = match data_service::launch_policy::LaunchGuard::acquire(
                &paths.data_root, std::time::Duration::from_secs(10),
            ) {
                Ok(policy) => policy,
                Err(error) if error.kind() == std::io::ErrorKind::WouldBlock => {
                    let _ = write_log(&paths, "info", "APP_AUTOSTART_BLOCKED", &[("reason", "startup-busy")]);
                    app.handle().exit(0);
                    return Ok(());
                }
                Err(error) => return Err(error.into()),
            };
            if startup_policy.ensure_background_allowed().is_err() {
                let _ = write_log(&paths, "info", "APP_AUTOSTART_BLOCKED", &[("reason", "startup")]);
                app.handle().exit(0);
                return Ok(());
            }
            // 账号与社区开关的后台任务先等待设备本地联网选择。没有明确选择时不发请求。
            app.state::<platform_account::PlatformAccount>().start_switch(app.handle());
            match DataHost::initialize() {
                Ok(host) => {
                    if let Ok(mut cache) = app.state::<AppState>().opened_attachments.lock() {
                        if cache.initialize(&host.paths().cache_dir.join("opened-mail-attachments")).is_err() {
                            eprintln!("attachment cache cleanup deferred until next open");
                        }
                    }
                    // Host lock excludes a second process's live backup jobs.
                    // A cleanup failure blocks cloud jobs, not access to archives.
                    match backup_crypt::workspace::PreparedWorkspace::prepare(&host.paths().data_root) {
                        Ok(workspace) => {
                            let hp = host.paths();
                            let paths = restore::RestorePaths {
                                data_root: hp.data_root.clone(),
                                archive_dir: hp.archive_dir.clone(),
                                current_pointer: hp.current_pointer.clone(),
                                archives_retired_dir: hp.archives_retired_dir.clone(),
                                settings_file: hp.settings_file.clone(),
                            };
                            match cloud_backup::Service::open(paths, Arc::clone(&app.state::<AppState>().store), workspace) {
                                Ok(service) => {
                                    if let Ok(mut slot) = app.state::<AppState>().cloud_backups.lock() {
                                        *slot = Some(service);
                                    }
                                },
                                Err(_) => eprintln!("cloud backup journal unavailable; cloud jobs disabled"),
                            }
                        },
                        Err(_) => eprintln!("cloud backup workspace cleanup failed; retry cleanup before cloud jobs"),
                    }
                    if let Ok(mut paths) = app.state::<AppState>().paths.lock() {
                        *paths = Some(host.paths().clone());
                    }
                    let services = Arc::new(bridge_services::DesktopBridgeServices::new(app.handle().clone()));
                    match commands::open_current_store(&host.paths().archive_dir, &host.paths().current_pointer) {
                        Ok(store) => {
                            if let Err(code) = legacy_import_commands::expire(&store, services.as_ref()) {
                                eprintln!("legacy import cleanup deferred: {}", code.as_str());
                            }
                            if let Ok(mut slot) = app.state::<AppState>().store.lock() {
                                *slot = Some(store);
                            }
                            refresh_archive_paths(&app.state::<AppState>())
                                .map_err(|error| std::io::Error::other(error.message))?;
                        }
                        Err(err) => {
                            if let Ok(mut slot) = app.state::<AppState>().store_error.lock() {
                                *slot = Some(err);
                            }
                        }
                    }
                    // Only now: holding host.lock is what entitles this process to be
                    // the one listening (D01 decision 3).
                    let handle = app.handle().clone();
                    let legacy_handle = app.handle().clone();
                    let profile_handle = app.handle().clone();
                    let template_handle = app.handle().clone();
                    let site_answers_handle = app.handle().clone();
                    let application = Arc::new(ipc_server::OpenArchive::with_services(
                        Arc::clone(&app.state::<AppState>().store), services,
                    ).notifying(Arc::new(move |notice| {
                        // The list re-queries. Emitting before the commit, or when the
                        // write failed, would show a row the archive does not have.
                        let _ = handle.emit("applications-changed", &notice);
                        if notice.message_type == "mail.import" { let _ = handle.emit("evidence-changed", ()); }
                    })).notifying_legacy(Arc::new(move |notice| {
                        // The 「简历」 page shows the pending import without a manual refresh.
                        let _ = legacy_handle.emit("legacy-import-changed", &notice);
                    })).notifying_profile(Arc::new(move |notice| {
                        // 「简历」页即使已经停在那儿，也能感知插件写入（#177）；表单自己决定
                        // 有没有未保存的修改要保护，这里只负责通知，不负责判断。
                        let _ = profile_handle.emit("resume-profile-changed", &notice);
                    })).notifying_template(Arc::new(move |notice| {
                        // 插件改了模板字段或切换了当前模板（#273）：模板列表重新读，打开着的
                        // 编辑器自己判断草稿要不要保护。
                        let _ = template_handle.emit("resume-template-changed", &notice);
                    })).notifying_site_answers(Arc::new(move |notice| {
                        // 插件记住了某个网站的回答（#429）：「我的信息」里的网站回答列表重新读。
                        let _ = site_answers_handle.emit("site-answers-changed", &notice);
                    })));
                    match ipc_server::start(&host.paths().data_root, application) {
                        Ok(service) => {
                            eprintln!("ipc: serving on {}", service.endpoint());
                            if let Ok(mut slot) = app.state::<AppState>().ipc.lock() {
                                *slot = Some(service);
                            }
                        }
                        Err(err) => {
                            // The window and the archive still work; only the browser
                            // connection is unavailable, and it says so on its own.
                            eprintln!("ipc: not serving: {err}");
                        }
                    }
                    if let Ok(mut slot) = app.state::<AppState>().host.lock() {
                        *slot = Some(host);
                    }
                }
                Err(err) => {
                    if err.code() == data_service::INSTANCE_LOCK_FAILED {
                        lifecycle::show_main_window(app.handle());
                        app.handle().exit(0);
                        return Ok(());
                    }
                    if let Ok(mut slot) = app.state::<AppState>().host_error.lock() {
                        *slot = Some(err.to_dto());
                    }
                }
            }

            drop(startup_policy);
            app.manage(telemetry::Telemetry::new(paths.data_root.clone()));
            // 浏览器要靠这份清单才找得到 host。放在这里：paths 已经有了，窗口还没显示。
            refresh_native_messaging(&app.state::<AppState>());

            // The window is built here rather than from tauri.conf.json. Tauri builds
            // configured windows before this hook, and on Windows building one waits for
            // WebView2 to start, which on a cold start can outlast the host's wait for the
            // endpoint (#180). The archive and the endpoint above do not need a window.
            let main_window = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == "main")
                .cloned()
                .ok_or("tauri.conf.json has no main window")?;
            tauri::WebviewWindowBuilder::from_config(app.handle(), &main_window)?.build()?;
            app.state::<AppState>().main_window.set();

            cloud_schedule::start(app.handle().clone());
            mailbox_commands::start(app.handle().clone());
            lifecycle::install_window_close_handler(app.handle());
            build_tray(app.handle())?;
            #[cfg(target_os = "macos")]
            lifecycle::install_application_menu(app.handle())?;

            if hidden_launch {
                lifecycle::hide_main_window(app.handle());
            } else if let Some(win) = app.get_webview_window("main") {
                let _ = win.show();
                let _ = win.set_focus();
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            platform_account::platform_account_config,
            platform_account::platform_network_choice,
            platform_account::platform_account_action,
            platform_account::platform_community_action,
            platform_account::platform_prepare_community_image,
            mailbox_commands::mailbox_view,
            mailbox_commands::mailbox_connect,
            mailbox_commands::mailbox_discover,
            mailbox_commands::mailbox_open_help,
            mailbox_commands::mailbox_delete,
            mailbox_commands::mailbox_pause,
            mailbox_commands::mailbox_check,
            mailbox_commands::mailbox_ignore,
            mailbox_commands::mailbox_confirm,
            telemetry::telemetry_status,
            telemetry::telemetry_notice,
            telemetry::telemetry_enabled,
            telemetry::telemetry_touch,
            feedback::feedback_status,
            feedback::feedback_dismiss_notice,
            feedback::feedback_consent,
            feedback::feedback_preview,
            feedback::feedback_send,
            feedback::report_frontend_error,
            get_runtime_status,
            export_diagnostics,
            save_pairing_draft,
            register_native_messaging_cmd,
            open_extension_store_cmd,
            open_plugin_release_cmd,
            check_update_cmd,
            open_update_page_cmd,
            download_update_cmd,
            open_downloaded_update_cmd,
            get_update_preference_cmd,
            set_update_preference_cmd,
            hide_main_window_cmd,
            take_requested_view_cmd,
            quit_app,
            list_applications_cmd,
            create_application_cmd,
            discovery::search_discovery_cmd,
            discovery::discovery_cities_cmd,
            discovery_online::search_xiaozhaobao_jobs_cmd,
            discovery_update::refresh_discovery_cmd,
            get_application_cmd,
            get_snapshot_cmd,
            import_evidence_cmd,
            list_inbox_cmd,
            list_recycled_evidence_cmd,
            list_associated_evidence_cmd,
            set_evidence_recycled_cmd,
            preview_evidence_purge_cmd,
            purge_recycled_evidence_cmd,
            get_evidence_preview_cmd,
            attachment_commands::list_evidence_attachments_cmd,
            attachment_commands::preview_evidence_attachment_cmd,
            attachment_commands::preview_evidence_spreadsheet_cmd,
            attachment_commands::open_evidence_attachment_cmd,
            attachment_commands::save_evidence_attachment_cmd,
            associate_evidence_cmd,
            unassociate_evidence_cmd,
            classify_evidence_cmd,
            open_evidence_cmd,
            resume_overview_cmd,
            get_resume_template_cmd,
            import_resume_template_cmd,
            export_resume_template_cmd,
            export_resume_groups_cmd,
            rename_resume_template_cmd,
            save_resume_template_fields_cmd,
            delete_resume_template_cmd,
            set_active_resume_template_cmd,
            get_profile_cmd,
            save_profile_cmd,
            list_site_answers_cmd,
            delete_site_answers_cmd,
            resume_file_commands::list_resume_files_cmd,
            resume_file_commands::add_resume_file_cmd,
            resume_file_commands::replace_resume_file_cmd,
            resume_file_commands::update_resume_file_cmd,
            resume_file_commands::delete_resume_file_cmd,
            resume_file_commands::preview_resume_file_cmd,
            resume_file_commands::open_resume_file_cmd,
            list_legacy_imports_cmd,
            legacy_import_preview_cmd,
            confirm_legacy_import_cmd,
            reject_legacy_import_cmd,
            create_todo_cmd,
            edit_todo_cmd,
            set_todo_status_cmd,
            list_todos_cmd,
            note_commands::set_note_editing_cmd,
            note_commands::note_index_cmd,
            note_commands::note_body_cmd,
            note_commands::save_note_cmd,
            note_commands::change_note_cmd,
            note_commands::read_note_file_cmd,
            note_commands::read_note_drop_cmd,
            note_commands::open_note_pdf_cmd,
            overdue_digest_cmd,
            reminder_capability_cmd,
            export_archive_cmd,
            set_cloud_backup_credential,
            clear_cloud_backup_credential,
            cloud_backup_credential_status,
            cloud_backup_config,
            cloud_backup_save_config,
            cloud_backup_test,
            cloud_backup_discover,
            cloud_backup_preview,
            cloud_backup_clear_preview,
            cloud_backup_restore,
            cloud_backup_start,
            cloud_backup_retry,
            cloud_backup_status,
            cloud_backup_schedule_status,
            cloud_backup_schedule_configure,
            cloud_backup_cancel,
            cloud_backup_discard,
            cloud_backup_list,
            preview_restore_cmd,
            restore_archive_cmd,
            list_rollback_points_cmd,
            rollback_to_cmd,
            list_recycled_cmd,
            set_recycled_cmd,
            purge_preview_cmd,
            purge_application_cmd,
            orphan_report_cmd,
            remove_orphan_cmd,
            update_application_cmd,
            add_note_cmd,
            confirm_submit_cmd,
            record_assessment_cmd,
            record_interview_cmd,
            record_offer_cmd,
            record_rejected_cmd,
            record_withdrawn_cmd,
            record_closed_cmd,
            correct_stage_cmd,
            set_recycle_cmd,
            query_candidates_cmd,
            get_ai_settings_cmd,
            save_ai_provider_cmd,
            delete_ai_provider_cmd,
            set_active_ai_provider_cmd,
            set_strong_ai_provider_cmd,
            set_ai_key_cmd,
            clear_ai_key_cmd,
            list_ai_models_cmd,
            preview_analysis_cmd,
            analyze_evidence_cmd,
            cancel_analysis_cmd,
            ai_complete_cmd,
            create_resume_template_cmd,
            list_suggestions_cmd,
            confirm_suggestion_cmd,
            reject_suggestion_cmd,
            defer_suggestion_cmd
        ])
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::DragDrop(tauri::DragDropEvent::Drop { paths, position, .. }) =
                event
            {
                note_commands::grant_native_drop(window, paths, position);
            }
            if matches!(event, tauri::WindowEvent::Focused(true)) {
                telemetry::focused(window);
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.emit(platform_account::DISMISS_EVENT, ());
                let _ = window.hide();
                if let Some(state) = window.try_state::<AppState>() {
                    if let Ok(paths) = state.paths.lock() {
                        if let Some(paths) = paths.as_ref() {
                            let _ = write_log(
                                paths,
                                "info",
                                "WINDOW_HIDDEN",
                                &[("reason", "close-requested")],
                            );
                        }
                    }
                }
                #[cfg(target_os = "macos")]
                {
                    let _ = window
                        .app_handle()
                        .set_activation_policy(tauri::ActivationPolicy::Accessory);
                }
            }
        })
        .build(context)
        .expect("error while building 网申快填")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit) {
                if let Some(state) = app.try_state::<AppState>() {
                    if let Ok(mut cache) = state.opened_attachments.lock() {
                        if cache.close().is_err() {
                            eprintln!("attachment copies still in use; cleanup deferred to next startup");
                        }
                    }
                }
            }
        });
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "打开", true, None::<&str>)?;
    // §5.4：退出会撤销还没到点的提醒。托盘上弹不了确认框，所以把结果写进菜单项本身。
    let quit = MenuItem::with_id(app, "quit", "退出（提醒也会停）", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &quit])?;
    let mut builder = TrayIconBuilder::new()
        .menu(&menu)
        .tooltip("网申快填")
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => lifecycle::show_main_window(app),
            "quit" => {
                if app.try_state::<note_commands::NoteEditing>().is_some_and(|editor| editor.active()) {
                    lifecycle::show_main_window(app);
                    let _ = app.emit_to("main", "note-quit-requested", ());
                } else {
                    lifecycle::quit_or_report(app, "tray");
                }
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                lifecycle::show_main_window(tray.app_handle());
            }
        });
    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    } else {
        builder = builder.icon(Image::from_bytes(include_bytes!("../icons/icon.png")).unwrap());
    }
    builder.build(app)?;
    Ok(())
}

#[cfg(test)]
mod newer_than_tests {
    use super::newer_than;

    #[test]
    fn a_higher_release_is_newer_and_an_equal_or_lower_one_is_not() {
        assert!(newer_than("0.4.1", "0.4.0"));
        assert!(!newer_than("0.4.0", "0.4.0"));
        assert!(!newer_than("0.3.9", "0.4.0"));
        // 按数字比，不是按字符串：0.10.0 比 0.9.0 新。
        assert!(newer_than("0.10.0", "0.9.0"));
    }

    #[test]
    fn a_beta_build_is_not_told_to_upgrade() {
        // 目前测试版只面向我们自己：它认不出自己带 -beta 的版本号，于是不提示升级。
        // 想换到新的测试版或回到正式版，要自己到 Releases 页下载（见 install-and-update.md 5.1）。
        // 开放给用户选装测试版时，这里要改成按通道比较，并同步改这条测试。
        assert!(!newer_than("0.4.0", "0.4.0-beta.1"));
        assert!(!newer_than("0.4.1", "0.4.0-beta.1"));
    }

    #[test]
    fn a_beta_release_is_never_offered_to_a_stable_build() {
        assert!(!newer_than("0.4.1-beta.1", "0.4.0"));
    }
}

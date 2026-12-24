//! Device-local account/community connection choice. The remote feature switch
//! can restrict an existing choice, but it cannot grant one.
use serde::{Deserialize, Serialize};
use std::future::Future;
use std::io::{ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use tokio::sync::watch;

const FILE_NAME: &str = "platform-network-choice.json";
const VERSION: u8 = 1;

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Choice {
    #[default]
    Off,
    Rights,
    Online,
}

#[derive(Clone, Copy)]
struct Snapshot {
    choice: Choice,
    generation: u64,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Record {
    version: u8,
    scope: String,
    choice: Choice,
}

struct Inner {
    path: Option<PathBuf>,
    scope: Option<String>,
    ordinary_available: bool,
    changes: watch::Sender<Snapshot>,
    change_lock: Mutex<()>,
}

#[derive(Clone)]
pub struct NetworkGate(Arc<Inner>);

#[derive(Clone)]
pub struct Permit {
    gate: NetworkGate,
    snapshot: Snapshot,
}

impl NetworkGate {
    pub fn new(root: Option<&Path>, scope: Option<String>, ordinary_available: bool) -> Self {
        let path = root.map(|root| root.join(FILE_NAME));
        let choice = path
            .as_ref()
            .and_then(|path| {
                if !std::fs::symlink_metadata(path).ok()?.file_type().is_file() {
                    return None;
                }
                // A marker we cannot open for writing is not reliable enough to
                // restore an ongoing grant (revocation may be impossible).
                let file = std::fs::OpenOptions::new()
                    .read(true)
                    .write(true)
                    .open(path)
                    .ok()?;
                if file.metadata().ok()?.len() > 4096 {
                    return None;
                }
                let record: Record = serde_json::from_reader(file).ok()?;
                (record.version == VERSION
                    && Some(&record.scope) == scope.as_ref()
                    && (record.choice != Choice::Online || ordinary_available))
                    .then_some(record.choice)
            })
            .unwrap_or_default();
        Self(Arc::new(Inner {
            path,
            scope,
            ordinary_available,
            changes: watch::channel(Snapshot {
                choice,
                generation: 0,
            })
            .0,
            change_lock: Mutex::new(()),
        }))
    }

    pub fn choice(&self) -> Choice {
        self.0.changes.borrow().choice
    }
    pub fn generation(&self) -> u64 {
        self.0.changes.borrow().generation
    }
    pub fn configured(&self) -> bool {
        self.0.scope.is_some()
    }
    pub fn ordinary_available(&self) -> bool {
        self.configured() && self.0.ordinary_available
    }

    fn publish(&self, choice: Choice) {
        let generation = self.0.changes.borrow().generation.wrapping_add(1);
        self.0.changes.send_replace(Snapshot { choice, generation });
    }

    /// A grant is persisted before it can authorize traffic. Revocation takes
    /// effect immediately even if deleting the on-disk marker later fails.
    pub fn set(&self, choice: Choice, invalidate: impl FnOnce()) -> Result<(), &'static str> {
        let _lock = self.0.change_lock.lock().unwrap_or_else(|e| e.into_inner());
        if choice != Choice::Off && !self.configured() {
            return Err("platform_unavailable");
        }
        if choice == Choice::Online && !self.ordinary_available() {
            return Err("policy_review_pending");
        }
        if choice != Choice::Off && choice == self.choice() {
            return Ok(());
        }
        self.publish(Choice::Off);
        invalidate();
        let Some(path) = self.0.path.as_ref() else {
            return if choice == Choice::Off {
                Ok(())
            } else {
                Err("network_choice_storage")
            };
        };
        let scope = self.0.scope.clone().unwrap_or_default();
        let denied = Record {
            version: VERSION,
            scope: scope.clone(),
            choice: Choice::Off,
        };
        remove_or_deny(path, &denied).map_err(|_| "network_choice_storage")?;
        if choice == Choice::Off {
            return Ok(());
        }
        let record = Record {
            version: VERSION,
            scope,
            choice,
        };
        save_atomic(path, &record).map_err(|_| "network_choice_storage")?;
        self.publish(choice);
        Ok(())
    }

    pub fn permit(&self) -> Option<Permit> {
        let snapshot = *self.0.changes.borrow();
        (snapshot.choice != Choice::Off).then(|| Permit {
            gate: self.clone(),
            snapshot,
        })
    }

    pub async fn wait_for_choice(&self) -> Permit {
        let mut receiver = self.0.changes.subscribe();
        loop {
            if let Some(permit) = self.permit() {
                return permit;
            }
            // The sender lives as long as this gate; no wakeup is lost across a
            // choice change between the check above and this await.
            let _ = receiver.changed().await;
        }
    }

    #[cfg(test)]
    pub fn grant_fixture(&self, choice: Choice) {
        self.publish(choice);
    }
}

fn save_atomic(path: &Path, record: &Record) -> std::io::Result<()> {
    let root = path
        .parent()
        .ok_or_else(|| std::io::Error::new(ErrorKind::InvalidInput, "missing parent"))?;
    std::fs::create_dir_all(root)?;
    let mut temp = tempfile::NamedTempFile::new_in(root)?;
    serde_json::to_writer(&mut temp, record).map_err(std::io::Error::other)?;
    temp.flush()?;
    temp.as_file().sync_all()?;
    temp.persist(path).map_err(|error| error.error)?;
    Ok(())
}

fn remove_or_deny(path: &Path, denied: &Record) -> std::io::Result<()> {
    match std::fs::remove_file(path) {
        Ok(()) => return Ok(()),
        Err(error) if error.kind() == ErrorKind::NotFound => return Ok(()),
        Err(_) => {}
    }
    if save_atomic(path, denied).is_ok() {
        return Ok(());
    }
    // A directory may prohibit replacement while its existing file is still
    // writable. Preserve the off decision by overwriting the marker itself.
    if !std::fs::symlink_metadata(path)?.file_type().is_file() {
        return Err(std::io::Error::new(
            ErrorKind::PermissionDenied,
            "invalid network marker",
        ));
    }
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .truncate(true)
        .open(path)?;
    serde_json::to_writer(&mut file, denied).map_err(std::io::Error::other)?;
    file.flush()?;
    file.sync_all()
}

impl Permit {
    pub fn choice(&self) -> Choice {
        self.snapshot.choice
    }
    pub fn generation(&self) -> u64 {
        self.snapshot.generation
    }
    pub fn current(&self) -> bool {
        let state = *self.gate.0.changes.borrow();
        state.generation == self.snapshot.generation && state.choice == self.snapshot.choice
    }

    /// Serialize small synchronous effects (cache publication, event emission,
    /// private state commits) with local revocation.
    pub fn with_current<T>(&self, work: impl FnOnce() -> T) -> Option<T> {
        let _lock = self
            .gate
            .0
            .change_lock
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        self.current().then(work)
    }

    async fn revoked(&self) {
        let mut receiver = self.gate.0.changes.subscribe();
        while self.current() {
            if receiver.changed().await.is_err() {
                break;
            }
        }
    }

    /// Cancellation is biased toward revocation and results are checked again
    /// before release. A packet already in flight cannot be recalled.
    pub async fn run<T>(&self, work: impl Future<Output = T>) -> Option<T> {
        if !self.current() {
            return None;
        }
        tokio::select! {
            biased;
            _ = self.revoked() => None,
            result = work => self.current().then_some(result),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn marker_is_explicit_source_bound_and_never_upgrades_rights() {
        let dir = tempfile::tempdir().unwrap();
        let make = |scope: &str, ordinary| {
            NetworkGate::new(Some(dir.path()), Some(scope.into()), ordinary)
        };
        let gate = make("fixture", false);
        assert_eq!(gate.choice(), Choice::Off);
        assert_eq!(
            gate.set(Choice::Online, || {}),
            Err("policy_review_pending")
        );
        gate.set(Choice::Rights, || {}).unwrap();
        assert_eq!(make("fixture", true).choice(), Choice::Rights);
        assert_eq!(make("other", true).choice(), Choice::Off);
        let online = make("fixture", true);
        online.set(Choice::Online, || {}).unwrap();
        assert_eq!(make("fixture", false).choice(), Choice::Off);
        assert_eq!(make("fixture", true).choice(), Choice::Online);
        online.set(Choice::Off, || {}).unwrap();
        assert_eq!(make("fixture", true).choice(), Choice::Off);
    }

    #[test]
    fn malformed_or_unwritable_marker_cannot_restore_an_allowed_choice() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let make = || NetworkGate::new(Some(dir.path()), Some("fixture".into()), true);
        std::fs::write(
            &path,
            br#"{"version":9,"scope":"fixture","choice":"online"}"#,
        )
        .unwrap();
        assert_eq!(make().choice(), Choice::Off);
        let gate = make();
        gate.set(Choice::Online, || {}).unwrap();
        std::fs::remove_file(&path).unwrap();
        std::fs::create_dir(&path).unwrap();
        assert_eq!(gate.set(Choice::Off, || {}), Err("network_choice_storage"));
        assert_eq!(gate.choice(), Choice::Off);
        assert_eq!(make().choice(), Choice::Off);
    }

    #[cfg(unix)]
    #[test]
    fn revocation_falls_back_to_durable_off_when_the_marker_cannot_be_replaced() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        let make = || NetworkGate::new(Some(dir.path()), Some("fixture".into()), true);
        let gate = make();
        gate.set(Choice::Online, || {}).unwrap();
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o500)).unwrap();
        let result = gate.set(Choice::Off, || {});
        std::fs::set_permissions(dir.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        assert_eq!(result, Ok(()));
        assert_eq!(make().choice(), Choice::Off);
    }

    #[tokio::test]
    async fn reconnect_retires_old_permit_and_blocks_its_result() {
        let dir = tempfile::tempdir().unwrap();
        let gate = NetworkGate::new(Some(dir.path()), Some("fixture".into()), true);
        gate.set(Choice::Online, || {}).unwrap();
        let old = gate.permit().unwrap();
        gate.set(Choice::Off, || {}).unwrap();
        gate.set(Choice::Rights, || {}).unwrap();
        assert!(old
            .run(async { panic!("unauthorized work polled") })
            .await
            .is_none());
        assert!(gate.permit().unwrap().current());
    }
}

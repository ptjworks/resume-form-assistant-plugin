//! Catalog update from the official manifest, with a loopback feed for local previews.
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::File;
use std::io::{Read, Seek, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::State;
use url::Url;

use crate::{discovery, AppState};

const MAX_MANIFEST_BYTES: usize = 16 * 1024;
const MAX_PACKAGE_BYTES: u64 = 64 * 1024 * 1024;
const MAX_DATABASE_BYTES: u64 = 256 * 1024 * 1024;
const PUBLIC_MANIFEST: &str = "https://19991107.xyz/tools/wangshen-kuaitian/jobs/latest.json";
const RELEASE_PREFIX: &str = "https://github.com/ptjworks/resume-jobs-data/releases/download/";
const DOWNLOAD_MIRROR: &str = "https://jobs.19991107.xyz/";
static UPDATE: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[derive(Deserialize)]
struct Manifest {
    schema_version: u32,
    version: String,
    download_url: String,
    size_bytes: u64,
    sha256: String,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "snake_case")]
pub(crate) enum Update {
    Disabled,
    Current { version: String },
    Installed { version: String },
}

fn local_url(url: &Url) -> bool {
    url.scheme() == "http"
        && url.host_str() == Some("127.0.0.1")
        && url.username().is_empty()
        && url.password().is_none()
        && url.fragment().is_none()
}

impl Manifest {
    fn download(&self, origin: &Url) -> Result<Url, String> {
        if (self.schema_version != 1 && !discovery::is_public_schema(self.schema_version))
            || self.size_bytes == 0
            || self.size_bytes > MAX_PACKAGE_BYTES
            || self.version.is_empty()
            || self.version.len() > 64
            || !self
                .version
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'.')
            || self.sha256.len() != 64
            || !self.sha256.bytes().all(|b| b.is_ascii_hexdigit())
        {
            return Err("岗位库版本清单格式不兼容。".into());
        }
        let url = Url::parse(&self.download_url).map_err(|_| "岗位包下载地址无效。")?;
        if local_url(origin) {
            if !local_url(&url) || url.origin() != origin.origin() {
                return Err("内测岗位包需要由同一个本地服务提供。".into());
            }
        } else {
            let expected = format!("{RELEASE_PREFIX}jobs-{}/jobs.db.gz", self.version);
            let mirror = format!("{DOWNLOAD_MIRROR}jobs-{}/jobs.db.gz", self.version);
            if !discovery::is_public_schema(self.schema_version)
                || !self.sha256.starts_with(&self.version)
                || self.version.len() != 20
                || (url.as_str() != expected && url.as_str() != mirror)
            {
                return Err("岗位包地址或版本与发布清单不符。".into());
            }
        }
        Ok(url)
    }
}

fn installed(path: &Path, manifest: &Manifest) -> bool {
    matches!(
        discovery::read_catalog(path, |db| {
            db.query_row(
                "SELECT version, sha256 FROM discovery_installation",
                [],
                |row| {
                    let version: String = row.get(0)?;
                    let sha: String = row.get(1)?;
                    Ok(version == manifest.version && sha.eq_ignore_ascii_case(&manifest.sha256))
                },
            )
            .map_err(|e| e.to_string())
        }),
        Ok(Some(true))
    )
}

fn install(mut archive: File, destination: &Path, manifest: &Manifest) -> Result<(), String> {
    let directory = destination.parent().ok_or("无法定位岗位库目录。")?;
    let mut staging = tempfile::NamedTempFile::new_in(directory).map_err(|e| e.to_string())?;
    archive.rewind().map_err(|e| e.to_string())?;
    let bytes = std::io::copy(
        &mut GzDecoder::new(archive).take(MAX_DATABASE_BYTES + 1),
        staging.as_file_mut(),
    )
    .map_err(|_| "岗位包解压失败。")?;
    if bytes > MAX_DATABASE_BYTES {
        return Err("解压后的岗位库超出大小限制。".into());
    }
    {
        let mut db = rusqlite::Connection::open_with_flags(
            staging.path(),
            rusqlite::OpenFlags::SQLITE_OPEN_READ_WRITE,
        )
        .map_err(|_| "岗位包不是可读的数据库。")?;
        db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA journal_mode=DELETE;")
            .map_err(|_| "无法读取岗位数据库。")?;
        let check: String = db
            .query_row("PRAGMA quick_check(1)", [], |row| row.get(0))
            .map_err(|_| "岗位数据库完整性检查失败。")?;
        if check != "ok" {
            return Err("岗位数据库完整性检查失败。".into());
        }
        discovery::prepare_catalog(&mut db, manifest.schema_version)?;
        db.execute_batch(
            "CREATE TABLE discovery_installation (version TEXT NOT NULL, sha256 TEXT NOT NULL)",
        )
        .map_err(|_| "无法写入岗位库版本。")?;
        db.execute(
            "INSERT INTO discovery_installation VALUES (?1, ?2)",
            (&manifest.version, &manifest.sha256),
        )
        .map_err(|_| "无法写入岗位库版本。")?;
    }
    staging.as_file().sync_all().map_err(|e| e.to_string())?;
    discovery::replace_catalog(staging, destination)
}

async fn response(client: &reqwest::Client, url: Url) -> Result<reqwest::Response, String> {
    let response = client
        .get(url)
        .send()
        .await
        .map_err(|_| "无法连接岗位更新服务。")?;
    if !response.status().is_success() {
        return Err(format!("岗位更新服务返回 {}。", response.status().as_u16()));
    }
    Ok(response)
}

async fn sync(directory: PathBuf, manifest_url: Url) -> Result<Update, String> {
    let _update = UPDATE.lock().await;
    let local = local_url(&manifest_url);
    let mut manifest_client = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30));
    if local {
        manifest_client = manifest_client.no_proxy();
    }
    let manifest_client = manifest_client.build().map_err(|e| e.to_string())?;
    let mut body = response(&manifest_client, manifest_url.clone()).await?;
    let mut json = Vec::new();
    while let Some(chunk) = body.chunk().await.map_err(|_| "读取岗位版本清单失败。")? {
        if chunk.len() > MAX_MANIFEST_BYTES - json.len() {
            return Err("岗位库版本清单过大。".into());
        }
        json.extend_from_slice(&chunk);
    }
    let manifest: Manifest =
        serde_json::from_slice(&json).map_err(|_| "岗位库版本清单格式不兼容。")?;
    let download = manifest.download(&manifest_url)?;
    let destination = directory.join("jobs.db");
    if installed(&destination, &manifest) {
        return Ok(Update::Current {
            version: manifest.version,
        });
    }

    std::fs::create_dir_all(&directory).map_err(|e| e.to_string())?;
    let mut archive = tempfile::tempfile_in(&directory).map_err(|e| e.to_string())?;
    let download_client = if local || download.as_str().starts_with(DOWNLOAD_MIRROR) {
        manifest_client
    } else {
        reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::custom(|attempt| {
                let url = attempt.url();
                if attempt.previous().len() >= 4
                    || !crate::update_check::is_allowed_download_redirect(url)
                    || url.scheme() != "https"
                    || url.port().is_some()
                    || !url.username().is_empty()
                    || url.password().is_some()
                {
                    return attempt.error("invalid job catalog download redirect");
                }
                attempt.follow()
            }))
            .timeout(Duration::from_secs(120))
            .build()
            .map_err(|e| e.to_string())?
    };
    let mut file = response(&download_client, download).await?;
    let mut bytes = 0;
    let mut digest = Sha256::new();
    while let Some(chunk) = file.chunk().await.map_err(|_| "岗位包下载中断。")? {
        bytes += chunk.len() as u64;
        if bytes > manifest.size_bytes {
            return Err("岗位包大小与清单不符。".into());
        }
        digest.update(&chunk);
        archive.write_all(&chunk).map_err(|e| e.to_string())?;
    }
    if bytes != manifest.size_bytes
        || !format!("{:x}", digest.finalize()).eq_ignore_ascii_case(&manifest.sha256)
    {
        return Err("岗位包完整性校验失败。".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        install(archive, &destination, &manifest)?;
        Ok(Update::Installed {
            version: manifest.version,
        })
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub(crate) async fn refresh_discovery_cmd(state: State<'_, AppState>) -> Result<Update, String> {
    let url = if cfg!(debug_assertions) {
        let Ok(value) = std::env::var("RESUMEPRO_DISCOVERY_PREVIEW_MANIFEST") else {
            return Ok(Update::Disabled);
        };
        let url = Url::parse(&value).map_err(|_| "内测版本清单地址无效。")?;
        if !local_url(&url) {
            return Err("内测版本清单只支持本机地址 127.0.0.1。".into());
        }
        url
    } else {
        Url::parse(PUBLIC_MANIFEST).expect("valid official jobs feed")
    };
    sync(discovery::catalog_directory(&state)?, url).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::net::TcpListener;

    #[test]
    fn official_manifest_limits_assets_to_versioned_publisher_urls() {
        let origin = Url::parse(PUBLIC_MANIFEST).unwrap();
        let sha256 = "a".repeat(64);
        let version = sha256[..20].to_owned();
        let mut manifest = Manifest {
            schema_version: discovery::PUBLIC_SCHEMA_VERSION,
            size_bytes: 100,
            sha256,
            version: version.clone(),
            download_url: format!("{RELEASE_PREFIX}jobs-{version}/jobs.db.gz"),
        };
        assert!(manifest.download(&origin).is_ok());
        manifest.schema_version = 2;
        assert!(manifest.download(&origin).is_ok());
        manifest.schema_version = 1;
        assert!(manifest.download(&origin).is_err());
        manifest.schema_version = discovery::PUBLIC_SCHEMA_VERSION;
        manifest.download_url = format!("{DOWNLOAD_MIRROR}jobs-{version}/jobs.db.gz");
        assert!(manifest.download(&origin).is_ok());
        manifest.download_url = format!("{RELEASE_PREFIX}jobs-test-{version}/jobs.db.gz");
        assert!(manifest.download(&origin).is_err());
        manifest.download_url = "http://127.0.0.1:620/jobs.db.gz".into();
        assert!(manifest.download(&origin).is_err());
        manifest.download_url = "https://example.com/jobs.db.gz".into();
        assert!(manifest.download(&origin).is_err());
    }

    fn fixture(directory: &Path, title: &str, company: Option<&str>) -> Vec<u8> {
        let path = directory.join(format!("{title}.db"));
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE sources(source_id, enabled, last_success, kind);
            CREATE TABLE jobs(id,source_id,company,title,cities,recruit_type,url,link_kind,last_seen,deadline,miss_count);
            INSERT INTO sources VALUES('s',1,datetime('now'),'official');").unwrap();
        db.execute("INSERT INTO jobs VALUES(1,'s',?1,?2,'[]','intern','https://example.com','source_page',datetime('now'),NULL,0)", rusqlite::params![company, title]).unwrap();
        drop(db);
        let mut gzip = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        std::io::copy(&mut File::open(path).unwrap(), &mut gzip).unwrap();
        gzip.finish().unwrap()
    }

    #[tokio::test]
    async fn full_update_skips_installed_version_and_preserves_database_on_failure() {
        let temp = tempfile::tempdir().unwrap();
        let first = fixture(temp.path(), "first", Some("例子公司"));
        let third = fixture(temp.path(), "third", Some("例子公司"));
        let unreadable_rows = fixture(temp.path(), "missing-company", None);
        let directory = temp.path().join("catalog");
        let listener = TcpListener::bind(("127.0.0.1", 0)).unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let manifest_url = Url::parse(&format!("{base}/latest.json")).unwrap();
        let plan = [
            ("v1", &first),
            ("v1", &first),
            ("v3", &third),
            ("broken", &first),
            ("interrupted", &first),
            ("unreadable-rows", &unreadable_rows),
        ];
        let mut responses = Vec::new();
        for (index, (version, bytes)) in plan.into_iter().enumerate() {
            let sha256 = if version == "broken" {
                "0".repeat(64)
            } else {
                format!("{:x}", Sha256::digest(bytes))
            };
            responses.push((
                "/latest.json",
                serde_json::to_vec(&serde_json::json!({
                    "schema_version": 1,
                    "version": version,
                    "download_url": format!("{base}/jobs.db.gz"),
                    "size_bytes": bytes.len(),
                    "sha256": sha256,
                }))
                .unwrap(),
                false,
            ));
            if index != 1 {
                responses.push(("/jobs.db.gz", bytes.clone(), version == "interrupted"));
            }
        }
        let server = std::thread::spawn(move || {
            for (path, body, interrupted) in responses {
                let (mut socket, _) = listener.accept().unwrap();
                let mut reader = BufReader::new(&mut socket);
                let mut line = String::new();
                reader.read_line(&mut line).unwrap();
                assert_eq!(line.trim(), format!("GET {path} HTTP/1.1"));
                loop {
                    line.clear();
                    let count = reader.read_line(&mut line).unwrap();
                    if count == 0 || line == "\r\n" {
                        break;
                    }
                }
                write!(
                    socket,
                    "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    body.len()
                )
                .unwrap();
                let end = if interrupted {
                    body.len() / 2
                } else {
                    body.len()
                };
                socket.write_all(&body[..end]).unwrap();
            }
        });
        assert!(
            matches!(sync(directory.clone(), manifest_url.clone()).await.unwrap(), Update::Installed { version } if version == "v1")
        );
        assert!(
            matches!(sync(directory.clone(), manifest_url.clone()).await.unwrap(), Update::Current { version } if version == "v1")
        );
        assert!(
            matches!(sync(directory.clone(), manifest_url.clone()).await.unwrap(), Update::Installed { version } if version == "v3")
        );
        assert!(sync(directory.clone(), manifest_url.clone())
            .await
            .unwrap_err()
            .contains("完整性"));
        assert!(sync(directory.clone(), manifest_url.clone())
            .await
            .unwrap_err()
            .contains("下载中断"));
        assert!(sync(directory.clone(), manifest_url)
            .await
            .unwrap_err()
            .contains("无法读取的岗位记录"));
        let (title, version): (String, String) =
            discovery::read_catalog(&directory.join("jobs.db"), |db| {
                db.query_row(
                    "SELECT title,version FROM jobs,discovery_installation",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?)),
                )
                .map_err(|e| e.to_string())
            })
            .unwrap()
            .unwrap();
        assert_eq!(title, "third");
        assert_eq!(version, "v3");
        server.join().unwrap();
    }
}

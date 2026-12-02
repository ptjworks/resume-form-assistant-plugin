use crate::AppState;
use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use std::path::{Path, PathBuf};
use tauri::State;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Job {
    company: String,
    title: String,
    cities: Vec<String>,
    category: String,
    url: String,
    link_kind: String,
    last_seen: Option<String>,
    deadline: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Page {
    items: Vec<Job>,
    has_more: bool,
}

const SEARCH: &str = "
        WITH keywords AS MATERIALIZED (SELECT value FROM json_each(?1)),
        candidates AS (
          SELECT j.*, coalesce(s.enabled=1 AND j.miss_count=0
              AND julianday(j.last_seen)>=julianday(s.last_success)
              AND julianday(j.last_seen) BETWEEN julianday('now')-7 AND julianday('now'),0) AS recent,
              s.kind AS source_kind
          FROM jobs j JOIN sources s USING(source_id)
          WHERE (j.deadline IS NULL OR j.deadline>=date('now','+8 hours'))
            AND (?3='' OR j.recruit_type=?3)
            AND NOT EXISTS (
              SELECT 1 FROM keywords k
              WHERE instr(lower(j.company),lower(k.value))=0
                AND instr(lower(j.title),lower(k.value))=0
            )
            AND (?2='' OR EXISTS (SELECT 1 FROM json_each(j.cities) WHERE instr(value,?2)>0))
        )
        SELECT company,title,cities,recruit_type,url,link_kind,last_seen,deadline FROM candidates
        WHERE recent=?4 ORDER BY (source_kind='official') DESC,last_seen DESC,id LIMIT 21 OFFSET ?5
    ";

pub(crate) fn is_compatible(db: &Connection) -> bool {
    db.prepare(SEARCH).is_ok()
}

pub(crate) fn catalog_directory(state: &AppState) -> Result<PathBuf, String> {
    Ok(state
        .paths
        .lock()
        .map_err(|_| "无法读取岗位库路径")?
        .as_ref()
        .ok_or("无法定位缓存目录")?
        .cache_dir
        .join("discovery"))
}

pub(crate) fn open_catalog(path: &Path) -> rusqlite::Result<Connection> {
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.execute_batch("PRAGMA trusted_schema=OFF")?;
    Ok(db)
}

fn search(
    db: &Connection,
    keyword: &str,
    city: &str,
    category: &str,
    unconfirmed: bool,
    offset: u32,
) -> Result<Page, String> {
    let keywords: Vec<&str> = keyword
        .split(|ch: char| ch.is_whitespace() || matches!(ch, ',' | '，' | '、'))
        .filter(|word| !word.is_empty())
        .collect();
    let keywords = serde_json::to_string(&keywords).map_err(|e| e.to_string())?;
    let mut stmt = db.prepare(SEARCH).map_err(|e| e.to_string())?;
    let mut items = stmt
        .query_map(
            params![keywords, city.trim(), category, !unconfirmed, offset],
            |r| {
                let raw: String = r.get(2)?;
                let cities = serde_json::from_str(&raw).map_err(|e| {
                    rusqlite::Error::FromSqlConversionFailure(
                        2,
                        rusqlite::types::Type::Text,
                        Box::new(e),
                    )
                })?;
                Ok(Job {
                    company: r.get(0)?,
                    title: r.get(1)?,
                    cities,
                    category: r.get(3)?,
                    url: r.get(4)?,
                    link_kind: r.get(5)?,
                    last_seen: r.get(6)?,
                    deadline: r.get(7)?,
                })
            },
        )
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    let has_more = items.len() > 20;
    items.truncate(20);
    Ok(Page { items, has_more })
}

#[tauri::command]
pub(crate) async fn search_discovery_cmd(
    state: State<'_, AppState>,
    keyword: String,
    city: String,
    category: String,
    unconfirmed: bool,
    offset: u32,
) -> Result<Page, String> {
    let path = catalog_directory(&state)?.join("jobs.db");
    tauri::async_runtime::spawn_blocking(move || {
        if !path.is_file() {
            return Err("本机还没有岗位数据包。".to_owned());
        }
        let db = open_catalog(&path).map_err(|e| e.to_string())?;
        search(&db, &keyword, &city, &category, unconfirmed, offset)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn filters_recent_and_unconfirmed_and_excludes_expired_jobs() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(r#"CREATE TABLE sources(source_id,enabled,last_success,kind);
          CREATE TABLE jobs(id,source_id,company,title,cities,recruit_type,url,link_kind,last_seen,deadline,miss_count);
          INSERT INTO sources VALUES('b',1,datetime('now','-2 hours'),'official');
          INSERT INTO jobs VALUES(1,'b','百度','AIGC 产品实习生','["北京"]','intern','https://example.com','source_page',datetime('now','-2 hours'),NULL,0),
            (2,'b','百度','较早','["北京"]','campus','https://example.com','source_page',datetime('now','-9 days'),NULL,0),
            (3,'b','百度','过期','["上海"]','intern','https://example.com','source_page',datetime('now','-2 hours'),'2020-01-01',0),
            (4,'b','其他公司','AIGC 产品实习生','["北京"]','intern','https://example.com','source_page',datetime('now','-2 hours'),NULL,0),
            (5,'b','百度','后端实习生','["北京"]','intern','https://example.com','source_page',datetime('now','-2 hours'),NULL,0);
        "#).unwrap();
        for query in ["百度 aigc 产品", "产品，百度、AIGC", "　百度, aigc   产品 "] {
            let recent = search(&db, query, "北京", "intern", false, 0).unwrap();
            assert_eq!(recent.items.len(), 1);
            assert_eq!(recent.items[0].company, "百度");
            assert_eq!(recent.items[0].title, "AIGC 产品实习生");
            assert!(!recent.has_more);
        }
        assert_eq!(
            search(&db, "aigc", "北京", "intern", false, 0)
                .unwrap()
                .items
                .len(),
            2
        );
        assert!(search(&db, "百度 AIGC 产品", "北京", "campus", false, 0)
            .unwrap()
            .items
            .is_empty());
        assert!(search(&db, "百度 AIGC 产品", "上海", "intern", false, 0)
            .unwrap()
            .items
            .is_empty());
        assert!(search(&db, "", "上海", "", false, 0)
            .unwrap()
            .items
            .is_empty());
        assert_eq!(
            search(&db, "", "", "", true, 0).unwrap().items[0].title,
            "较早"
        );
    }
}

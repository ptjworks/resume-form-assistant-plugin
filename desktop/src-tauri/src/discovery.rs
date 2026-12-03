use crate::AppState;
use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::RwLock;
use tauri::State;

static ACTIVE_CATALOG: RwLock<()> = RwLock::new(());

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
    unconfirmed: bool,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Page {
    items: Vec<Job>,
    total: u32,
    page: u32,
    page_size: u32,
    data_as_of: Option<String>,
}

const INTERNAL_RECORDS: &str = "
    SELECT j.*, coalesce(s.enabled=1 AND j.miss_count=0
        AND julianday(j.last_seen)>=julianday(s.last_success)
        AND julianday(j.last_seen) BETWEEN julianday(?5)-7 AND julianday(?5),0) AS recent,
        s.kind='official' AS official
    FROM jobs j JOIN sources s USING(source_id)
";
const PUBLIC_RECORDS: &str = "
    SELECT j.*, rowid AS id, 'source_page' AS link_kind, 1 AS official,
        coalesce(j.last_seen BETWEEN date(?5,'+8 hours','-7 days') AND date(?5,'+8 hours'),0) AS recent
    FROM jobs j
";
const LEGACY_PUBLIC_SCHEMA_VERSION: u32 = 2;
pub(crate) const PUBLIC_SCHEMA_VERSION: u32 = 3;
const PAGE_SIZE: u32 = 20;
const SELECT_PAGE: &str = "
    SELECT company,title,cities,recruit_type,url,link_kind,last_seen,deadline,recent
    FROM matched
    ORDER BY recent DESC,official DESC,last_seen DESC,id LIMIT ?7 OFFSET ?8
";

fn schema_version(db: &Connection) -> rusqlite::Result<u32> {
    let version = db.pragma_query_value(None, "user_version", |row| row.get(0))?;
    Ok(match version {
        0 => 1,
        other => other,
    })
}

pub(crate) fn is_public_schema(version: u32) -> bool {
    matches!(
        version,
        LEGACY_PUBLIC_SCHEMA_VERSION | PUBLIC_SCHEMA_VERSION
    )
}

fn query_for(db: &Connection) -> Result<String, String> {
    let records = match schema_version(db).map_err(|e| e.to_string())? {
        1 => INTERNAL_RECORDS,
        version if is_public_schema(version) => PUBLIC_RECORDS,
        _ => return Err("岗位库格式不兼容。".into()),
    };
    Ok(format!(
        "
        WITH title_choices AS MATERIALIZED (SELECT value FROM json_each(?1)),
        company_choices AS MATERIALIZED (SELECT value FROM json_each(?2)),
        selected_cities AS MATERIALIZED (SELECT value FROM json_each(?3)),
        records AS ({records}),
        matched AS (
          SELECT j.* FROM records j
          WHERE (j.deadline IS NULL OR j.deadline>=date(?5,'+8 hours'))
            AND (?4='' OR j.recruit_type=?4)
            AND (NOT EXISTS (SELECT 1 FROM company_choices) OR EXISTS (
                SELECT 1 FROM company_choices choice WHERE instr(lower(j.company),lower(choice.value))>0
            ))
            AND (NOT EXISTS (SELECT 1 FROM title_choices) OR EXISTS (
                SELECT 1 FROM title_choices choice WHERE instr(lower(j.title),lower(choice.value))>0
            ))
            AND (NOT ?6
                OR EXISTS (SELECT 1 FROM json_each(j.cities)
                           WHERE value IN (SELECT value FROM selected_cities)))
        )
    "
    ))
}

fn is_compatible(db: &Connection, expected_version: u32) -> bool {
    schema_version(db).ok() == Some(expected_version)
        && query_for(db).is_ok_and(|query| db.prepare(&(query + SELECT_PAGE)).is_ok())
}

fn read_city_labels(row: &rusqlite::Row<'_>, column: usize) -> rusqlite::Result<Vec<String>> {
    let raw: String = row.get(column)?;
    serde_json::from_str(&raw).map_err(|error| {
        rusqlite::Error::FromSqlConversionFailure(
            column,
            rusqlite::types::Type::Text,
            Box::new(error),
        )
    })
}

fn validate_rows(db: &Connection, version: u32) -> rusqlite::Result<()> {
    let link_kind = if version == 1 {
        "link_kind"
    } else {
        "'source_page'"
    };
    let mut statement = db.prepare(&format!(
        "SELECT company, title, recruit_type, url, {link_kind}, cities, last_seen, deadline FROM jobs"
    ))?;
    let mut rows = statement.query([])?;
    while let Some(row) = rows.next()? {
        for column in [0, 1, 3, 4] {
            let _: String = row.get(column)?;
        }
        let category: String = row.get(2)?;
        read_city_labels(row, 5)?;
        let _: Option<String> = row.get(6)?;
        let _: Option<String> = row.get(7)?;
        if is_public_schema(version) {
            if !matches!(category.as_str(), "campus" | "intern")
                && !(version == PUBLIC_SCHEMA_VERSION && category == "social")
            {
                return Err(rusqlite::Error::InvalidQuery);
            }
        }
    }
    Ok(())
}

pub(crate) fn prepare_catalog(db: &mut Connection, expected_version: u32) -> Result<(), String> {
    if !is_compatible(db, expected_version) {
        return Err("岗位数据库格式不兼容。".into());
    }
    let tx = db.transaction().map_err(|e| e.to_string())?;

    // Keep jobs with optional fields we cannot interpret. For a mixed city
    // array, retain its text entries without guessing what other values mean.
    tx.execute_batch(
        "UPDATE jobs AS j
         SET cities = CASE
           WHEN typeof(j.cities) != 'text' OR NOT json_valid(j.cities) THEN '[]'
           WHEN json_type(j.cities) != 'array' THEN '[]'
           ELSE (SELECT json_group_array(value) FROM json_each(j.cities) WHERE type = 'text')
         END
         WHERE CASE
           WHEN typeof(j.cities) != 'text' OR NOT json_valid(j.cities) THEN 1
           WHEN json_type(j.cities) != 'array' THEN 1
           ELSE EXISTS (SELECT 1 FROM json_each(j.cities) WHERE type != 'text')
         END;
         UPDATE jobs SET deadline = NULL
         WHERE deadline IS NOT NULL AND (typeof(deadline) != 'text' OR date(deadline) IS NULL);",
    )
    .map_err(|e| e.to_string())?;
    if is_public_schema(expected_version) {
        tx.execute_batch(
            "UPDATE jobs SET last_seen = CASE WHEN typeof(last_seen) = 'text'
                 AND last_seen GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
               THEN date(last_seen, '+8 hours') END
             WHERE last_seen IS NOT NULL AND last_seen IS NOT date(last_seen, '+8 hours');",
        )
        .map_err(|e| e.to_string())?;
    } else {
        tx.execute_batch(
            "UPDATE jobs SET last_seen = NULL
             WHERE last_seen IS NOT NULL AND (typeof(last_seen) != 'text' OR julianday(last_seen) IS NULL);",
        )
        .map_err(|e| e.to_string())?;
    }
    validate_rows(&tx, expected_version)
        .map_err(|_| "新版岗位库包含无法读取的岗位记录。".to_owned())?;
    tx.commit().map_err(|e| e.to_string())
}

pub(crate) fn catalog_directory(state: &AppState) -> Result<PathBuf, String> {
    Ok(state
        .paths
        .lock()
        .map_err(|_| "无法读取岗位库路径")?
        .as_ref()
        .ok_or("无法定位缓存目录")?
        .cache_dir
        .join("discovery-v3"))
}

pub(crate) fn read_catalog<T>(
    path: &Path,
    read: impl FnOnce(&Connection) -> Result<T, String>,
) -> Result<Option<T>, String> {
    let _guard = ACTIVE_CATALOG.read().map_err(|_| "无法读取岗位库。")?;
    if !path.is_file() {
        return Ok(None);
    }
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    db.execute_batch("PRAGMA trusted_schema=OFF")
        .map_err(|e| e.to_string())?;
    read(&db).map(Some)
}

fn read_current_catalog<T>(
    directory: &Path,
    read: impl Fn(&Connection) -> Result<T, String>,
) -> Result<Option<T>, String> {
    if let Some(result) = read_catalog(&directory.join("jobs.db"), &read)? {
        return Ok(Some(result));
    }
    // An offline upgrade can still search the previous app's campus and internship cache.
    read_catalog(&directory.with_file_name("discovery").join("jobs.db"), read)
}

pub(crate) fn replace_catalog(staged: tempfile::NamedTempFile, path: &Path) -> Result<(), String> {
    // On Windows an open SQLite reader can prevent replacement of the file.
    let _guard = ACTIVE_CATALOG.write().map_err(|_| "无法锁定岗位库。")?;
    staged
        .persist(path)
        .map_err(|_| "无法替换岗位库，可以稍后重试。")?;
    Ok(())
}

fn search_choices(input: &str) -> Result<String, String> {
    let choices: Vec<&str> = input
        .split(|ch: char| ch.is_whitespace() || matches!(ch, ',' | '，' | '、'))
        .filter(|choice| !choice.is_empty())
        .collect();
    serde_json::to_string(&choices).map_err(|e| e.to_string())
}

fn search(
    db: &Connection,
    title_keyword: &str,
    company_keyword: &str,
    cities: &[String],
    category: &str,
    requested_page: u32,
) -> Result<Page, String> {
    let title_choices = search_choices(title_keyword)?;
    let company_choices = search_choices(company_keyword)?;
    let now: String = db
        .query_row("SELECT datetime('now')", [], |row| row.get(0))
        .map_err(|e| e.to_string())?;
    let raw_cities = if cities.is_empty() {
        Vec::new()
    } else {
        catalog_city_labels(db, &now)
            .map_err(|e| e.to_string())?
            .into_iter()
            .filter(|label| city_names(label).iter().any(|name| cities.contains(name)))
            .collect()
    };
    let raw_cities = serde_json::to_string(&raw_cities).map_err(|e| e.to_string())?;
    let query = query_for(db)?;
    let (total, data_as_of): (u32, Option<String>) = db
        .query_row(
            &format!("{query} SELECT count(*), (SELECT MAX(last_seen) FROM jobs) FROM matched"),
            params![
                title_choices,
                company_choices,
                raw_cities,
                category,
                now,
                !cities.is_empty()
            ],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .map_err(|e| e.to_string())?;
    let page = requested_page.clamp(1, total.div_ceil(PAGE_SIZE).max(1));
    let offset = (page - 1) * PAGE_SIZE;
    let mut stmt = db
        .prepare(&(query + SELECT_PAGE))
        .map_err(|e| e.to_string())?;
    let items = stmt
        .query_map(
            params![
                title_choices,
                company_choices,
                raw_cities,
                category,
                now,
                !cities.is_empty(),
                PAGE_SIZE,
                offset
            ],
            |r| {
                let labels = read_city_labels(r, 2)?;
                let mut cities = Vec::new();
                for name in labels.iter().flat_map(|label| city_names(label)) {
                    if !cities.contains(&name) {
                        cities.push(name);
                    }
                }
                Ok(Job {
                    company: r.get(0)?,
                    title: r.get(1)?,
                    cities,
                    category: r.get(3)?,
                    url: r.get(4)?,
                    link_kind: r.get(5)?,
                    last_seen: r.get(6)?,
                    deadline: r.get(7)?,
                    unconfirmed: !r.get::<_, bool>(8)?,
                })
            },
        )
        .map_err(|e| e.to_string())?
        .collect::<Result<Vec<_>, _>>()
        .map_err(|e| e.to_string())?;
    Ok(Page {
        items,
        total,
        page,
        page_size: PAGE_SIZE,
        data_as_of,
    })
}

#[tauri::command]
pub(crate) async fn search_discovery_cmd(
    state: State<'_, AppState>,
    title_keyword: String,
    company_keyword: String,
    cities: Vec<String>,
    category: String,
    page: u32,
) -> Result<Page, String> {
    let directory = catalog_directory(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        read_current_catalog(&directory, |db| {
            search(
                db,
                &title_keyword,
                &company_keyword,
                &cities,
                &category,
                page,
            )
        })?
        .ok_or_else(|| "本机还没有岗位数据包。".to_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

fn city_names(label: &str) -> Vec<String> {
    let cleaned = label.replace("&nbsp;", " ").replace("&nbsp", " ");
    // Some sources put several Chinese cities in a single label. Preserve spaces
    // in Latin names like "Le Trait".
    let separate_spaces = !cleaned.chars().any(|ch| ch.is_ascii_alphabetic());
    cleaned
        .split(|ch: char| {
            matches!(ch, '/' | '／' | '、' | '，' | ',' | ';' | '；')
                || (separate_spaces && ch.is_whitespace())
        })
        .map(str::trim)
        .map(|name| {
            name.strip_suffix('市')
                .filter(|name| !name.is_empty())
                .unwrap_or(name)
        })
        .filter(|name| name.chars().any(char::is_alphabetic))
        .map(str::to_owned)
        .collect()
}

fn catalog_city_labels(db: &Connection, now: &str) -> rusqlite::Result<Vec<String>> {
    let mut query = db.prepare(
        "SELECT DISTINCT city.value
         FROM jobs j, json_each(j.cities) city
         WHERE city.type='text' AND trim(city.value)!=''
           AND (j.deadline IS NULL OR j.deadline>=date(?1,'+8 hours'))",
    )?;
    let rows = query.query_map([now], |row| row.get(0))?;
    rows.collect()
}

fn list_cities(db: &Connection) -> rusqlite::Result<Vec<String>> {
    let now: String = db.query_row("SELECT datetime('now')", [], |row| row.get(0))?;
    let cities: BTreeSet<_> = catalog_city_labels(db, &now)?
        .iter()
        .flat_map(|label| city_names(label))
        .collect();
    Ok(cities.into_iter().collect())
}

#[tauri::command]
pub(crate) async fn discovery_cities_cmd(
    state: State<'_, AppState>,
) -> Result<Vec<String>, String> {
    let directory = catalog_directory(&state)?;
    tauri::async_runtime::spawn_blocking(move || {
        read_current_catalog(&directory, |db| list_cities(db).map_err(|e| e.to_string()))
            .map(Option::unwrap_or_default)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_replacement_waits_for_a_search_to_close_its_connection() {
        use std::sync::mpsc;
        use std::time::Duration;

        let temp = tempfile::tempdir().unwrap();
        let destination = temp.path().join("jobs.db");
        let staged = tempfile::NamedTempFile::new_in(temp.path()).unwrap();
        for (path, title) in [(destination.as_path(), "旧岗位"), (staged.path(), "新岗位")] {
            let db = Connection::open(path).unwrap();
            db.execute_batch(
                "PRAGMA user_version=2;
                 CREATE TABLE jobs(company,title,cities,recruit_type,published_on,deadline,last_seen,url);",
            )
            .unwrap();
            db.execute(
                "INSERT INTO jobs VALUES('公司',?1,'[]','intern',NULL,NULL,NULL,'https://example.com')",
                [title],
            )
            .unwrap();
        }

        let (starting, started) = mpsc::sync_channel(0);
        let (finished, result) = mpsc::channel();
        std::thread::scope(|scope| {
            read_catalog(&destination, |old| {
                assert_eq!(search(old, "", "", &[], "", 1)?.items[0].title, "旧岗位");
                let target = destination.clone();
                scope.spawn(move || {
                    starting.send(()).unwrap();
                    finished.send(replace_catalog(staged, &target)).unwrap();
                });
                started.recv_timeout(Duration::from_secs(5)).unwrap();
                assert_eq!(
                    result.recv_timeout(Duration::from_millis(200)),
                    Err(mpsc::RecvTimeoutError::Timeout)
                );
                assert_eq!(search(old, "", "", &[], "", 1)?.items[0].title, "旧岗位");
                Ok(())
            })
            .unwrap()
            .unwrap();
            result
                .recv_timeout(Duration::from_secs(5))
                .unwrap()
                .unwrap();
        });
        let page = read_catalog(&destination, |new| search(new, "", "", &[], "", 1))
            .unwrap()
            .unwrap();
        assert_eq!(page.items[0].title, "新岗位");
    }

    #[test]
    fn searches_the_public_package_without_internal_metadata() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            r#"PRAGMA user_version=2;
               CREATE TABLE jobs(company,title,cities,recruit_type,published_on,deadline,last_seen,url);
               INSERT INTO jobs VALUES
                ('演示公司','岗位实习生','["北京"]','intern','2026-12-01',NULL,date('now','+8 hours'),'https://example.com/1'),
                ('演示公司','较早实习生','["北京"]','intern',NULL,NULL,date('now','+8 hours','-8 days'),'https://example.com/2'),
                ('演示公司','过期实习生','["北京"]','intern',NULL,'2020-01-01',date('now','+8 hours'),'https://example.com/3');"#,
        ).unwrap();
        assert!(is_compatible(&db, LEGACY_PUBLIC_SCHEMA_VERSION));
        assert!(!is_compatible(&db, 1));
        let recent = search(&db, "岗位", "演示", &["北京".into()], "intern", 1).unwrap();
        assert_eq!(recent.items.len(), 1);
        assert_eq!(recent.items[0].url, "https://example.com/1");
        let both = search(&db, "", "", &[], "", 1).unwrap();
        assert_eq!(both.total, 2);
        assert!(!both.items[0].unconfirmed);
        assert!(both.items[1].unconfirmed);
        assert_eq!(both.items[1].url, "https://example.com/2");
    }

    #[test]
    fn keeps_jobs_when_optional_catalog_fields_are_unusable() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            r#"PRAGMA user_version=2;
               CREATE TABLE jobs(company,title,cities,recruit_type,published_on,deadline,last_seen,url);
               INSERT INTO jobs VALUES
                ('公司','文本城市','上海','intern',NULL,'未定',NULL,'https://example.com/1'),
                ('公司','对象城市','{"city":"南京"}','intern',NULL,NULL,'unknown','https://example.com/2'),
                ('公司','混合城市','["北京",16,null]','intern',NULL,NULL,datetime('now'),'https://example.com/3'),
                ('公司','缺少城市',NULL,'intern',NULL,NULL,NULL,'https://example.com/4');"#,
        ).unwrap();
        prepare_catalog(&mut db, LEGACY_PUBLIC_SCHEMA_VERSION).unwrap();
        let page = search(&db, "", "", &[], "", 1).unwrap();
        assert_eq!(page.total, 4);
        assert_eq!(page.items[0].title, "混合城市");
        assert!(!page.items[0].unconfirmed);
        assert_eq!(page.items[0].cities, ["北京"]);
        assert!(page.items[1..]
            .iter()
            .all(|job| job.cities.is_empty() && job.deadline.is_none() && job.unconfirmed));
        assert_eq!(list_cities(&db).unwrap(), ["北京"]);
        assert_eq!(
            search(&db, "", "", &["北京".into()], "", 1).unwrap().total,
            1
        );
    }

    #[test]
    fn social_jobs_require_the_current_public_schema() {
        let mut db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            r#"PRAGMA user_version=3;
               CREATE TABLE jobs(company,title,cities,recruit_type,published_on,deadline,last_seen,url);
               INSERT INTO jobs VALUES
                ('公司','实习岗','["北京"]','intern',NULL,NULL,date('now','+8 hours'),'https://example.com/1'),
                ('公司','开发岗','["上海"]','social',NULL,NULL,date('now','+8 hours'),'https://example.com/2');"#,
        ).unwrap();
        prepare_catalog(&mut db, PUBLIC_SCHEMA_VERSION).unwrap();
        let page = search(&db, "", "", &[], "social", 1).unwrap();
        assert_eq!(page.total, 1);
        assert_eq!(page.items[0].category, "social");
        assert_eq!(search(&db, "", "", &[], "", 1).unwrap().total, 2);

        db.pragma_update(None, "user_version", LEGACY_PUBLIC_SCHEMA_VERSION)
            .unwrap();
        assert!(prepare_catalog(&mut db, LEGACY_PUBLIC_SCHEMA_VERSION).is_err());
    }

    #[test]
    fn an_offline_upgrade_uses_the_legacy_cache_until_the_new_catalog_arrives() {
        let temp = tempfile::tempdir().unwrap();
        let legacy = temp.path().join("discovery");
        let current = temp.path().join("discovery-v3");
        for (directory, version) in [
            (&legacy, LEGACY_PUBLIC_SCHEMA_VERSION),
            (&current, PUBLIC_SCHEMA_VERSION),
        ] {
            std::fs::create_dir(directory).unwrap();
            let db = Connection::open(directory.join("jobs.db")).unwrap();
            db.pragma_update(None, "user_version", version).unwrap();
            drop(db);
            assert_eq!(
                read_current_catalog(&current, |db| schema_version(db).map_err(|e| e.to_string()))
                    .unwrap(),
                Some(version)
            );
        }
        let legacy_db = Connection::open(legacy.join("jobs.db")).unwrap();
        assert_eq!(
            schema_version(&legacy_db).unwrap(),
            LEGACY_PUBLIC_SCHEMA_VERSION
        );
    }

    #[test]
    fn paginates_recent_jobs_first_with_either_city_selected() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch(
            r#"PRAGMA user_version=2;
               CREATE TABLE jobs(company,title,cities,recruit_type,published_on,deadline,last_seen,url);
               WITH RECURSIVE ids(id) AS (SELECT 1 UNION ALL SELECT id+1 FROM ids WHERE id<21)
               INSERT INTO jobs
                 SELECT '公司','岗位 '||id,CASE WHEN id%2=0 THEN '["北京市&nbsp&nbsp"]' ELSE '["北京 上海市","16"]' END,
                        'intern',NULL,NULL,date('now','+8 hours'),'https://example.com/'||id FROM ids;
               INSERT INTO jobs VALUES
                ('公司','较早','["上海"]','intern',NULL,NULL,date('now','+8 hours','-8 days'),'https://example.com/older'),
                ('公司','异地','["南京"]','intern',NULL,NULL,date('now','+8 hours'),'https://example.com/other'),
                ('公司','待填城市','["1","２","12-4"]','intern',NULL,NULL,date('now','+8 hours'),'https://example.com/unknown'),
                ('公司','过期','["广州"]','intern',NULL,'2020-01-01',date('now','+8 hours'),'https://example.com/expired');"#,
        ).unwrap();
        assert_eq!(list_cities(&db).unwrap(), ["上海", "北京", "南京"]);
        let cities = ["北京".into(), "上海".into()];
        let first = search(&db, "", "", &cities, "", 1).unwrap();
        let second = search(&db, "", "", &cities, "", 2).unwrap();
        assert_eq!(first.total, 22);
        assert_eq!(first.items.len(), 20);
        assert!(first.items.iter().all(|job| !job.unconfirmed));
        assert_eq!(second.items.len(), 2);
        assert_eq!(second.items[0].title, "岗位 21");
        assert_eq!(second.items[0].cities, ["北京", "上海"]);
        assert!(!second.items[0].unconfirmed);
        assert!(second.items[1].unconfirmed);
        assert_eq!(search(&db, "", "", &cities, "", 999).unwrap().page, 2);
        assert_eq!(
            search(&db, "", "", &["北京".into()], "", 1).unwrap().total,
            21
        );
        assert_eq!(
            search(&db, "", "", &["上海".into()], "", 1).unwrap().total,
            12
        );
        assert_eq!(
            search(&db, "", "", &["广州".into()], "", 1).unwrap().total,
            0
        );
        let unknown = search(&db, "待填城市", "", &[], "", 1).unwrap();
        assert_eq!(unknown.total, 1);
        assert!(unknown.items[0].cities.is_empty());
        assert_eq!(search(&db, "", "", &["16".into()], "", 1).unwrap().total, 0);
        assert_eq!(city_names("Le Trait"), ["Le Trait"]);
        assert_eq!(city_names("9 de Julio"), ["9 de Julio"]);
    }

    #[test]
    fn searches_titles_and_companies_with_separate_terms_and_excludes_expired_jobs() {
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
        for query in ["aigc", "产品,AIGC", "　aigc  产品 "] {
            let recent = search(&db, query, "百度", &["北京".into()], "intern", 1).unwrap();
            assert_eq!(recent.items.len(), 1);
            assert_eq!(recent.items[0].company, "百度");
            assert_eq!(recent.items[0].title, "AIGC 产品实习生");
            assert_eq!(recent.total, 1);
        }
        let alternatives = search(
            &db,
            "AIGC 产品、后端,,过期",
            "其他公司 百度、",
            &["北京".into()],
            "intern",
            1,
        )
        .unwrap();
        assert_eq!(alternatives.total, 3);
        assert!(alternatives
            .items
            .iter()
            .any(|job| job.company == "其他公司"));
        assert!(alternatives
            .items
            .iter()
            .any(|job| job.title == "后端实习生"));
        assert_eq!(
            search(&db, "AIGC 后端、", "百度", &[], "", 1)
                .unwrap()
                .total,
            2
        );
        assert_eq!(search(&db, "、，", ",", &[], "", 1).unwrap().total, 4);
        assert_eq!(
            search(&db, "aigc", "", &["北京".into()], "intern", 1)
                .unwrap()
                .items
                .len(),
            2
        );
        assert_eq!(search(&db, "", "百度", &[], "", 1).unwrap().total, 3);
        assert_eq!(search(&db, "百度", "", &[], "", 1).unwrap().total, 0);
        assert_eq!(search(&db, "", "AIGC", &[], "", 1).unwrap().total, 0);
        assert!(
            search(&db, "AIGC 产品", "百度", &["北京".into()], "campus", 1)
                .unwrap()
                .items
                .is_empty()
        );
        assert!(
            search(&db, "AIGC 产品", "百度", &["上海".into()], "intern", 1)
                .unwrap()
                .items
                .is_empty()
        );
        assert!(search(&db, "", "", &["上海".into()], "", 1)
            .unwrap()
            .items
            .is_empty());
        assert_eq!(
            search(&db, "", "", &[], "", 1)
                .unwrap()
                .items
                .last()
                .unwrap()
                .title,
            "较早"
        );
    }
}

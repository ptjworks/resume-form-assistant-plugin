use serde::{Deserialize, Serialize};
use std::time::Duration;
use url::Url;

const JOBS_URL: &str = "https://xiaozhaobao.com.cn/api/open/v1/jobs";

#[derive(Deserialize, Serialize)]
pub(crate) struct OnlineCatalogPage {
    #[serde(rename = "_meta")]
    meta: PageMetadata,
    results: Vec<OnlineJob>,
}

#[derive(Deserialize, Serialize)]
struct PageMetadata {
    total: u32,
    page: u32,
    has_more: bool,
}

#[derive(Deserialize, Serialize)]
struct OnlineJob {
    position: Option<String>,
    company: Option<String>,
    city: Option<String>,
    batch: Option<String>,
    deadline: Option<String>,
    url: Option<String>,
}

#[tauri::command]
pub(crate) async fn search_xiaozhaobao_jobs_cmd(
    keyword: String,
    company: String,
    city: String,
    company_type: String,
    batch: String,
    page: u32,
) -> Result<OnlineCatalogPage, String> {
    let mut url = Url::parse(JOBS_URL).expect("valid xiaozhaobao jobs endpoint");
    {
        let mut query = url.query_pairs_mut();
        for (key, value) in [
            ("q", keyword.trim()),
            ("company", company.trim()),
            ("city", city.trim()),
            ("company_type", company_type.trim()),
            ("batch", batch.trim()),
        ] {
            if !value.is_empty() {
                query.append_pair(key, value);
            }
        }
        query
            .append_pair("page", &page.max(1).to_string())
            .append_pair("size", "20");
    }

    let response = reqwest::Client::builder()
        .timeout(Duration::from_secs(10))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "无法连接校招宝。")?
        .get(url)
        .send()
        .await
        .map_err(|_| "暂时连不上校招宝，请稍后再试。")?;

    if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
        return Err("校招宝请求较多，请稍后再试。".into());
    }
    if !response.status().is_success() {
        return Err("校招宝暂时无法查询，请稍后再试。".into());
    }
    response
        .json()
        .await
        .map_err(|_| "暂时无法读取校招宝的搜索结果。".to_owned())
}

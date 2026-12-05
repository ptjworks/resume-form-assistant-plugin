use serde::{Deserialize, Serialize};
use std::time::Duration;
use url::Url;

const JOBS_URL: &str = "https://xiaozhaobao.com.cn/api/open/v1/jobs";
const MAX_RESPONSE_BYTES: usize = 1024 * 1024;
const RESPONSE_TOO_LARGE: &str = "校招宝返回的数据过大，请缩小搜索范围后再试。";
const RESPONSE_UNREADABLE: &str = "暂时无法读取校招宝的搜索结果。";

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
    read_page(response).await.map_err(str::to_owned)
}

async fn read_page(mut response: reqwest::Response) -> Result<OnlineCatalogPage, &'static str> {
    if response
        .content_length()
        .is_some_and(|size| size > MAX_RESPONSE_BYTES as u64)
    {
        return Err(RESPONSE_TOO_LARGE);
    }

    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| RESPONSE_UNREADABLE)? {
        if chunk.len() > MAX_RESPONSE_BYTES - body.len() {
            return Err(RESPONSE_TOO_LARGE);
        }
        body.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&body).map_err(|_| RESPONSE_UNREADABLE)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;

    const PAGE: &str = r#"{"_meta":{"total":0,"page":1,"has_more":false},"results":[]}"#;

    async fn read_test_reply(reply: String) -> Result<OnlineCatalogPage, &'static str> {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            let (mut socket, _) = listener.accept().unwrap();
            socket
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            let mut request = BufReader::new(&mut socket);
            let mut line = String::new();
            while request.read_line(&mut line).unwrap() > 0 && line != "\r\n" {
                line.clear();
            }
            // An early rejection may close the connection before all bytes are sent.
            let _ = socket.write_all(reply.as_bytes());
        });
        let response = reqwest::Client::builder()
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap()
            .get(url)
            .send()
            .await
            .unwrap();
        let result = read_page(response).await;
        server.join().unwrap();
        result
    }

    fn chunked_page(size: usize) -> String {
        let padding = " ".repeat(size - PAGE.len());
        format!(
            "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n{:x}\r\n{PAGE}\r\n{:x}\r\n{padding}\r\n0\r\n\r\n",
            PAGE.len(),
            padding.len(),
        )
    }

    #[tokio::test]
    async fn accepts_a_chunked_page_at_the_limit() {
        let page = read_test_reply(chunked_page(MAX_RESPONSE_BYTES))
            .await
            .unwrap();
        assert_eq!(page.meta.page, 1);
        assert!(page.results.is_empty());
    }

    #[tokio::test]
    async fn rejects_a_chunked_page_above_the_limit() {
        let result = read_test_reply(chunked_page(MAX_RESPONSE_BYTES + 1)).await;
        assert_eq!(result.err(), Some(RESPONSE_TOO_LARGE));
    }

    #[tokio::test]
    async fn rejects_an_oversized_content_length_before_reading_the_body() {
        let reply = format!(
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            MAX_RESPONSE_BYTES + 1
        );
        assert_eq!(read_test_reply(reply).await.err(), Some(RESPONSE_TOO_LARGE));
    }
}

//! 内嵌 models.dev 快照。只归一化查表用的名称，请求仍发送用户填写的模型 ID。
use std::collections::HashSet;
use std::sync::OnceLock;

use regex::Regex;
use serde::Deserialize;

use crate::ai_settings::Protocol;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    no_temperature: HashSet<String>,
    no_stream: HashSet<String>,
    responses_only: HashSet<String>,
}

fn snapshot() -> &'static Snapshot {
    static DATA: OnceLock<Snapshot> = OnceLock::new();
    DATA.get_or_init(|| {
        serde_json::from_str(include_str!("model_capabilities.json")).expect("invalid model capabilities")
    })
}

fn normalized(model: &str) -> String {
    model.rsplit('/').next().unwrap_or_default().trim().to_ascii_lowercase()
}

fn undated(id: &str) -> &str {
    static DATE: OnceLock<Regex> = OnceLock::new();
    let date = DATE.get_or_init(|| Regex::new(r"-(?:[0-9]{4}-[0-9]{2}-[0-9]{2}|[0-9]{6}|[0-9]{8})$").unwrap());
    date.find(id).map_or(id, |m| &id[..m.start()])
}

fn listed(models: &HashSet<String>, id: &str) -> bool {
    models.contains(id) || models.contains(undated(id))
}

pub fn model_forbids_temperature(model: &str) -> bool {
    let id = normalized(model);
    static FAMILY: OnceLock<Regex> = OnceLock::new();
    let family = FAMILY.get_or_init(|| {
        Regex::new(r"(?x)^(
            o[134](-|$)
            |gpt-5($|-mini|-nano|.*-(pro|codex)|\.([5-9]|[0-9]{2,}))
            |gpt-([6-9]|[1-9][0-9]+)([-.]|$)
            |kimi-k(2\.[67]|[3-9]|[1-9][0-9]+)
            |claude-[a-z-]+-(4[-.][789]|[5-9]|[1-9][0-9]+)
        )").unwrap()
    });
    let base = undated(&id);
    let forbidden = &snapshot().no_temperature;
    forbidden.contains(&id) || forbidden.contains(base) || family.is_match(base) || base.ends_with("-thinking")
}

/// 目录里的 Messages 只有明确支持才带 temperature。直填地址由调用方传 Some(true)。
pub fn resolve_send_temperature(model: &str, protocol: Protocol, catalog_supports_temperature: Option<bool>) -> bool {
    !model_forbids_temperature(model) && catalog_supports_temperature.unwrap_or(protocol != Protocol::Messages)
}

pub fn allows_streaming(model: &str) -> bool {
    let id = normalized(model);
    !id.starts_with("gpt-5.5-pro") && !listed(&snapshot().no_stream, &id)
}

pub fn is_responses_only(model: &str) -> bool {
    let id = normalized(model);
    listed(&snapshot().responses_only, &id)
}

pub fn prefer_openai_responses(model: &str) -> bool {
    static FAMILY: OnceLock<Regex> = OnceLock::new();
    if is_responses_only(model) {
        return true;
    }
    let id = normalized(model);
    if id.contains("chat-latest") {
        return false;
    }
    FAMILY.get_or_init(|| Regex::new(r"^(o[134](-|$)|gpt-([5-9]|[1-9][0-9]+)([-.]|$))").unwrap())
        .is_match(&id)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn restrictions_override_catalog_flags_and_cover_future_and_dated_models() {
        let dated = HashSet::from(["test-model".to_string()]);
        assert!(listed(&dated, "test-model-20261201"));
        assert!(listed(&dated, "test-model-261024"));
        assert!(listed(&dated, "test-model-2026-04-23"));
        assert!(!listed(&dated, "test-model-custom"));
        for id in [
            " OPENAI/GPT-5.5-2026-04-23 ", "proxy/moonshotai/kimi-k3-1-pro-261024",
            "anthropic/claude-sonnet-5-5", "claude-new-4.9", "claude-opus-4-7", "claude-opus-4.8",
            "claude-older-thinking", "kimi-k2.6", "kimi-k2.7-code", "kimi-k8-preview",
            "o1", "o3-mini", "o4-next", "gpt-5", "gpt-5-2025-08-07", "gpt-5-mini-new",
            "gpt-5-nano", "gpt-5.2-pro", "gpt-5.4-codex", "gpt-5.9", "gpt-5.10-mini",
            "gpt-6.1-terra", "gpt-10-preview",
        ] {
            assert!(!resolve_send_temperature(id, Protocol::ChatCompletions, Some(true)), "{id}");
        }
        for id in [
            "gpt-4o", "gpt-5.1", "gpt-5.2", "gpt-5.3-chat-latest", "gpt-5.4-2026-03-05",
            "gpt-5.4-mini", "gpt-5.4-nano", "claude-sonnet-4-6", "claude-opus-4.5",
            "glm-5.3-flash", "deepseek-v4-flash", "qwen-3", "o10", "gpt-6foo", "gpt-10foo",
        ] {
            assert!(resolve_send_temperature(id, Protocol::Responses, None), "{id}");
            assert!(!resolve_send_temperature(id, Protocol::ChatCompletions, Some(false)));
            assert!(!resolve_send_temperature(id, Protocol::Messages, None));
            assert!(resolve_send_temperature(id, Protocol::Messages, Some(true)));
        }
    }

    #[test]
    fn responses_preference_respects_family_boundaries_and_chat_aliases() {
        assert!(is_responses_only("openai/gpt-5.4-pro-2026-03-05"));
        assert!(!is_responses_only("gpt-5.5"));
        for id in ["o10", "gpt-5foo", "gpt-6foo", "gpt-10foo", "gpt-5.3-chat-latest"] {
            assert!(!prefer_openai_responses(id), "{id}");
        }
        for id in ["gpt-5.4-pro", "gpt-5.5", "gpt-6.3-astra", "o3-mini"] {
            assert!(prefer_openai_responses(id), "{id}");
        }
    }

    #[test]
    fn protocol_and_streaming_are_independent() {
        for id in ["openai/gpt-5.4", "GPT-6.3-astra", "gpt-7", "gpt-10", "o1", "o3-mini", "o4"] {
            assert!(prefer_openai_responses(id));
            assert!(allows_streaming(id));
        }
        assert!(!allows_streaming("OpenAI/GPT-5.5-pro-2026-04-23"));
        assert!(!prefer_openai_responses("gpt-4o"));
        assert!(!prefer_openai_responses("kimi-k3"));
    }
}

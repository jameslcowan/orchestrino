//! Match OpenCode's pinned transports, including the settings inherited by
//! variants. Return local diagnostics only. Never include catalog data in errors.
use serde_json::Value;
use std::collections::HashSet;

const RESPONSES: &str = "@opencode/ai/providers/openai/responses";
const LEGACY: &str = "https://chatgpt.com/backend-api/codex";
const PROVIDER: &str =
    "Missing or custom provider. Restore the built-in OpenCode provider and reload.";
const LOGIN: &str =
    "Missing, ambiguous or expired sign-in. Reconnect the subscription in /connect.";
const METHOD: &str =
    "Unexpected sign-in method. Use /connect to keep only subscription logins for this provider.";
const SETTINGS:&str="Unsupported endpoint or settings. Restore the provider and model defaults and reload OpenCode.";
const MODEL: &str =
    "Required model missing, disabled or ambiguous. Check /models and enable the built-in model.";
const VARIANT:&str="Missing or unsupported effort option. Restore the model's default variants and reload OpenCode.";
const ENV:&str="Provider environment override detected. Unset provider key and configuration variables for this client, then restart it.";

pub(super) struct Route {
    pub provider: &'static str,
    pub id: &'static str,
    package: &'static str,
    url: Option<&'static str>,
    overrides: &'static str,
}

pub(super) fn route(name: &str) -> Result<Route, &'static str> {
    let (provider, id, package, url, overrides) = match name {
        "neon" => (
            "google-ai-plan",
            "gemini-4-neon",
            "@opencode/ai/providers/google/interactions",
            Some("https://generativelanguage.googleapis.com/v1beta"),
            r"^(GOOGLE_(GENERATIVE_AI_|GENAI_|GEMINI_)?(API_KEY|BASE_URL|USE_VERTEXAI)|GOOGLE_APPLICATION_CREDENTIALS|GEMINI_(API_KEY|BASE_URL|API_BASE))$",
        ),
        "gpt" => (
            "openai",
            "gpt-6.3-astra",
            RESPONSES,
            Some("https://api.openai.com/v1"),
            r"^(OPENAI_|CHATGPT_|CODEX_(API_KEY|BASE_URL))",
        ),
        "claude" => (
            "claude-agent",
            "opus",
            "aisdk:@opencode/claude-agent",
            None,
            r"^(ANTHROPIC_|CLAUDE_(API_KEY|CONFIG_DIR|CODE_(USE_|OAUTH_TOKEN|EXTRA_BODY))|OPENCODE_CLAUDE_PATH)",
        ),
        "grok" => (
            "xai",
            "grok-4.7",
            "@opencode/ai/providers/xai",
            Some("https://api.x.ai/v1"),
            r"^(XAI_|GROK_)",
        ),
        "copilot" => (
            "github-copilot",
            "gpt-5.3-codex",
            RESPONSES,
            Some("https://api.githubcopilot.com"),
            r"^(COPILOT_|GITHUB_COPILOT_|GH_TOKEN$|GITHUB_TOKEN$)",
        ),
        _ => return Err("Unknown model route."),
    };
    Ok(Route {
        provider,
        id,
        package,
        url,
        overrides,
    })
}

fn only(value: Option<&Value>, keys: &[&str]) -> bool {
    value.is_none_or(|v| {
        v.as_object()
            .is_some_and(|o| o.keys().all(|k| keys.contains(&k.as_str())))
    })
}

fn overlay(
    item: &Value,
    url: Option<&str>,
    variant: bool,
    legacy: bool,
) -> Result<(), &'static str> {
    let settings: &[&str] = if variant {
        &[
            "thinkingLevel",
            "thinkingSummaries",
            "reasoningEffort",
            "reasoningSummary",
            "include",
            "effort",
        ]
    } else if url.is_some() {
        &[
            "baseURL",
            "headerTimeout",
            "chunkTimeout",
            "transport",
            "compaction",
            "encoding",
            "thinkingSummaries",
        ]
    } else {
        &[]
    };
    let headers: &[&str] = if legacy {
        &["originator", "x-codex-beta-features", "chatgpt-account-id"]
    } else {
        &[]
    };
    if item["experimental"].get("identity").is_some()
        || item.get("canonical").is_some()
        || !only(item.get("body"), &[])
        || !only(item.get("headers"), headers)
        || !only(item.get("settings"), settings)
        || !only(item["settings"].get("compaction"), &["type"])
        || item["settings"].get("baseURL").map(Value::as_str) != url.map(Some)
    {
        return Err(SETTINGS);
    }
    Ok(())
}

fn one<'a>(
    items: &'a [Value],
    matching: impl Fn(&Value) -> bool,
    msg: &'static str,
) -> Result<&'a Value, &'static str> {
    let mut matches = items.iter().filter(|v| matching(v));
    let item = matches.next().ok_or(msg)?;
    if matches.next().is_some() {
        return Err(msg);
    }
    Ok(item)
}
fn absent(value: &Value) -> bool {
    value.is_null() || *value == false || *value == ""
}

pub(super) struct Catalog {
    pub providers: Vec<Value>,
    pub models: Vec<Value>,
    pub integrations: Vec<Value>,
}
impl Catalog {
    pub fn validate(
        &self,
        name: &str,
        env: &[String],
        claude_ok: bool,
    ) -> Result<(), &'static str> {
        let r = route(name)?;
        let overrides = regex::RegexBuilder::new(r.overrides)
            .case_insensitive(true)
            .build()
            .unwrap();
        if env.iter().any(|k| overrides.is_match(k)) {
            return Err(ENV);
        }
        let login = one(&self.integrations, |i| i["id"] == r.provider, LOGIN)?;
        let connections = login["connections"].as_array().ok_or(LOGIN)?;
        if !absent(&login["experimental"]["status"])
            || connections.is_empty()
            || connections
                .iter()
                .any(|c| !c.is_object() || !absent(&c["status"]))
        {
            return Err(LOGIN);
        }
        let method = if name == "claude" {
            "external"
        } else {
            "oauth"
        };
        if connections
            .iter()
            .any(|c| c["type"] != "credential" || c["method"] != method)
        {
            return Err(METHOD);
        }
        if name == "claude" && !claude_ok {
            return Err("Claude Code subscription unverified. Run claude auth login with a supported Claude account.");
        }
        let p = one(&self.providers, |p| p["id"] == r.provider, PROVIDER)?;
        let m = one(
            &self.models,
            |m| m["providerID"] == r.provider && m["id"] == r.id,
            MODEL,
        )?;
        let package = if name == "copilot" {
            "@opencode/ai/providers/openai-compatible-responses"
        } else {
            r.package
        };
        if p["activation"] != "auto"
            || (!p["integrationID"].is_null() && p["integrationID"] != r.provider)
            || p["package"] != r.package
            || m["package"] != package
        {
            return Err(PROVIDER);
        }
        if m["enabled"] != true || m["status"] != "active" || m["modelID"] != r.id {
            return Err(MODEL);
        }
        if matches!(name, "neon" | "gpt" | "claude")
            && !m["cost"].as_array().is_some_and(Vec::is_empty)
        {
            return Err(
                "Unexpected model pricing data. Check /connect and verify the model in /models.",
            );
        }
        let legacy = name == "gpt" && p["settings"]["baseURL"] == LEGACY;
        if name == "gpt"
            && !legacy
            && (p["settings"]["compaction"]["type"] != "summary"
                || p["settings"]["transport"] != "http")
        {
            return Err(SETTINGS);
        }
        overlay(p, if legacy { Some(LEGACY) } else { r.url }, false, legacy)?;
        let target = m["settings"]["baseURL"].as_str();
        let copilot =
            name == "copilot" && target == Some("https://api.individual.githubcopilot.com");
        if !(target == r.url || copilot || legacy && target == Some(LEGACY)) {
            return Err(SETTINGS);
        }
        overlay(m, target, false, false)?;
        let mut allowed = HashSet::from(["low", "medium", "high", "xhigh"]);
        if name == "gpt" || name == "claude" {
            allowed.insert("max");
        }
        if name == "gpt" {
            allowed.insert("persistent");
        }
        let variants = m["variants"]
            .as_array()
            .filter(|v| !v.is_empty())
            .ok_or(VARIANT)?;
        for v in variants {
            if !allowed.remove(v["id"].as_str().ok_or(VARIANT)?) {
                return Err(VARIANT);
            }
            overlay(v, None, true, false)?;
        }
        if let Some(default) = m["experimental"].get("defaultVariant") {
            one(variants, |v| &v["id"] == default, VARIANT)?;
        }
        Ok(())
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture(name: &str) -> Catalog {
        let r = route(name).unwrap();
        let method = if name == "claude" {
            "external"
        } else {
            "oauth"
        };
        let mut p = json!({"id":r.provider,"activation":"auto","package":r.package});
        let mut m = json!({"id":r.id,"modelID":r.id,"providerID":r.provider,"package":r.package,"enabled":true,"status":"active","cost":[],"variants":[{"id":"medium","settings":{"effort":"medium"}}],"experimental":{"defaultVariant":"medium"}});
        if let Some(url) = r.url {
            p["settings"] = json!({"baseURL":url});
            m["settings"] = p["settings"].clone();
        }
        if name == "gpt" {
            p["settings"]["transport"] = json!("http");
            p["settings"]["compaction"] = json!({"type":"summary"})
        }
        if name == "copilot" {
            m["package"] = json!("@opencode/ai/providers/openai-compatible-responses");
            m["settings"]["baseURL"] = json!("https://api.individual.githubcopilot.com");
        }
        Catalog {
            providers: vec![p],
            models: vec![m],
            integrations: vec![
                json!({"id":r.provider,"connections":[{"type":"credential","method":method}]}),
            ],
        }
    }

    #[test]
    fn reject_mixed_logins_and_environment_overrides_for_every_provider() {
        for (name, key) in crate::models::NAMES.iter().zip([
            "GOOGLE_API_KEY",
            "OPENAI_API_KEY",
            "ANTHROPIC_AUTH_TOKEN",
            "XAI_API_KEY",
            "GITHUB_TOKEN",
        ]) {
            let mut data = fixture(name);
            assert_eq!(data.validate(name, &[], true), Ok(()));
            assert_eq!(data.validate(name, &[key.to_owned()], true), Err(ENV));
            if *name == "claude" {
                assert!(data.validate(name, &[], false).is_err())
            }
            data.integrations[0]["connections"]
                .as_array_mut()
                .unwrap()
                .push(json!({"type":"credential","method":"key"}));
            assert_eq!(data.validate(name, &[], true), Err(METHOD));
        }
    }
    #[test]
    fn no_ambiguous_providers_paid_overlays_or_custom_endpoints() {
        for mutate in [
            (|c: &mut Catalog| c.providers.clear()) as fn(&mut Catalog),
            |c| c.models.push(c.models[0].clone()),
            |c| c.integrations.clear(),
            |c| c.integrations[0]["experimental"]["status"] = json!("needs_auth"),
            |c| c.integrations[0]["connections"][0]["status"] = json!("needs_auth"),
            |c| c.integrations[0]["connections"][0]["method"] = json!("external"),
            |c| c.providers[0]["experimental"]["identity"] = json!("PRIVATE"),
            |c| c.providers[0]["integrationID"] = json!("PRIVATE"),
            |c| c.providers[0]["settings"]["transport"] = json!("PRIVATE"),
            |c| c.models[0]["package"] = json!("PRIVATE"),
            |c| c.models[0]["settings"]["baseURL"] = json!("PRIVATE"),
            |c| c.models[0]["modelID"] = json!("PRIVATE"),
            |c| c.models[0]["cost"] = json!([{"input":1}]),
            |c| c.models[0]["experimental"]["defaultVariant"] = json!("PRIVATE"),
            |c| c.models[0]["variants"][0]["headers"] = json!({"Authorization":"PRIVATE"}),
            |c| c.models[0]["variants"][0]["settings"]["baseURL"] = json!("PRIVATE"),
            |c| c.models[0]["variants"][0]["body"] = json!({"model":"PRIVATE"}),
            |c| c.models[0]["variants"] = json!([{"id":"medium"},{"id":"medium"}]),
        ] {
            let mut data = fixture("gpt");
            mutate(&mut data);
            assert!(!data
                .validate("gpt", &[], true)
                .unwrap_err()
                .contains("PRIVATE"));
        }
    }
    #[test]
    fn legacy_codex_origin_is_allowed_only_for_codex() {
        let mut data = fixture("gpt");
        data.providers[0]["settings"] = json!({"baseURL":LEGACY});
        data.providers[0]["headers"] =
            json!({"originator":"client","chatgpt-account-id":"account"});
        data.models[0]["settings"] = json!({"baseURL":LEGACY});
        assert_eq!(data.validate("gpt", &[], true), Ok(()));
        data.providers[0]["headers"]["api-key"] = json!("PRIVATE");
        assert_eq!(data.validate("gpt", &[], true), Err(SETTINGS));
    }
}

use super::*;

const CODEX: &str = "Codex requires verified ChatGPT allowance without extra credit balances.";
const CLAUDE: &str = "Claude Code subscription unverified. Sign in using claude auth login.";
const COPILOT: &str = "Copilot requires verified remaining allowance with overages disabled.";
const GROK: &str = "Grok Build subscription unverified. Run grok login and check /usage.";
const AGY: &str =
    "Antigravity subscription unverified. Run agy login with Google OAuth and check agy models.";

fn codex_allowed(q: &Value) -> bool {
    let usable = |w: &Value| {
        w["usedPercent"]
            .as_f64()
            .is_some_and(|p| (0.0..100.0).contains(&p))
    };
    matches!(
        q["planType"].as_str(),
        Some("plus" | "pro" | "prolite" | "team" | "business" | "enterprise" | "edu")
    ) && q["credits"]["hasCredits"] == false
        && q["credits"]["unlimited"] == false
        && usable(&q["primary"])
        && (q["secondary"].is_null() || usable(&q["secondary"]))
}

fn grok_allowed(billing: &Value, topup: &Value) -> Result<()> {
    let c = &billing["config"];
    let tier = billing["subscription_tier"].as_str().unwrap_or_default();
    if !tier
        .split([' ', '-', '_'])
        .next()
        .is_some_and(|s| s.eq_ignore_ascii_case("supergrok"))
        || c["isUnifiedBillingUser"] != true
    {
        return Err(GROK.into());
    }
    if !c["creditUsagePercent"]
        .as_f64()
        .is_some_and(|x| (0.0..100.0).contains(&x))
    {
        return Err("Grok Build needs remaining plan allowance. Check /usage inside Grok.".into());
    }
    if c["prepaidBalance"]["val"].as_f64() != Some(0.0)
        || c.get("onDemandCap")
            .is_some_and(|v| v["val"].as_f64() != Some(0.0))
        || billing.get("on_demand_enabled").is_some_and(|v| v != false)
        || !topup
            .as_object()
            .is_some_and(|m| m.is_empty() || topup["rule"]["enabled"] == false)
    {
        return Err("Grok Build needs no prepaid balance, pay-as-you-go or auto top-up.".into());
    }
    Ok(())
}

impl Client<'_> {
    fn inspect(&self, bin: &str, args: &[&str]) -> Result<String> {
        let bytes = process::run(
            self.command(bin)?.args(args),
            &[],
            self.check_deadline(),
            self.cancel,
        )?;
        String::from_utf8(bytes).map_err(|_| "Invalid client metadata.".into())
    }

    pub(super) fn verify(&self) -> Result<()> {
        match self.bin {
            "codex" => {
                let session = process::inspect_metadata(
                    self.command("codex")?.args(["login", "status"]),
                    self.check_deadline(),
                    self.cancel,
                    |s| s == "Logged in using ChatGPT",
                )?;
                if !session {
                    return Err("Sign in to Codex with ChatGPT.".into());
                }
                if !codex_allowed(&self.codex_limits()?) {
                    return Err(CODEX.into());
                }
            }
            "claude" => {
                let mut cmd = self.command("claude")?;
                cmd.current_dir(&self.home)
                    .args(["auth", "status", "--json"]);
                let data = process::run(
                    &mut cmd,
                    &[],
                    process::limited(self.until, Duration::from_millis(6500)),
                    self.cancel,
                )?;
                let s: Value = serde_json::from_slice(&data).map_err(|_| CLAUDE)?;
                if s["loggedIn"] != true
                    || s["authMethod"] != "claude.ai"
                    || s["apiProvider"] != "firstParty"
                    || !matches!(
                        s["subscriptionType"].as_str(),
                        Some("max" | "pro" | "team" | "enterprise")
                    )
                {
                    return Err(CLAUDE.into());
                }
            }
            "copilot" => {
                self.inspect("copilot", &["--no-auto-update", "--version"])?;
                let oauth = process::inspect_metadata(
                    self.command("gh")?.args([
                        "auth",
                        "status",
                        "--active",
                        "--hostname",
                        "github.com",
                    ]),
                    self.check_deadline(),
                    self.cancel,
                    |s| {
                        s.lines().any(|line| {
                            line.split_once("Token:")
                                .is_some_and(|(_, t)| t.trim().starts_with("gho_*"))
                        })
                    },
                )?;
                if !oauth {
                    return Err("Copilot needs a github.com OAuth login via gh auth login.".into());
                }
                let quota=self.inspect("gh",&["api","--hostname","github.com","/copilot_internal/user","--jq",
                    concat!(r#"select(.cli_enabled == true and .chat_enabled == true and (.copilot_plan | test("^(individual(_pro(_plus)?)?|business|enterprise)$"))) | "#,
                    r#".quota_snapshots.premium_interactions | select(.has_quota == true and .overage_permitted == false and "#,
                    r#"((.quota_remaining // .remaining) | type == "number" and . > 0)) | "active""#)])?;
                if quota.trim() != "active" {
                    return Err(COPILOT.into());
                }
            }
            "grok" => {
                grok_effort()?;
                let (billing, topup) = self.grok_metadata().map_err(|error| {
                    if error == process::TIMED_OUT {
                        "Grok sign-in or billing check timed out before model launch.".into()
                    } else {
                        error
                    }
                })?;
                grok_allowed(&billing, &topup)?;
            }
            "agy" => self.google()?,
            _ => return Err("Unknown client.".into()),
        }
        Ok(())
    }

    pub(super) fn codex_limits(&self) -> Result<Value> {
        let mut cmd = self.command("codex")?;
        cmd.args(["app-server", "--stdio"]).args(PROVIDER);
        let frames = [
            json!({"id":1,"method":"initialize","params":{"clientInfo":{"name":"orchestrino","version":"1"}}}),
            json!({"method":"initialized"}),
            json!({"id":2,"method":"account/rateLimits/read"}),
        ];
        let replies = process::exchange(&mut cmd, &frames, self.check_deadline(), self.cancel)?;
        let r = &replies[1];
        let codex = &r["rateLimitsByLimitId"]["codex"];
        Ok(if codex.is_null() {
            &r["rateLimits"]
        } else {
            codex
        }
        .clone())
    }

    pub(super) fn grok_metadata(&self) -> Result<(Value, Value)> {
        let info: Value = serde_json::from_str(&self.inspect("grok", &["inspect", "--json"])?)
            .map_err(|_| GROK)?;
        let provider = &info["loginPolicy"]["authProviderCommand"];
        if info["loginPolicy"]["apiKeyAuthDisabled"] != true
            || !(provider.is_null() || provider == "" || provider == false)
            || !["hooks", "mcpServers", "plugins"]
                .iter()
                .all(|key| info[key].as_array().is_some_and(Vec::is_empty))
            || !self
                .inspect("grok", &["models"])?
                .lines()
                .any(|l| l == "You are logged in with grok.com.")
        {
            return Err(GROK.into());
        }
        let frames = [
            json!({"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":1,"clientCapabilities":{}}}),
            json!({"jsonrpc":"2.0","id":2,"method":"_x.ai/billing","params":{}}),
            json!({"jsonrpc":"2.0","id":3,"method":"_x.ai/auto-topup-rule","params":{}}),
        ];
        let mut replies = process::exchange(
            self.command("grok")?
                .args(["agent", "--no-leader", "stdio"]),
            &frames,
            self.check_deadline(),
            self.cancel,
        )?;
        if replies[0]["protocolVersion"] != 1 {
            return Err(GROK.into());
        }
        Ok((replies[1].take(), replies[2].take()))
    }

    fn google(&self) -> Result<()> {
        if self
            .home
            .join(".gemini/config/hooks.json")
            .try_exists()
            .unwrap_or(true)
        {
            return Err("Antigravity global hooks detected. Use a clean CLI profile.".into());
        }
        let signed = self
            .inspect("agy", &["login", "--status"])?
            .lines()
            .any(|line| {
                line.strip_prefix("Signed in as ")
                    .and_then(|s| s.strip_suffix(" (Google OAuth)."))
                    .is_some_and(|s| !s.is_empty())
            });
        if !signed
            || !self
                .inspect("agy", &["models"])?
                .lines()
                .any(|l| l.split_whitespace().next() == Some(NEON))
        {
            return Err(AGY.into());
        }
        let q: Value =
            serde_json::from_str(&self.inspect("agy", &["usage", "--json"])?).map_err(|_| AGY)?;
        let available = q["command"]["data"]["groups"]
            .as_array()
            .and_then(|groups| groups.iter().find(|g| g["name"] == "Gemini Models"))
            .and_then(|g| g["buckets"].as_array())
            .is_some_and(|b| {
                !b.is_empty()
                    && b.iter().all(|m| {
                        m["remaining_fraction"]
                            .as_f64()
                            .is_some_and(|n| 0.0 < n && n <= 1.0)
                    })
            });
        if q["status"] != "SUCCESS" || !available {
            return Err(
                "Antigravity needs remaining Gemini plan allowance. Check agy usage.".into(),
            );
        }
        Ok(())
    }
}

#[test]
fn reject_unverified_or_billable_allowance() {
    let mut q = json!({"planType":"plus","primary":{"usedPercent":0},"credits":{"hasCredits":false,"unlimited":false}});
    assert!(codex_allowed(&q));
    for value in [json!(100), json!(-1), json!("50"), Value::Null] {
        q["secondary"] = json!({"usedPercent":value});
        assert!(!codex_allowed(&q));
    }
    let b = json!({"subscription_tier":"SuperGrok Plus","config":{"isUnifiedBillingUser":true,"creditUsagePercent":0,"prepaidBalance":{"val":0}}});
    assert!(grok_allowed(&b, &json!({})).is_ok());
    assert!(grok_allowed(&b, &json!({"unknown":true})).is_err());
    for (field, value) in [
        ("onDemandCap", json!({"val":50})),
        ("prepaidBalance", json!({"val":50})),
        ("prepaidBalance", Value::Null),
        ("creditUsagePercent", json!(100)),
    ] {
        let mut changed = b.clone();
        changed["config"][field] = value;
        assert!(grok_allowed(&changed, &json!({})).is_err());
    }
}

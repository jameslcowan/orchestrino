//! Read-only quota snapshots for the board and CLI. Keep raw account data,
//! titles, prompts, paths and diagnostics out of both views.
use crate::{clients, models, process, program};
use rusqlite::{Connection, OpenFlags};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    env,
    path::Path,
    process::Command,
    sync::atomic::AtomicBool,
    thread,
    time::{Duration, Instant},
};
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

type Plans = BTreeMap<&'static str, Vec<Value>>;
type Activity = BTreeMap<String, (Option<u64>, Option<u64>)>;
type Fixes = BTreeMap<String, String>;
const CONNECTED: [&str; 3] = ["neon", "grok", "copilot"];
const AGY_SOURCE: &str = "Antigravity CLI";
const SHORT: Duration = Duration::from_millis(4500);
const RPC: Duration = Duration::from_millis(7500);

fn now() -> i64 {
    (OffsetDateTime::now_utc().unix_timestamp_nanos() / 1_000_000) as i64
}
fn provider(id: &str) -> &'static str {
    match id {
        "google-ai-plan" => "neon",
        "openai" => "gpt",
        "claude-agent" => "claude",
        "xai" => "grok",
        "github-copilot" => "copilot",
        _ => "other",
    }
}

// Never run a query in a user-selected project or pass provider keys.
fn read(name: &str, args: &[&str], input: &[u8], until: Instant) -> Option<Vec<u8>> {
    let mut cmd = Command::new(program(name).ok()?);
    cmd.current_dir(env::home_dir()?).args(args).env_clear();
    for key in [
        "HOME",
        "PATH",
        "LANG",
        "XDG_CONFIG_HOME",
        "XDG_CACHE_HOME",
        "XDG_DATA_HOME",
        "XDG_STATE_HOME",
        "XDG_RUNTIME_DIR",
        "USERPROFILE",
        "APPDATA",
        "LOCALAPPDATA",
        "SystemRoot",
        "TEMP",
        "TMP",
    ] {
        if let Some(value) = env::var_os(key) {
            cmd.env(key, value);
        }
    }
    process::run(&mut cmd, input, until, &AtomicBool::new(false)).ok()
}

fn opencode(args: &[&str], until: Instant) -> Value {
    read("opencode", args, &[], until)
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default()
}

fn timestamp(v: &Value) -> Option<i64> {
    let stamp = OffsetDateTime::parse(v.as_str()?, &Rfc3339)
        .ok()?
        .unix_timestamp_nanos()
        / 1_000_000;
    (stamp > 0).then_some(stamp as i64)
}

fn pct(v: &Value) -> Option<f64> {
    v.as_f64().filter(|n| (0.0..=100.0).contains(n))
}
fn remaining(n: f64) -> f64 {
    ((100. - n) * 100.).round() / 100.
}

fn window(period: &str, left: Option<f64>, reset: Option<i64>, source: &str) -> Value {
    let reset = reset.filter(|n| (1..=253402300799999).contains(n));
    let left = left.filter(|_| reset.is_none_or(|t| t > now()));
    json!({"period":period,"left":left,"reset":reset,"source":source})
}

// The native Gemini allowance is independent of the OpenCode Ultra pilot.
fn antigravity(reply: &Value) -> Vec<Value> {
    if reply["status"] != "SUCCESS" {
        return vec![];
    }
    let Some(buckets) = reply["command"]["data"]["groups"]
        .as_array()
        .and_then(|groups| groups.iter().find(|g| g["name"] == "Gemini Models"))
        .and_then(|g| g["buckets"].as_array())
    else {
        return vec![];
    };
    let mut rows = vec![];
    for bucket in buckets {
        let Some(period @ ("weekly" | "5h")) = bucket["window"].as_str() else {
            continue;
        };
        if rows.iter().any(|w: &Value| w["period"] == period) {
            continue;
        }
        let reset = timestamp(&bucket["reset_time"]);
        let left = bucket["remaining_fraction"]
            .as_f64()
            .filter(|n| (0.0..=1.0).contains(n))
            .filter(|_| bucket["reset_time"].is_null() || reset.is_some())
            .map(|n| (n * 10_000.).round() / 100.);
        rows.push(window(period, left, reset, AGY_SOURCE));
    }
    rows
}

fn codex(q: &Value) -> Vec<Value> {
    [&q["primary"], &q["secondary"]]
        .into_iter()
        .filter(|v| v.is_object())
        .map(|w| {
            let label = match w["windowDurationMins"].as_u64() {
                None | Some(0) => String::new(),
                Some(m) if m % 1440 == 0 => format!("{}d", m / 1440),
                Some(m) if m % 60 == 0 => format!("{}h", m / 60),
                Some(m) => format!("{m}m"),
            };
            let reset = w["resetsAt"]
                .as_i64()
                .and_then(|t| t.checked_mul(1000))
                .or_else(|| timestamp(&w["resetsAt"]));
            window(
                &label,
                pct(&w["usedPercent"]).map(remaining),
                reset,
                "Codex CLI",
            )
        })
        .collect()
}

fn claude(until: Instant) -> Vec<Value> {
    // A control frame requests local account metadata only. Never send a prompt.
    let query = br#"{"type":"control_request","request_id":"limits","request":{"subtype":"get_usage","skip_behaviors":true}}
"#;
    let Some(bytes) = read(
        "claude",
        &[
            "-p",
            "--safe-mode",
            "--no-session-persistence",
            "--strict-mcp-config",
            "--setting-sources",
            "",
            "--tools",
            "",
            "--input-format",
            "stream-json",
            "--output-format",
            "stream-json",
            "--verbose",
        ],
        query,
        until,
    ) else {
        return vec![];
    };
    for line in bytes.split(|b| *b == b'\n') {
        let Ok(e) = serde_json::from_slice::<Value>(line) else {
            continue;
        };
        let r = &e["response"];
        if e["type"] == "control_response"
            && r["request_id"] == "limits"
            && r["subtype"] == "success"
        {
            return claude_rows(&r["response"]);
        }
    }
    vec![]
}

fn claude_rows(data: &Value) -> Vec<Value> {
    if data["rate_limits_available"] != true
        || data["subscription_type"].as_str().is_none_or(str::is_empty)
    {
        return vec![];
    }
    let limits = &data["rate_limits"];
    let mut rows: Vec<Value> = vec![];
    let mut add = |period: &str, w: &Value| {
        if rows.iter().any(|r| r["period"] == period) {
            return;
        }
        let rounded = pct(&w["utilization"]);
        let used = if rounded == Some(100.) {
            rounded
        } else {
            pct(&w["utilization_precise"]).or(rounded)
        };
        let left = used.map(|n| ((100. - n) * 10.).round() / 10.);
        let reset = timestamp(&w["resets_at"]);
        if left.is_some() || reset.is_some() {
            rows.push(window(period, left, reset, "Claude Code"))
        }
    };
    for (key, period) in [
        ("five_hour", "5h"),
        ("seven_day", "7d"),
        ("seven_day_opus", "Opus 7d"),
        ("seven_day_sonnet", "Sonnet 7d"),
        ("seven_day_oauth_apps", "OAuth apps 7d"),
    ] {
        add(period, &limits[key])
    }
    if let Some(extra) = limits["model_scoped"].as_array() {
        for w in extra {
            if let Some(name @ ("Fable" | "Haiku" | "Opus" | "Sonnet")) = w["display_name"].as_str()
            {
                add(&format!("{name} 7d"), w)
            }
        }
    }
    rows
}

fn grok(billing: &Value) -> Option<Value> {
    let c = &billing["config"];
    let period = &c["currentPeriod"];
    let label = match period["type"].as_str()? {
        "USAGE_PERIOD_TYPE_WEEKLY" => "weekly",
        "USAGE_PERIOD_TYPE_MONTHLY" => "monthly",
        _ => return None,
    };
    let left = pct(&c["creditUsagePercent"]).map(remaining);
    // The billing cycle is not a usage reset.
    let reset = timestamp(&period["end"]);
    if left.is_none() && reset.is_none() {
        return None;
    }
    let mut row = window(label, left, reset, "Grok CLI");
    if c["isUnifiedBillingUser"] == true {
        row["detail"] = json!("Shared across Grok products")
    }
    Some(row)
}

// A cold plugin can report no active accounts. Only fill gaps. Never expose
// arbitrary strings or extra fields returned by a local plugin.
fn fill(plans: &mut Plans, reply: &Value, blocked: Option<&Fixes>) {
    for (id, source) in [
        ("neon", "Google AI Ultra"),
        ("grok", "Grok Build"),
        ("copilot", "GitHub Copilot"),
    ] {
        if !plans[id].is_empty() || blocked.is_some_and(|b| b.contains_key(id)) {
            continue;
        }
        let Some(rows) = reply["output"][id].as_array() else {
            continue;
        };
        for row in rows.iter().take(8) {
            let Some(period @ ("monthly" | "weekly" | "5h" | "7d")) = row["period"].as_str() else {
                continue;
            };
            let left = pct(&row["left"]);
            let reset = row["reset"].as_i64();
            if left.is_none() && reset.is_none() {
                continue;
            }
            let mut w = window(period, left, reset, source);
            if let Some(detail) = row["detail"].as_str() {
                let good = match id {
                    "neon" => detail == "Shared across eligible coding apps",
                    "grok" => detail == "Shared across Grok products",
                    _ => ["AI credits", "premium requests"].iter().any(|unit| {
                        detail == *unit
                            || detail
                                .strip_suffix(&format!(" {unit} left"))
                                .is_some_and(|s| {
                                    s.len() < 60
                                        && s.split_once(" / ").is_some()
                                        && s.bytes()
                                            .all(|c| c.is_ascii_digit() || b",./ ".contains(&c))
                                })
                    }),
                };
                if good && w["left"].is_number() {
                    w["detail"] = json!(detail)
                }
            }
            plans.get_mut(id).unwrap().push(w)
        }
    }
}

fn connected(plans: &mut Plans, until: Instant, blocked: Option<&Fixes>) {
    for plugin in ["lead", "bridge"] {
        if CONNECTED
            .iter()
            .all(|id| !plans[id].is_empty() || blocked.is_some_and(|b| b.contains_key(*id)))
        {
            break;
        }
        let url = format!("/api/rpc/orchestrino.{plugin}.limits/read");
        let reply = opencode(
            &["api", "POST", &url, "--data", r#"{"input":{}}"#],
            until.min(Instant::now() + RPC),
        );
        fill(plans, &reply, blocked);
    }
}

fn total(t: &Value) -> Option<u64> {
    [
        &t["input"],
        &t["output"],
        &t["reasoning"],
        &t["cache"]["read"],
        &t["cache"]["write"],
    ]
    .into_iter()
    .try_fold(0u64, |sum, v| sum.checked_add(v.as_u64()?))
}

fn breakdown(stats: &Value) -> Option<Activity> {
    fn label(s: &Value) -> &str {
        s.as_str()
            .filter(|s| {
                s.len() <= 64
                    && s.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
                    && s.bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"_-.".contains(&c))
            })
            .unwrap_or("(custom)")
    }
    let mut rows = Activity::new();
    for row in stats["models"].as_array()? {
        let model = &row["model"];
        let key = format!("{}/{}", label(&model["providerID"]), label(&model["id"]));
        let (tokens, steps) = rows.entry(key).or_insert((Some(0), Some(0)));
        *tokens = tokens.and_then(|n| n.checked_add(total(&row["tokens"])?));
        *steps = steps.and_then(|n| n.checked_add(row["steps"].as_u64()?));
    }
    Some(rows)
}

fn recent(path: &Path) -> Option<Vec<Value>> {
    if !path.is_file() {
        return None;
    }
    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .ok()?;
    db.busy_timeout(Duration::from_millis(250)).ok()?;
    db.execute_batch("PRAGMA trusted_schema=OFF; PRAGMA query_only=ON")
        .ok()?;
    let mut query = db.prepare(
        "SELECT agent,json_extract(model,'$.providerID'),time_busy,time_idle,idle_outcome,
        tokens_input+tokens_output+tokens_reasoning+tokens_cache_read+tokens_cache_write
        FROM session_v2 WHERE agent IN ('orchestrino-worker','orchestrino-reader','neon-build','neon-panel','neon-web')
        AND time_busy>0 ORDER BY time_busy DESC LIMIT 50").ok()?;
    let rows = query
        .query_map([], |row| {
            let role = match row.get::<_, String>(0)?.as_str() {
                "orchestrino-worker" => "Bridge",
                "orchestrino-reader" => "Native",
                "neon-build" => "Build",
                "neon-panel" => "Panel",
                _ => "Research",
            };
            let name = provider(&row.get::<_, String>(1).unwrap_or_default());
            let start = row.get::<_, i64>(2)?;
            let outcome = row.get::<_, String>(4).unwrap_or_default();
            let state = if start > row.get::<_, i64>(3).unwrap_or_default() {
                "running"
            } else if matches!(outcome.as_str(), "succeeded" | "failed" | "interrupted") {
                &outcome
            } else {
                "unknown"
            };
            let tokens = row.get::<_, i64>(5).ok().filter(|n| *n >= 0);
            Ok(json!({"role":role,"name":name,"start":start,"tokens":tokens,"state":state}))
        })
        .ok()?;
    rows.collect::<rusqlite::Result<_>>().ok()
}
fn sessions() -> Option<Vec<Value>> {
    let dir = env::var_os("XDG_DATA_HOME")
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_absolute())
        .or_else(|| env::home_dir().map(|p| p.join(".local/share")))?;
    recent(&dir.join("opencode/opencode.db"))
}

struct Report {
    plans: Plans,
    agy_checked: Option<i64>,
    tokens: Option<u64>,
    steps: Option<u64>,
    activity: Option<Activity>,
}

fn collect() -> Report {
    let start = Instant::now();
    let until = start + SHORT;
    let mut plans: Plans = models::NAMES.into_iter().map(|key| (key, vec![])).collect();
    thread::scope(|scope| {
        let activity = scope.spawn(|| {
            opencode(
                &["stats", "--days", "7", "--models", "--cost", "--json"],
                until,
            )
        });
        let gpt = scope.spawn(|| {
            clients::codex_limits(until, &AtomicBool::new(false))
                .map(|v| codex(&v))
                .unwrap_or_default()
        });
        let anthropic = scope.spawn(|| claude(until));
        let agy = program("agy").is_ok().then(|| {
            scope.spawn(|| {
                let windows = read("agy", &["usage", "--json"], &[], until)
                    .and_then(|bytes| serde_json::from_slice(&bytes).ok())
                    .map(|v| antigravity(&v))
                    .unwrap_or_default();
                (windows, now())
            })
        });
        connected(&mut plans, start + 2 * RPC, None);
        if plans["grok"].is_empty() {
            if let Some(row) =
                clients::grok_billing(Instant::now() + SHORT, &AtomicBool::new(false))
                    .ok()
                    .and_then(|v| grok(&v))
            {
                plans.insert("grok", vec![row]);
            }
        }
        plans.insert("gpt", gpt.join().unwrap_or_default());
        plans.insert("claude", anthropic.join().unwrap_or_default());
        let agy_checked = agy.map(|job| {
            let (windows, checked) = job.join().unwrap_or_else(|_| (vec![], now()));
            plans.insert("antigravity", windows);
            checked
        });
        let stats = activity.join().unwrap_or_default();
        Report {
            plans,
            agy_checked,
            tokens: total(&stats["tokens"]),
            steps: stats["steps"].as_u64(),
            activity: breakdown(&stats),
        }
    })
}

pub fn overview() -> Value {
    let start = Instant::now();
    thread::scope(|scope| {
        let fixes = scope.spawn(|| {
            models::diagnostics_until(
                &models::NAMES.map(str::to_owned),
                &AtomicBool::new(false),
                start + Duration::from_secs(15),
            )
            .ok()
        });
        let activity = scope.spawn(sessions);
        let mut report = collect();
        let blocked = fixes.join().unwrap_or_default();
        if start.elapsed() < Duration::from_secs(6) && blocked.is_some() {
            connected(
                &mut report.plans,
                start + Duration::from_secs(21),
                blocked.as_ref(),
            );
        }
        let mut subscriptions = Vec::from(models::NAMES.map(|name| {
            let tokens = report.activity.as_ref().and_then(|rows| {
                rows.iter()
                    .filter(|(key, _)| provider(key.split('/').next().unwrap_or("")) == name)
                    .try_fold(0u64, |sum, (_, row)| sum.checked_add(row.0?))
            });
            let fix = blocked
                .as_ref()
                .map(|b| b.get(name).map(String::as_str).unwrap_or(""));
            json!({"name":name,"tokens":tokens,"fix":fix,"windows":report.plans[name]})
        }));
        if let Some(checked) = report.agy_checked {
            subscriptions.push(
                json!({"name":"antigravity","source":AGY_SOURCE,"checked":checked,
                "tokens":null,"fix":null,"windows":report.plans["antigravity"]}),
            );
        }
        json!({"subscriptions":subscriptions,"sessions":activity.join().unwrap_or_default(),
            "tokens":report.tokens,"steps":report.steps,"checked":now(),"resources":crate::resources::status().ok()})
    })
}

fn number(n: Option<u64>) -> String {
    let Some(n) = n else { return "unknown".into() };
    let mut s = n.to_string();
    for i in (1..s.len()).rev().skip(2).step_by(3) {
        s.insert(i, ',')
    }
    s
}

fn utc(ms: i64) -> String {
    OffsetDateTime::from_unix_timestamp(ms / 1000).map_or("unknown".into(), |t| {
        format!(
            "{}-{:02}-{:02} {:02}:{:02} UTC",
            t.year(),
            t.month() as u8,
            t.day(),
            t.hour(),
            t.minute()
        )
    })
}

fn render(report: &Report) -> String {
    let mut rows = vec!["Subscription limits · resets in UTC".to_owned()];
    for (id, label, hint) in [
        ("neon", "Neon", "check Google AI Ultra in OpenCode"),
        ("gpt", "Codex", "try /status in Codex"),
        ("claude", "Claude", "try /usage in Claude Code"),
        ("grok", "Grok", "check xAI in OpenCode or /usage in Grok"),
        ("copilot", "Copilot", "check Copilot in OpenCode"),
        ("antigravity", "Antigravity", "check agy usage"),
    ] {
        let Some(windows) = report.plans.get(id) else {
            continue;
        };
        if windows.is_empty() {
            rows.push(format!("  {label:<17}unknown · {hint}"));
        }
        for w in windows {
            let heading = format!("{label} {}", w["period"].as_str().unwrap_or(""));
            let remaining = pct(&w["left"]).map_or("unknown".into(), |n| format!("{n}% left"));
            let stamp = w["reset"].as_i64().map_or("unknown".into(), utc);
            rows.push(format!("  {heading:<17} {remaining}  ·  reset {stamp}"));
            if let Some(detail) = w["detail"].as_str() {
                rows.push(format!("                   {detail}"))
            }
        }
        if let Some(checked) = report.agy_checked.filter(|_| id == "antigravity") {
            rows.push(format!(
                "                   Source · {AGY_SOURCE} · checked {}",
                utc(checked)
            ));
        } else if let Some(w) = windows.first() {
            rows.push(format!(
                "                   Source · {}",
                w["source"].as_str().unwrap_or("unknown")
            ));
        }
    }
    rows.push("Codex and Claude use their native CLI accounts.\n\nOpenCode · last 7 days · includes cached tokens".into());
    match &report.activity {
        None => rows.push("  unknown".into()),
        Some(a) if a.is_empty() => rows.push("  No recorded activity".into()),
        Some(a) => {
            let width = a.keys().map(String::len).max().unwrap_or(0);
            for (key, (tokens, steps)) in a {
                rows.push(format!(
                    "  {key:<width$}  {:>12} tokens  {:>6} step{}",
                    number(*tokens),
                    number(*steps),
                    if *steps == Some(1) { "" } else { "s" }
                ));
            }
        }
    }
    rows.join("\n")
}

pub fn snapshot() -> String {
    render(&collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn antigravity_keeps_balance_and_reset_independent_without_reviving_old_limits() {
        let rows = |buckets: Value| {
            antigravity(&json!({"status":"SUCCESS","command":{"data":{
                "groups":[{"name":"Gemini Models","buckets":buckets}]
            }}}))
        };
        let partial = rows(json!([
            {"window":"5h","remaining_fraction":0},
            {"window":"weekly","remaining_fraction":1.1,"reset_time":"2100-01-01T00:00:00Z"}
        ]));
        assert_eq!(partial[0]["left"], 0.);
        assert!(partial[0]["reset"].is_null());
        assert!(partial[1]["left"].is_null());
        assert_eq!(partial[1]["reset"], 4_102_444_800_000i64);
        let bad = rows(json!([
            {"window":"5h","remaining_fraction":0.4,"reset_time":"2000-01-01T00:00:00Z"},
            {"window":"weekly","remaining_fraction":0.4,"reset_time":"PRIVATE"},
            {"window":"weekly","remaining_fraction":1.0}
        ]));
        assert_eq!(bad.len(), 2);
        assert!(bad.iter().all(|w| w["left"].is_null()));
        assert!(bad[0]["reset"].is_number() && bad[1]["reset"].is_null());
    }

    #[test]
    fn hard_limits_and_missing_reset_are_independent() {
        let rows = claude_rows(
            &json!({"subscription_type":"max","rate_limits_available":true,"rate_limits":{
                "five_hour":{"utilization":41,"utilization_precise":41.2,"resets_at":"2100-01-01T03:00:00.000000+03:00"},
                "seven_day":{"utilization":100,"utilization_precise":99.9},
                "seven_day_opus":{"utilization":0},
                "model_scoped":[{"display_name":"Fable","utilization":6},{"display_name":"Opus","utilization":25},{"display_name":"PRIVATE","utilization":13}]
            }}),
        );
        assert_eq!(rows.len(), 4);
        assert_eq!(rows[0]["left"], 58.8);
        assert_eq!(rows[0]["reset"], 4_102_444_800_000i64);
        assert_eq!(rows[1]["left"], 0.);
        assert!(rows[1]["reset"].is_null());
        assert_eq!(rows[2]["left"], 100.);
        assert_eq!(rows[3]["period"], "Fable 7d");
        let windows = codex(
            &json!({"primary":{"usedPercent":-1,"resetsAt":4102444800i64},
            "secondary":{"usedPercent":20,"resetsAt":"2000-01-01T00:00:00Z"}}),
        );
        for w in windows {
            assert!(w["left"].is_null() && w["reset"].is_number())
        }
        assert!(grok(&json!({"config":{"creditUsagePercent":25}})).is_none());
        let native=grok(&json!({"config":{"creditUsagePercent":25,"currentPeriod":{"type":"USAGE_PERIOD_TYPE_WEEKLY"}}})).unwrap();
        assert_eq!(native["left"], 75.);
        assert!(native["reset"].is_null());
    }

    #[test]
    fn cold_plugin_fills_only_unblocked_gaps() {
        let mut plans: Plans = models::NAMES.into_iter().map(|n| (n, vec![])).collect();
        let row = |n| json!([{"period":"monthly","left":n,"detail":"PRIVATE","extra":23,"source":"PRIVATE"}]);
        let blocked = Fixes::from([("copilot".into(), "Sign in".into())]);
        fill(&mut plans, &json!({"output":{"neon":row(88)}}), None);
        fill(
            &mut plans,
            &json!({"output":{"neon":row(11),"grok":row(43),"copilot":row(76)}}),
            Some(&blocked),
        );
        assert_eq!(plans["neon"][0]["left"], 88.);
        assert_eq!(plans["grok"][0]["left"], 43.);
        assert!(plans["copilot"].is_empty());
        assert!(!json!(plans).to_string().contains("PRIVATE"));
        assert_eq!(number(Some(1000123)), "1,000,123");
    }
}

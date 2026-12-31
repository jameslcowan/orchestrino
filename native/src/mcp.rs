//! JSON-RPC over stdio. Only the reader and completed replies touch the session.
//! A slow harness must never block a ping or another request's cancellation.
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{self, BufRead, Read, Write},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
};

const VERSIONS: [&str; 5] = [
    "2026-07-28",
    "2025-11-25",
    "2025-06-18",
    "2025-03-26",
    "2024-11-05",
];
const PROTOCOL: &str = "io.modelcontextprotocol/protocolVersion";
const CLIENT: &str = "io.modelcontextprotocol/clientCapabilities";
const INFO: &str = "io.modelcontextprotocol/serverInfo";
const INSTRUCTIONS: &str = "Use orchestrino_status with walkthrough=true for setup. Preview first. Wait for explicit approval to run the exact sample once without files or context. Call orchestrino_run once per swarm or arena. Preserve exclusions, presets and the lead. All five includes a separate lead worker. Use orchestrino_team only for explicit settings. Never send history or secrets or retry automatically.";
// Accommodate 128 KiB excerpts even if every byte is JSON escaped.
const MAX_LINE: u64 = 1024 * 1024;
const CONCURRENCY: usize = 16;

fn tools() -> Value {
    let request = json!({"type":"string", "minLength":1, "description":"The user's current request verbatim, including routing instructions."});
    json!([
        {
            "name":"orchestrino_run",
            "description":"Run one spoken or typed swarm or arena. Name native harnesses or say all available harnesses. Use nativeLead for an explicit native planner and reviewer. Only the host applies and tests. Never retry automatically.",
            "inputSchema":{"type":"object","additionalProperties":false,"required":["request"],"properties":{
                "request":request,
                "context":{"type":"string","description":"Only necessary, sanitized project details."},
                "nativeLead":{"type":"string","pattern":"^[a-z][a-z0-9-]{0,39}$","description":"Harness slug for an explicit native swarm or arena only. Omit for default routing."},
                "files":{"type":"array","maxItems":12,"description":"Native only. Selected sanitized inline excerpts, 128 KiB total. Never include secrets.",
                    "items":{"type":"object","additionalProperties":false,"required":["path","text"],"properties":{
                        "path":{"type":"string","description":"Relative display name"},"text":{"type":"string"}
                    }}},
                "label":{"type":"string","maxLength":90,"description":"Non-sensitive native run title for the paired board."},
                "timeoutSeconds":{"type":"number","minimum":10,"maximum":1800,"description":"Native worker deadline. Leave time for the host timeout."},
                "dryRun":{"type":"boolean","description":"Preview routing without calling models."}
            }}
        },
        {
            "name":"orchestrino_status",
            "description":"Check subscription routes or native harnesses. Use walkthrough for guided setup. No worker calls.",
            "inputSchema":{"type":"object","additionalProperties":false,"properties":{"native":{"type":"boolean"},"walkthrough":{"type":"boolean"}}},
            "annotations":{"readOnlyHint":true,"openWorldHint":false}
        },
        {
            "name":"orchestrino_team",
            "description":"List, save, delete or switch default teams and lead locally on direct request only. No agents run.",
            "inputSchema":{"type":"object","additionalProperties":false,"required":["request"],"properties":{"request":request}}
        }
    ])
}

fn valid(key: &str, v: &Value, schema: &Value) -> bool {
    match schema["properties"][key]["type"].as_str() {
        Some("boolean") => v.is_boolean(),
        Some("array") => v.is_array(),
        Some("string") if key == "nativeLead" => v.as_str().is_some_and(|s| {
            s.len() <= 40
                && s.starts_with(|c: char| c.is_ascii_lowercase())
                && s.bytes()
                    .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
        }),
        Some("string") => v.is_string(),
        Some("number") => v.as_u64().is_some_and(|s| (10..=1800).contains(&s)),
        _ => false,
    }
}

fn info() -> Value {
    json!({"name":"orchestrino","version":env!("CARGO_PKG_VERSION")})
}

fn result(id: &Value, modern: bool, mut value: Value) -> Value {
    if modern {
        value["resultType"] = json!("complete");
        value["_meta"] = json!({(INFO):info()});
    }
    json!({"jsonrpc":"2.0","id":id,"result":value})
}

fn content(outcome: Result<String, String>) -> Value {
    let failed = outcome.is_err();
    let text = outcome.unwrap_or_else(|e| e);
    json!({"content":[{"type":"text","text":text}],"isError":failed})
}

fn error(id: &Value, code: i32, message: &str) -> Value {
    json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}})
}

struct Call {
    id: Value,
    modern: bool,
    name: String,
    args: Value,
    cancelled: Arc<AtomicBool>,
}

struct Session<W> {
    out: W,
    active: HashMap<Value, Arc<AtomicBool>>,
    initialized: bool,
    tools: Value,
}

impl<W: Write> Session<W> {
    fn shutdown(&mut self) {
        for (_, flag) in self.active.drain() {
            flag.store(true, Ordering::Release);
        }
    }

    fn send(&mut self, response: Value) -> io::Result<Option<Call>> {
        writeln!(self.out, "{response}").and_then(|_| self.out.flush())?;
        Ok(None)
    }

    fn dispatch(&mut self, msg: Value) -> io::Result<Option<Call>> {
        let Some(method) = msg["method"].as_str().filter(|_| msg["jsonrpc"] == "2.0") else {
            return self.send(error(&Value::Null, -32600, "Invalid request"));
        };
        let empty = json!({});
        let params = msg.get("params").unwrap_or(&empty);
        let Some(id) = msg.get("id") else {
            if method == "notifications/cancelled" {
                if let Some(flag) = self.active.get(&params["requestId"]) {
                    flag.store(true, Ordering::Release);
                }
            }
            return Ok(None);
        };
        if !(id.is_string() || id.as_i64().is_some_and(|v| v.unsigned_abs() < 1 << 53))
            || self.active.contains_key(id)
        {
            return self.send(error(
                &Value::Null,
                -32600,
                "Invalid or duplicate request ID",
            ));
        }
        if !params.is_object() {
            return self.send(error(id, -32602, "Expected object params"));
        }
        let version = params["_meta"].get(PROTOCOL);
        if let Some(v) = version {
            if v != VERSIONS[0] {
                let mut fail = error(id, -32022, "Unsupported protocol version");
                fail["error"]["data"] = json!({"supported":VERSIONS, "requested":v});
                return self.send(fail);
            }
            if !params["_meta"][CLIENT].is_object() {
                return self.send(error(id, -32602, "Missing client capabilities"));
            }
        }
        let modern = version.is_some();
        let reply = |body| result(id, modern, body);
        match method {
            "ping" => self.send(reply(json!({}))),
            "initialize" if !modern => {
                self.initialized = true;
                let protocol = params["protocolVersion"].as_str().filter(|v| VERSIONS[1..].contains(v)).unwrap_or(VERSIONS[1]);
                self.send(reply(json!({"protocolVersion":protocol, "serverInfo":info(), "capabilities":{"tools":{}}, "instructions":INSTRUCTIONS})))
            }
            "server/discover" if modern => self.send(reply(json!({"supportedVersions":VERSIONS, "capabilities":{"tools":{}}, "instructions":INSTRUCTIONS, "ttlMs":0,"cacheScope":"private"}))),
            _ if !modern && !self.initialized => self.send(error(id,-32602,"Initialize or send protocol metadata first")),
            "tools/list" => self.send(reply(if modern {json!({"tools":self.tools,"ttlMs":0,"cacheScope":"private"})} else {json!({"tools":self.tools})})),
            "tools/call" => {
                let Some(tool) = self.tools.as_array().unwrap().iter().find(|t| t["name"] == params["name"]) else {
                    return self.send(error(id,-32602,"Unknown tool"));
                };
                let schema = &tool["inputSchema"];
                let args = params.get("arguments").unwrap_or(&empty);
                let problem = if !args.as_object().is_some_and(|obj| obj.iter().all(|(k,v)| valid(k,v,schema))) {
                    Some("Unexpected argument or invalid argument type.")
                } else if schema.get("required").is_some() && args["request"].as_str().unwrap_or("").trim().is_empty() {
                    Some("A nonempty request is required.")
                } else if self.active.len() >= CONCURRENCY {
                    Some("Too many active calls.")
                } else { None };
                if let Some(problem) = problem {
                    return self.send(reply(content(Err(problem.to_string()))));
                }
                let cancelled = Arc::new(AtomicBool::new(false));
                self.active.insert(id.clone(),cancelled.clone());
                Ok(Some(Call {id:id.clone(),modern,name:params["name"].as_str().unwrap().into(),args:args.clone(),cancelled}))
            }
            _ => self.send(error(id,-32601,"Method not found")),
        }
    }
}

fn transport(
    mut input: impl BufRead,
    out: impl Write + Send,
    handle: impl Fn(&str, &Value, &AtomicBool) -> Result<String, String> + Sync,
) -> io::Result<()> {
    let state = &Mutex::new(Session {
        out,
        active: HashMap::new(),
        initialized: false,
        tools: tools(),
    });
    thread::scope(|scope| {
        let mut line = Vec::new();
        let mut read = || -> io::Result<()> {
            loop {
                line.clear();
                if input
                    .by_ref()
                    .take(MAX_LINE + 1)
                    .read_until(b'\n', &mut line)?
                    == 0
                {
                    return Ok(());
                }
                if line.len() > MAX_LINE as usize {
                    if !line.ends_with(b"\n") {
                        input.skip_until(b'\n')?;
                    }
                    state
                        .lock()
                        .unwrap()
                        .send(error(&Value::Null, -32600, "Request too large"))?;
                    continue;
                }
                if line.iter().all(u8::is_ascii_whitespace) {
                    continue;
                }
                let Ok(msg) = serde_json::from_slice(&line) else {
                    state
                        .lock()
                        .unwrap()
                        .send(error(&Value::Null, -32700, "Parse error"))?;
                    continue;
                };
                let call = state.lock().unwrap().dispatch(msg)?;
                if let Some(call) = call {
                    let handle = &handle;
                    scope.spawn(move || {
                        if call.cancelled.load(Ordering::Acquire) {
                            state.lock().unwrap().active.remove(&call.id);
                            return;
                        }
                        let outcome = handle(&call.name, &call.args, &call.cancelled);
                        let mut live = state.lock().unwrap();
                        live.active.remove(&call.id);
                        if !call.cancelled.load(Ordering::Acquire)
                            && live
                                .send(result(&call.id, call.modern, content(outcome)))
                                .is_err()
                        {
                            live.shutdown();
                        }
                    });
                }
            }
        };
        let done = read();
        state.lock().unwrap().shutdown();
        done
    })
}

pub fn serve() -> Result<(), String> {
    transport(io::stdin().lock(), io::stdout(), crate::handle).map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cancellation_duplicates_and_eof() {
        let mut session = Session {
            out: Vec::new(),
            active: HashMap::new(),
            initialized: true,
            tools: tools(),
        };
        let start = |id| json!({"jsonrpc":"2.0","id":id,"method":"tools/call","params":{"name":"orchestrino_status"}});
        let first = session.dispatch(start(1)).unwrap().unwrap();
        let second = session.dispatch(start(2)).unwrap().unwrap();
        assert!(session.dispatch(start(1)).unwrap().is_none());
        session.dispatch(json!({"jsonrpc":"2.0","method":"notifications/cancelled","params":{"requestId":1}})).unwrap();
        assert!(first.cancelled.load(Ordering::Acquire));
        assert!(!second.cancelled.load(Ordering::Acquire));
        session.shutdown();
        assert!(second.cancelled.load(Ordering::Acquire));
        let fail: Value = serde_json::from_slice(&session.out).unwrap();
        assert_eq!(fail["error"]["code"], -32600);
    }
}

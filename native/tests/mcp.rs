// Exercise the shipped stdio entry point without sign-ins or model calls.
use serde_json::{json, Value};
use std::{
    io::Write,
    process::{Command, Stdio},
};

fn rpc(input: String) -> Vec<Value> {
    let dir = tempfile::tempdir().unwrap();
    let mut child = Command::new(env!("CARGO_BIN_EXE_orchestrino"))
        .arg("mcp")
        .current_dir(dir.path())
        .env("HOME", dir.path())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .spawn()
        .unwrap();
    child
        .stdin
        .take()
        .unwrap()
        .write_all(input.as_bytes())
        .unwrap();
    let output = child.wait_with_output().unwrap();
    assert!(output.status.success());
    String::from_utf8(output.stdout)
        .unwrap()
        .lines()
        .map(|s| serde_json::from_str(s).unwrap())
        .collect()
}

fn msg(id: u64, method: &str, params: Value) -> String {
    format!(
        "{}\r\n",
        json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})
    )
}

#[test]
fn legacy_and_stateless_clients_discover_the_same_tools() {
    let meta = json!({"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{}}});
    let r = rpc(msg(1, "server/discover", meta.clone())
        + &msg(2, "tools/list", meta)
        + &msg(3, "tools/list", json!({}))
        + &msg(4, "initialize", json!({"protocolVersion":"2025-06-18"}))
        + &msg(5, "tools/list", json!({}))
        + &msg(6, "ping", json!({})));
    assert_eq!(r[0]["result"]["supportedVersions"][0], "2026-07-28");
    assert_eq!(r[1]["result"]["resultType"], "complete");
    assert_eq!(r[2]["error"]["code"], -32602);
    assert_eq!(r[3]["result"]["protocolVersion"], "2025-06-18");
    let tools = &r[4]["result"]["tools"];
    assert_eq!(tools, &r[1]["result"]["tools"]);
    assert_eq!(tools.as_array().unwrap().len(), 3);
    assert_eq!(
        tools[0]["inputSchema"]["properties"]["nativeLead"]["type"],
        "string"
    );
    assert_eq!(r[5], json!({"jsonrpc":"2.0","id":6,"result":{}}));
}

#[test]
fn malformed_and_oversized_messages_cannot_launch_work() {
    let mut input = format!("{{\nnull\n{}\n", "x".repeat(1_048_577));
    input += &msg(
        0,
        "ping",
        json!({"_meta":{"io.modelcontextprotocol/protocolVersion":"unknown"}}),
    );
    input += &msg(1, "initialize", json!({}));
    for arguments in [
        json!({"request":" "}),
        json!({"request":"swarm","dryRun":"true"}),
        json!({"request":"swarm","nativeLead":"../tool"}),
        json!({"request":"swarm","files":"/private"}),
    ] {
        input += &msg(
            2,
            "tools/call",
            json!({"name":"orchestrino_run","arguments":arguments}),
        );
    }
    let r = rpc(input);
    assert_eq!(r.len(), 9);
    for (line, code) in r.iter().zip([-32700, -32600, -32600, -32022]) {
        assert_eq!(line["error"]["code"], code);
    }
    assert!(r[5..].iter().all(|v| v["result"]["isError"] == true));
}

use super::*;

fn route(text: &str) -> Outcome<Value> {
    routing::plan(
        text,
        "",
        &json!({"teams":{"standard":["gpt","claude","grok"],"all":NAMES},"defaults":{}}),
    )
}

#[test]
fn dictated_lead_participates_as_an_independent_worker() {
    for (lead, alias) in NAMES
        .iter()
        .zip(["Gemini", "Chat GPT", "Opus", "Grok", "GitHub Co-pilot"])
    {
        let v = route(&format!(
            "Okay, have {alias} lead a swarm with all five to fix login."
        ))
        .unwrap();
        assert_eq!(v["lead"], *lead);
        assert_eq!(v["workers"], json!(NAMES));
        assert_eq!(v["task"], "fix login.");
    }
    let v = route(
        "Have Claude lead on extra high effort a swarm with GPT, Grok and Copilot to fix login",
    )
    .unwrap();
    assert_eq!(v["effort"], "xhigh");
    assert_eq!(v["workers"], json!(["gpt", "grok", "copilot"]));
    let v = route("Could you preview a swarm with all five led by Grok to fix the app?").unwrap();
    assert_eq!(v["preview"], true);
    assert_eq!(v["lead"], "grok");
    assert_eq!(
        route("Run an arena with all five. Compare these.").unwrap()["task"],
        "Compare these."
    );
    assert_eq!(
        route("Can you run an arena with all five, and compare these?").unwrap()["task"],
        "compare these?"
    );
    assert_eq!(
        route("Run an arena with GPT, Claude and Copilot. Compare A and B.").unwrap()["workers"],
        json!(["gpt", "claude", "copilot"])
    );
}

#[test]
fn explicit_teams_exclusions_and_priorities() {
    for exclude in [
        "except",
        "except for",
        "excluding",
        "without",
        "minus",
        "but not",
    ] {
        let plan = route(&format!(
            "Run an arena with all five {exclude} Neon and ChatGPT to compare these."
        ))
        .unwrap();
        assert_eq!(plan["lead"], "claude");
        assert_eq!(plan["workers"], json!(["claude", "grok", "copilot"]));
    }
    for suffix in ["exclude GPT.", "minus G.P.T.", "without ChatGPT"] {
        let plan = route(&format!("Run a swarm with all five to fix login, {suffix}")).unwrap();
        assert_eq!(plan["task"], "fix login");
        assert_eq!(plan["lead"], "neon");
    }
    let plan = route("Have Neon lead an arena with all five, without the lead to compare options.")
        .unwrap();
    assert_eq!(plan["lead"], "neon");
    assert_eq!(plan["workers"], json!(["gpt", "claude", "grok", "copilot"]));
    let plan = route("Preview an arena with Claude and Grok to compare PRIVATE").unwrap();
    assert_eq!(plan["reason"],"claude · Auto for planning · next eligible choice · skipped neon (outside team) · skipped gpt (outside team) · workers named in request");
    assert_eq!(
        route("Preview a swarm to improve the UI").unwrap()["lead"],
        "claude"
    );
    assert_eq!(
        route("/swarm across all 5 of my subscriptions: Implement UI").unwrap()["workers"],
        json!(NAMES)
    );
    assert_eq!(
        route("/arena using GitHub Copilot + Claude to compare options").unwrap()["workers"],
        json!(["copilot", "claude"])
    );
    assert_eq!(
        route("Have Neon lead an arena across Opus, Chat GPT, and Grok on A or B").unwrap()["task"],
        "A or B"
    );
    assert_eq!(
        route(r#"Run an arena with all five to discuss "without Claude""#).unwrap()["workers"],
        json!(NAMES)
    );
}

#[test]
fn settings_and_context_are_distinct_from_routing() {
    let state = json!({"teams":{"fast":["gpt","copilot"],"standard":["gpt","claude","grok"],"all":NAMES},"defaults":{"swarm":"fast"},"lead":"grok"});
    let plan = routing::plan("/swarm edit", "Have Neon lead an arena", &state).unwrap();
    assert_eq!(plan["lead"], "grok");
    assert_eq!(plan["workers"], json!(["gpt", "copilot"]));
    assert_eq!(
        plan["reason"],
        "grok · saved default lead · swarm default team fast"
    );
    assert_eq!(
        routing::plan(
            "Have Neon lead an arena with team fast to compare",
            "",
            &state
        )
        .unwrap()["lead"],
        "neon"
    );
    assert!(routing::plan("Run a swarm with all five minus Grok to test", "", &state).is_err());
    assert!(routing::plan("/arena", &"x".repeat(16001), &state).is_err());
    assert!(routing::plan("/arena", "Compare proposals", &state).is_ok());
}

#[test]
fn ambiguous_or_empty_requests_do_not_silently_dispatch() {
    for input in [
        "",
        "/swarm",
        "Run an arena to",
        "/arena with all five",
        "Have GPT lead a swarm.",
        "Have Mercury lead a swarm to fix login",
        "Run an arena led by Mercury to fix login",
        "Run an arena with GPT and Mercury to compare options",
        "Have Claude lead a swarm with Grok to fix login",
        "Run a swarm using GPT and Codex to test",
        "Switch to Grok",
        "How do I run a swarm?",
        "Have Claude lead a swarm with all five minus Claude to review this.",
        "Run an arena with all five minus Mercury to compare these.",
        "Run an arena with all five minus GPT, Grok, Neon and Claude to compare.",
        "Run an arena with team made-up to compare A and B.",
        "Run a swarm with all five led by Mercury to fix login",
    ] {
        assert!(route(input).is_err(), "{input}")
    }
}
#[test]
fn empty_board_fields_use_saved_defaults_and_never_parse_the_card_as_a_command() {
    let state =
        json!({"teams":{"fast":["gpt","copilot"]},"defaults":{"swarm":"fast"},"lead":"grok"});
    let card = json!({"flow":"swarm","lead":"","workers":"","title":"Have Neon lead an arena with all five","brief":"minus GPT"});
    let plan = routing::card_route(&card, &state).unwrap();
    assert_eq!(plan["lead"], "grok");
    assert_eq!(plan["workers"], json!(["gpt", "copilot"]));
    assert_eq!(plan["task"], card["title"]);
    assert_eq!(plan["context"], card["brief"]);
}

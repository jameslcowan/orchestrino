//! Only parse directions at the start of an explicit command. Card titles,
//! briefs and quoted text are data and may not select participants.
use super::{alias, opening, teams, Outcome, NAMES};
use serde_json::{json, Value};

const HELP: &str = "Name a task, e.g. “Have Claude lead a swarm to fix login” or “Run an arena with all five to compare A and B”.";
const TEAM: &str = "Use 'with all five', 'with team fast' or 'with GPT and Claude', then 'minus Grok' or 'without the lead' before the task.";
const PAIR: &str = "Choose at least two distinct workers.";

const RESEARCH: &str =
    r"\b(research|benchmark|find sources|look up|search the web|latest releases?)\b";
const DATA: &str =
    r"\b(database|schema|sql|index(?:es)?|migration|postgres(?:ql)?|backend|api endpoint)\b";
const DESIGN: &str = r"\b(ui|ux|css|layout|interface design|landing page|visual design|typography|wireframe|copywriting|rewrite the copy)\b";
const LEVEL: &str = r"(?i)^(.+?)(?:[, ]+(?:(?:at|on|with) )?(extra[ -]high|x[ -]?high|high|medium|low)(?: effort)?)?$";
const EVERYONE: &str = r"(?i)^(?:everyone|all(?:\s+(?:five|5))?|five|5)(?:\s+(?:of (?:my|the) )?(?:agents|subscriptions|models|providers))?$";
const CLAUSE: &str =
    r"(?i)^(with|across|using|minus|without|except(?: for)?|excluding|exclude|but not|led by)\s+";
const BOUNDARY: &str = r"(?i),?\s+(?:to|on|for|about|minus|without|except|excluding|exclude|but not|led by|using|with team|with [\w-]+ as (?:the )?lead)\b|[.!?]\s+|:";
const INCOMPLETE: &str = r"(?i)^(?:led by|but not|minus|excluding|exclude|except|without|with|across|using|to|for|on|about)[.?!]*$|^led by\b";
const EXCLUSIONS: &str = r#"(?i)(?:,\s*|\s+)(?:minus|without|except(?: for)?|excluding|exclude|but not) +([^!?:"'“”\n]+)[.!?]*$"#;
const PARTICIPANT: &str = r"(?i)^(?:openai|anthropic|google|xai|gpt|g[. ]+p|chat[ -]?gpt|codex|claude|opus|gemini|neon|grok|(?:git[ -]?hub )?co[ -]?pilot|(?:the )?(?:lead|judge|orchestrator))\b";
const LEAD: &str = r"(?i)^(?:(?:make|let|have|use|put|go with|i want|i['’]d like)\s+(.+?)\s+(?:to )?(?:(?:be|as|take over as|take) )?(?:(?:my|our|the) )?(?:new )?(?:lead(?: agent)?|orchestrator|in charge)\b|(?:(?:switch|change|set|swap)(?: (?:the |my |our )?(?:leads?(?: agent)?|orchestrator|model))? (?:over )?to|lead with) +((?:git[ -]?hub )?co[ -]?pilot|(?:chat[ -]?)?g[. ]*p[. ]*t\.?|[a-z]+)\b)(?:[, ]+(?:(?:at|on|with) )?(extra[ -]high|x[ -]?high|high|medium|low)\b(?: effort)?)?";
const CONTINUE: &str =
    r"(?i)^[.,:\s]*(?:(?:and(?: then)?|then|to)\s+)?(?:(?:have (?:it|them)|please) +)?(?:for +)?";
const RUN_WITH_AGENT: &str = r"(?i)^(?:make|let|have|use|put|go with|i want|i['’]d like)\s+(.+?)\s+(?:to )?((?:run|start|launch|spin up) (?:an? |the )?(?:arena|swarm)\b)";
const LAUNCH: &str = r"(?i)^(?:(?:run|start|launch|do|use|kick off|spin up|try|i want|i['’]d like)(?: (?:this|that|it) (?:in|through|with))?|(?:send|put|take) (?:this|that|it) through) +";
const BARE: &str =
    r"(?i)^(?:$|[,:]|\s+(?:on|to|for|this|that|it|with|using|minus|except|without|excluding)\b)";
const TASK: &str = r"(?i)^(?:\s*[:,.]\s+|\s*[:，]\s*|\s+[-–—] )?\s*(?:(?:on|to|for|about)\s+)?";

fn classify(flow: &str, task: &str) -> (&'static str, [&'static str; 4]) {
    if flow == "arena" {
        return ("planning", ["neon", "gpt", "claude", "grok"]);
    }
    let s = task.to_ascii_lowercase();
    if rx!(RESEARCH).is_match(&s) {
        ("research", ["grok", "neon", "gpt", "claude"])
    } else if rx!(r"\b(review|audit|regression|code quality|inspect the diff)\b").is_match(&s) {
        ("review", ["gpt", "claude", "neon", "grok"])
    } else if rx!(DATA).is_match(&s) {
        ("code", ["gpt", "neon", "claude", "grok"])
    } else if rx!(DESIGN).is_match(&s) {
        ("design", ["claude", "neon", "gpt", "grok"])
    } else if rx!(r"\b(architect(?:ure)?|plan|trade[- ]?offs?|prioritize|strategy)\b").is_match(&s)
    {
        ("planning", ["neon", "gpt", "claude", "grok"])
    } else {
        ("code", ["gpt", "neon", "claude", "grok"])
    }
}

fn names(text: &str) -> Outcome<Vec<String>> {
    let mut out = vec![];
    for raw in rx!(r"(?i)\s*(?:,\s*(?:and\s+)?|\band\b|\+)\s*").split(text) {
        let name = match raw.trim().to_ascii_lowercase().as_str() {
            "openai" => "gpt",
            "google" | "google ai ultra" => "neon",
            "anthropic" => "claude",
            "xai" => "grok",
            _ => alias(raw)?,
        };
        if !NAMES.contains(&name) {
            return Err(TEAM.into());
        }
        if !out.iter().any(|other| other == name) {
            out.push(name.to_owned())
        }
    }
    Ok(out)
}

pub(super) fn canonical(value: &Value) -> Outcome<Vec<String>> {
    let workers = value.as_array().ok_or(PAIR)?;
    if !(2..=5).contains(&workers.len()) {
        return Err(PAIR.into());
    }
    workers
        .iter()
        .enumerate()
        .map(|(i, w)| {
            let name = w.as_str().ok_or(PAIR)?;
            if !NAMES.contains(&name) || workers[..i].contains(w) {
                return Err(PAIR.into());
            }
            Ok(name.to_owned())
        })
        .collect()
}

#[derive(Default)]
struct Team {
    lead: Option<String>,
    effort: Option<String>,
    roster: Option<(Vec<String>, String)>,
    excluded: Vec<String>,
    omit: bool,
    preview: bool,
}
impl Team {
    fn assign(&mut self, name: &str, level: Option<&str>) -> Outcome<()> {
        if self.lead.as_deref().is_some_and(|n| n != name) {
            return Err(format!("Conflicting leads. {HELP}"));
        }
        self.lead = Some(name.into());
        if let Some(level) = level {
            self.effort = Some(
                level
                    .to_ascii_lowercase()
                    .replace("extra", "x")
                    .replace([' ', '-'], ""),
            )
        }
        Ok(())
    }

    fn exclude(&mut self, spec: &str) -> Outcome<()> {
        if rx!(r"(?i)^(?:the )?(?:lead|leader|judge|orchestrator)(?: agent)?$").is_match(spec) {
            self.omit = true
        } else {
            self.excluded.extend(names(spec)?)
        }
        Ok(())
    }

    fn select(&mut self, clause: &str, spec: &str, state: &Value) -> Outcome<()> {
        if !matches!(clause, "using" | "with" | "across" | "led by") {
            return self.exclude(spec);
        }
        let suffix = rx!(r"(?i)\s+as (?:the )?lead$");
        if clause == "led by" || suffix.is_match(spec) {
            let input = suffix.replace(spec, "");
            let c = rx!(LEVEL).captures(&input).ok_or(TEAM)?;
            return self.assign(alias(&c[1])?, c.get(2).map(|m| m.as_str()));
        }
        if self.roster.is_some() {
            return Err(format!("Choose a single team. {TEAM}"));
        }
        if rx!(EVERYONE).is_match(spec) {
            self.roster = Some((
                canonical(&state["teams"]["all"])?,
                "all five requested".into(),
            ))
        } else if let Some(c) = rx!(r"(?i)^(?:the )?team\s+(.+)$").captures(spec) {
            let key = c[1].to_ascii_lowercase();
            let members = state["teams"]
                .get(&key)
                .ok_or("Unknown team. Ask to show your teams.")?;
            self.roster = Some((canonical(members)?, format!("requested team {key}")))
        } else {
            let members = names(spec)?;
            if members.len() == 1 && !rx!(r"(?i)[,+]|\band\b").is_match(spec) {
                self.assign(&members[0], None)?
            } else {
                self.roster = Some((members, "workers named in request".into()))
            }
        }
        Ok(())
    }

    fn clauses<'a>(&mut self, mut task: &'a str, state: &Value) -> Outcome<&'a str> {
        while let Some(c) = rx!(CLAUSE).captures(task) {
            let rest = &task[c[0].len()..];
            let mut stop = rx!(BOUNDARY).find(rest).map_or(rest.len(), |m| m.start());
            let mut after = stop;
            if let Some(comma) = rx!(r"(?i)^all (?:five|5),\s+(?:and\s+)?").find(rest) {
                if comma.end() <= stop {
                    stop = rest.find(',').unwrap();
                    after = comma.end()
                }
            }
            let spec = rest[..stop].trim().trim_end_matches([',', '.', '!', '?']);
            self.select(&c[1].to_ascii_lowercase(), spec, state)?;
            task = rest[after..]
                .trim_start_matches(|ch: char| ch.is_whitespace() || ",.:!?".contains(ch));
            if let Some(m) = rx!(r"(?i)^(to|on|for|about)\s+").find(task) {
                task = &task[m.end()..];
                break;
            }
        }
        if rx!(INCOMPLETE).is_match(task) {
            return Err(TEAM.into());
        }
        if let Some(c) = rx!(EXCLUSIONS).captures(task) {
            if rx!(PARTICIPANT).is_match(&c[1]) {
                self.exclude(c[1].trim().trim_end_matches('.'))?;
                task = task[..c.get(0).unwrap().start()].trim_end()
            }
        }
        Ok(task)
    }

    fn resolve(self, flow: &str, task: &str, context: &str, state: &Value) -> Outcome<Value> {
        if !matches!(flow, "swarm" | "arena") {
            return Err(HELP.into());
        }
        let default = state["defaults"][flow].as_str();
        let restrict = self.roster.is_some() || default.is_some();
        let (mut workers, source) = match self.roster {
            Some(roster) => roster,
            None => {
                let key = default.unwrap_or("standard");
                (
                    canonical(&state["teams"][key])?,
                    if default.is_some() {
                        format!("{flow} default team {key}")
                    } else {
                        "standard worker team".into()
                    },
                )
            }
        };
        workers.retain(|n| !self.excluded.contains(n));
        if workers.len() < 2 {
            return Err(PAIR.into());
        }
        let mut lead = self
            .lead
            .as_deref()
            .or_else(|| state["lead"].as_str())
            .unwrap_or("auto");
        let mut why = if lead == "auto" {
            let (category, order) = classify(flow, task);
            let allowed = |n: &&str| {
                !self.excluded.iter().any(|s| s == *n)
                    && (!restrict || workers.iter().any(|s| s == *n))
            };
            let i = order.iter().position(allowed).ok_or(HELP)?;
            lead = order[i];
            let reason = if i == 0 {
                "first choice"
            } else {
                "next eligible choice"
            };
            let mut reason = format!("{lead} · Auto for {category} · {reason}");
            for skipped in &order[..i] {
                if !self.excluded.iter().any(|n| n == skipped) {
                    reason.push_str(&format!(" · skipped {skipped} (outside team)"))
                }
            }
            reason
        } else if self.lead.is_some() {
            format!("{lead} · requested lead")
        } else {
            format!("{lead} · saved default lead")
        };
        if !NAMES.contains(&lead) {
            return Err(HELP.into());
        }
        if self.excluded.iter().any(|n| n == lead) {
            return Err("The selected lead is excluded. Pick another lead or say 'without the lead' to omit only its worker.".into());
        }
        why.push_str(&format!(" · {source}"));
        if !self.excluded.is_empty() {
            why.push_str(&format!(" · excluded {}", self.excluded.join(", ")))
        }
        if self.omit {
            workers.retain(|n| n != lead);
            why.push_str(" · lead omitted from workers")
        }
        if workers.len() < 2 {
            return Err(PAIR.into());
        }
        Ok(
            json!({"workflow":flow,"lead":lead,"effort":self.effort,"workers":workers,"task":task,"context":context,"excluded":self.excluded,"reason":why,"preview":self.preview}),
        )
    }
}

pub fn plan_card(card: &Value) -> Outcome<Value> {
    card_route(card, &teams::load()?)
}

pub(super) fn card_route(card: &Value, state: &Value) -> Outcome<Value> {
    let mut team = Team::default();
    if let Some(name) = card["lead"].as_str().filter(|name| !name.is_empty()) {
        team.assign(name, None)?
    }
    if !card["workers"].is_null() && card["workers"] != "" {
        team.roster = Some((
            canonical(&card["workers"])?,
            "workers named in request".into(),
        ))
    }
    team.resolve(
        card["flow"].as_str().ok_or(HELP)?,
        card["title"].as_str().ok_or(HELP)?,
        card["brief"].as_str().unwrap_or(""),
        state,
    )
}
pub(super) fn plan(request: &str, context: &str, state: &Value) -> Outcome<Value> {
    if request.encode_utf16().count() > 8000 || context.encode_utf16().count() > 16000 {
        return Err(
            "Use a short request and at most 16,000 characters of relevant project context.".into(),
        );
    }
    let mut team = Team::default();
    let mut rest = opening(request);
    if let Some(m) = rx!(r"(?i)^(?:preview|dry[ -]run)\s+").find(rest) {
        team.preview = true;
        rest = &rest[m.end()..]
    }
    let slash = rest.starts_with('/');
    if slash {
        rest = &rest[1..]
    }
    if let Some(c) = rx!(LEAD).captures(rest) {
        let who = c.get(1).or_else(|| c.get(2)).ok_or(HELP)?.as_str();
        team.assign(alias(who)?, c.get(3).map(|m| m.as_str()))?;
        rest = &rest[c[0].len()..];
        let m = rx!(CONTINUE).find(rest).unwrap();
        rest = &rest[m.end()..]
    } else if let Some(c) = rx!(RUN_WITH_AGENT).captures(rest) {
        team.assign(alias(&c[1])?, None)?;
        rest = &rest[c.get(2).unwrap().start()..]
    }
    let action = rx!(LAUNCH).find(rest);
    if let Some(m) = action {
        rest = &rest[m.end()..]
    }
    let c = rx!(r"(?i)^(?:(an?|the|this) )?(swarm|arena)\b")
        .captures(rest)
        .ok_or(HELP)?;
    let flow = c[2].to_ascii_lowercase();
    rest = &rest[c[0].len()..];
    let bare = !slash && !team.preview && team.lead.is_none() && action.is_none();
    if (bare && (c.get(1).is_some() || !rx!(BARE).is_match(rest)))
        || rx!(r"(?i)^\s*(?:or|and|of|if|unless|instead|command|mode|is|means)\b").is_match(rest)
    {
        return Err(HELP.into());
    }
    let start = rx!(TASK).find(rest).unwrap();
    let mut task = team.clauses(rest[start.end()..].trim(), state)?;
    if task
        .trim_matches(|c: char| c.is_whitespace() || ".,!?…".contains(c))
        .is_empty()
    {
        if context.trim().is_empty() {
            return Err(HELP.into());
        }
        task = "Use the supplied project brief."
    }
    team.resolve(&flow, task, context, state)
}

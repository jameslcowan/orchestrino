//! The planner supplies text only. Neither model output nor a worker report
//! can introduce an executable, tool, account, deadline, or extra participant.
use crate::Outcome;
use serde_json::{json, Value};

pub fn roster<'a>(
    registry: &'a [Value],
    plan: &Value,
    lead: &str,
) -> Outcome<(Vec<&'a Value>, Option<&'a Value>)> {
    let get = |id: &Value| {
        registry
            .iter()
            .find(|w| w["id"] == *id)
            .ok_or_else(|| format!("Unknown native harness {id}. Check orchestrino harnesses."))
            .and_then(|w| {
                if w["id"] == "host" {
                    Err("host is reserved.".into())
                } else {
                    Ok(w)
                }
            })
    };
    let excluded = plan["excluded"].as_array().ok_or("Missing exclusions.")?;
    for id in excluded {
        get(id)?;
    }
    let members: Vec<_> = if plan["chosen"] == "all" {
        registry
            .iter()
            .filter(|w| !excluded.contains(&w["id"]) && w["id"] != "host")
            .collect()
    } else {
        plan["chosen"]
            .as_array()
            .ok_or("Missing workers.")?
            .iter()
            .map(get)
            .collect::<Result<_, _>>()?
    };
    if members.len() > 32 {
        return Err("Select at most 32 native workers.".into());
    }
    let leader = if lead == "host" {
        None
    } else {
        let id = json!(lead);
        if excluded.contains(&id) {
            return Err("An excluded harness cannot lead.".into());
        }
        Some(get(&id)?)
    };
    Ok((members, leader))
}

pub fn instruction(arena: bool, ids: &[&str]) -> String {
    if arena {
        "Define 1 to 5 short criteria for judging independent anonymous proposals. Reply ONLY with JSON like {\"criteria\":[\"correctness\",\"scope\"]}.".into()
    } else {
        format!("Divide the task. Return ONLY JSON like {{\"assignments\":[{{\"id\":\"worker-id\",\"task\":\"specific assignment\"}}]}}. Exactly one short assignment per id, including yourself if listed. IDs: {}",json!(ids))
    }
}

pub fn assignments(arena: bool, ids: &[&str], raw: &str) -> Outcome<Vec<String>> {
    let bad = "Invalid lead plan. No worker calls or retry.";
    let s = raw.trim();
    let s = s
        .strip_prefix("```json")
        .or_else(|| s.strip_prefix("```"))
        .and_then(|x| x.strip_suffix("```"))
        .unwrap_or(s);
    let parsed: Value = serde_json::from_str(s).map_err(|_| bad)?;
    if parsed.as_object().is_none_or(|o| o.len() != 1) {
        return Err(bad.into());
    }
    let valid = |v: &Value| {
        v.as_str()
            .is_some_and(|s| !s.trim().is_empty() && s.len() <= 2048)
    };
    if arena {
        let criteria = parsed["criteria"].as_array().ok_or(bad)?;
        if !(1..=5).contains(&criteria.len()) || !criteria.iter().all(valid) {
            return Err(bad.into());
        }
        return Ok(vec![json!(criteria).to_string(); ids.len()]);
    }
    let list = parsed["assignments"].as_array().ok_or(bad)?;
    if list.len() != ids.len() {
        return Err(bad.into());
    }
    ids.iter()
        .map(|id| {
            let item = list.iter().find(|v| v["id"] == *id).ok_or(bad)?;
            if item.as_object().unwrap().len() != 2 || !valid(&item["task"]) {
                return Err(bad.into());
            }
            Ok(item["task"].as_str().unwrap().into())
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn strict_roster_and_permissions() {
        let ids = ["a", "b"];
        for list in [
            json!([{"id":"a","task":"x"},{"id":"a","task":"y"}]),
            json!([{"id":"a","task":"x"},{"id":"c","task":"y"}]),
            json!([{"id":"a","task":"x","write":true},{"id":"b","task":"y"}]),
        ] {
            assert!(assignments(false, &ids, &json!({"assignments":list}).to_string()).is_err());
        }
        assert!(assignments(true, &ids, r#"{"criteria":[]}"#).is_err());
        let plan = json!({"chosen":"all","excluded":["a"]});
        let reg = [json!({"id":"a"}), json!({"id":"b"})];
        assert!(roster(&reg, &plan, "a").is_err());
        assert!(roster(&reg, &plan, "z").is_err());
        assert_eq!(roster(&reg, &plan, "b").unwrap().0.len(), 1);
    }
}

//! Only a fresh preview of the exact card version and team may be launched.
//! Hold the database lock for state transitions, never for a provider call.
use super::{
    alerts,
    store::{self, now, Error, Result, CONFLICT, DAY, UNAVAILABLE},
};
use crate::{models, Outcome};
use rusqlite::{params, Connection};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex, MutexGuard,
    },
    thread,
};
use uuid::Uuid;

struct Ticket {
    code: String,
    card: Value,
    version: Value,
    plan: Value,
    until: i64,
}

pub struct State {
    pub db: Connection,
    pub enabled: bool,
    tickets: HashMap<String, Ticket>,
    active: Option<(String, Arc<AtomicBool>)>,
}
pub type Shared = Arc<Mutex<State>>;
pub fn lock(shared: &Shared) -> Result<MutexGuard<'_, State>> {
    shared.lock().map_err(|_| UNAVAILABLE)
}
const MOVE: &str = "UPDATE cards SET lane=?,updated=?,version=version+1 WHERE latest=?";
fn progress(db: &Connection, id: &str) -> Result<Value> {
    let raw: String = db.query_row("SELECT progress FROM runs WHERE id=?", [id], |r| r.get(0))?;
    serde_json::from_str(&raw).map_err(|_| UNAVAILABLE)
}

impl State {
    pub fn new(db: Connection, enabled: bool) -> Result<Shared> {
        let mut state = Self {
            db,
            enabled,
            tickets: HashMap::new(),
            active: None,
        };
        let interrupted = state
            .db
            .prepare("SELECT id FROM runs WHERE state IN ('queued','running','cancelling')")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        for id in interrupted {
            state.finish(
                &id,
                "interrupted",
                Some("The board restarted. No work was replayed."),
                None,
            )?;
        }
        state.expire()?;
        Ok(Arc::new(Mutex::new(state)))
    }
    pub fn stop(&self) -> bool {
        if let Some((_, cancel)) = &self.active {
            cancel.store(true, Ordering::Release);
            true
        } else {
            false
        }
    }
    pub fn expire(&mut self) -> Result<()> {
        let at = now();
        self.tickets.retain(|_, t| t.until > at);
        let tx = self.db.transaction()?;
        tx.execute(
            "UPDATE cards SET lane=0,updated=?1,version=version+1
            WHERE latest IN (SELECT id FROM runs WHERE state='review' AND reviewExpires<=?1)",
            [at],
        )?;
        tx.execute(
            "UPDATE runs SET state='interrupted',updated=?1,
            progress=json_set(progress,'$.error','Review expired after 24 hours.')
            WHERE state='review' AND reviewExpires<=?1",
            [at],
        )?;
        tx.commit()?;
        Ok(())
    }
    fn prepare(&self, data: &Value) -> Result<Value> {
        if !self.enabled {
            return Err(Error(403, "Start the board with --runner to launch jobs."));
        }
        let snapshot = store::available(&self.db, data)?;
        models::plan_card(&snapshot)
            .map_err(|_| Error(400, "Check the selected workers and saved team defaults."))
    }
    fn preview(&mut self, data: &Value, device: &str, plan: Value) -> Result<Value> {
        let code = store::token()?;
        let result = json!({"ticket":code,"lead":plan["lead"],"workers":plan["workers"],"reason":plan["reason"]});
        self.tickets.insert(
            device.into(),
            Ticket {
                code,
                card: data["id"].clone(),
                version: data["version"].clone(),
                plan,
                until: now() + 120000,
            },
        );
        Ok(result)
    }
    fn queue(
        &mut self,
        data: &Value,
        device: &str,
        plan: &Value,
    ) -> Result<(String, Arc<AtomicBool>)> {
        let intent = self
            .tickets
            .get(device)
            .filter(|t| {
                t.code == data["ticket"]
                    && t.card == data["id"]
                    && t.version == data["version"]
                    && t.until > now()
            })
            .ok_or(Error(409, "Preview this task again before launching."))?;
        if self.active.is_some() {
            return Err(Error(
                409,
                "A run is already active. Wait for it to finish before launching another.",
            ));
        }
        if *plan != intent.plan {
            return Err(Error(
                409,
                "Team defaults changed. Preview the new selection.",
            ));
        }
        self.tickets.remove(device);
        let id = Uuid::new_v4().to_string();
        let at = now();
        let workers: Vec<_> = plan["workers"]
            .as_array()
            .ok_or(UNAVAILABLE)?
            .iter()
            .map(|name| json!({"name":name,"state":"waiting"}))
            .collect();
        let info = json!({"lead":plan["lead"],"leadState":"waiting","reason":plan["reason"],"error":null,"workers":workers});
        let tx = self.db.transaction()?;
        let snapshot = store::available(&tx, data)?;
        tx.execute(
            "INSERT INTO runs(id,card,state,started,updated,snapshot,progress)
            VALUES (?,?,'queued',?,?,?,?)",
            params![
                id,
                data["id"].as_str(),
                at,
                at,
                snapshot.to_string(),
                info.to_string()
            ],
        )?;
        tx.execute(
            "UPDATE cards SET latest=?,lane=1,updated=?,version=version+1 WHERE id=?",
            params![id, at, data["id"].as_str()],
        )?;
        tx.commit()?;
        let cancel = Arc::new(AtomicBool::new(false));
        self.active = Some((id.clone(), Arc::clone(&cancel)));
        Ok((id, cancel))
    }
    fn mark(&self, id: &str, stage: &str, name: &str, status: &str) -> Result<()> {
        let mut info = progress(&self.db, id)?;
        if stage == "lead" {
            info["leadState"] = json!(status)
        } else if let Some(worker) = info["workers"]
            .as_array_mut()
            .and_then(|a| a.iter_mut().find(|w| w["name"] == name))
        {
            worker["state"] = json!(status)
        } else {
            return Err(UNAVAILABLE);
        }
        self.db.execute("UPDATE runs SET state='running',progress=?,updated=? WHERE id=? AND state IN ('queued','running')",
            params![info.to_string(),now(),id])?;
        Ok(())
    }
    fn finish(
        &mut self,
        id: &str,
        state: &str,
        message: Option<&str>,
        answer: Option<&str>,
    ) -> Result<()> {
        let tx = self.db.transaction()?;
        let mut info = progress(&tx, id)?;
        let stop = |v: &mut Value| {
            if *v == "waiting" || *v == "running" {
                *v = json!("stopped")
            }
        };
        for worker in info["workers"].as_array_mut().ok_or(UNAVAILABLE)? {
            stop(&mut worker["state"])
        }
        stop(&mut info["leadState"]);
        info["error"] = json!(message);
        let at = now();
        if tx.execute(
            "UPDATE runs SET state=?,progress=?,updated=?,result=?,reviewExpires=?
            WHERE id=? AND state IN ('queued','running','cancelling')",
            params![
                state,
                info.to_string(),
                at,
                answer,
                answer.map(|_| at + DAY),
                id
            ],
        )? != 1
        {
            return Err(CONFLICT);
        }
        tx.execute(MOVE, params![i64::from(answer.is_some()), at, id])?;
        tx.commit()?;
        self.active = None;
        Ok(())
    }
    fn review(&mut self, id: &str, data: &Value, device: &str) -> Result<Value> {
        let choice = data["decision"]
            .as_str()
            .filter(|c| matches!(*c, "approved" | "rejected"))
            .ok_or(Error(400, "Select approve or reject."))?;
        let at = now();
        let tx = self.db.transaction()?;
        if tx.execute("UPDATE runs SET state=?,reviewer=?,updated=? WHERE id=? AND state='review' AND reviewExpires>? AND length(result)>0",
            params![choice,device,at,id,at])?!=1 ||
            tx.execute(MOVE,params![if choice=="approved"{2}else{0},at,id])?!=1{return Err(CONFLICT)}
        tx.commit()?;
        Ok(json!({"ok":true}))
    }
    pub fn control(
        &mut self,
        shared: &Shared,
        path: &str,
        data: &Value,
        device: &str,
    ) -> Result<Value> {
        self.expire()?;
        let id = || data["id"].as_str().ok_or(CONFLICT);
        match path {
            "/review" => self.review(id()?, data, device),
            "/cancel" => {
                let id = id()?;
                let (_, flag) = self
                    .active
                    .as_ref()
                    .filter(|(active, c)| active == id && !c.load(Ordering::Acquire))
                    .ok_or(CONFLICT)?;
                self.db.execute(
                    "UPDATE runs SET state='cancelling',updated=? WHERE id=?",
                    params![now(), id],
                )?;
                flag.store(true, Ordering::Release);
                Ok(json!({"ok":true}))
            }
            "/preview" => self.preview(data, device, self.prepare(data)?),
            "/launch" => {
                let plan = self.prepare(data)?;
                let (id, cancel) = self.queue(data, device, &plan)?;
                let target = id.clone();
                let shared = Arc::clone(shared);
                let worker = thread::Builder::new().spawn(move || {
                    if execute(&shared, &target, &plan, &cancel, models::diagnostics).is_err() {
                        eprintln!("Could not save board job. Check storage and restart the host.");
                    }
                });
                if worker.is_err() {
                    self.finish(&id, "failed", Some("Stopped before dispatch."), None)?;
                    return Err(UNAVAILABLE);
                }
                Ok(json!({"id":id}))
            }
            _ => Err(Error(404, "Unavailable.")),
        }
    }
}
fn execute(
    shared: &Shared,
    id: &str,
    plan: &Value,
    cancel: &AtomicBool,
    inspect: impl FnOnce(&[String], &AtomicBool) -> Outcome<BTreeMap<String, String>>,
) -> Result<()> {
    let mut names = vec![];
    for agent in
        std::iter::once(&plan["lead"]).chain(plan["workers"].as_array().ok_or(UNAVAILABLE)?)
    {
        let name = agent.as_str().ok_or(UNAVAILABLE)?.to_owned();
        if !names.contains(&name) {
            names.push(name)
        }
    }
    let stopped = || cancel.load(Ordering::Acquire);
    // Only a successful catalog inspection contains our local guard messages.
    // Discard any inspection error, including subprocess stderr, at this boundary.
    let blocked = if stopped() {
        None
    } else {
        match inspect(&names, cancel) {
            Ok(rows) if rows.is_empty() => None,
            Ok(rows) => {
                let mut msg = String::from("No calls made.");
                for (name, reason) in rows {
                    msg.push_str(&format!("\n{name} · blocked · {reason}"));
                }
                Some(msg)
            }
            Err(_) => Some("No calls made. Run orchestrino status on the host.".into()),
        }
    };
    let dispatched = blocked.is_none() && !stopped();
    let answer = if dispatched {
        models::run(plan, cancel, |stage, name, status| {
            if !stopped()
                && lock(shared)
                    .and_then(|s| s.mark(id, stage, name, status))
                    .is_err()
            {
                cancel.store(true, Ordering::Release)
            }
        })
        .ok()
    } else {
        None
    };
    let mut state = lock(shared)?;
    let (outcome, message) = match answer.as_deref() {
        _ if stopped() && dispatched => (
            "interrupted",
            "Stopped locally. Provider cancellation is unconfirmed.",
        ),
        _ if stopped() => ("cancelled", "Stopped before dispatch."),
        _ if !dispatched => ("failed", blocked.as_deref().unwrap_or("No calls made.")),
        Some(text) if text.encode_utf16().count() > 256000 => (
            "failed",
            "Result too large to review. Inspect the archived sessions on the host.",
        ),
        Some(text) if !text.trim().is_empty() => {
            state.finish(id, "review", None, Some(text))?;
            drop(state);
            let _ = alerts::notify(shared, id);
            return Ok(());
        }
        _ => (
            "failed",
            "An agent stopped. Check the archived OpenCode sessions. No retry or fallback.",
        ),
    };
    state.finish(id, outcome, Some(message), None)
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, os::unix::fs::PermissionsExt};
    fn setup() -> (tempfile::TempDir, Shared, Value) {
        let dir = tempfile::tempdir().unwrap();
        fs::set_permissions(dir.path(), fs::Permissions::from_mode(0o700)).unwrap();
        let mut db = store::open(dir.path()).unwrap();
        let data = json!({"title":"Test","flow":"arena","lane":0,"workers":["gpt","claude"]});
        store::mutate(&mut db, "/cards", &data).unwrap();
        let plan = json!({"lead":"gpt","workers":data["workers"],"reason":"test"});
        (dir, State::new(db, true).unwrap(), plan)
    }
    fn preview(s: &mut State, plan: &Value) -> Value {
        let mut data = store::cards(&s.db).unwrap()[0].clone();
        data["ticket"] = s.preview(&data, "host", plan.clone()).unwrap()["ticket"].clone();
        data
    }
    #[test]
    fn device_plan_and_version_bound_ticket_and_review() {
        let (_dir, shared, plan) = setup();
        let mut s = lock(&shared).unwrap();
        let old = preview(&mut s, &plan);
        let data = preview(&mut s, &plan);
        assert!(s.queue(&old, "host", &plan).is_err());
        assert!(s.queue(&data, "remote", &plan).is_err());
        assert!(s.queue(&data, "host", &json!({"lead":"other"})).is_err());
        let (id, _) = s.queue(&data, "host", &plan).unwrap();
        assert!(s.queue(&data, "host", &plan).is_err());
        assert!(store::mutate(&mut s.db, "/delete", &data).is_err());
        s.mark(&id, "worker", "gpt", "done").unwrap();
        s.mark(&id, "lead", "gpt", "running").unwrap();
        let before = store::result(&s.db, &id).unwrap();
        assert_eq!(before["workers"][0]["state"], "done");
        assert_eq!(before["leadState"], "running");
        s.finish(&id, "review", None, Some("private output"))
            .unwrap();
        let row = store::cards(&s.db).unwrap()[0].clone();
        assert_eq!(row["run"]["state"], "review");
        assert!(row["run"].get("result").is_none());
        assert_eq!(
            store::result(&s.db, &id).unwrap()["result"],
            "private output"
        );
        assert!(store::mutate(&mut s.db, "/delete", &row).is_err());
        let decision = json!({"decision":"approved"});
        s.review(&id, &decision, "phone").unwrap();
        assert!(s.review(&id, &decision, "host").is_err());
        assert_eq!(store::cards(&s.db).unwrap()[0]["lane"], 2);
        assert_eq!(
            store::history(&s.db, data["id"].as_str().unwrap()).unwrap()["runs"][0]["state"],
            "approved"
        );
    }
    #[test]
    fn blocked_team_reports_local_guidance_without_cli_errors_or_dispatch() {
        let (_dir, shared, plan) = setup();
        for diagnostics in [
            Ok(BTreeMap::from([("gpt".into(), "Sign in again.".into())])),
            Err("PRIVATE CLI STDERR".into()),
        ] {
            let (id, flag) = {
                let mut state = lock(&shared).unwrap();
                let card = preview(&mut state, &plan);
                state.queue(&card, "host", &plan).unwrap()
            };
            let guard = diagnostics.is_ok();
            execute(&shared, &id, &plan, &flag, |names, _| {
                assert_eq!(names, ["gpt", "claude"]);
                diagnostics
            })
            .unwrap();
            let row = store::result(&lock(&shared).unwrap().db, &id).unwrap();
            assert_eq!(row["state"], "failed");
            assert_eq!(row["leadState"], "stopped");
            assert!(!row.to_string().contains("PRIVATE"));
            let message = row["error"].as_str().unwrap();
            assert!(message.contains(if guard {
                "gpt · blocked · Sign in again."
            } else {
                "orchestrino status"
            }));
        }
    }
    #[test]
    fn cancellation_expiry_and_restart_never_dispatch() {
        let (dir, shared, plan) = setup();
        let mut s = lock(&shared).unwrap();
        let task = preview(&mut s, &plan);
        let (id, flag) = s.queue(&task, "host", &plan).unwrap();
        s.control(&shared, "/cancel", &json!({"id":id}), "host")
            .unwrap();
        drop(s);
        execute(&shared, &id, &plan, &flag, |_, _| {
            panic!("Cancelled before inspection")
        })
        .unwrap();
        let mut s = lock(&shared).unwrap();
        assert_eq!(store::result(&s.db, &id).unwrap()["state"], "cancelled");
        let task = preview(&mut s, &plan);
        let (old, _) = s.queue(&task, "host", &plan).unwrap();
        s.finish(&old, "review", None, Some("result")).unwrap();
        s.db.execute("UPDATE runs SET reviewExpires=0", []).unwrap();
        s.expire().unwrap();
        assert_eq!(store::result(&s.db, &old).unwrap()["state"], "interrupted");
        let task = preview(&mut s, &plan);
        let (pending, _) = s.queue(&task, "host", &plan).unwrap();
        drop(s);
        drop(shared);
        let shared = State::new(store::open(dir.path()).unwrap(), false).unwrap();
        let s = lock(&shared).unwrap();
        assert_eq!(
            store::result(&s.db, &pending).unwrap()["state"],
            "interrupted"
        );
        assert_eq!(s.prepare(&task).unwrap_err().0, 403);
    }
}

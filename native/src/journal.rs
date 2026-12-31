//! Private snapshots in the existing board format. A reader sees either the
//! last complete revision or the new one, including during cancellation.
use crate::Outcome;
use serde_json::{json, Value};
use std::{
    env, fs,
    io::Write,
    path::PathBuf,
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use tempfile::NamedTempFile;
use uuid::Uuid;

pub fn folder(kind: &str) -> Outcome<PathBuf> {
    let home = env::home_dir().ok_or("Missing home directory.")?;
    let path = home.join(".local/share/orchestrino").join(kind);
    let mut builder = fs::DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    let unsafe_dir = "Use a private directory owned by the current user.";
    builder.create(&path).map_err(|_| unsafe_dir)?;
    let meta = path.symlink_metadata().map_err(|_| unsafe_dir)?;
    if !meta.is_dir() {
        return Err(unsafe_dir.into());
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if meta.uid() != unsafe { libc::geteuid() } || meta.mode() & 0o077 != 0 {
            return Err(unsafe_dir.into());
        }
    }
    Ok(path)
}
pub fn write(path: &std::path::Path, data: &[u8]) -> Outcome<()> {
    let err = "Cannot update private Orchestrino state.";
    let mut temp = NamedTempFile::new_in(path.parent().unwrap()).map_err(|_| err)?;
    temp.write_all(data).map_err(|_| err)?;
    temp.persist(path).map_err(|_| err)?;
    Ok(())
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
pub struct Journal {
    pub id: String,
    path: PathBuf,
    data: Mutex<Value>,
    limit: usize,
}
pub fn entry(client: &Value, phase: &str) -> Value {
    let mut name = client["name"].as_str().unwrap().to_owned();
    if phase != "work" {
        name.push_str(&format!(" · {phase}"))
    }
    json!({"id":client["id"],"name":name,"phase":phase,"status":"waiting","partial":false,"text":"","error":""})
}
impl Journal {
    pub fn new(rows: Vec<Value>, workflow: &str, title: &str, seconds: u64) -> Outcome<Self> {
        let id = Uuid::new_v4().to_string();
        let path = folder("runs")?.join(format!("{id}.json"));
        let limit = (1_750_000 / rows.len()).min(128 * 1024);
        let start = now();
        let data = json!({"id":id,"createdAt":start,"deadlineAt":start+seconds*1000,"workflow":workflow,
            "workers":rows,"title":title,"status":"running"});
        let log = Self {
            id,
            path,
            limit,
            data: Mutex::new(data),
        };
        log.edit(|_| {})?;
        Ok(log)
    }
    fn edit(&self, change: impl FnOnce(&mut Value)) -> Outcome<()> {
        let mut record = self.data.lock().map_err(|_| "Cannot lock run.")?;
        change(&mut record);
        record["updatedAt"] = now().into();
        write(&self.path, &serde_json::to_vec(&*record).unwrap())
    }
    pub fn update(&self, i: usize, status: &str, text: &str, error: &str) -> Outcome<()> {
        self.edit(|r| {
            let row = &mut r["workers"][i];
            if !text.is_empty() {
                let mut s = text;
                while serde_json::to_vec(s).unwrap().len() > self.limit {
                    let mut end = s.len() * 7 / 8;
                    while !s.is_char_boundary(end) {
                        end -= 1
                    }
                    s = &s[..end];
                }
                row["text"] = s.into();
                row["truncated"] = (s.len() != text.len()).into();
            }
            row["updatedAt"] = now().into();
            row["status"] = status.into();
            row["partial"] =
                (row["text"] != "" && (status != "completed" || row["truncated"] == true)).into();
            row["error"] = error.into();
        })
    }
    pub fn finish(&self, cancelled: bool) -> Outcome<Value> {
        self.edit(|r| {
            let rows = r["workers"].as_array_mut().unwrap();
            for w in rows.iter_mut() {
                if w["status"] == "running" || w["status"] == "waiting" {
                    w["status"] = "stopped".into()
                }
            }
            let status = if cancelled {
                "cancelled"
            } else if rows
                .iter()
                .all(|w| w["status"] == "completed" && w["partial"] != true)
            {
                "completed"
            } else if rows.iter().any(|w| w["text"] != "") {
                "partial"
            } else {
                "failed"
            };
            r["status"] = status.into()
        })?;
        Ok(self.data.lock().unwrap().clone())
    }
}

#[test]
fn interrupted_snapshot_keeps_bounded_unicode_draft_and_stops_waiting_phases() {
    let temp = tempfile::tempdir().unwrap();
    let row = entry(&json!({"name":"Test","id":"test"}), "work");
    let log = Journal {
        id: "fixture".into(),
        path: temp.path().join("run.json"),
        limit: 100,
        data: Mutex::new(json!({"workers":[row,row],"status":"running"})),
    };
    log.update(0, "running", &"👋\n".repeat(60), "").unwrap();
    let done = log.finish(true).unwrap();
    let disk: Value = serde_json::from_slice(&fs::read(&log.path).unwrap()).unwrap();
    assert_eq!(done, disk);
    assert_eq!(done["status"], "cancelled");
    assert!(done["workers"]
        .as_array()
        .unwrap()
        .iter()
        .all(|w| w["status"] == "stopped"));
    let draft = &done["workers"][0];
    assert!(draft["truncated"] == true && draft["partial"] == true);
    assert!(serde_json::to_vec(&draft["text"]).unwrap().len() <= 100);
}

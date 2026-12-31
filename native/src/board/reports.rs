//! The board gets a projection of the journal, never the entire record.
use super::store::{now, private};
use serde_json::{json, Value};
use std::{
    cmp::Reverse,
    fs::{self, OpenOptions},
    io::Read,
    os::unix::fs::{MetadataExt, OpenOptionsExt},
    path::PathBuf,
    time::UNIX_EPOCH,
};
use uuid::Uuid;

const LIMIT: u64 = 2 * 1024 * 1024;

pub struct Archive {
    path: PathBuf,
    stamp: Option<u128>,
    cache: Vec<Value>,
}

impl Archive {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path,
            stamp: None,
            cache: vec![],
        }
    }
    pub fn stamp(&self) -> Option<u128> {
        let meta = self.path.symlink_metadata().ok()?;
        if !meta.is_dir() || !private(&meta) {
            return None;
        }
        Some(
            meta.modified()
                .ok()?
                .duration_since(UNIX_EPOCH)
                .ok()?
                .as_nanos(),
        )
    }
    fn read(&self, id: &str, summary: bool) -> Option<Value> {
        if id.len() != 36 || Uuid::parse_str(id).ok()?.to_string() != id {
            return None;
        }
        let f = OpenOptions::new()
            .read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
            .open(self.path.join(format!("{id}.json")))
            .ok()?;
        let meta = f.metadata().ok()?;
        if !private(&meta) || !meta.is_file() || meta.nlink() != 1 || meta.len() > LIMIT {
            return None;
        }
        let mut bytes = Vec::new();
        f.take(LIMIT + 1).read_to_end(&mut bytes).ok()?;
        if bytes.len() > LIMIT as usize {
            return None;
        }
        let record: Value = serde_json::from_slice(&bytes).ok()?;
        let status = record["status"].as_str()?;
        let workers = record["workers"].as_array()?;
        if record["id"] != id || status.is_empty() || workers.is_empty() {
            return None;
        }
        let created = record["createdAt"].as_i64()?;
        let expires = record["deadlineAt"]
            .as_i64()
            .unwrap_or_else(|| created.saturating_add(1_800_000))
            .saturating_add(60_000);
        let workers:Vec<_>=workers.iter().map(|row|{
            let mut w=json!({"name":row["name"].as_str().unwrap_or(""),"status":row["status"].as_str().unwrap_or(""),"partial":row["partial"]==true});
            if matches!(row["phase"].as_str(),Some("plan"|"synthesize")){w["phase"]=row["phase"].clone()}
            if !summary{
                for field in ["text","error"]{w[field]=json!(row[field].as_str().unwrap_or(""))}
            }
            w
        }).collect();
        Some(
            json!({"id":id,"createdAt":created,"updatedAt":record["updatedAt"].as_i64()?,"status":status,
            "title":record["title"].as_str().unwrap_or(""),"workers":workers,"expires":expires,
            "workflow":if record["workflow"]=="arena"{"arena"}else{"swarm"}}),
        )
    }

    pub fn report(&self, id: &str) -> Option<Value> {
        self.stamp()?;
        self.read(id, false).map(current)
    }
    pub fn summaries(&mut self) -> Vec<Value> {
        let stamp = self.stamp();
        if stamp != self.stamp {
            self.cache.clear();
            self.stamp = stamp;
            if let Some(entries) = stamp.and_then(|_| fs::read_dir(&self.path).ok()) {
                self.cache = entries
                    .flatten()
                    .filter_map(|e| {
                        let file = e.file_name();
                        self.read(file.to_str()?.strip_suffix(".json")?, true)
                    })
                    .collect();
                self.cache
                    .sort_by_key(|run| Reverse(run["updatedAt"].as_i64()));
                self.cache.truncate(50);
            }
        }
        self.cache.iter().cloned().map(current).collect()
    }
}
fn current(mut run: Value) -> Value {
    if run["status"] == "running" && run["expires"].as_i64().is_some_and(|n| n <= now()) {
        run["status"] = "interrupted".into();
        for w in run["workers"].as_array_mut().unwrap() {
            if w["status"] == "running" || w["status"] == "waiting" {
                w["status"] = "interrupted".into()
            }
        }
    }
    run
}

#[test]
fn only_private_regular_reports_and_no_result_in_summary() {
    use std::os::unix::fs::{symlink, PermissionsExt};
    let temp = tempfile::tempdir().unwrap();
    let private = |path: &std::path::Path, mode| {
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap()
    };
    private(temp.path(), 0o700);
    let mut archive = Archive::new(temp.path().to_owned());
    let id = Uuid::new_v4().to_string();
    let file = temp.path().join(format!("{id}.json"));
    let payload = json!({"id":id,"createdAt":1,"updatedAt":2,"workflow":"arena","status":"running",
      "workers":[{"phase":"synthesize","status":"waiting","text":"draft","input":"private"}],"context":"private"});
    fs::write(&file, payload.to_string()).unwrap();
    private(&file, 0o600);
    let list = archive.summaries();
    assert_eq!(list[0]["workers"][0]["status"], "interrupted");
    assert!(!list[0].to_string().contains("draft"));
    let report = archive.report(&id).unwrap();
    assert_eq!(report["workers"][0]["text"], "draft");
    assert!(!report.to_string().contains("private"));
    private(&file, 0o644);
    assert!(archive.report(&id).is_none());
    private(&file, 0o600);
    let target = temp.path().join("backup");
    fs::rename(&file, &target).unwrap();
    symlink(target, &file).unwrap();
    assert!(archive.report(&id).is_none());
}

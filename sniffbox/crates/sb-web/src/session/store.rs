use super::{MAX_SESSIONS, Session, State, digest};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::{self, Read};
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::PathBuf;
use std::time::{Duration, Instant};
use tokio::sync::watch;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Snapshot {
    schema: u8,
    boot_id: String,
    credential_digest: String,
    sessions: Vec<Entry>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Entry {
    key: String,
    created_mono_secs: u64,
    used_mono_secs: u64,
}

pub(super) struct Store {
    path: PathBuf,
    boot_id: String,
    instant: Instant,
    monotonic: Duration,
}

impl Store {
    pub(super) fn new(path: PathBuf) -> io::Result<Self> {
        let boot_id = fs::read_to_string("/proc/sys/kernel/random/boot_id")?;
        let boot_id = boot_id.trim();
        if boot_id.is_empty() {
            return Err(io::Error::other("missing boot identity"));
        }
        let mut ts = libc::timespec { tv_sec: 0, tv_nsec: 0 };
        // SAFETY: ts is writable for the duration of the call.
        if unsafe { libc::clock_gettime(libc::CLOCK_MONOTONIC, &mut ts) } != 0 {
            return Err(io::Error::last_os_error());
        }
        let instant = Instant::now();
        Ok(Self {
            path, boot_id: boot_id.to_owned(), instant,
            monotonic: Duration::new(ts.tv_sec as u64, ts.tv_nsec as u32),
        })
    }

    fn ticks(&self, time: Instant) -> Duration {
        if time >= self.instant {
            self.monotonic + time.duration_since(self.instant)
        } else {
            self.monotonic.saturating_sub(self.instant.duration_since(time))
        }
    }

    pub(super) fn load(&self, credential: &str, now: Instant, absolute: Duration, idle: Duration)
        -> io::Result<HashMap<String, Session>>
    {
        const LIMIT: u64 = 64 * 1024;
        let invalid = || io::Error::other("invalid session store");
        let file = OpenOptions::new().read(true)
            .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK).open(&self.path)?;
        let meta = file.metadata()?;
        if !meta.is_file() || meta.mode() & 0o7777 != 0o600 || meta.nlink() != 1
            || meta.uid() != unsafe { libc::geteuid() } || meta.len() > LIMIT {
            return Err(invalid());
        }
        let mut bytes = Vec::new();
        file.take(LIMIT + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > LIMIT { return Err(invalid()); }
        let snapshot: Snapshot = serde_json::from_slice(&bytes)?;
        if snapshot.schema != 1 || snapshot.boot_id != self.boot_id
            || snapshot.credential_digest != credential_digest(credential)
            || snapshot.sessions.len() > MAX_SESSIONS {
            return Err(invalid());
        }
        let ticks = self.ticks(now);
        let mut sessions = HashMap::new();
        for entry in snapshot.sessions {
            if entry.key.len() != 64 || !entry.key.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
                || entry.created_mono_secs > entry.used_mono_secs || entry.used_mono_secs > ticks.as_secs() {
                return Err(invalid());
            }
            let age = ticks - Duration::from_secs(entry.created_mono_secs);
            let unused = ticks - Duration::from_secs(entry.used_mono_secs);
            if age >= absolute || unused >= idle { continue; }
            let session = Session {
                created: now.checked_sub(age).ok_or_else(invalid)?,
                used: now.checked_sub(unused).ok_or_else(invalid)?,
                revoke: watch::channel(false).0,
            };
            if sessions.insert(entry.key, session).is_some() { return Err(invalid()); }
        }
        Ok(sessions)
    }

    pub(super) fn save(&self, state: &State) -> io::Result<()> {
        let snapshot = Snapshot {
            schema: 1, boot_id: self.boot_id.clone(),
            credential_digest: credential_digest(&state.credential),
            sessions: state.sessions.iter().map(|(key, session)| Entry {
                key: key.clone(), created_mono_secs: self.ticks(session.created).as_secs(),
                used_mono_secs: self.ticks(session.used).as_secs(),
            }).collect(),
        };
        let parent = self.path.parent().ok_or_else(|| io::Error::other("missing runtime directory"))?;
        let mut file = tempfile::NamedTempFile::new_in(parent)?;
        serde_json::to_writer(file.as_file_mut(), &snapshot)?;
        file.as_file().sync_all()?;
        file.persist(&self.path)?;
        Ok(())
    }

    pub(super) fn invalidate(&self) -> io::Result<()> {
        match fs::remove_file(&self.path) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            result => result,
        }
    }
}

fn credential_digest(credential: &str) -> String {
    digest(&format!("ppgw-session-store-v1:{credential}"))
}

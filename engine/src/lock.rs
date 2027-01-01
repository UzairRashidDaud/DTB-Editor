use crate::error::{EngineError, Result};
use fs2::FileExt;
use sha2::{Digest, Sha256};
use std::{fs::{self, File, OpenOptions}, time::{Duration, Instant}, thread};
pub fn hash(data: &[u8]) -> String { format!("{:x}", Sha256::digest(data)) }

pub struct Lock(File);
impl Drop for Lock { fn drop(&mut self) { let _ = FileExt::unlock(&self.0); } }

pub fn acquire(key: &str, timeout: Duration) -> Result<Lock> {
    let base = dirs::cache_dir().ok_or_else(|| EngineError::new("lock", "Unable to determine user cache directory"))?.join("dtb-workbench").join("locks");
    fs::create_dir_all(&base)?;
    let path = base.join(format!("{}.lock", hash(key.as_bytes())));
    let file = OpenOptions::new().create(true).truncate(false).read(true).write(true).open(path)?;
    let start = Instant::now();
    loop {
        match FileExt::try_lock_exclusive(&file) {
            Ok(()) => return Ok(Lock(file)),
            Err(e) if e.kind() == fs2::lock_contended_error().kind() => {
                if start.elapsed() >= timeout { return Err(EngineError::new("busy","Another DTB Workbench operation is running. Try again.")); }
                thread::sleep(Duration::from_millis(40));
            }
            Err(e) => return Err(e.into()),
        }
    }
}

use crate::{error::{EngineError, Result}, fdt::{self, Header, MAX_DTB}, lock};
use serde::{Deserialize, Serialize};
use std::{fs::{self, File, Permissions}, io::{Read, Write}, path::{Path, PathBuf}, time::{Duration, SystemTime, UNIX_EPOCH}};
use tempfile::NamedTempFile;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Baseline { pub hash: String, pub target: PathBuf }

pub struct Snapshot {
    pub baseline: Baseline,
    pub bytes: Vec<u8>,
    pub header: Header,
    pub permissions: Permissions,
    pub mtime_ms: u64,
}

pub fn snapshot(source: &Path) -> Result<Snapshot> {
    if !source.extension().and_then(|s| s.to_str()).is_some_and(|s| s.eq_ignore_ascii_case("dtb")) {
        return Err(EngineError::new("invalid_path", "Expected an original .dtb file."));
    }
    let target = fs::canonicalize(source)?;
    let file = File::open(&target)?;
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() > MAX_DTB as u64 {
        return Err(EngineError::new("invalid_fdt", "DTB must be a regular file no larger than 32 MiB."));
    }
    let mut bytes = Vec::new();
    file.take(MAX_DTB as u64 + 1).read_to_end(&mut bytes)?;
    let header = fdt::parse(&bytes)?;
    let baseline = Baseline { hash: lock::hash(&bytes), target };
    let mtime_ms = meta.modified().unwrap_or(SystemTime::now()).duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
    Ok(Snapshot { baseline, bytes, header, permissions: meta.permissions(), mtime_ms })
}

pub fn check(expected: &Baseline, current: &Snapshot) -> Result<()> {
    if *expected != current.baseline {
        return Err(EngineError::new("conflict", "The original DTB or its resolved target changed on disk. Export your edits, reload the DTB, and merge before saving."));
    }
    Ok(())
}

fn stage(target: &Path, bytes: &[u8], perms: &Permissions) -> Result<NamedTempFile> {
    let parent = target.parent().ok_or_else(|| EngineError::new("invalid_path","No target directory"))?;
    let mut file = tempfile::Builder::new().prefix(".dtb-workbench-").suffix(".tmp").tempfile_in(parent)?;
    file.write_all(bytes)?;
    #[cfg(unix)] {
        use std::os::unix::fs::PermissionsExt;
        file.as_file().set_permissions(Permissions::from_mode(perms.mode() & 0o777))?;
    }
    #[cfg(not(unix))] file.as_file().set_permissions(perms.clone())?;
    file.as_file().sync_all()?;
    Ok(file)
}

fn backup_name(target: &Path) -> PathBuf {
    let mut p = target.as_os_str().to_os_string();
    p.push(".bak");
    PathBuf::from(p)
}

// A receipt is returned only for a backup actually created by this operation.
// Never infer ownership merely from the existence of a .bak file.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct BackupReceipt {
    hash: String,
    size: u64,
    modified: Option<SystemTime>,
    created: Option<SystemTime>,
    #[cfg(unix)]
    device: String,
    #[cfg(unix)]
    inode: String,
}
impl BackupReceipt {
    fn from_meta(meta: &fs::Metadata, hash: String) -> Self {
        #[cfg(unix)] use std::os::unix::fs::MetadataExt;
        Self {
            hash, size: meta.len(), modified: meta.modified().ok(), created: meta.created().ok(),
            #[cfg(unix)] device: meta.dev().to_string(),
            #[cfg(unix)] inode: meta.ino().to_string(),
        }
    }
    fn matches_meta(&self, meta: &fs::Metadata) -> bool {
        meta.is_file() && *self == Self::from_meta(meta, self.hash.clone())
    }
}

#[derive(Debug)]
pub struct CommitResult {
    pub baseline: Baseline,
    pub backup_receipt: Option<BackupReceipt>,
}

pub fn commit(source: &Path, expected: &Baseline, compiled: &[u8], create_backup: bool) -> Result<CommitResult> {
    let output_header = fdt::parse(compiled)?;
    let key = format!("target:{}", expected.target.to_string_lossy());
    let _lock = lock::acquire(&key, Duration::from_secs(30))?;
    let before = snapshot(source)?;
    check(expected, &before)?;
    if output_header.version != before.header.version || output_header.boot_cpu != before.header.boot_cpu {
        return Err(EngineError::new("invalid_fdt", "Compiled DTB did not preserve the FDT version and boot CPU ID."));
    }
    if before.permissions.readonly() { return Err(EngineError::new("permission","Original DTB is read-only.")); }
    let temp = stage(&before.baseline.target, compiled, &before.permissions)?;
    check(expected,&snapshot(source)?)?;
    let mut backup_receipt = None;
    if create_backup {
        let dest = backup_name(&before.baseline.target);
        // Persist without clobbering an existing independent backup.
        if !dest.symlink_metadata().is_ok() {
            let bak = stage(&before.baseline.target,&before.bytes,&before.permissions)?;
            match bak.persist_noclobber(&dest) {
                Ok(file) => {
                    // Windows may finalize write timestamps when the last handle closes.
                    drop(file);
                    backup_receipt = Some(BackupReceipt::from_meta(&fs::symlink_metadata(&dest)?, before.baseline.hash.clone()));
                }
                Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => (),
                Err(e) => return Err(e.error.into()),
            }
        }
    }
    check(expected,&snapshot(source)?)?;
    temp.persist(&before.baseline.target).map_err(|e| e.error)?;
    // Rename is the commit point. Directory sync is best effort, not a false failure after commit.
    #[cfg(unix)] if let Some(parent) = before.baseline.target.parent() { let _ = File::open(parent).and_then(|d| d.sync_all()); }
    Ok(CommitResult {
        baseline: Baseline { target:before.baseline.target, hash:lock::hash(compiled) },
        backup_receipt,
    })
}

// Cleanup is a separate operation, done after a successful save and clean close.
// Reuse the write lock and verify the current DTB and the precise backup.
pub fn cleanup_backup(source: &Path, expected: &Baseline, receipt: &BackupReceipt) -> Result<bool> {
    let key = format!("target:{}", expected.target.to_string_lossy());
    let _lock = lock::acquire(&key, Duration::from_secs(30))?;
    let current = snapshot(source)?;
    check(expected, &current)?;
    let backup = backup_name(&current.baseline.target);
    let meta = match fs::symlink_metadata(&backup) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(false),
        Err(e) => return Err(e.into()),
    };
    let changed = || EngineError::new("backup_changed", "Backup changed independently; it was retained.");
    if !receipt.matches_meta(&meta) || meta.len() > MAX_DTB as u64 {
        return Err(changed());
    }
    let file = File::open(&backup)?;
    if !receipt.matches_meta(&file.metadata()?) { return Err(changed()); }
    let mut bytes = Vec::new();
    file.take(MAX_DTB as u64 + 1).read_to_end(&mut bytes)?;
    if lock::hash(&bytes) != receipt.hash || !receipt.matches_meta(&fs::symlink_metadata(&backup)?) {
        return Err(changed());
    }
    check(expected, &snapshot(source)?)?;
    fs::remove_file(&backup)?;
    Ok(true)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fdt::fixture;
    use std::thread;
    fn init() -> (tempfile::TempDir, PathBuf) {
        let d=tempfile::tempdir().unwrap(); let p=d.path().join("board test.dtb"); fs::write(&p,fixture(0)).unwrap(); (d,p)
    }
    #[test] fn successful_same_path_and_backup() { let (_d,p)=init(); let b=snapshot(&p).unwrap(); let new=commit(&p,&b.baseline,&fixture(1),true).unwrap(); assert_eq!(fs::read(&p).unwrap(),fixture(1)); assert_eq!(new.baseline,snapshot(&p).unwrap().baseline); assert!(new.backup_receipt.is_some()); assert_eq!(fs::read(backup_name(&p)).unwrap(),fixture(0)); }
    #[test] fn never_replace_backup() { let (_d,p)=init(); fs::write(backup_name(&p),b"manual").unwrap(); let result=commit(&p,&snapshot(&p).unwrap().baseline,&fixture(1),true).unwrap(); assert!(result.backup_receipt.is_none()); assert_eq!(fs::read(backup_name(&p)).unwrap(),b"manual"); }
    #[test] fn optional_backup() { let (_d,p)=init(); commit(&p,&snapshot(&p).unwrap().baseline,&fixture(1),false).unwrap(); assert!(!backup_name(&p).exists()); }
    #[test] fn conflict_prevents_replacement() { let (_d,p)=init(); let b=snapshot(&p).unwrap(); fs::write(&p,fixture(9)).unwrap(); assert_eq!(commit(&p,&b.baseline,&fixture(1),true).unwrap_err().code,"conflict"); assert_eq!(fs::read(&p).unwrap(),fixture(9)); }
    #[test] fn malformed_output_keeps_original() { let (_d,p)=init(); assert!(commit(&p,&snapshot(&p).unwrap().baseline,b"bad",true).is_err()); assert_eq!(fs::read(&p).unwrap(),fixture(0)); assert!(!backup_name(&p).exists()); }
    #[test] fn cleanup_removes_only_owned_backup_after_multiple_saves() {
        let (_d,p)=init();
        let first=commit(&p,&snapshot(&p).unwrap().baseline,&fixture(1),true).unwrap();
        let second=commit(&p,&first.baseline,&fixture(2),true).unwrap();
        assert!(second.backup_receipt.is_none());
        let receipt=first.backup_receipt.unwrap();
        assert!(cleanup_backup(&p,&second.baseline,&receipt).unwrap());
        assert!(!backup_name(&p).exists());
        assert_eq!(fs::read(&p).unwrap(),fixture(2));
        assert!(!cleanup_backup(&p,&second.baseline,&receipt).unwrap());
    }
    #[test] fn cleanup_preserves_modified_backup() {
        let (_d,p)=init();
        let result=commit(&p,&snapshot(&p).unwrap().baseline,&fixture(1),true).unwrap();
        fs::write(backup_name(&p),b"manual replacement").unwrap();
        assert_eq!(cleanup_backup(&p,&result.baseline,&result.backup_receipt.unwrap()).unwrap_err().code,"backup_changed");
        assert_eq!(fs::read(backup_name(&p)).unwrap(),b"manual replacement");
    }
    #[test] fn cleanup_preserves_backup_if_target_changed() {
        let (_d,p)=init();
        let result=commit(&p,&snapshot(&p).unwrap().baseline,&fixture(1),true).unwrap();
        fs::write(&p,fixture(9)).unwrap();
        assert_eq!(cleanup_backup(&p,&result.baseline,&result.backup_receipt.unwrap()).unwrap_err().code,"conflict");
        assert_eq!(fs::read(backup_name(&p)).unwrap(),fixture(0));
    }
    #[cfg(unix)] #[test] fn cleanup_refuses_replaced_symlink() {
        let (d,p)=init();
        let result=commit(&p,&snapshot(&p).unwrap().baseline,&fixture(1),true).unwrap();
        let bak=backup_name(&p);
        fs::remove_file(&bak).unwrap();
        let manual=d.path().join("manual");
        fs::write(&manual,fixture(0)).unwrap();
        std::os::unix::fs::symlink(&manual,&bak).unwrap();
        assert!(cleanup_backup(&p,&result.baseline,&result.backup_receipt.unwrap()).is_err());
        assert!(fs::symlink_metadata(&bak).unwrap().is_symlink());
        assert_eq!(fs::read(manual).unwrap(),fixture(0));
    }
    #[test] fn concurrent_writers_conflict() { let (_d,p)=init(); let b=snapshot(&p).unwrap().baseline;
        let (x,y)=thread::scope(|s| {let a=s.spawn(||commit(&p,&b,&fixture(1),false)); let z=s.spawn(||commit(&p,&b,&fixture(2),false)); (a.join().unwrap(),z.join().unwrap())});
        assert_ne!(x.is_ok(),y.is_ok());
    }
    #[cfg(unix)] #[test] fn symlink_target_preserved() { let (d,p)=init(); let link=d.path().join("link.dtb"); std::os::unix::fs::symlink(&p,&link).unwrap(); commit(&link,&snapshot(&link).unwrap().baseline,&fixture(1),true).unwrap(); assert!(fs::symlink_metadata(&link).unwrap().is_symlink()); assert_eq!(fs::read(&p).unwrap(),fixture(1)); }
    #[cfg(unix)] #[test] fn read_only_is_not_replaced() { use std::os::unix::fs::PermissionsExt; let (_d,p)=init(); fs::set_permissions(&p,Permissions::from_mode(0o444)).unwrap(); assert!(commit(&p,&snapshot(&p).unwrap().baseline,&fixture(1),false).is_err()); assert_eq!(fs::read(&p).unwrap(),fixture(0)); }
}

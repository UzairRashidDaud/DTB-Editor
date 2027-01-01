mod compiler;
mod native;
mod docker;
mod error;
mod fdt;
mod lock;
mod process;
mod storage;

use compiler::{Compiler, CompilerConfig};
use error::{EngineError, Result};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use storage::{Baseline, BackupReceipt};

pub const MAX_WIRE: usize = 400 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case")]
pub enum Request {
    Open { path: PathBuf, compiler: CompilerConfig },
    Save { path: PathBuf, expected: Baseline, dts: String, backup: bool, compiler: CompilerConfig },
    CleanupBackup { path: PathBuf, expected: Baseline, receipt: BackupReceipt },
    Prepare { compiler: CompilerConfig, force: bool },
    Version,
}

#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum Data {
    Open { dts: String, baseline: Baseline, diagnostics: String, mtime_ms: u64 },
    Save { baseline: Baseline, diagnostics: String, backup_receipt: Option<BackupReceipt> },
    Cleanup { removed: bool, diagnostics: String },
    Prepare { diagnostics: String },
    Version { version: &'static str, protocol: u32 },
}
#[derive(Debug, Serialize)]
#[serde(untagged)]
pub enum Response {
    Ok { ok: bool, data: Data },
    Err { ok: bool, error: EngineError },
}

fn open(path: &Path, compiler: &dyn Compiler) -> Result<Data> {
    let snap=storage::snapshot(path)?;
    let converted=compiler.decompile(&snap.bytes)?;
    if converted.bytes.len()>fdt::MAX_DTS {return Err(EngineError::new("output_limit","DTS too large."));}
    let dts=String::from_utf8(converted.bytes).map_err(|_| EngineError::new("invalid_dts","Compiler returned non-UTF-8 source."))?;
    if !dts.contains("/dts-v1/") { return Err(EngineError::new("invalid_dts","Compiler did not return DTS.")); }
    Ok(Data::Open {dts,baseline:snap.baseline,diagnostics:converted.diagnostics,mtime_ms:snap.mtime_ms})
}
fn save(path:&Path,expected:&Baseline,dts:&str,backup:bool,compiler:&dyn Compiler)->Result<Data>{
    if dts.len()>fdt::MAX_DTS{return Err(EngineError::new("input_limit","DTS exceeds 64 MiB."));}
    let before=storage::snapshot(path)?;
    storage::check(expected,&before)?;
    let converted=compiler.compile(dts.as_bytes(),before.header)?;
    let result=storage::commit(path,expected,&converted.bytes,backup)?;
    Ok(Data::Save { baseline:result.baseline,diagnostics:converted.diagnostics,backup_receipt:result.backup_receipt })
}
fn execute(req: Request) -> Result<Data> {
    match req {
        Request::Open {path,compiler} => open(&path,&compiler),
        Request::Save {path,expected,dts,backup,compiler} => save(&path,&expected,&dts,backup,&compiler),
        Request::CleanupBackup {path,expected,receipt} => Ok(Data::Cleanup {removed:storage::cleanup_backup(&path,&expected,&receipt)?,diagnostics:String::new()}),
        Request::Prepare {compiler,force} => Ok(Data::Prepare {diagnostics:compiler.prepare(force)?}),
        Request::Version => Ok(Data::Version {version:env!("CARGO_PKG_VERSION"),protocol:2}),
    }
}
pub fn respond(request: &[u8]) -> Response {
    let result=serde_json::from_slice(request).map_err(|e|EngineError::new("protocol",format!("Invalid request: {e}"))).and_then(execute);
    match result { Ok(data)=>Response::Ok {ok:true,data},Err(error)=>Response::Err {ok:false,error} }
}
pub fn protocol_error(msg: impl Into<String>) -> Response { Response::Err {ok:false,error:EngineError::new("protocol",msg)} }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::compiler::Conversion;
    use crate::fdt::{fixture,Header};
    use std::fs;
    struct Fake { fail: bool, external: Option<PathBuf> }
    impl Compiler for Fake {
        fn decompile(&self,_:&[u8])->Result<Conversion>{Ok(Conversion{bytes:b"/dts-v1/; / {};".to_vec(),diagnostics:String::new()})}
        fn compile(&self,_:&[u8],h:Header)->Result<Conversion>{
            assert_eq!(h.boot_cpu,2);
            if self.fail {return Err(EngineError::new("dtc_failed","syntax error"))}
            if let Some(p)=&self.external{fs::write(p,fixture(9)).unwrap();}
            Ok(Conversion{bytes:fixture(1),diagnostics:"warning".to_string()})
        }
    }
    fn init()->(tempfile::TempDir,PathBuf){let d=tempfile::tempdir().unwrap();let p=d.path().join("board.dtb");fs::write(&p,fixture(0)).unwrap();(d,p)}
    #[test] fn open_does_not_write(){let (_d,p)=init();let r=open(&p,&Fake{fail:false,external:None}).unwrap();assert!(matches!(r,Data::Open{..}));assert_eq!(fs::read(p).unwrap(),fixture(0));}
    #[test] fn compile_failure_preserves_file(){let (_d,p)=init();let b=storage::snapshot(&p).unwrap();assert!(save(&p,&b.baseline,"bad",true,&Fake{fail:true,external:None}).is_err());assert_eq!(fs::read(p).unwrap(),fixture(0));}
    #[test] fn change_during_compile_is_rejected(){let (_d,p)=init();let b=storage::snapshot(&p).unwrap();let e=save(&p,&b.baseline,"/dts-v1/; / {};",true,&Fake{fail:false,external:Some(p.clone())}).unwrap_err();assert_eq!(e.code,"conflict");assert_eq!(fs::read(p).unwrap(),fixture(9));}
    #[test] fn success_retains_warnings(){let (_d,p)=init();let b=storage::snapshot(&p).unwrap();let r=save(&p,&b.baseline,"/dts-v1/; / {};",true,&Fake{fail:false,external:None}).unwrap();assert!(matches!(r,Data::Save{diagnostics,..} if diagnostics=="warning"));assert_eq!(fs::read(p).unwrap(),fixture(1));}
    #[test] fn protocol_version(){let r=respond(br#"{"op":"version"}"#);assert!(matches!(r,Response::Ok{data:Data::Version{protocol:2,..},..}));}
    #[test] fn malformed_protocol_returns_structured_error(){assert!(matches!(respond(b"not json"),Response::Err{..}));}
}

use crate::error::{EngineError, Result};
use std::{io::{Read, Write}, path::Path, process::{Command, Stdio}, sync::{Arc, atomic::{AtomicBool, Ordering}}, thread, time::{Duration, Instant}};

pub struct Output { pub stdout: Vec<u8>, pub stderr: String, pub success: bool }

fn drain(mut pipe: impl Read, limit: usize, exceeded: Option<Arc<AtomicBool>>) -> std::io::Result<Vec<u8>> {
    let mut data = Vec::new();
    let mut buf = [0u8; 8192];
    loop {
        let n = pipe.read(&mut buf)?;
        if n == 0 { break; }
        let room = limit.saturating_sub(data.len());
        data.extend_from_slice(&buf[..n.min(room)]);
        if n > room {
            if let Some(flag) = &exceeded { flag.store(true, Ordering::Release); }
        }
    }
    Ok(data)
}

pub fn run(program: &str, args: &[String], input: &[u8], timeout: Duration, max_output: usize) -> Result<Output> {
    run_inner(Path::new(program),args,input,timeout,max_output,None)
}

pub fn run_native(program: &Path,args: &[String],cwd: &Path,timeout:Duration,max_output:usize)->Result<Output>{
    run_inner(program,args,b"",timeout,max_output,Some(cwd))
}

fn run_inner(program:&Path,args:&[String],input:&[u8],timeout:Duration,max_output:usize,isolated_cwd:Option<&Path>)->Result<Output>{
    let mut cmd = Command::new(program);
    if let Some(cwd)=isolated_cwd {
        cmd.current_dir(cwd).env_clear().env("HOME",cwd).env("TMPDIR",cwd)
            .env("TMP",cwd).env("TEMP",cwd).env("LC_ALL","C").env("LANG","C");
        // Windows needs the system environment roots. No project PATH, Python,
        // dynamic loader injection variables, or user shell startup is retained.
        #[cfg(windows)]
        for name in ["SystemRoot","WINDIR","SystemDrive"] {
            if let Some(value)=std::env::var_os(name) {cmd.env(name,value);}
        }
    }
    cmd.args(args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
    #[cfg(windows)] {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = cmd.spawn().map_err(|e| {
        let (code,help)=if isolated_cwd.is_some(){("dtc_unavailable","Check the bundled or configured native compiler.")}else{("docker_unavailable","Install/start Docker and check its CLI path.")};
        EngineError::new(code,format!("Cannot launch {}: {e}. {help}",program.display()))
    })?;
    let mut stdin = child.stdin.take().unwrap();
    let stdout = child.stdout.take().unwrap();
    let stderr = child.stderr.take().unwrap();
    let exceeded = Arc::new(AtomicBool::new(false));
    let flag = exceeded.clone();
    let start = Instant::now();
    thread::scope(|scope| {
        let writer = scope.spawn(move || stdin.write_all(input));
        let out = scope.spawn(move || drain(stdout, max_output, Some(flag)));
        let err = scope.spawn(move || drain(stderr, 4 * 1024 * 1024, None));
        let mut failure = None;
        let status = loop {
            if exceeded.load(Ordering::Acquire) {
                failure = Some(("output_limit", "Compiler output exceeds safety limit."));
            } else if start.elapsed() >= timeout {
                failure = Some(("timeout", "Compiler command timed out."));
            }
            if failure.is_some() {
                let _ = child.kill();
                break child.wait();
            }
            match child.try_wait() {
                Ok(Some(status)) => break Ok(status),
                Ok(None) => thread::sleep(Duration::from_millis(20)),
                Err(e) => { let _ = child.kill(); let _ = child.wait(); break Err(e); }
            }
        };
        // Early tool failure may close stdin; process status and diagnostics are authoritative.
        let _ = writer.join();
        let stdout = out.join().map_err(|_| EngineError::new("internal", "stdout reader panicked"))??;
        let stderr = String::from_utf8_lossy(&err.join().map_err(|_| EngineError::new("internal", "stderr reader panicked"))??).into_owned();
        if exceeded.load(Ordering::Acquire) { failure = Some(("output_limit", "Compiler output exceeds safety limit.")); }
        if let Some((code,msg)) = failure { return Err(EngineError::diagnostic(code,msg,stderr)); }
        Ok(Output { stdout, stderr, success: status?.success() })
    })
}

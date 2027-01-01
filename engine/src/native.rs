use crate::{
    compiler::{Compiler, Conversion},
    error::{EngineError, Result},
    fdt::{self, Header, MAX_DTB, MAX_DTS},
    process,
};
use std::{
    env, fs,
    io::Read,
    path::{Component, Path, PathBuf},
    time::Duration,
};

pub struct NativeCompiler {
    executable: PathBuf,
    timeout: Duration,
}

// Resolve the compiler before setting its working directory. A bare system
// command is looked up only in absolute PATH entries, never the project/cwd.
fn resolve(request: &Path, bundled: bool) -> Result<PathBuf> {
    if bundled && !request.is_absolute() {
        return Err(EngineError::new("configuration", "Bundled DTC path must be absolute."));
    }
    let candidates: Vec<PathBuf> = if request.is_absolute() {
        vec![request.to_owned()]
    } else {
        if request.components().count() != 1
            || !matches!(request.components().next(), Some(Component::Normal(_)))
        {
            return Err(EngineError::new(
                "configuration",
                "System DTC must be an absolute path or a bare executable name.",
            ));
        }
        let name = request.as_os_str().to_owned();
        #[cfg(windows)]
        let name = if request.extension().is_none() { let mut n = name; n.push(".exe"); n } else { name };
        env::split_paths(&env::var_os("PATH").unwrap_or_default())
            .filter(|dir| dir.is_absolute())
            .map(|dir| dir.join(&name))
            .collect()
    };
    for candidate in candidates {
        #[cfg(windows)]
        if !candidate.extension().and_then(|x| x.to_str())
            .is_some_and(|x| x.eq_ignore_ascii_case("exe")) {
            continue;
        }
        if let Ok(metadata) = candidate.metadata() {
            if !metadata.is_file() { continue; }
            #[cfg(unix)] {
                use std::os::unix::fs::PermissionsExt;
                if metadata.permissions().mode() & 0o111 == 0 { continue; }
            }
            // Keep the spelling of the executable path, so a system compiler
            // installed with adjacent libraries can preserve its own origin.
            return Ok(candidate);
        }
    }
    Err(EngineError::new("dtc_unavailable",format!(
        "Cannot find an executable DTC at {}. Build the bundled compiler or configure an absolute system dtc path.",
        request.display()
    )))
}

// The decompiled document is self-contained. Reject DTC file-loading directives
// outside quotes/comments before invoking a native process. This is a useful
// defense-in-depth check, not an OS security sandbox.
pub fn check_self_contained(input: &[u8]) -> Result<()> {
    #[derive(PartialEq)] enum State { Normal, Quote(u8), Line, Block }
    let mut state=State::Normal;
    let mut pos=0;
    while pos<input.len() {
        let tail=&input[pos..];
        match state {
            State::Normal => {
                if tail.starts_with(b"//") {state=State::Line;pos+=2;continue;}
                if tail.starts_with(b"/*") {state=State::Block;pos+=2;continue;}
                if input[pos]==b'"' || input[pos]==b'\'' {state=State::Quote(input[pos]);}
                else if tail.starts_with(b"/include/") || tail.starts_with(b"/incbin/") {
                    return Err(EngineError::new("external_input",
                        "External /include/ and /incbin/ files are not supported for native DTB editing. Export the DTS and use your normal BSP build."));
                }
            }
            State::Quote(q) => {
                if input[pos]==b'\\' {pos=(pos+2).min(input.len());continue;}
                if input[pos]==q {state=State::Normal;}
            }
            State::Line => if input[pos]==b'\n' {state=State::Normal;},
            State::Block => if tail.starts_with(b"*/") {state=State::Normal;pos+=2;continue;},
        }
        pos+=1;
    }
    Ok(())
}

impl NativeCompiler {
    pub fn new(executable: &Path, bundled: bool, seconds: u64) -> Result<Self> {
        Ok(Self { executable: resolve(executable, bundled)?, timeout: Duration::from_secs(seconds.clamp(5, 300)) })
    }

    pub fn prepare(&self) -> Result<String> {
        let temp=tempfile::tempdir()?;
        let r=process::run_native(&self.executable,&["-v".into()],temp.path(),self.timeout,1024*1024)?;
        let text=format!("{}{}",String::from_utf8_lossy(&r.stdout),r.stderr);
        if !r.success || !text.to_lowercase().contains("dtc") {
            return Err(EngineError::diagnostic("dtc_unavailable","Configured DTC failed its version check.",text));
        }
        Ok(text)
    }

    fn convert(&self, input: &[u8], from: &str, to: &str, header: Option<Header>, limit: usize) -> Result<Conversion> {
        let dir=tempfile::Builder::new().prefix("dtb-workbench-").tempdir()?;
        // Fixed relative filenames, with a private working directory. This
        // avoids Windows text-mode stdin/stdout corruption and Unicode host
        // pathname problems in C stdio APIs. Rust alone reads/writes the
        // developer's original file.
        let input_name=format!("input.{from}");
        let output_name=format!("output.{to}");
        fs::write(dir.path().join(&input_name),input)?;
        let mut args=vec!["-I".into(),from.into(),"-O".into(),to.into()];
        if let Some(header)=header {
            args.extend(["-V".to_string(),header.version.to_string()]);
            if header.version>=2 {args.extend(["-b".to_string(),header.boot_cpu.to_string()]);}
        }
        args.extend(["-o".into(),output_name.clone(),input_name]);
        let result=process::run_native(&self.executable,&args,dir.path(),self.timeout,4*1024*1024)?;
        if !result.success {
            return Err(EngineError::diagnostic("dtc_failed",
                "Device Tree Compiler rejected the input. Original DTB unchanged.",result.stderr));
        }
        let file=fs::File::open(dir.path().join(output_name))?;
        let meta=file.metadata()?;
        if !meta.is_file()||meta.len()>limit as u64 {
            return Err(EngineError::new("output_limit","Compiler output is missing or exceeds the safety limit."));
        }
        let mut bytes=Vec::new();
        file.take(limit as u64+1).read_to_end(&mut bytes)?;
        if bytes.len()>limit { return Err(EngineError::new("output_limit","Compiler output exceeds the safety limit.")); }
        Ok(Conversion {bytes,diagnostics:result.stderr})
    }
}

impl Compiler for NativeCompiler {
    fn decompile(&self, data:&[u8])->Result<Conversion>{
        fdt::parse(data)?;
        self.convert(data,"dtb","dts",None,MAX_DTS)
    }

    fn compile(&self,dts:&[u8],header:Header)->Result<Conversion>{
        if dts.len()>MAX_DTS {return Err(EngineError::new("input_limit","DTS exceeds 64 MiB."));}
        check_self_contained(dts)?;
        let result=self.convert(dts,"dts","dtb",Some(header),MAX_DTB)?;
        fdt::parse(&result.bytes)?;
        Ok(result)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn forbids_includes() {assert_eq!(check_self_contained(br#"/dts-v1/; /include/ "outside.dtsi""#).unwrap_err().code,"external_input");}
    #[test] fn forbids_incbin() {assert_eq!(check_self_contained(br#"/dts-v1/; / {data = /incbin/("/host/file");};"#).unwrap_err().code,"external_input");}
    #[test] fn comments_and_quotes_are_not_directives() {assert!(check_self_contained(br#"/dts-v1/; /* /include/ */ / { model = "/incbin/"; }; // /include/"#).is_ok());}
    #[test] fn escaped_quote_is_not_a_directive() {assert!(check_self_contained(br#"/ { model = "a\" /incbin/"; };"#).is_ok());}
    #[test] fn relative_executable_is_rejected(){assert!(resolve(Path::new("bin/dtc"),false).is_err());}
    #[test] fn bundled_executable_must_be_absolute(){assert!(resolve(Path::new("dtc"),true).is_err());}
}

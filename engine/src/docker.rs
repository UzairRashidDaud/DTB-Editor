use crate::{compiler::{Compiler, Conversion}, error::{EngineError, Result}, fdt::{self, Header, MAX_DTB, MAX_DTS}, lock, process};
use serde::Deserialize;
use std::{path::PathBuf, time::Duration};
use uuid::Uuid;

const IMAGE: &str = "dtb-workbench-dtc:0.3.0";
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DockerConfig {
    pub executable: String,
    pub docker_dir: PathBuf,
    pub timeout_seconds: u64,
}

fn strings(args: &[&str]) -> Vec<String> { args.iter().map(|s| s.to_string()).collect() }

impl DockerConfig {
    fn run(&self, args: &[String], input: &[u8], timeout: u64, limit: usize) -> Result<process::Output> {
        process::run(&self.executable,args,input,Duration::from_secs(timeout),limit)
    }
    pub fn prepare(&self, force: bool) -> Result<String> {
        if !self.docker_dir.join("Dockerfile").is_file() {
            return Err(EngineError::new("configuration","Bundled Dockerfile was not found."));
        }
        let _lock = lock::acquire("docker-image:dtb-workbench-dtc:0.3.0",Duration::from_secs(600))?;
        if !force {
            let r = self.run(&strings(&["image","inspect",IMAGE]),b"",15,1024*1024)?;
            if r.success { return Ok(String::new()); }
        }
        let mut args = strings(&["build","--tag", IMAGE]);
        args.push(self.docker_dir.to_string_lossy().into_owned());
        let r = self.run(&args,b"",600,4*1024*1024)?;
        let log = format!("{}\n{}",String::from_utf8_lossy(&r.stdout),r.stderr);
        if !r.success { return Err(EngineError::diagnostic("docker_build","Cannot prepare the Docker image. Start Docker with Linux containers, and check internet access for the first build.",log)); }
        Ok(log)
    }
    fn convert(&self, data: &[u8], dtc_args: &[String], limit: usize) -> Result<Conversion> {
        let build_log = self.prepare(false)?;
        let name = format!("dtb-workbench-{}",Uuid::new_v4());
        let mut args = strings(&[
            "run","--rm","--interactive","--name",&name,"--pull","never",
            "--network","none","--read-only","--cap-drop","ALL","--security-opt","no-new-privileges",
            "--pids-limit","32","--memory","512m","--cpus","1","--user","65534:65534","--entrypoint","/usr/bin/dtc",IMAGE,
        ]);
        args.extend_from_slice(dtc_args);
        match self.run(&args,data,self.timeout_seconds.clamp(5,300),limit) {
            Ok(r) if r.success => Ok(Conversion {bytes:r.stdout,diagnostics:r.stderr}),
            other => {
                let _ = self.run(&strings(&["rm","-f",&name]),b"",10,1024*1024);
                match other {
                    Ok(r) => Err(EngineError::diagnostic("dtc_failed","Device Tree Compiler rejected the input. Original DTB unchanged.",format!("{}{}",if build_log.is_empty() {String::new()} else {format!("{build_log}\n")},r.stderr))),
                    Err(e) => Err(e),
                }
            }
        }
    }
}
impl Compiler for DockerConfig {
    fn decompile(&self, data: &[u8]) -> Result<Conversion> {
        fdt::parse(data)?;
        self.convert(data,&strings(&["-I","dtb","-O","dts","-o","-","-"]),MAX_DTS)
    }
    fn compile(&self,dts: &[u8],header: Header) -> Result<Conversion> {
        if dts.len() > MAX_DTS { return Err(EngineError::new("input_limit","DTS exceeds 64 MiB.")); }
        let mut args = strings(&["-I","dts","-O","dtb","-V",&header.version.to_string()]);
        if header.version >= 2 { args.extend(strings(&["-b",&header.boot_cpu.to_string()])); }
        args.extend(strings(&["-o","-","-"]));
        let r=self.convert(dts,&args,MAX_DTB)?;
        fdt::parse(&r.bytes)?;
        Ok(r)
    }
}

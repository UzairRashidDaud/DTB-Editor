use crate::{
    docker::DockerConfig,
    error::{EngineError, Result},
    fdt::Header,
    native::NativeCompiler,
};
use serde::Deserialize;
use std::path::{Path, PathBuf};

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Backend {
    Bundled,
    System,
    Docker,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CompilerConfig {
    pub backend: Backend,
    pub executable: String,
    #[serde(default)]
    pub docker_dir: Option<PathBuf>,
    pub timeout_seconds: u64,
}

pub struct Conversion {
    pub bytes: Vec<u8>,
    pub diagnostics: String,
}

pub trait Compiler {
    fn decompile(&self, data: &[u8]) -> Result<Conversion>;
    fn compile(&self, dts: &[u8], header: Header) -> Result<Conversion>;
}

impl CompilerConfig {
    fn compiler(&self) -> Result<SelectedCompiler> {
        match self.backend {
            Backend::Bundled | Backend::System => Ok(SelectedCompiler::Native(
                NativeCompiler::new(
                    Path::new(&self.executable),
                    matches!(self.backend, Backend::Bundled),
                    self.timeout_seconds,
                )?,
            )),
            Backend::Docker => Ok(SelectedCompiler::Docker(DockerConfig {
                executable: self.executable.clone(),
                docker_dir: self.docker_dir.clone().ok_or_else(|| {
                    EngineError::new("configuration", "Docker backend requires the bundled Dockerfile.")
                })?,
                timeout_seconds: self.timeout_seconds,
            })),
        }
    }

    pub fn prepare(&self, force: bool) -> Result<String> {
        match self.compiler()? {
            SelectedCompiler::Native(c) => c.prepare(),
            SelectedCompiler::Docker(c) => c.prepare(force),
        }
    }
}

enum SelectedCompiler {
    Native(NativeCompiler),
    Docker(DockerConfig),
}

impl Compiler for CompilerConfig {
    fn decompile(&self, data: &[u8]) -> Result<Conversion> {
        match self.compiler()? {
            SelectedCompiler::Native(c) => c.decompile(data),
            SelectedCompiler::Docker(c) => c.decompile(data),
        }
    }
    fn compile(&self, dts: &[u8], header: Header) -> Result<Conversion> {
        match self.compiler()? {
            SelectedCompiler::Native(c) => c.compile(dts, header),
            SelectedCompiler::Docker(c) => c.compile(dts, header),
        }
    }
}

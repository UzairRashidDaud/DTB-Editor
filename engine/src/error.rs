use serde::Serialize;
use std::{fmt, io};

pub type Result<T> = std::result::Result<T, EngineError>;

#[derive(Debug, Serialize)]
pub struct EngineError {
    pub code: &'static str,
    pub message: String,
    pub diagnostics: String,
}

impl EngineError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self { code, message: message.into(), diagnostics: String::new() }
    }

    pub fn diagnostic(code: &'static str, message: impl Into<String>, diagnostics: impl Into<String>) -> Self {
        Self { code, message: message.into(), diagnostics: diagnostics.into() }
    }
}

impl fmt::Display for EngineError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}

impl std::error::Error for EngineError {}
impl From<io::Error> for EngineError {
    fn from(e: io::Error) -> Self { Self::new("io", e.to_string()) }
}

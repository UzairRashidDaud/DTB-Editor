use dtb_engine::{respond, protocol_error, MAX_WIRE};
use std::io::{self, Read, Write};
fn main() {
    if std::env::args().nth(1).as_deref() == Some("--version") {
        println!("dtb-engine {}",env!("CARGO_PKG_VERSION"));
        return;
    }
    let mut request=Vec::new();
    let response=match io::stdin().take(MAX_WIRE as u64+1).read_to_end(&mut request) {
        Ok(_) if request.len()<=MAX_WIRE=>respond(&request),
        Ok(_)=>protocol_error("Request exceeds wire size limit"),
        Err(e)=>protocol_error(e.to_string()),
    };
    // All application errors are structured; nonzero exit indicates transport-level failure.
    if serde_json::to_writer(io::stdout().lock(),&response).is_err() || io::stdout().flush().is_err() {
        std::process::exit(2);
    }
}

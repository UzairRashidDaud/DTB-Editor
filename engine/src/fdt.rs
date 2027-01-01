use crate::error::{EngineError, Result};

pub const MAX_DTB: usize = 32 * 1024 * 1024;
pub const MAX_DTS: usize = 64 * 1024 * 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Header {
    pub version: u32,
    pub boot_cpu: u32,
    pub total_size: usize,
}

fn be(data: &[u8], off: usize) -> u32 {
    u32::from_be_bytes(data[off..off + 4].try_into().unwrap())
}

pub fn parse(data: &[u8]) -> Result<Header> {
    let invalid = |m: &str| EngineError::new("invalid_fdt", m);
    if data.len() < 28 || be(data, 0) != 0xd00dfeed {
        return Err(invalid("Not a flattened device tree: invalid FDT magic."));
    }
    if data.len() > MAX_DTB { return Err(invalid("DTB exceeds 32 MiB safety limit.")); }
    let total_size = be(data, 4) as usize;
    let version = be(data, 20);
    let min = match version {
        1 => 28, 2 => 32, 3 | 16 => 36, 17 => 40,
        _ => return Err(invalid("Unsupported FDT version; supported versions: 1, 2, 3, 16, 17.")),
    };
    if total_size < min || total_size > data.len() {
        return Err(invalid("Truncated or malformed FDT header."));
    }
    if total_size != data.len() {
        return Err(invalid("Data follows the FDT blob. Refusing to edit an appended payload."));
    }
    for offset in [8, 12, 16] {
        let value = be(data, offset) as usize;
        if value < min || value > total_size {
            return Err(invalid("Invalid FDT block offset."));
        }
    }
    if version >= 3 {
        let strings = be(data, 12) as usize;
        let length = be(data, 32) as usize;
        if length > total_size - strings { return Err(invalid("Invalid FDT strings block length.")); }
    }
    if version >= 17 {
        let structure = be(data, 8) as usize;
        let length = be(data, 36) as usize;
        if length > total_size - structure { return Err(invalid("Invalid FDT structure block length.")); }
    }
    Ok(Header { version, boot_cpu: if version >= 2 { be(data, 28) } else { 0 }, total_size })
}

#[cfg(test)]
pub(crate) fn fixture(mark: u8) -> Vec<u8> {
    // Minimal valid version-17 FDT: reserve terminator, root node, END_NODE, END.
    let mut data = vec![0u8; 72];
    for (i, n) in [0xd00dfeedu32, 72, 56, 72, 40, 17, 16, 2, 0, 16].iter().enumerate() {
        data[i*4..i*4+4].copy_from_slice(&n.to_be_bytes());
    }
    data[56..60].copy_from_slice(&1u32.to_be_bytes());
    data[64..68].copy_from_slice(&2u32.to_be_bytes());
    data[68..72].copy_from_slice(&9u32.to_be_bytes());
    data[61] = mark; // root-name padding differs; only header validation is tested here.
    data
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn header_and_boot_cpu() { assert_eq!(parse(&fixture(0)).unwrap(), Header{version:17,boot_cpu:2,total_size:72}); }
    #[test] fn bad_magic() { assert!(parse(b"not a dtb").is_err()); }
    #[test] fn rejects_truncated() { let mut b=fixture(0); b.pop(); assert!(parse(&b).is_err()); }
    #[test] fn rejects_trailing_payload() { let mut b=fixture(0); b.push(42); assert!(parse(&b).is_err()); }
    #[test] fn rejects_bad_offsets() { let mut b=fixture(0); b[8..12].copy_from_slice(&1u32.to_be_bytes()); assert!(parse(&b).is_err()); }
}

"""Verify all six platform VSIXs before aggregating or releasing them."""
import hashlib
import json
import pathlib
import re
import sys
import struct
import xml.etree.ElementTree as ET
import zipfile

TARGETS = {"win32-x64", "win32-arm64", "linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"}
ROOT = pathlib.Path(__file__).resolve().parent.parent

def digest(data):
    return hashlib.sha256(data).hexdigest()

def require(condition, message):
    if not condition:
        raise ValueError(message)

def verify_native(data, target):
    require(len(data) >= 64, f"Truncated native binary for {target}")
    arm = target.endswith("-arm64")
    if target.startswith("linux-"):
        good = data[:6] == b"\x7fELF\x02\x01" and struct.unpack_from("<H", data, 18)[0] == (183 if arm else 62)
    elif target.startswith("win32-"):
        offset = struct.unpack_from("<I", data, 60)[0]
        good = (data[:2] == b"MZ" and offset + 6 <= len(data) and
                data[offset:offset+4] == b"PE\0\0" and
                struct.unpack_from("<H", data, offset+4)[0] == (0xAA64 if arm else 0x8664))
    else:
        good = (data[:4] == b"\xcf\xfa\xed\xfe" and
                struct.unpack_from("<I", data, 4)[0] == (0x0100000C if arm else 0x01000007))
    require(good, f"Wrong native binary format/architecture for {target}")

def main():
    dist = pathlib.Path(sys.argv[1])
    commit = sys.argv[2]
    require(re.fullmatch(r"[a-f0-9]{40}", commit), "Invalid expected DTC commit")
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    expected = {f"dtb-workbench-rust-{target}-{version}.vsix": target for target in TARGETS}
    files = {p.name: p for p in dist.glob("*.vsix")}
    require(files.keys() == expected.keys(), f"Expected exactly six packages; got {sorted(files)}")
    builds = {}
    checksums = []
    for name in sorted(files):
        target = expected[name]
        archive = files[name]
        prefix = f"extension/bin/{target}/"
        suffix = ".exe" if target.startswith("win32-") else ""
        with zipfile.ZipFile(archive) as z:
            require(z.testzip() is None, f"Corrupt ZIP: {name}")
            members = set(z.namelist())
            manifest = ET.fromstring(z.read("extension.vsixmanifest"))
            identity = next(e for e in manifest.iter() if e.tag.split("}")[-1] == "Identity")
            require(identity.attrib.get("TargetPlatform") == target, f"Wrong VSIX platform: {name}")
            require(identity.attrib.get("Version") == version, f"Wrong VSIX version: {name}")
            require(not any(m.startswith("extension/bin/") and not m.startswith(prefix)
                            and not m.endswith("/") for m in members), f"Mixed platform files: {name}")
            verify_native(z.read(prefix + "dtb-engine" + suffix), target)
            require("extension/vendor/build-dtc.cjs" in members, f"Missing DTC build script: {name}")
            info = json.loads(z.read(prefix + "dtc-build.json"))
            require(info["mode"] == "upstream" and info["commit"] == commit and info["target"] == target,
                    f"Wrong DTC provenance: {name}")
            require(info["binary"] == "dtc" + suffix and info["sourceArchive"] == "dtc-source.tar.gz",
                    f"Unexpected DTC file names: {name}")
            verify_native(z.read(prefix + info["binary"]), target)
            require(digest(z.read(prefix + info["binary"])) == info["binarySha256"],
                    f"DTC binary checksum mismatch: {name}")
            require(digest(z.read(prefix + info["sourceArchive"])) == info["sourceSha256"],
                    f"DTC source checksum mismatch: {name}")
            builds[target] = info
        checksums.append(f"{digest(archive.read_bytes())}  {name}")
        print(f"Verified {name}: {info['version']} @ {commit}")
    (dist / "SHA256SUMS.txt").write_text("\n".join(checksums) + "\n", encoding="utf-8")
    (dist / "DTC-BUILD.json").write_text(json.dumps({"extensionVersion":version,"dtcCommit":commit,"targets":builds},indent=2)+"\n", encoding="utf-8")

if __name__ == "__main__":
    main()

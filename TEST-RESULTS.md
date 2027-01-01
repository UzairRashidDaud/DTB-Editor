# DTB Workbench Native 0.3.0 — verification

## Executed on Linux x86-64

- Vendored DTC 1.7.2 built directly from the supplied project source with
  Meson 1.7.2, Ninja 1.11, GCC 14, Flex 2.6.4 and Bison 3.8.2.
- DTC version output: DTC 1.7.2.
- Dynamic dependency inspection: Linux loader and system libc only.
  libfdt was linked into the executable; no libyaml or Python runtime.
- Rust 1.88.0 core tests: **25/25** passed (header validation, backup,
  conflict handling, readonly protection, concurrent writers, directive
  rejection, protocol).
- TypeScript adapter compiled against VS Code 1.90 declarations.
- Node/native tests: **8/8** passed, including actual bundled DTC native
  DTB -> DTS -> DTB roundtrip, boot CPU preservation, backup, compiler
  failure keeping original, cancellation, conflict, system-DTC mode,
  rejected external file-loading directives, missing-DTC error, and
  optional Docker protocol tested with a locally simulated Docker CLI.
- No Docker or Python runtime was used by the native compiler.
- Fresh extraction of the delivered source project: npm ci, npm test (25 Rust and 8 Node tests), and npm run package:staged passed.
- The generated Linux x64 VSIX was inspected, extracted, and its bundled Rust engine successfully invoked the included DTC to report version 1.7.2. Complete corresponding DTC source, license, patch and build script are included in the VSIX.

## Not executed
- Windows and macOS native builds/runtime, Linux ARM64, and Windows ARM64.
  Their source build recipes are included but unverified on physical hosts.
- Live desktop VS Code integration/dirty-state behavior.
- Actual Docker runtime; only test-double protocol coverage for optional Docker.
- VS Code hot-exit, remote SSH/WSL and dev-container scenarios.

The source package includes an OS matrix CI workflow plus desktop VS Code
integration test. This is not a cross-platform certified release.

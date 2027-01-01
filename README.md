# DTB Workbench Native — v0.3.0

A VS Code extension for directly editing Device Tree Blobs. Double-click
a compiled `.dtb`, edit reconstructed DTS in VS Code's native text editor,
and press **Ctrl+S** (macOS: **Cmd+S**) to compile back to the same original
filename. The Rust backend protects the original binary until compilation
and validation succeed.

**Default runtime: bundled native DTC. No Docker, Python, Python virtual
environment, Rust toolchain, Node.js installation or global dtc installation
is required to use the installed VSIX on a compatible desktop host.**
The VS Code extension host already supplies Node.js. Python is only a
build-time dependency of Meson when building DTC from source.

**GitHub Actions:** the automated builds now fetch the latest upstream
DTC main commit once per workflow and build all six native VSIX targets.
See `README-CI.md` for CI, releases and latest-source local builds.
The local offline build still uses the vendored version described below.

The source includes DTC 1.7.2 upstream code, its original license files,
a small build-only patch, the original release archive, Rust application
code, the minimal TypeScript VS Code integration, tests and build scripts.

---

## 1. Architecture

```text
VS Code custom editor (.dtb)
       │
Writable virtual DTS text document
       │   structured JSON through stdin/stdout (no shell)
Native Rust engine
       ├─ resolved target + SHA-256 baseline
       ├─ FDT header validation (read / output)
       ├─ private temporary directory for native DTC input/output
       ├─ selected compiler
       │    ├─ bundled  [default]: native dtc executable
       │    ├─ system   [optional]: installed/custom native dtc
       │    └─ docker   [optional]: isolated Linux dtc container
       └─ check baseline again → backup → atomic file replacement
                     │
                 original DTB
```

The user's workspace is not mounted or passed to the default compiler.
Rust creates a private scratch directory and sends staged, self-contained
input/output filenames to DTC. On Windows this avoids binary pipe text-mode
translation and reduces problems with spaces/Unicode in original paths.
Native compiler stdout/stderr are bounded, subprocess timeouts apply,
and the environment is cleaned. External DTC file-loading directives
(`/include/` and `/incbin/`) outside comments and quoted strings are rejected
in native mode. There is no shell command interpolation.

**Private scratch storage is not an OS security sandbox.** Native DTC runs
with the current user's permissions. Use trusted DTBs/DTS and a trusted
compiler. For stronger isolation, select the optional Docker backend;
it uses a read-only container, no network or project bind mounts,
non-root user and resource bounds. A native compiler bug, for example, is
not contained by a temporary directory or a Python virtual environment.

## 2. Runtime requirements vs build requirements

| Requirement | Install/use prebuilt matching VSIX | Build from this source |
|---|---|---|
| Desktop VS Code 1.90+ | Yes | For debugging and integration testing |
| Node.js 22+ and npm | No separate installation | Yes |
| Rustup + Rust 1.88.0 (pinned) | No | Yes |
| Native system linker | No | Yes |
| C compiler | No | Yes, builds DTC |
| Meson, Ninja, Bison, Flex, M4 | No | Yes, builds DTC |
| Python | No | Meson build-time only |
| Docker | No (unless selecting Docker) | No (unless testing Docker) |
| System DTC | No | No, source is vendored |
| Internet access | No for bundled backend | First Cargo/npm dependency download and tool installation |

The generated binaries match the operating system and CPU architecture of
the **VS Code extension host** (not that of a device tree's target SoC).
Source builds support Linux, Windows, and macOS on x64 or ARM64 where
matching build toolchains are available. Node, Rust and C compiler
architecture must match. If using emulated x64 VS Code on an ARM machine,
build and use an x64 package.

## 3. Build on Linux (Debian / Ubuntu)

Open a terminal. Instructions apply to Linux x64 and ARM64 with matching
machine toolchains; Ubuntu 22.04/24.04 or comparable distros are recommended.

### 3.1 System dependencies

```bash
sudo apt update
sudo apt install -y build-essential git curl ca-certificates \
    python3 meson ninja-build pkg-config flex bison m4
```

No `libyaml-dev`, Python DTC bindings or SWIG are needed: the native build
explicitly disables YAML and Python bindings.

Install **Node.js 22 LTS or later** (including npm) for the architecture of
your host, from https://nodejs.org/en/download or your preferred Node version
manager. The default Ubuntu distribution's Node.js may be too old.

Install Rust via https://rustup.rs/ or, if Rustup is already present,
ensure the toolchain is installed:

```bash
rustup toolchain install 1.88.0 --profile minimal
```

After a fresh Rustup installation, reload the terminal or run
`source "$HOME/.cargo/env"`. Verify:

```bash
node --version
npm --version
rustc --version
cargo --version
rustc -vV
node -p 'process.arch'
meson --version
ninja --version
flex --version
bison --version
cc --version
```

### 3.2 Build, test and package

Extract the source ZIP, then in the top-level directory:

```bash
cd dtb-workbench-native
npm ci
npm run build
npm test
npm run package:staged
```

The staged compiler and engine will be in `bin/linux-x64/` or
`bin/linux-arm64/`. The VSIX will be named:

```text
dtb-workbench-rust-linux-x64-0.3.0.vsix
# or
dtb-workbench-rust-linux-arm64-0.3.0.vsix
```

For a simple end-to-end build without explicit tests:

```bash
npm ci
npm run package
```

Inspect DTC runtime dependencies (optional):

```bash
ldd bin/linux-x64/dtc
```

The native build links libfdt statically and uses system libc. For a fully
static DTC on Linux, where the static system C libraries are available,
run `DTC_STATIC=1 npm run build:dtc`. The Rust build normally uses the
host Rust target; for wider binary compatibility, build on the oldest
target Linux distribution or use a suitable musl cross toolchain and
stage the resulting Rust binary. This README's ordinary build targets
the local host.

## 4. Build on Windows (x64 or ARM64)

Run these instructions using native Windows tools, not WSL if building a
Windows VSIX. The Rust engine uses the normal MSVC host toolchain; the
separately built DTC executable uses MSYS2's native MinGW C toolchain.
This avoids requiring MSYS2 on the end user's machine once the binaries
are packaged.

### 4.1 Install native Windows prerequisites

1. Install **Node.js 22 LTS or newer** matching VS Code's architecture
   (https://nodejs.org/en/download).
2. Install **Visual Studio 2022 Build Tools** from
   https://visualstudio.microsoft.com/downloads/. Select **Desktop
   development with C++**, the MSVC compiler, and Windows SDK. For a
   native ARM64 build select ARM64 C++ build tools as well.
3. Install Rustup from https://rustup.rs/ and use the native MSVC target.
   For x64 the Rust host triple must be `x86_64-pc-windows-msvc`; for
   ARM64 it must be `aarch64-pc-windows-msvc`.
4. Install MSYS2 from https://www.msys2.org/ (default install
   `C:\msys64`). Windows on ARM users can use the CLANGARM64 environment.

### 4.2 Install DTC build dependencies

Open **MSYS2 UCRT64** for x64, or **MSYS2 CLANGARM64** for ARM64.

Update MSYS2 packages; follow the prompt to close and reopen the terminal
if required, and repeat until the update completes:

```bash
pacman -Syu
```

For **Windows x64 / UCRT64**:

```bash
pacman -S --needed bison flex m4 \
    mingw-w64-ucrt-x86_64-gcc \
    mingw-w64-ucrt-x86_64-meson \
    mingw-w64-ucrt-x86_64-ninja \
    mingw-w64-ucrt-x86_64-pkgconf
```

For **Windows ARM64 / CLANGARM64**:

```bash
pacman -S --needed bison flex m4 \
    mingw-w64-clang-aarch64-clang \
    mingw-w64-clang-aarch64-meson \
    mingw-w64-clang-aarch64-ninja \
    mingw-w64-clang-aarch64-pkgconf
```

Meson's package installs its interpreter dependencies. The MSYS2 packages
are for the developer's build system, not runtime requirements of the
packaged extension. The DTC build statically links libfdt and requests
static MinGW runtime linking.

### 4.3 Build from Developer PowerShell

Open **Developer PowerShell for VS 2022** or the matching x64/ARM64
Native Tools Command Prompt with PowerShell. Use the correct architecture
for your installed Node and Rust host. Run the following PowerShell commands.

```powershell
rustup toolchain install 1.88.0 --profile minimal
node --version
npm --version
node -p "process.arch"
rustc -vV
cargo --version
```

Configure the compiler for the appropriate MSYS2 environment:

**x64:**

```powershell
$env:Path = "$env:Path;C:\msys64\ucrt64\bin;C:\msys64\usr\bin"
$env:CC = "C:/msys64/ucrt64/bin/gcc.exe"
$env:MESON = "C:/msys64/ucrt64/bin/meson.exe"
```

**ARM64:**

```powershell
$env:Path = "$env:Path;C:\msys64\clangarm64\bin;C:\msys64\usr\bin"
$env:CC = "C:/msys64/clangarm64/bin/clang.exe"
$env:MESON = "C:/msys64/clangarm64/bin/meson.exe"
```

Use your actual MSYS2 installation location if different. Append these
paths after the Visual Studio developer paths, so an MSYS2 GNU `link.exe`
cannot take precedence over the MSVC `link.exe` used by Rust. CC is
explicitly selected for the C-only DTC build.

Verify tools:

```powershell
& $env:MESON --version
& $env:CC --version
ninja --version
flex --version
bison --version
where.exe link
```

Extract the source ZIP and use the project directory:

```powershell
cd C:\path\to\dtb-workbench-native
npm.cmd ci
npm.cmd run build
npm.cmd test
npm.cmd run package:staged
```

`npm.cmd` also works when PowerShell's script execution policy blocks
`npm.ps1`; no policy change is required.

Output:

```text
dtb-workbench-rust-win32-x64-0.3.0.vsix
# or
dtb-workbench-rust-win32-arm64-0.3.0.vsix
```

If a native Meson tool cannot find the MSYS2 generators in PowerShell,
build just DTC inside the matching MSYS2 shell:

```bash
cd /c/path/to/dtb-workbench-native
# Make native Windows Node available if it is not already on PATH:
export PATH="$PATH:/c/Program Files/nodejs"
npm run build:dtc
```

Then return to Developer PowerShell for
`npm.cmd run build:engine`, `npm.cmd run compile`,
`cargo test --workspace --locked`, the Node tests, and
`npm.cmd run package:staged`. Avoid building the MSVC Rust engine from
an MSYS2 shell with GNU link.exe taking precedence.

## 5. Build on macOS (Intel or Apple Silicon)

### 5.1 Install dependencies

Open Terminal and install Apple Xcode Command Line Tools:

```bash
xcode-select --install
```

Install Homebrew from https://brew.sh/ if needed. On Apple Silicon use the
native ARM64 Homebrew environment unless intentionally building x64 under
Rosetta. For an Intel build use matching x64 tools.

```bash
brew install node@22 meson ninja bison flex pkgconf m4
export PATH="$(brew --prefix node@22)/bin:$(brew --prefix bison)/bin:$(brew --prefix flex)/bin:$PATH"
```

The PATH entries are important: Apple's built-in Flex/Bison versions may
be older than the versions installed by Homebrew.

Install Rustup via https://rustup.rs/; once it is installed:

```bash
rustup toolchain install 1.88.0 --profile minimal
node --version
npm --version
node -p 'process.arch'
rustc -vV
meson --version
ninja --version
bison --version
flex --version
clang --version
```

For Apple Silicon, Node should return `arm64` and Rust's host should be
`aarch64-apple-darwin`. Intel uses `x64` and
`x86_64-apple-darwin`.

### 5.2 Build and package

```bash
cd /path/to/dtb-workbench-native
npm ci
npm run build
npm test
npm run package:staged
```

Output:

```text
dtb-workbench-rust-darwin-arm64-0.3.0.vsix
# or
dtb-workbench-rust-darwin-x64-0.3.0.vsix
```

The vendored DTC's libfdt is built as a static library, while macOS system
libraries are linked normally. macOS does not support a completely static
system executable. For public distribution, verify signing/notarization
and platform trust requirements for your chosen delivery channel.

## 6. Install and use the generated VSIX

1. Open VS Code.
2. Select the Extensions panel, then **… → Install from VSIX…**.
3. Select the VSIX produced for your host platform.
4. Open a **trusted** workspace containing a copy of `examples/example.dtb`.
5. Double-click the DTB. If another extension is registered, use
   **Open With… → DTB Workbench (decompile to DTS)** and set it as the
   default if desired.
6. Edit a property (e.g. the model string), press Ctrl+S or Cmd+S.
7. The original DTB is replaced only on successful validation; a one-time
   `.dtb.bak` file is created next to the resolved target by default.
   Opening alone does not create a backup. The `.dtb.dts` editor is a virtual
   document, not the backup file. After successful save and clean closure
   of the last editor tab, only a backup created by that session is removed.
   Existing backups, modified backups, failed saves, discarded edits and
   interrupted sessions are preserved for recovery.
   Failed compilation preserves the original and keeps edits dirty.

Or install using the VS Code CLI, replacing the filename with the generated
platform-specific VSIX:

```bash
code --install-extension dtb-workbench-rust-linux-x64-0.3.0.vsix
```

**Required companion:** VS Code installs Silicon Blade's Device Tree Editor
(`SiliconBlade.dtb-editor`) as a Marketplace extension dependency if it is not
already installed. Initial installation requires Marketplace access (or a
compatible manually installed copy of the companion for offline environments).
Use a VS Code version compatible with both extensions. DTB Workbench continues
using its Rust engine and bundled DTC; the companion's preview compatibility
with the virtual document scheme is not guaranteed. Export DTS for a normal
file-based preview if needed.

No additional DTC installation or network access is needed to open and
save standalone DTBs using the bundled compiler after both extensions are installed.

## 7. Compiler backend configuration

Open VS Code Settings and search for "DTB Workbench". Default:

```json
{
  "dtbWorkbench.compilerBackend": "bundled",
  "dtbWorkbench.dtcPath": "",
  "dtbWorkbench.dockerExecutable": "docker",
  "dtbWorkbench.saveMode": "automatic",
  "dtbWorkbench.createBackup": true,
  "dtbWorkbench.conversionTimeoutSeconds": 60
}
```

Use `"confirm"` as saveMode if you want a prompt before recompilation.
If Auto Save is enabled in VS Code it can also trigger compilation; disable
Auto Save for a strictly manual Ctrl+S flow.

### System DTC (optional)

Obtain a trusted native compiler compatible with your OS from a package
manager or your BSP toolchain. On Ubuntu: `sudo apt install device-tree-compiler`;
macOS: `brew install dtc`. On Windows MSYS2 UCRT64:
`pacman -S mingw-w64-ucrt-x86_64-dtc` (ARM64:
`mingw-w64-clang-aarch64-dtc`).

```json
{
  "dtbWorkbench.compilerBackend": "system",
  "dtbWorkbench.dtcPath": "/usr/bin/dtc"
}
```

Windows example:

```json
{
  "dtbWorkbench.compilerBackend": "system",
  "dtbWorkbench.dtcPath": "C:\\msys64\\ucrt64\\bin\\dtc.exe"
}
```

Empty dtcPath means `dtc` from the extension host's absolute PATH entries.
Relative compiler paths are rejected, and settings controlling executable
selection are machine-scoped to prevent a workspace from selecting its
own executable. The native compiler's child environment excludes user
loader-injection variables; if a toolchain DTC requires a special library
search variable, prefer its self-contained/RPATH build or the bundled DTC.

### Docker (optional)

```json
{
  "dtbWorkbench.compilerBackend": "docker",
  "dtbWorkbench.dockerExecutable": "docker"
}
```

Docker must run Linux containers. The extension automatically prepares
the image on first use or when you run the Check Compiler Backend command.
The Docker image uses the distro-provided DTC; unlike the bundled source
build its distro packages are not pinned to a specific DTC version.
Native mode never probes, downloads or starts Docker.

Commands:

- **DTB Workbench: Open DTB as Editable DTS**
- **DTB Workbench: Export Current DTS** — physical DTS export, including edits.
- **DTB Workbench: Reload from Original DTB** — after an external build changed it.
- **DTB Workbench: Check Compiler Backend** — version check for native DTC,
  prepare/rebuild image for Docker.
- **DTB Workbench: Show Compiler Output**

## 8. Build script reference

| Command | Description |
|---|---|
| `npm ci` | Restore locked Node development dependencies |
| `npm run build:engine` | Cargo release build, stage matching native Rust binary |
| `npm run build:dtc` | Meson/Ninja build vendored DTC, or exact upstream DTC when selected, and stage it |
| `npm run compile` | Compile TypeScript adapter |
| `npm run build` | Build both executables and adapter |
| `npm test` | Build, run Rust tests and native compiler roundtrip tests |
| `npm run package` | Build both binaries and produce host-specific VSIX |
| `npm run package:staged` | Package already staged executables with architecture checks |
| `npm run test:integration` | Real desktop VS Code integration using bundled DTC |

The package includes DTC's upstream license notices and corresponding source. CI packages the exact upstream Git archive and build provenance; offline packages include the original vendored archive, patch and build script.
The Rust/application publisher and redistribution license remain unset
for you to choose before commercial/marketplace distribution.

### Universal VSIX assembly

Build natively on each target and collect the six binary pairs into a
single project's `bin/` tree:

```text
bin/linux-x64/{dtb-engine,dtc}
bin/linux-arm64/{dtb-engine,dtc}
bin/win32-x64/{dtb-engine.exe,dtc.exe}
bin/win32-arm64/{dtb-engine.exe,dtc.exe}
bin/darwin-x64/{dtb-engine,dtc}
bin/darwin-arm64/{dtb-engine,dtc}
```

On an assembly host with Node and the project source:

```bash
npm ci
npm run package:staged -- --universal
```

The packaging script refuses missing pairs and rejects mismatched binary
architectures. It also supports an explicit previously staged platform, e.g.
`npm run package:staged -- --target win32-x64`.
Unix engine and compiler files must have execute permission.

## 9. Source tree and debugging

```text
dtb-workbench-native/
├── Cargo.toml, Cargo.lock, rust-toolchain.toml
├── engine/src/
│   ├── main.rs           # protocol executable
│   ├── lib.rs            # open/save operations
│   ├── compiler.rs       # backend selection
│   ├── native.rs         # private scratch + native DTC process
│   ├── docker.rs         # optional Docker backend
│   ├── fdt.rs            # FDT header validation
│   ├── storage.rs        # snapshot / backup / atomic write
│   ├── process.rs        # bounded process IO / timeout
│   ├── lock.rs           # cooperating writer locks
│   └── error.rs
├── src/
│   ├── engine.ts         # Rust JSON bridge and editor text cache
│   └── extension.ts      # VS Code UI and virtual filesystem
├── vendor/
│   ├── dtc/              # patched vendored upstream DTC source
│   ├── dtc-1.7.2.tar.xz  # original upstream full source
│   ├── dtc-workbench.patch
│   ├── build-dtc.cjs
│   └── README.md
├── scripts/              # native engine build and VSIX packaging
├── docker/Dockerfile     # optional only
├── examples/             # real sample DTS and DTB
├── tests/                # Rust/Node, desktop integration
├── .github/workflows/ci.yml
└── README.md
```

Open the project in VS Code after `npm ci`; press F5 using the provided
launch configuration to build and open the Extension Development Host.
On Windows ensure the debugger host inherits selected MSVC and MSYS2
build environment (open VS Code from configured Developer PowerShell).

For the integration test use `npm run test:integration`. The test downloads
a stable VS Code test instance, installs the required Silicon Blade dependency
in an isolated test profile and opens a real editable DTB through the custom
editor, modifies it, saves, validates result and checks compiler failure.
No Docker is required. For headless Linux install Xvfb and run
`xvfb-run -a npm run test:integration`.

The CI workflow builds the six native OS/architecture targets from one upstream
DTC commit, runs desktop integration on the Linux x64 runner, verifies the
aggregated VSIXs and publishes version tags. See README-CI.md for details.

## 10. Troubleshooting

| Symptom | Action |
|---|---|
| `cargo` / `rustc` not found | Install Rustup; reload shell / update PATH |
| `node` is too old | Install Node 22+ matching VS Code's architecture |
| Meson or Ninja not found | Install the dependency packages in your OS section |
| Flex/Bison fails | Confirm versions and M4; macOS prepend Homebrew bins; Windows use MSYS2 generators |
| Windows Rust linker error | Use matching Developer PowerShell; ensure MSVC's link.exe precedes MSYS2's |
| Windows DTC compiler missing | Set CC and MESON to actual MSYS2 native compiler paths |
| Stale DTC build config after changing CC | Delete only generated `build-dtc/<target>`, then run build:dtc |
| Packaging rejects architecture | Use matching Node, Rust host and native C compiler; stage correct binaries |
| Original DTB changed | Export current DTS, reload original DTB, merge, save |
| DTC missing at runtime | Reinstall matching VSIX; run Check Compiler Backend |
| Native DTC dynamic loader error | Build/package on the target OS/compatible baseline; use self-contained DTC |
| Invalid DTS | Inspect Problems/DTB Workbench output; original DTB unchanged |
| Docker not found | Select bundled backend (default) or install Docker only if needed |

## 11. Limitations and release verification

- Decompilation reconstructs an equivalent tree, not the original DTS source
  comments, macros, includes or original formatting. DTC recompilation can
  change the binary layout/padding; signed images, FIT rebuild pipelines,
  compressed or appended vendor payloads and DTBO editing are outside scope.
- Native compiler mode supports self-contained DTS only. Host include/incbin
  access is intentionally rejected. The optional Docker backend does not
  mount local source directories. For source hierarchies and preprocessors
  use your normal Yocto/BSP build.
- A valid DTB can still be incorrect for actual hardware. Verify memory,
  peripheral, interrupt and CPU topology changes on the intended target.
- Atomic rename changes inode/file identity; special file metadata (owner,
  ACLs, hardlinks, extended attributes) may not be preserved. Cooperating
  engine writers are locked; unrelated external writers can still race the
  last hash-check/rename interval.
- 32 MiB DTB and 64 MiB DTS limits. Native staged files are size-checked
  after compilation; this is not an OS resource sandbox.
- Browser VS Code and virtual non-file workspaces are unsupported.
  Hot-exit and remote-host workflows are not fully verified.
- See TEST-RESULTS.md for actual test coverage. These are source build
  instructions for all described platforms, not a claim that all hosts have
  been runtime-certified. Native Windows/macOS build steps and desktop CI
  should be verified before public release.

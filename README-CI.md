# DTB Workbench — Multi-platform GitHub Actions and latest upstream DTC

This is a drop-in update for the DTB Workbench Native v0.3.0 source layout.
It modifies the existing workflow rather than adding a competing workflow.
It does not change the Rust engine, extension manifest, package-lock.json,
Cargo.lock, or your existing vendored offline DTC source.

## Install the update

1. In your local DTB-Editor Git checkout, run `git status` and commit any
   changes you intend to keep before extracting the update.
2. Extract the update ZIP **into the root of DTB-Editor**, merging directories
   and replacing the listed files. Inspect `git diff` before committing.
   This update is based on the originally supplied v0.3.0 source, not a
   verified clone of your live repository; keep any unrelated local edits.
3. The ZIP includes a replacement `.github/workflows/ci.yml`, build and
   packaging scripts, a verification script, the adjusted test, and docs.

PowerShell example (execute from your local repo; edit ZIP path if needed):

```powershell
git status
Expand-Archive -Path "$HOME\Downloads\DTB-Editor-GitHub-Actions-update.zip" -DestinationPath . -Force
git diff
git add .github/workflows/ci.yml vendor/build-dtc.cjs vendor/README.md scripts/package.cjs scripts/verify-ci-vsix.py tests/engine.test.cjs README.md README-CI.md THIRD-PARTY-NOTICES.txt
git commit -m "Build native VSIX matrix from latest upstream DTC"
git push origin main
```

If you use a feature branch, push that branch and open a PR to main instead.

## What runs

| Target | Runner | C compiler |
|---|---|---|
| win32-x64 | windows-2025 | MSYS2 UCRT64 GCC |
| win32-arm64 | windows-11-arm | MSYS2 CLANGARM64 Clang |
| linux-x64 | ubuntu-22.04 | GCC |
| linux-arm64 | ubuntu-22.04-arm | GCC |
| darwin-x64 | macos-15-intel | Apple Clang |
| darwin-arm64 | macos-15 | Apple Clang |

These are the six targets already supported by the project. Linux ARMhf,
Alpine/musl hosts (e.g. some dev containers) and VS Code for the Web require
additional implementation/toolchain support and are not claimed to work.

The workflow runs on pushes to main, pull requests to main, manual requests,
pushes of v* version tags, and daily at 03:27 UTC (08:27 Pakistan time).
GitHub schedules can be delayed and may be disabled for inactive public repos.

1. Resolve https://github.com/dgibson/dtc refs/heads/main to one Git SHA.
   You can override this with a specific commit via the manual workflow input.
2. Each runner checks out the exact SHA, installs native build dependencies,
   builds Rust using the pinned 1.88.0 toolchain, and builds DTC with Meson.
3. Run Rust and Node tests, including the exact DTC version and DTB roundtrip
   checks, including deletion of session-owned backups on clean close.
   Run desktop VS Code integration on Linux x64 after uploading its
   single-platform package. The integration test installs the required
   SiliconBlade.dtb-editor dependency in an isolated VS Code profile;
   this step needs Marketplace access.
4. Package using `vsce package --target <target>` via the existing wrapper.
   Include only the appropriate native engine and compiler and their
   platform-specific DTC source and provenance.
5. Verify all six VSIX files: filenames, manifest platforms, version,
   executable architecture, exact shared upstream SHA, and binary/source
   archive SHA-256. Upload one combined artifact with checksums.
6. For version tags only, publish a GitHub Release after verification.
   The release is first created as a draft then made public. No Marketplace
   publish is configured and no personal token is needed for GitHub Releases.

Each job uses read-only repository permissions and doesn't retain checkout
credentials. Only the final release job can write repository contents.
Moving upstream main is deliberately used, so upstream regressions can
break CI. The workflow does not silently substitute an older compiler. The
recorded SHA allows the same source to be selected again, though toolchain
updates mean this is not a bit-for-bit reproducible build guarantee.

## Start and download a build

On GitHub, go to **Actions → Build DTB Workbench VSIX**. Select **Run workflow**,
then main. Leave dtc_commit empty to fetch latest main; alternatively enter a
full known-good upstream commit SHA. Open the resulting run to see all six
jobs. Download a single target's artifact, or the combined
`dtb-workbench-all-platforms` artifact after all checks succeed (30-day
retention). Extract the downloaded artifact ZIP to get the VSIXs.

The existing baseline workflow's red X doesn't identify the underlying
failure; inspect its failing step logs if needed. This update replaces that
workflow, but only an actual GitHub run can establish the new matrix status.

## Publish a GitHub Release

After a successful main build, push a tag matching package.json:

```powershell
git tag -a v0.3.0 -m "DTB Workbench 0.3.0"
git push origin v0.3.0
```

The workflow builds again from the tagged source and latest DTC main at
resolution time. It publishes all six VSIXs plus SHA256SUMS.txt and
DTC-BUILD.json on the GitHub Releases page only after all checks pass.
If an older tag or release already exists, do not overwrite it; use a new
version. For future releases keep package.json, package-lock.json,
engine/Cargo.toml and Cargo.lock versions synchronized (and run tests).
A failed upload may leave a draft; inspect it before retrying publication.

No Marketplace publishing credentials are needed. If organizational policy
denies actions or write permissions for releases, allow the workflow and
the narrowly scoped release job in Settings → Actions → General.

## Local build from latest DTC source

Use the prerequisites in the main README, including Flex and Bison.
PowerShell:

```powershell
$env:Path = "$env:Path;C:\msys64\ucrt64\bin;C:\msys64\usr\bin"
$env:CC = "C:/msys64/ucrt64/bin/gcc.exe"
$env:DTC_UPSTREAM = "1"
npm ci
npm run build
cargo test --workspace --locked
node --test tests/engine.test.cjs tests/docker-shim.test.cjs
npm run package:staged
```

For Windows ARM64, use CLANGARM64 and native ARM64 Node and Rust as documented
in the main README. On Linux/macOS replace the first three lines with:

```bash
export DTC_UPSTREAM=1
```

To rebuild a particular DTC commit, set DTC_COMMIT to its full 40-character
Git SHA instead of relying on the moving main branch. A previously cached
clean checkout can be reused without fetching if that SHA is already present.

Local builds with neither DTC_COMMIT nor DTC_UPSTREAM set deliberately remain
offline-compatible using vendored DTC 1.7.2. Clear those variables to use the
offline fallback; the new package script expects the new build metadata, so
rebuild DTC once before packaging old staged binaries.

Upstream checkouts live in ignored build-dtc/upstream/<sha>/ directories.
Upstream Meson output is separated by target and commit. Delete build-dtc/
and bin/ to clean generated files (this also removes the local source cache).
The extension itself does not fetch or build DTC at end-user runtime.

## Source and provenance in packages

Every CI VSIX includes its own correct Rust engine, DTC executable,
dtc-build.json and dtc-source.tar.gz under bin/<target>/, plus
vendor/build-dtc.cjs. The archive is generated from the exact upstream commit
and contains the upstream source and license notices; the JSON records
the Meson arguments and hashes. The offline vendored files are omitted
from these upstream VSIXs and remain in your Git repository for offline builds.

Latest main uses Meson's static library selection; Windows additionally
requests static linking. Older compatible upstream sources exposing the
static-build option use that option. Linux/macOS retain normal system
libraries. The native integration tests diagnose missing DLLs or runtime
libraries. For an extracted source archive, run Meson setup with the options
in dtc-build.json and then Meson compile targeting dtc.

## Verification at delivery

Workflow YAML and code syntax were checked locally. A local Git fixture and
simulated Meson invocation exercised the fetch, source archive, build
metadata, and VSIX packaging path with the previously compiled real Linux
DTB engine and DTC 1.7.2; all eight existing Node/native tests passed and
the resulting Linux VSIX contents and hashes were inspected. The aggregate
verifier accepted a synthetic complete six-target matrix and rejected an
incomplete one. These synthetic packages are test fixtures, not distributable
VSIXs. Direct GitHub
Git access from the current environment was unavailable, so neither a real
latest-main rebuild nor the six hosted runner builds (including live VS Code
integration) was verified here. Run the workflow on GitHub to validate.

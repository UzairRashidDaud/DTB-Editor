# Device Tree Compiler (DTC)

GitHub Actions resolves the main branch of https://github.com/dgibson/dtc
to a single full Git commit for the entire build matrix. Each runner
checks out and builds that exact commit using Meson/Ninja. The build
does not download a precompiled executable from a moving workflow artifact.

The existing vendored DTC 1.7.2 remains the default for offline local builds.
Set DTC_UPSTREAM=1 to build latest upstream main locally, or set DTC_COMMIT
to an exact full Git SHA. See README-CI.md for commands.

Every upstream platform package includes its exact source archive (from
git archive, with upstream license files), compiler hash, source archive
hash, source commit, version output and Meson flags in bin/<target>/.
The upstream source tree is not modified. The Windows build requests a
static executable; libfdt is selected via Meson's static-library option
on modern upstream. Linux/macOS may still use system C libraries.

The original offline DTC 1.7.2 tarball was obtained from
https://www.kernel.org/pub/software/utils/dtc/dtc-1.7.2.tar.xz
(SHA-256: 92d8ca769805ae1f176204230438fe52808f4e1c7944053c9eec0e649b237539).
Its corresponding patched source, original archive, patch and license
notices remain in vendor/ and are included in offline VSIXs. Upstream
VSIXs exclude those older sources to avoid confusion.

DTC is a separately invoked GPL-licensed program. Retain its notices and
corresponding source when redistributing binaries. No Docker or Python
runtime is required to use the bundled executable.

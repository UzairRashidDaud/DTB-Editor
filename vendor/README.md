# Vendored Device Tree Compiler

Unmodified source release baseline: dtc 1.7.2 from
https://www.kernel.org/pub/software/utils/dtc/dtc-1.7.2.tar.xz

Retrieved tarball SHA-256:
92d8ca769805ae1f176204230438fe52808f4e1c7944053c9eec0e649b237539

Upstream source code and its license terms are in `dtc/` (see GPL,
BSD-2-Clause, README.license and SPDX tags). DTB Workbench makes only two
build-system adjustments, documented in `dtc-workbench.patch`:

- Stable release version string, rather than accidentally discovering the
  enclosing extension Git repository's tag.
- Static libfdt selection when Meson's default library choice is static;
  this avoids a separate libfdt runtime dependency on macOS/Linux without
  requiring a fully static system executable.

The build disables YAML, Python bindings, Valgrind and upstream tests
because this tool only needs the standalone DTS/DTB compiler. The extension
tests exercise the resulting compiler.

This is a separately invoked GPL-licensed program. The original DTC
copyright and license notices are retained. A redistribution of a built
extension that includes dtc must also satisfy applicable DTC source and
license obligations; the package carries this corresponding vendored
source and its build script. This project does not grant permissions beyond
the upstream license terms.

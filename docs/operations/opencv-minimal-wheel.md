# Minimal OpenCV wheel

US-206 detects shots with PySceneDetect, which needs OpenCV in the AI worker. The OpenCV wheel on PyPI cannot be shipped, so `tools/opencv-minimal/` builds a smaller one from the PyPI source distribution.

The recipe builds and checks the wheel. It does not publish it, and nothing installs it yet.

## Why not the PyPI wheel

The review covered `opencv-python-headless` 5.1.0.95, manylinux_2_28 x86_64.

- **OpenSSL 1.1.1w is statically linked into its FFmpeg.** NVD lists Critical and High CVEs for that version. The other 5.1.0.95 Linux wheels and the two 4.14.0.94 x86_64 wheels that were checked also carry OpenSSL 1.1.1, and there is no newer release.
- **Scanners do not show it.** pip-audit reports nothing, and the wheel's own SBOM does not mention OpenSSL.
- **It contains Intel IPP**, which is proprietary, and a second copy of FFmpeg under the LGPL.
- **Its licence file is wrong.** It describes another IPP version and omits some bundled libraries.

PySceneDetect uses OpenCV for pixel operations only. It needs `videoio` just to import, so every external video backend is off.

## The recipe

| File                                                       | Purpose                                                               |
| ---------------------------------------------------------- | --------------------------------------------------------------------- |
| `recipe.json`                                              | Source URL and SHA-256, toolchain versions, target, size limits       |
| `cmake-args.txt`                                           | Modules and features. RPATH is off and the system zlib is required    |
| `build-requirements.txt`, `qualify-requirements.txt`       | Hashed Python packages for the build and for the test runtime         |
| `Dockerfile`                                               | Pinned images and Debian packages from a dated archive snapshot       |
| `fetch.py`                                                 | Downloads and verifies the inputs. The only build step with a network |
| `build.py`                                                 | Compiles with the network off and a cleared environment               |
| `components.json`, `notices.py`, `THIRD_PARTY_NOTICES.txt` | Compiled third-party code and its licence texts                       |
| `probe.py`, `qualify.py`                                   | Checks on the finished wheel                                          |
| `sbom.py`                                                  | CycloneDX SBOM                                                        |
| `audit_builder.py`, `builder-findings.json`                | Vulnerabilities in the build tools                                    |

It lives under `tools/`, outside the worker, so a recipe change does not rebuild the worker image or invalidate worker checks.

**Target.** linux/amd64 with Python 3.11, on the image the AI worker uses (Debian trixie, glibc 2.41). A wheel built there may not load on a host with an older glibc. The qualification report states the minimum. No other target is built.

**Isolation.** The source distribution pins setuptools 59.2.0, which has known vulnerabilities. It and the compiler exist only in the builder stages. The wheel is then installed in a fresh stage without either.

## Qualification

`.github/workflows/opencv-minimal.yml` runs when the recipe or the workflow changes, or by hand. It is not a required check. It fails unless all of these hold:

- the wheel came from the pinned source, flags and toolchain;
- it links to the expected system libraries only, with no RPATH or RUNPATH, and needs no newer glibc than the target has;
- it contains no OpenSSL, IPP, FFmpeg or bundled zlib, and imports no network, loader or process functions;
- OpenCV reports the expected modules, and only the built-in `CV_IMAGES` and `CV_MJPEG` video backends;
- PySceneDetect's content and adaptive detectors both find the known cuts in a synthetic sequence;
- the test runtime has only the expected packages and no compiler;
- the wheel and its unpacked size are under the limits;
- every copyright line in the files the compiler opened belongs to a listed component, and the wheel carries the matching notice file;
- the build tools have no finding beyond those in `builder-findings.json`.

The run keeps the wheel, the JSON reports and the SBOM for 7 days.

## Open: setuptools

`builder-findings.json` records five findings in setuptools 59.2.0: three High, one Medium, one Low. None is Critical. The affected code (package index downloads, macOS sdists, Windows installs) is not used here, and the compile step has no network. That is not a fix. They stay open and block promotion of the wheel until they are resolved or the Owner decides.

A trial with setuptools 84.1.0, which has none of these findings, compiled and passed every check on the binary. It moves the licence files inside the wheel and changes the spelling of the package name in the metadata, so two checks need small updates. That is the suggested fix for PR-B.

## Local trial build

```sh
tools/opencv-minimal/local-build.sh /path/to/empty-directory
```

This needs `uv`, g++, binutils and the zlib headers, and takes roughly ten minutes with two jobs. It uses the host compiler, so its wheel must not be promoted. The report says so in `pinnedToolchain`.

## Upgrading

1. Change the version, URL, size, hash and `sourceDateEpoch` in `recipe.json`, and any changed build pins.
2. Unpack the new source. Correct the line ranges in `components.json`, then run `notices.py write` and read the difference.
3. Run the build. An unlisted copyright holder, new module, backend or library fails it. Review each one before listing it.

## What comes next

- **PR-B, needs Owner approval:** run the build from a protected commit, attest the wheel in a separate job, and publish it as a GitHub Release asset that is never overwritten. Lock its URL and SHA-256 in the worker's `uv.lock`, verify the attestation, and add the wheel, notices and SBOM to the worker image. An unsupported platform must fail instead of falling back to PyPI.
- **PR-C:** the shot detector, its fixture and the schema change.

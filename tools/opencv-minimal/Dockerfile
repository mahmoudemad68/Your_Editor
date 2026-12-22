# Disposable builder and clean test runtime for the minimal OpenCV wheel.
# Nothing here is deployed. See docs/operations/opencv-minimal-wheel.md.
#
#   docker build --target wheel --output type=local,dest=out/wheel tools/opencv-minimal
#
# The base is the image the AI worker runs on, so the wheel links against the
# same glibc, libstdc++ and zlib. No `# syntax=` line: that would pull an
# unpinned frontend image.

FROM python:3.11-slim-trixie@sha256:45037981b62b34b44602584fccbc4d884d5f7dc92c7ee86bb38a698a79fe1e51 AS base
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    UV_NO_CONFIG=1 \
    UV_PYTHON_DOWNLOADS=never

FROM ghcr.io/astral-sh/uv:0.12.20@sha256:100047e74f30778ab704942321a09750d6158739573ff58bf3924085cc6cd2d8 AS uv

# The archive snapshot is the one the base image was made from, so the compiler
# and headers match the installed libraries. apt checks the archive signature.
FROM base AS toolchain
RUN set -eu; \
    rm /etc/apt/sources.list.d/debian.sources; \
    for entry in "debian trixie" "debian trixie-updates" "debian-security trixie-security"; do \
      set -- $entry; \
      echo "deb [check-valid-until=no signed-by=/usr/share/keyrings/debian-archive-keyring.pgp] http://snapshot.debian.org/archive/$1/20260918T000000Z $2 main"; \
    done > /etc/apt/sources.list.d/snapshot.list; \
    apt-get -o Acquire::Retries=5 update; \
    apt-get -o Acquire::Retries=5 install -y --no-install-recommends \
      binutils=2.44-3 \
      g++=4:14.2.0-1 \
      g++-14=14.2.0-19 \
      libc6-dev=2.41-12+deb13u4 \
      zlib1g-dev=1:1.3.dfsg+really1.3.1-1+b1; \
    rm -rf /var/lib/apt/lists/*
COPY --from=uv /uv /usr/local/bin/uv

# The compile path uses no network after this stage.
FROM toolchain AS inputs
WORKDIR /recipe
COPY recipe.json build-requirements.txt fetch.py ./
RUN python fetch.py --inputs /inputs

FROM inputs AS build
COPY . ./
ARG JOBS=2
RUN --network=none python build.py --inputs /inputs --work /build --out /out --jobs "$JOBS"

FROM scratch AS wheel
COPY --from=build /out/ /

FROM base AS runtime-packages
COPY --from=uv /uv /usr/local/bin/uv
WORKDIR /recipe
COPY recipe.json qualify-requirements.txt fetch.py make_runtime.py ./
COPY --from=build /out/ /wheel/
RUN python make_runtime.py --wheel-dir /wheel --venv /runtime

# What the wheel would meet in the worker: no compiler, no build tools.
FROM base AS runtime
COPY --from=runtime-packages /runtime /runtime
COPY probe.py /probe.py
ENV PATH="/runtime/bin:$PATH"
USER 10001:10001
ENTRYPOINT ["/runtime/bin/python", "-I", "/probe.py"]

FROM toolchain AS qualify
WORKDIR /recipe
COPY . ./
ENTRYPOINT ["python", "qualify.py"]

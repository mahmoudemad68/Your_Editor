# syntax=docker/dockerfile:1
# Deployed Postgres image. postgres:16.15 on Alpine 3.24 clears the OpenSSL
# critical CVE-2026-31789 that postgres:16.10-alpine reported. Upstream still
# ships gosu 1.19 built with Go 1.24.6 (CVE-2025-68121). This image replaces
# that binary with the same gosu revision compiled by Go 1.25.14.
#
# pgvector (PostgreSQL license) holds the vectors of the asset search (US-412).
# The base has no package of it, so this image compiles v0.8.7. Git checks the
# commit ID against the source. OPTFLAGS is empty because the default is
# -march=native, which can fail on another CPU than the one that built the image.

FROM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS gosu
ENV CGO_ENABLED=0
RUN go install github.com/tianon/gosu@v0.0.0-20260606051551-40506998e34a

FROM postgres:19-alpine@sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8 AS pgvector
RUN apk add --no-cache build-base git
WORKDIR /src
RUN git init --quiet . \
    && git fetch --quiet --depth 1 https://github.com/pgvector/pgvector.git f37c13f68b57d2c3472b2214fbcff699d6d34876 \
    && git checkout --quiet --detach f37c13f68b57d2c3472b2214fbcff699d6d34876 \
    && make OPTFLAGS="" with_llvm=no \
    && make OPTFLAGS="" with_llvm=no DESTDIR=/out install \
    && install -D -m 0644 LICENSE /out/usr/share/doc/pgvector/LICENSE

FROM postgres:19-alpine@sha256:6b82e2d3451fb17269ec8993e3aaad8e02f8d729c8c207a0a3cb83a3e938b6b8
USER root
COPY --from=gosu /go/bin/gosu /usr/local/bin/gosu
COPY --from=pgvector /out/usr /usr
RUN gosu nobody true && gosu --version
USER postgres

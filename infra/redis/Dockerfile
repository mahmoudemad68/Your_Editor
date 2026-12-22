# syntax=docker/dockerfile:1
# Deployed Redis 7.4.12 image on Alpine 3.22.
# OpenSSL: CVE-2026-75804 and CVE-2026-84782 affect 3.5.0 to 3.5.8, so the
# build rejects anything older than 3.5.9-r0. A newer revision still passes.
# BusyBox: the base ships 1.37.0-r20, affected by CVE-2026-140044,
# CVE-2026-38754 and CVE-2026-124747. Alpine 3.22 fixes all three by r24, so
# upgrade busybox, busybox-binsh and ssl_client through the signed apk index.

FROM redis:7.4.12-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe
USER root
COPY infra/redis/require-openssl.sh /usr/local/bin/require-openssl.sh
RUN chmod 0755 /usr/local/bin/require-openssl.sh \
    && apk add --no-cache --upgrade libcrypto3 libssl3 busybox busybox-binsh ssl_client \
    && /usr/local/bin/require-openssl.sh 3.5.9-r0
USER redis

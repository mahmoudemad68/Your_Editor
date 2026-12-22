# syntax=docker/dockerfile:1
# Deployed Redis 7.4.12 image. The 7.4.11 base shipped OpenSSL 3.3.7-r1 with
# HIGH CVE-2026-75804 and CVE-2026-84782, fixed in Alpine revision 3.3.7-r2.
# This base is Alpine 3.22 with OpenSSL 3.5.9-r0, which has both fixes.
# Upgrade through the signed apk index and reject anything older than that
# revision. A newer revision still satisfies the check.

FROM redis:7.4.12-alpine@sha256:7f7d30b7fdd09467bac58198a1f166dd69789d348d4fe859cccb20e0cf287fbe
USER root
COPY infra/redis/require-openssl.sh /usr/local/bin/require-openssl.sh
RUN chmod 0755 /usr/local/bin/require-openssl.sh \
    && apk add --no-cache --upgrade libcrypto3 libssl3 \
    && /usr/local/bin/require-openssl.sh 3.3.7-r2
USER redis

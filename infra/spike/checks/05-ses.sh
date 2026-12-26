#!/usr/bin/env bash
# SES: 保存された内容の確認と、SMTP relay。
CHECK_NAME=05-ses
source "$(dirname "$0")/../lib.sh"
MAILPIT_IMAGE=axllent/mailpit:v1.35.1@sha256:1f1a10999bb1ff72519f4d2693b1e08d878dd90f3beeb6abb5ecf1889f960721
floci_up
preflight
section py "$SPIKE_DIR/py/ses.py" store

docker rm -f gwspike-mailpit >/dev/null 2>&1 || true
docker run -d --name gwspike-mailpit --label gwspike=1 --network gwspike-net -p 127.0.0.1:18025:8025 "$MAILPIT_IMAGE" >/dev/null
export FLOCI_SERVICES_SES_SMTP_HOST=gwspike-mailpit FLOCI_SERVICES_SES_SMTP_PORT=1025
floci_up
preflight
section py "$SPIKE_DIR/py/ses.py" relay
docker rm -f -v gwspike-mailpit >/dev/null
unset FLOCI_SERVICES_SES_SMTP_HOST FLOCI_SERVICES_SES_SMTP_PORT
floci_up

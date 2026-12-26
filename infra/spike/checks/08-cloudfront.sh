#!/usr/bin/env bash
# CloudFront: S3 origin(OAC)と ALB origin。
CHECK_NAME=08-cloudfront
source "$(dirname "$0")/../lib.sh"
floci_up
preflight
section py "$SPIKE_DIR/py/cloudfront.py" setup
section py "$SPIKE_DIR/py/cloudfront.py" test default
FLOCI_SERVICES_CLOUDFRONT_ALLOWED_PRIVATE_ORIGIN_HOSTS="$(jq -r .alb "$WORK/cloudfront.json")"
export FLOCI_SERVICES_CLOUDFRONT_ALLOWED_PRIVATE_ORIGIN_HOSTS
floci_up
preflight
section py "$SPIKE_DIR/py/cloudfront.py" test allowlist
export FLOCI_SERVICES_S3_ENFORCE_AUTH=true
floci_up
preflight
section py "$SPIKE_DIR/py/cloudfront.py" test enforce-auth
section py "$SPIKE_DIR/py/cloudfront.py" cleanup
unset FLOCI_SERVICES_CLOUDFRONT_ALLOWED_PRIVATE_ORIGIN_HOSTS FLOCI_SERVICES_S3_ENFORCE_AUTH
floci_up

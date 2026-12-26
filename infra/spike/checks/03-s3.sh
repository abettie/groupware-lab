#!/usr/bin/env bash
# S3: 既定、署名検証(AUTH_VALIDATE_SIGNATURES)、S3 の認可(S3_ENFORCE_AUTH)の 3 通りで確認する。
CHECK_NAME=03-s3
source "$(dirname "$0")/../lib.sh"
floci_up
preflight
section py "$SPIKE_DIR/py/s3.py" default
export FLOCI_AUTH_VALIDATE_SIGNATURES=true
floci_up
preflight
section py "$SPIKE_DIR/py/s3.py" validate
unset FLOCI_AUTH_VALIDATE_SIGNATURES
export FLOCI_SERVICES_S3_ENFORCE_AUTH=true
floci_up
preflight
section py "$SPIKE_DIR/py/s3.py" enforce
unset FLOCI_SERVICES_S3_ENFORCE_AUTH
floci_up

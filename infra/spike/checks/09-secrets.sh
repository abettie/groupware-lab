#!/usr/bin/env bash
CHECK_NAME=09-secrets
source "$(dirname "$0")/../lib.sh"
floci_up
preflight
section py "$SPIKE_DIR/py/secrets_kms.py"

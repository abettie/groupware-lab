#!/usr/bin/env bash
CHECK_NAME=04-sqs
source "$(dirname "$0")/../lib.sh"
floci_up
preflight
section py "$SPIKE_DIR/py/sqs.py"

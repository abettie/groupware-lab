#!/usr/bin/env bash
CHECK_NAME=10-observability
source "$(dirname "$0")/../lib.sh"
floci_up
preflight
section py "$SPIKE_DIR/py/observability.py"

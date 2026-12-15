#!/usr/bin/env bash
# Kept for older instructions: start.sh now deploys skipped upgrade stops itself.
# See docs/specs/automatic-migrations.md#the-walk.
set -euo pipefail
cd "$(dirname "$0")"
exec ./start.sh "$@"

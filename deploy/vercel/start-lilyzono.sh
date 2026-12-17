#!/usr/bin/env bash
set -euo pipefail
cd /vercel/sandbox/lilyzono
exec 9>.server.lock
flock -n 9 || exit 0
export PORT=8000
exec ./lilyzono-web

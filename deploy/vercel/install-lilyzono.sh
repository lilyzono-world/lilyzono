#!/usr/bin/env bash
set -euo pipefail
base=/vercel/sandbox/lilyzono
mkdir -p "$base"
tar -xzf /vercel/sandbox/lilyzono.tar.gz -C "$base"
cd "$base"
if [ ! -x ./lilyzono-web ]; then
    cargo build --locked --release
    install -m 0755 target/release/lilyzono-web ./lilyzono-web
fi

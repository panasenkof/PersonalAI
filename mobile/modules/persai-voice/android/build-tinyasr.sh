#!/usr/bin/env bash
set -euo pipefail
mkdir -p "$1"
cd "$1"
# Sparse checkout keeps all language packs out of build machines and APKs.
if ! test -d .git; then git init -q; fi
if ! git cat-file -e "$2^{commit}" 2>/dev/null; then
  git remote add upstream https://github.com/dkaraush/tinyasr.git 2>/dev/null || true
  git fetch --depth 1 --filter=blob:none upstream "$2"
fi
git sparse-checkout init --cone
git sparse-checkout set src include
git checkout --force --detach "$2"
# Exposes how long the built-in voice detector has heard no speech.
git apply "$4"
rustup target add "$3"
cargo build --offline --release --features c-api --target "$3"

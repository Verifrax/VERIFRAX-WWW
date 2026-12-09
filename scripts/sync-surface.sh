#!/usr/bin/env bash
set -euo pipefail

need() {
  local file="$1"
  local needle="$2"
  if ! grep -Fq "$needle" "$file"; then
    echo "sync-surface locked-live failure: missing [$needle] in $file" >&2
    exit 1
  fi
}

# One world: the root page runs the scene of /next and brings none of its own.
need index.html 'assets/world/home.js'
need index.html 'assets/world/home.css'
need index.html 'next/assets/scene.js'
need index.html 'class="world" id="stage"'
need assets/world/home.js '../../next/assets/scene.js'
need assets/world/home.css '.home .world { position: fixed;'

echo "ok: www"

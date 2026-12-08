#!/usr/bin/env bash
# Exports each diagram's SVG to a 2x PNG next to it, which the documents embed.
# The .html files are the sources
# (diagram-design@diagram-design); edit a source, then run this.
#   ./export.sh                  every diagram
#   ./export.sh page-anatomy     one diagram, by basename
# Why PNG: a Markdown image embed cannot fetch web fonts, so an exported SVG
# would fall back to system fonts and could overflow its boxes.
# Needs headless Google Chrome (set CHROME to override) and network for the fonts.
set -euo pipefail
cd "$(dirname "$0")"
CHROME="${CHROME:-/Applications/Google Chrome.app/Contents/MacOS/Google Chrome}"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

for src in *.html; do
  base="${src%.html}"
  if [ -n "${1:-}" ] && [ "$base" != "$1" ]; then continue; fi
  read -r width height < <(python3 - "$src" "$tmp/$base.html" <<'PY'
import re, sys
src, out = sys.argv[1], sys.argv[2]
page = open(src).read()
svg = re.search(r'<svg\b.*?</svg>', page, re.S)
if not svg:
    sys.exit(f"no <svg> in {src}")
svg = svg.group(0)
w, h = re.search(r'viewBox="0 0 (\d+) (\d+)"', svg).groups()
svg = re.sub(r'<svg\b', f'<svg width="{w}" height="{h}"', svg, count=1)
fonts = re.search(r'<link href="https://fonts\.googleapis\.com[^"]+" rel="stylesheet">', page).group(0)
open(out, "w").write(
    f'<!doctype html><html><head><meta charset="utf-8">{fonts}'
    '<style>html,body{margin:0;padding:0;background:#f5f5f5}svg{display:block}</style>'
    f'</head><body>{svg}</body></html>'
)
print(w, h)
PY
)
  # Headless Chrome can write the screenshot and then never exit, so wait for
  # the file and stop the process ourselves (at most 30 seconds).
  shot="$tmp/$base.png"
  "$CHROME" --headless=new --disable-gpu --hide-scrollbars --force-device-scale-factor=2 \
    --window-size="$width,$height" --virtual-time-budget=10000 \
    --user-data-dir="$tmp/profile-$base" --screenshot="$shot" "file://$tmp/$base.html" >/dev/null 2>&1 &
  pid=$!
  for _ in $(seq 1 60); do
    if [ -s "$shot" ]; then sleep 1; break; fi
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.5
  done
  kill "$pid" 2>/dev/null || true
  wait "$pid" 2>/dev/null || true
  if [ ! -s "$shot" ]; then echo "export failed: $base" >&2; exit 1; fi
  mv "$shot" "$base.png"
  echo "exported $base.png ($((width * 2))x$((height * 2)))"
done

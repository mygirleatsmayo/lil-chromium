#!/usr/bin/env bash
#
# render-icons.sh — redraw the extension's PNG icons from brand/*.svg. Run it
# after a change to the artwork and commit the result. Needs resvg
# (brew install resvg).
#
# The app icons need no step here: bundle-app.sh compiles brand/AppIcon.icon.

set -euo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." >/dev/null 2>&1 && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "${TMP}"' EXIT

# render <folder> <frame top color> <frame bottom color>
render() {
  mkdir -p "$1"
  for art in lil lil-16px; do
    sed -e "s/#B49BF8/$2/; s/#7D5CE0/$3/" "${ROOT}/brand/${art}.svg" > "${TMP}/${art}.svg"
  done
  # 16 px has its own drawing: dots and cheeks blur at that size.
  resvg -w 16 -h 16 "${TMP}/lil-16px.svg" "$1/icon-16.png"
  for size in 32 48; do
    resvg -w "${size}" -h "${size}" "${TMP}/lil.svg" "$1/icon-${size}.png"
  done
  # Chrome Web Store: 96 px of artwork in a 128 px image.
  sed -e 's/viewBox="0 0 1024 1024"/viewBox="-170.7 -170.7 1365.4 1365.4"/' "${TMP}/lil.svg" > "${TMP}/store.svg"
  resvg -w 128 -h 128 "${TMP}/store.svg" "$1/icon-128.png"
}

render "${ROOT}/extension/assets" "#B49BF8" "#7D5CE0"
render "${ROOT}/brand/next" "#5FD3C0" "#1F9C93"

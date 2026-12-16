#!/usr/bin/env bash
#
# install-app.sh — put the built app in /Applications and register it with
# Launch Services, which is what lists it in the default-browser picker.
#
# A channel build (LIL_CHANNEL=next) also gets its extension copied to its state
# folder, because it has no checkout of its own to load the extension from.

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
# shellcheck source=scripts/channel.sh
source "${SCRIPT_DIR}/channel.sh"

BUILT="${SCRIPT_DIR}/../mac/build/${APP_NAME}.app"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

if [[ ! -d "${BUILT}" ]]; then
  echo "error: ${BUILT} not found. Run 'make app' first." >&2
  exit 1
fi

rm -rf "${APP_PATH}"
# Moved, not copied: Launch Services lists every copy it finds under one bundle
# ID and may send links to the one with the higher build number.
mv "${BUILT}" "${APP_PATH}"
"${LSREGISTER}" -f "${APP_PATH}" || true
echo "Installed ${APP_PATH}"

if [[ -n "${LIL_CHANNEL}" ]]; then
  mkdir -p -m 700 "${STATE_DIR}"
  rm -rf "${STATE_DIR}/extension"
  cp -R "${APP_PATH}/Contents/Resources/extension" "${STATE_DIR}/extension"
  echo "Extension: ${STATE_DIR}/extension"
fi

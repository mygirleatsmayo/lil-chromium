#!/usr/bin/env bash
#
# uninstall-channel.sh — remove everything a channel build installed. It refuses
# to run without LIL_CHANNEL, so it can never remove the stable app.

set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
# shellcheck source=scripts/channel.sh
source "${SCRIPT_DIR}/channel.sh"

if [[ -z "${LIL_CHANNEL}" ]]; then
  echo "error: set LIL_CHANNEL; this script does not remove the stable app." >&2
  exit 1
fi

pkill -f "${APP_PATH}/Contents/MacOS/" || true
rm -rf "${APP_PATH}" "${STATE_DIR}"
find "${HOME}/Library/Application Support" -maxdepth 5 -path "*/NativeMessagingHosts/${HOST_NAME}.json" -delete 2>/dev/null || true
echo "Removed ${DISPLAY_NAME}. Remove its extension from your browser's extensions page."

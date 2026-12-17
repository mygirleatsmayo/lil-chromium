#!/usr/bin/env bash
# channel-perf.sh — build, install, or uninstall an isolated "perf" channel of
# Lil Chromium that shares NOTHING with stable or Next.
#
# Usage:
#   channel-perf.sh install [REPO_ROOT]
#   channel-perf.sh rebuild-ext [REPO_ROOT]
#   channel-perf.sh uninstall
set -euo pipefail

RIG_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
CMD="${1:-}"
REPO_ROOT="${2:-/Users/mygirleatsmayo/projects/t3-worktrees/lil-chromium/t3-4d5a7273-0b37746805021978}"

APP_NAME="Lil Chromium Perf"
DISPLAY_NAME="Lil Chromium Perf"
BUNDLE_ID="com.lilchromium.perf"
HOST_NAME="com.lilchromium.relay.perf"
SETTINGS_SCHEME="lilchromium-perf"
STATE_DIR="${HOME}/.lilchromium-perf"
APP_PATH="/Applications/${APP_NAME}.app"
NMH_MANIFEST="${HOME}/Library/Application Support/Google/Chrome/NativeMessagingHosts/${HOST_NAME}.json"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

KEY_FILE="${RIG_DIR}/perf-ext-key.txt"
ID_FILE="${RIG_DIR}/perf-ext-id.txt"

ensure_key() {
  if [[ -f "${KEY_FILE}" && -f "${ID_FILE}" ]]; then
    return
  fi
  node -e '
    const crypto = require("node:crypto");
    const fs = require("node:fs");
    const { publicKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const der = publicKey.export({ type: "spki", format: "der" });
    const b64 = der.toString("base64");
    const hash = crypto.createHash("sha256").update(der).digest("hex").slice(0, 32);
    const id = [...hash].map(c => String.fromCharCode("a".charCodeAt(0) + parseInt(c, 16))).join("");
    fs.writeFileSync(process.argv[1], b64);
    fs.writeFileSync(process.argv[2], id);
  ' "${KEY_FILE}" "${ID_FILE}"
}

uninstall_perf() {
  pkill -f "${APP_PATH}/Contents/MacOS/" 2>/dev/null || true
  sleep 0.3
  if [[ -d "${APP_PATH}" ]]; then
    "${LSREGISTER}" -u "${APP_PATH}" 2>/dev/null || true
    rm -rf "${APP_PATH}"
  fi
  rm -rf "${STATE_DIR}"
  rm -f "${NMH_MANIFEST}"
  echo "Uninstalled ${DISPLAY_NAME} (app, state dir, Chrome NMH manifest)."
}

seed_config() {
  mkdir -p -m 700 "${STATE_DIR}"
  cat > "${STATE_DIR}/config.json" <<'JSON'
{
  "version": 3,
  "primaryBrowser": "chrome",
  "paletteAnchor": "top-center",
  "linkBehavior": "new-lil",
  "ephemeralDefault": "never",
  "paletteShortcut": {
    "keyCode": 35,
    "modifiers": ["control", "option", "shift", "command"]
  },
  "sleep": {
    "enabled": false,
    "afterMinutes": 30,
    "audioGuard": true,
    "formGuard": true,
    "localGuard": true,
    "tint": "purple",
    "whitelist": []
  },
  "searchEngine": {
    "provider": "startpage",
    "name": "Startpage",
    "template": "https://www.startpage.com/sp/search?query=%s"
  },
  "hoverBar": {
    "style": "glass",
    "tint": null,
    "revealHeight": 15
  },
  "history": {
    "windowDays": 90
  },
  "palette": {
    "maxResults": 8,
    "wordMatch": "any-order",
    "opening": "frecent",
    "searchRow": "first"
  },
  "knownBrowsers": [
    {"slug": "chrome", "name": "Google Chrome", "bundleId": "com.google.Chrome", "installed": true}
  ]
}
JSON
}

copy_ext() {
  local dst="$1"
  local ext_key
  ext_key="$(cat "${KEY_FILE}")"
  rm -rf "${dst}"
  cp -R "${REPO_ROOT}/extension" "${dst}"
  rm -rf "${dst}/test"
  plutil -replace name -string "${DISPLAY_NAME}" "${dst}/manifest.json"
  plutil -replace key -string "${ext_key}" "${dst}/manifest.json"
}

install_perf() {
  ensure_key
  local ext_id
  ext_id="$(cat "${ID_FILE}")"

  pkill -f "${APP_PATH}/Contents/MacOS/" 2>/dev/null || true
  sleep 0.2

  echo "==> Building release binaries in ${REPO_ROOT}/mac"
  ( cd "${REPO_ROOT}/mac" && swift build -c release )
  local bin_dir
  bin_dir="$( cd "${REPO_ROOT}/mac" && swift build -c release --show-bin-path )"

  local version build commit
  version="$(plutil -extract version raw "${REPO_ROOT}/extension/manifest.json")"
  build="$(git -C "${REPO_ROOT}" rev-list --count HEAD)"
  commit="$(git -C "${REPO_ROOT}" describe --always --dirty --exclude '*')"

  local stage="${RIG_DIR}/stage/${APP_NAME}.app"
  rm -rf "${stage}"
  mkdir -p "${stage}/Contents/MacOS" "${stage}/Contents/Resources"

  cp "${bin_dir}/LilChromiumApp" "${stage}/Contents/MacOS/LilChromiumApp"
  cp "${bin_dir}/lilchromium-host" "${stage}/Contents/MacOS/lilchromium-host"
  chmod +x "${stage}/Contents/MacOS/LilChromiumApp" "${stage}/Contents/MacOS/lilchromium-host"

  copy_ext "${stage}/Contents/Resources/extension"

  cat > "${stage}/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleIdentifier</key>
	<string>${BUNDLE_ID}</string>
	<key>CFBundleName</key>
	<string>${APP_NAME}</string>
	<key>CFBundleDisplayName</key>
	<string>${APP_NAME}</string>
	<key>LilChannel</key>
	<string>perf</string>
	<key>CFBundleExecutable</key>
	<string>LilChromiumApp</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>CFBundleShortVersionString</key>
	<string>${version}</string>
	<key>CFBundleVersion</key>
	<string>${build}</string>
	<key>LilCommit</key>
	<string>${commit}</string>
	<key>LSMinimumSystemVersion</key>
	<string>13.0</string>
	<key>LSUIElement</key>
	<true/>
	<key>NSHighResolutionCapable</key>
	<true/>
	<key>CFBundleURLTypes</key>
	<array>
		<dict>
			<key>CFBundleURLName</key>
			<string>Web URL</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Alternate</string>
			<key>CFBundleURLSchemes</key>
			<array>
				<string>http</string>
				<string>https</string>
			</array>
		</dict>
		<dict>
			<key>CFBundleURLName</key>
			<string>Lil Chromium Perf Settings</string>
			<key>CFBundleTypeRole</key>
			<string>Viewer</string>
			<key>CFBundleURLSchemes</key>
			<array>
				<string>${SETTINGS_SCHEME}</string>
			</array>
		</dict>
	</array>
</dict>
</plist>
PLIST
  printf 'APPL????' > "${stage}/Contents/PkgInfo"
  codesign --force --deep --sign - "${stage}" >/dev/null 2>&1

  rm -rf "${APP_PATH}"
  mv "${stage}" "${APP_PATH}"
  "${LSREGISTER}" -f "${APP_PATH}" || true

  mkdir -p -m 700 "${STATE_DIR}"
  copy_ext "${STATE_DIR}/extension"
  if [[ ! -f "${STATE_DIR}/config.json" ]]; then
    seed_config
  fi

  echo "Installed ${APP_PATH} (ext=${ext_id}, commit=${commit})"
}

case "${CMD}" in
  install) install_perf ;;
  seed-config) seed_config ;;
  rebuild-ext)
    ensure_key
    copy_ext "${STATE_DIR}/extension"
    if [[ -d "${APP_PATH}/Contents/Resources" ]]; then
      copy_ext "${APP_PATH}/Contents/Resources/extension"
    fi
    echo "Updated perf extension from ${REPO_ROOT}/extension"
    ;;
  uninstall) uninstall_perf ;;
  *) echo "usage: $0 {install|seed-config|rebuild-ext|uninstall} [REPO_ROOT]" >&2; exit 1 ;;
esac

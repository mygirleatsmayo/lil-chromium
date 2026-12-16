#!/usr/bin/env bash
#
# bundle-app.sh — build LilChromium and assemble a .app bundle WITHOUT Xcode.
#
# Produces:  mac/build/LilChromium.app  (LIL_CHANNEL=next: Lil Chromium Next.app)
# Contains:  Contents/MacOS/LilChromiumApp    (menu-bar agent, CFBundleExecutable)
#            Contents/MacOS/lilchromium-host  (native messaging host)
#            Contents/Resources/extension     (the extension this build speaks to)
#            Contents/Resources/Assets.car    (the app icon)
#            Contents/Info.plist, Contents/PkgInfo
#
# Requirements: a Swift toolchain (swift build) on macOS. Run from anywhere.

set -euo pipefail

# --- Resolve paths -----------------------------------------------------------
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" >/dev/null 2>&1 && pwd)"
MAC_DIR="$(cd -- "${SCRIPT_DIR}/../mac" >/dev/null 2>&1 && pwd)"

# shellcheck source=scripts/channel.sh
source "${SCRIPT_DIR}/channel.sh"

APP_EXECUTABLE="LilChromiumApp"
HOST_EXECUTABLE="lilchromium-host"
REPO_ROOT="$(cd -- "${SCRIPT_DIR}/.." >/dev/null 2>&1 && pwd)"
# App and extension ship as one product, so they share one version: the
# extension manifest's. The build number is the commit count, which macOS and
# any updater can compare; the commit says exactly what was built.
VERSION="$(plutil -extract version raw "${REPO_ROOT}/extension/manifest.json")"
BUILD="$(git -C "${REPO_ROOT}" rev-list --count HEAD)"
COMMIT="$(git -C "${REPO_ROOT}" describe --always --dirty --exclude '*')"

BUILD_DIR="${MAC_DIR}/build"
APP_BUNDLE="${BUILD_DIR}/${APP_NAME}.app"
CONTENTS="${APP_BUNDLE}/Contents"
MACOS_DIR="${CONTENTS}/MacOS"
RESOURCES_DIR="${CONTENTS}/Resources"

# --- Build -------------------------------------------------------------------
echo "==> Version ${VERSION} (${BUILD}, ${COMMIT})"
echo "==> Building (swift build -c release) in ${MAC_DIR}"
( cd "${MAC_DIR}" && swift build -c release )

BIN_DIR="$( cd "${MAC_DIR}" && swift build -c release --show-bin-path )"
APP_BIN="${BIN_DIR}/${APP_EXECUTABLE}"
HOST_BIN="${BIN_DIR}/${HOST_EXECUTABLE}"

if [[ ! -x "${APP_BIN}" ]]; then
  echo "error: app binary not found at ${APP_BIN}" >&2
  exit 1
fi
if [[ ! -x "${HOST_BIN}" ]]; then
  echo "error: host binary not found at ${HOST_BIN}" >&2
  exit 1
fi

# --- Assemble bundle ---------------------------------------------------------
echo "==> Assembling ${APP_BUNDLE}"
rm -rf "${APP_BUNDLE}"
mkdir -p "${MACOS_DIR}" "${RESOURCES_DIR}"

cp "${APP_BIN}" "${MACOS_DIR}/${APP_EXECUTABLE}"
cp "${HOST_BIN}" "${MACOS_DIR}/${HOST_EXECUTABLE}"
chmod +x "${MACOS_DIR}/${APP_EXECUTABLE}" "${MACOS_DIR}/${HOST_EXECUTABLE}"

# The extension, less its tests. A channel build takes the channel's name and
# key; the key fixes the extension ID the host manifest allows.
EXTENSION_DIR="${RESOURCES_DIR}/extension"
cp -R "${REPO_ROOT}/extension" "${EXTENSION_DIR}"
rm -rf "${EXTENSION_DIR}/test"
if [[ -n "${LIL_CHANNEL}" ]]; then
  plutil -replace name -string "${DISPLAY_NAME}" "${EXTENSION_DIR}/manifest.json"
  plutil -replace key -string "${EXTENSION_KEY}" "${EXTENSION_DIR}/manifest.json"
fi

# --- Icons -------------------------------------------------------------------
# A channel build takes the same artwork in the channel's colors. The app icon
# compiles to Assets.car for macOS 26 and later and an .icns for older ones.
# actool ships with Xcode, not with the command-line tools, and takes absolute
# paths only.
ICON="${BUILD_DIR}/AppIcon.icon"
rm -rf "${ICON}"
cp -R "${REPO_ROOT}/brand/AppIcon.icon" "${ICON}"
if [[ -n "${LIL_CHANNEL}" ]]; then
  cp "${REPO_ROOT}/brand/${LIL_CHANNEL}/icon.json" "${ICON}/"
  cp "${REPO_ROOT}/brand/${LIL_CHANNEL}/"icon-*.png "${EXTENSION_DIR}/assets/"
fi
if xcrun --find actool >/dev/null 2>&1; then
  xcrun actool "${ICON}" --app-icon AppIcon \
    --compile "${RESOURCES_DIR}" --platform macosx --target-device mac \
    --minimum-deployment-target 13.0 \
    --output-partial-info-plist "${BUILD_DIR}/icon.plist" --errors --warnings >/dev/null
else
  echo "warning: no Xcode, so this build has no app icon" >&2
fi
rm -rf "${ICON}" "${BUILD_DIR}/icon.plist"

# --- Info.plist --------------------------------------------------------------
# CFBundleURLTypes (http+https) + CFBundleDocumentTypes (public.html/xhtml) are
# what make macOS list the app in the default-browser picker (verified: both
# are required on Big Sur+).
CHANNEL_PLIST=""
if [[ -n "${LIL_CHANNEL}" ]]; then
  CHANNEL_PLIST="	<key>LilChannel</key>
	<string>${LIL_CHANNEL}</string>"
fi
cat > "${CONTENTS}/Info.plist" <<PLIST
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
${CHANNEL_PLIST}
	<key>CFBundleIconFile</key>
	<string>AppIcon</string>
	<key>CFBundleIconName</key>
	<string>AppIcon</string>
	<key>CFBundleExecutable</key>
	<string>${APP_EXECUTABLE}</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>CFBundleShortVersionString</key>
	<string>${VERSION}</string>
	<key>CFBundleVersion</key>
	<string>${BUILD}</string>
	<key>LilCommit</key>
	<string>${COMMIT}</string>
	<key>LSMinimumSystemVersion</key>
	<string>13.0</string>
	<key>LSUIElement</key>
	<true/>
	<key>NSHighResolutionCapable</key>
	<true/>
	<key>NSUserActivityTypes</key>
	<array>
		<string>NSUserActivityTypeBrowsingWeb</string>
	</array>
	<key>CFBundleURLTypes</key>
	<array>
		<dict>
			<key>CFBundleURLName</key>
			<string>Web URL</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Default</string>
			<key>CFBundleURLSchemes</key>
			<array>
				<string>http</string>
				<string>https</string>
			</array>
		</dict>
		<dict>
			<key>CFBundleURLName</key>
			<string>Lil Chromium Settings</string>
			<key>CFBundleTypeRole</key>
			<string>Viewer</string>
			<key>CFBundleURLSchemes</key>
			<array>
				<string>${SETTINGS_SCHEME}</string>
			</array>
		</dict>
	</array>
	<key>CFBundleDocumentTypes</key>
	<array>
		<dict>
			<key>CFBundleTypeName</key>
			<string>HTML document</string>
			<key>CFBundleTypeRole</key>
			<string>Viewer</string>
			<key>LSHandlerRank</key>
			<string>Default</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>public.html</string>
			</array>
		</dict>
		<dict>
			<key>CFBundleTypeName</key>
			<string>XHTML document</string>
			<key>CFBundleTypeRole</key>
			<string>Viewer</string>
			<key>LSHandlerRank</key>
			<string>Default</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>public.xhtml</string>
			</array>
		</dict>
	</array>
</dict>
</plist>
PLIST

# --- PkgInfo -----------------------------------------------------------------
printf 'APPL????' > "${CONTENTS}/PkgInfo"

# --- Codesign (ad-hoc) -------------------------------------------------------
echo "==> Codesigning (ad-hoc)"
codesign --force --deep --sign - "${APP_BUNDLE}"

echo ""
echo "Done: ${APP_BUNDLE}"

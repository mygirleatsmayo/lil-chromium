# shellcheck shell=bash disable=SC2034
#
# channel.sh — which Lil Chromium a build is. Sourced by the other scripts.
#
# LIL_CHANNEL unset is the real app. LIL_CHANNEL=next is a second app that runs
# beside it and shares nothing with it: its own bundle, extension, native host,
# settings folder, and shortcut. The app and host read the channel back from
# Info.plist (mac/Sources/LilShared/Channel.swift).
#
# EXTENSION_ID is pinned by the `key` in extension/manifest.json (stable) or
# EXTENSION_KEY (a channel). The host manifest's allowed_origins must name the
# exact ID, and an unpacked extension without a key takes its ID from its
# folder path, so every checkout would need its own manifest.

LIL_CHANNEL="${LIL_CHANNEL:-}"

case "${LIL_CHANNEL}" in
  "")
    APP_NAME="LilChromium"
    DISPLAY_NAME="Lil Chromium"
    BUNDLE_ID="com.lilchromium.app"
    HOST_NAME="com.lilchromium.relay"
    SETTINGS_SCHEME="lilchromium"
    STATE_DIR="${HOME}/.lilchromium"
    EXTENSION_ID="oofeehjoocddelicpmnpbafmbalaakge"
    EXTENSION_KEY=""
    ;;
  next)
    APP_NAME="Lil Chromium Next"
    DISPLAY_NAME="Lil Chromium Next"
    BUNDLE_ID="com.lilchromium.next"
    HOST_NAME="com.lilchromium.relay.next"
    SETTINGS_SCHEME="lilchromium-next"
    STATE_DIR="${HOME}/.lilchromium-next"
    EXTENSION_ID="iiamkoocaegkpoiiianlmgnapdefkaca"
    EXTENSION_KEY="MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAsnqjQ6iR73irAYNx8VtCZqcbUhFBjbuZyt5UlN4vj428IGkOJljr5cYA99Jk9ImRdD1r4NYqLFRTIJMNq+0fywh6eFurd5yIJtK17SMHngIgSgu6bEVEz0is5pDu2VRs8tjzwhjAeKN5BGNSWw9aY5X4qox66ccD3L24mDDMQsWl0XbNcMXh+AAYMnaGouVZqDVuaol8bhCBlII2dgqxEAGDVYqDjlOb96SRoUHWBgKVmkgTrohepmaU47PRUlufUqid0BavqHOCamowF4s9Sk/G/p3ml27bJutykSFr04g+dZdOzUSIbJfykuXXu72qQ/yYwDgyGSjm1mYPHk4lOwIDAQAB"
    ;;
  *)
    echo "error: unknown LIL_CHANNEL '${LIL_CHANNEL}' (leave it unset, or use: next)" >&2
    exit 1
    ;;
esac

APP_PATH="/Applications/${APP_NAME}.app"

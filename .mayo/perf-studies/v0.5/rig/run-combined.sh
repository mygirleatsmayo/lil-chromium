#!/usr/bin/env bash
# Live palette, Settings and hoverbar runs for both staged builds, then headless
# memory runs for the combined build without its largest parts.
set -u
R="$(cd "$(dirname "$0")" && pwd)"; W="$1"; APP="/Applications/Lil Chromium Perf.app"; STATE="$HOME/.lilchromium-perf"
cd "$R"
while pgrep -f bench-link-ab.mjs >/dev/null; do sleep 2; done
use() { pkill -f "Lil Chromium Perf.app"; sleep 1; rm -rf "$APP" "$STATE/extension"; cp -R "stage-$1/app" "$APP"; cp -R "$APP/Contents/Resources/extension" "$STATE/extension"; }
caffeinate -u -t 3
for k in combined base; do
  use $k; echo "== palette $k"; node bench-palette-settings.mjs "ab-$k" 40000 6 > "results/pal-$k.out" 2> "results/pal-$k.err" || tail -3 "results/pal-$k.err"
done
for k in base combined; do
  use $k; echo "== hoverbar $k"; node bench-hoverbar.mjs "ab-$k" 40000 6 > "results/hb-$k.out" 2> "results/hb-$k.err" || tail -3 "results/hb-$k.err"
done
echo "SCREEN DONE $(date +%T)"
# A separate detached worktree, so the prototype branch stays as it is.
V="$R/variants"; git -C "$W" worktree add -q --detach "$V" 12a5b45 && cd "$V" || exit 1
mem() { echo "== headless $1"; "$R/channel-perf.sh" install "$V" > "$R/results/build-$1.log" 2>&1 || { tail -5 "$R/results/build-$1.log"; return; }
  LIL_WORKTREE="$V" node "$R/bench-headless-history.mjs" "$1" 40000 6 > "$R/results/hl-$1.out" 2> "$R/results/hl-$1.err" || tail -3 "$R/results/hl-$1.err"; }
mem all
git checkout -q --detach 3b88a3c && mem all-no13
git checkout -q --detach 12a5b45 && python3 - <<'PY' && git commit -qam "variant: Foundation JSON decoder" && mem all-jsondecoder
p="mac/Sources/LilChromiumApp/RelayClient.swift"; s=open(p).read(); o="try? LilCodec.decodeHistoryResult(from: reply)"
assert s.count(o)==1; open(p,"w").write(s.replace(o,"try? JSONDecoder().decode(HistoryResultMessage.self, from: reply)"))
PY
git checkout -q --detach 12a5b45
if git revert --no-edit c871098 >/dev/null 2>&1; then mem all-no3; else echo "== no3: revert conflicts in $(git diff --name-only --diff-filter=U | tr '\n' ' ')"; git revert --abort; fi
echo "ALL DONE $(date +%T)"

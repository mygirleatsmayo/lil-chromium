# Messages

Only what the JSON cannot show: sender, receiver, reply, and what happens on silence. Shapes live in `mac/Sources/LilShared/Messages.swift` and `fixtures/message-*.json`, which both test suites read.

- **Socket**: app ↔ host. One `relay-<slug>.sock` per running browser, one JSON object per line, one connection per request.
- **Port**: host ↔ extension. Chrome native messaging; the extension keeps it open.
- **Routed sockets**: the Primary browser's, then every other live one, newest first.
- The host forwards unknown socket types to the extension and drops unknown extension types.

| Type | From → to | Reply | Rule |
|---|---|---|---|
| `open` | app → extension | none | First routed socket that takes the write. If that host's extension cannot take the link, the host opens it in its own browser, or drops it when `incognito`. With no socket, the app launches the URL by bundle ID (Primary, then the catalog), or opens nothing when `incognito`. A `priorContext.pid` other than `context.browserPid` means the user was in another app. |
| `open-incognito` | app → extension | `incognito-result` | The palette closes only on a matching `opened` reply. After a successful write, denial, disconnection or 2 s of silence leaves the palette open without retrying. Older workers ignore this request so they cannot open the URL normally. |
| `open-extension-details` | app → extension | none | Allow Access targets the browser that denied the incognito request. No destination URL is sent. |
| `history-query` | app → extension | `history-result` | Routed sockets in order, never a launch. An `error` reply or 15 s without data tries the next; with none left the palette keeps its snapshot. Each hop carries up to 64 MiB. |
| `history-delete` | app → extension | `history-deleted` | Only the browser whose snapshot listed the URLs. 15 s of silence is a failure. |
| `close-button` | app → extension | none | Only the front browser's socket, 100 ms to connect, else dropped. A lil still open 300 ms after the release comes back. |
| `config-update` | app → every extension | none | Every live socket, after every Settings write. Never queued: a missed one catches up at `get-context`. |
| `ping` | app → host | `pong` | Routed sockets in order; the first answer wins. |
| `get-context` | extension → host | `context` | On every port (re)connect, and before a sweep once the copy is 5 min old. The host reads `config.json` fresh and adds its browser and `browserPid`. |
| `open-external` | extension → host | none | `http`, `https` and `file` URLs only. The lil closes only once the post succeeds. |
| `restore-focus` | extension → host | none | The host's activation history beats the recorded `pid` (ADR-0004). |
| `front-lil` | extension → host | `focus-lil` | The host looks for 150 ms; the extension focuses anyway after 400 ms. One `raise: true` retry, 100 ms after a focus that left the window inactive (ADR-0006). |
| `whitelist-op` | extension → host | none | The host edits `config.json` and sends no `config-update`. |
| `open-settings` | extension → host | none | The host opens the app's Settings URL by the app's bundle ID. |
| `lil-focus-trace` | `scripts/focus-loop.mjs` → extension | none | Diagnostics only. The host forwards only lines `FocusTraceControl.swift` accepts. |

For the palette’s uncapped, empty-text `history-query`, the app sends the last installed `cursor` only to the same browser for the same history window. The host adds `allowDelta` on the port. Only the worker that issued that cursor can answer with `delta: true`. The app replaces items by exact URL and drops visits older than `windowStart` (milliseconds since the Unix epoch), even when the reply has no items. Only the newest refresh installs its rows and next cursor together.

A missing or stale cursor, an older component, a changed window, a deletion, or a visit synced from before the last search boundary gets a full window. A reply without `delta: true` always replaces the snapshot.

If every browser fails to answer, the palette keeps its snapshot for a retry but hides its rows and completions. The user might have cleared history just before closing the browser.

With no port, the host answers `history-query` and `history-delete` itself with `error: "extension-disconnected"`.

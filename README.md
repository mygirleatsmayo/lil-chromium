# lil chromium

Little Arc-style ephemeral browser for macOS that **isn't a browser**. Each "lil" is a popup window of your existing Chromium-family browser (Helium, Chrome, Brave, …), so your logins just work and a lil costs almost no extra memory.

## How it works

```mermaid
flowchart TB
    A["link in any app"]:::edge
    B["⌘⌥N palette"]:::edge
    C["LilChromium.app<br/>menu-bar agent"]:::core

    subgraph BROWSER["your Chromium browser"]
        direction LR
        D["lilchromium-host"]:::core
        E["extension"]:::core
        F["a lil"]:::lil
    end

    G["real tab • tab group • another browser"]:::edge

    A --> C
    B --> C
    C -- "url + cursor<br/>unix socket" --> D
    D -- "native messaging" --> E
    E --> F
    F -- "promote ⌘O" --> G

    classDef edge fill:#f4f4f5,stroke:#a1a1aa,color:#27272a
    classDef core fill:#ede9fe,stroke:#8b5cf6,color:#4c1d95
    classDef lil fill:#8b5cf6,stroke:#6d28d9,color:#ffffff
    style BROWSER fill:#fafafa,stroke:#d4d4d8,color:#71717a
```

- Links clicked **inside** your browser never touch this; the browser handles its own links.
- If no browser or relay is up, links open as normal tabs in your primary browser. **Nothing is ever dropped.**
- Lils are real browser tabs: video, audio, Slack, and dev tools all work.
- Lils parked for days **survive browser restarts**, and they reopen at the same size and position.

Lil Chromium catches links that other apps send to the system default browser and opens them as lils in your primary browser. Tools that target a recognized browser directly—such as PopClip—stay in that browser because Lil Chromium never receives an event. PopClip does not currently recognize Chrome Beta as a browser, so its actions there fall back to the system default browser instead.

## Install (~3 minutes)

Requires: macOS 13+ (Liquid Glass UI on macOS 26+), Xcode Command Line Tools, and at least one Chromium-family browser.

```bash
git clone https://github.com/mygirleatsmayo/lil-chromium && cd lil-chromium
make install        # builds the app, installs to /Applications, and writes native host manifests
                    # for every installed browser (Chrome, Helium, Brave, Edge, Arc, Vivaldi…)
```

**Load the extension** (once per browser you want lils in):
1. `chrome://extensions` (or `helium://extensions`, etc.) → **Developer mode** → **Load unpacked** → the `extension/` folder.
2. ID must read `oofeehjoocddelicpmnpbafmbalaakge`.

**Activate:**
1. Launch `/Applications/LilChromium.app` → the **Welcome** window opens on first run: pick your **primary browser**, verify the extension is connected, and open a test lil.
2. Click **Set as Default…** in Welcome (or menu bar icon → **Set as Default Browser…**) → confirm.

## Use

| Action | How |
|---|---|
| Open link from any app | Click it; a lil opens at your cursor |
| Summon palette | **⌘⌥N** (configurable) to search history ranked by how often and how lately you visit (type-ahead completes origins), open a URL, or search with your chosen engine; ↵ opens a lil, **⌘K** lists row actions (**⌘O** primary browser, **⌘C** copy URL, **⌃X** remove from history) |
| Hoverbar in a lil | Move the cursor to the top edge and the bar unfolds; **⌘L** focuses the address field. Edit the URL, ↵ navigates. Typing offers history suggestions |
| Promote to your browser | **Open in {Browser}** button or **⌘O**; moves the live tab, no reload |
| Promote into a tab group / other browser | **▾** caret next to the button |
| Links inside a lil | Open in a **new lil** (default) · **⌘-click** flips that · right-click menu has both (configurable in Settings, and sign-in popups are always left alone) |
| Send a normal tab to a lil | Right-click the page → **Send to lil** |
| Incognito lil | **⌘-Enter** in the palette, or right-click a link → **Open in incognito lil**; needs the extension's "Allow in Incognito" toggle |
| Let a lil nap to free its memory | ▾ menu or right-click → **Let This Lil Nap**; you get a screenshot and the napping mascot, and a click wakes it. Auto-nap is configurable in Settings → **Lil Nap** |
| Keep or expire a lil | ▾ menu → **Keep**: forever, 6h, 12h, 24h, or until quit (default in Settings) |
| Bookmark, reload, or copy the URL | Buttons in the hoverbar |
| Close a lil | **⌘W**; gone, no trace, and focus returns to where you came from |
| Go back | Two-finger swipe, **⌘[**, or **←** in the hoverbar (hold or right-click **←** for back history) |

The palette closes only on **Esc**, your palette shortcut (**⌘⌥N**), **X**, opening a result, or opening Settings, so you can hop to Raycast or your clipboard manager and find it still open.

## Settings

Menu bar → **Settings…** (or the gear in the palette, or **Settings…** in a lil's ▾ menu), organized into five panes:

- **General**: primary browser (button label, promote target, palette history source, and live connection status), search engine (Startpage, Google, DuckDuckGo, Bing, Kagi, or a custom template), default browser, and open at login.
- **Palette**: shortcut recorder, position (centered near top / top right), rows shown (4–12), what shows before you type, Search row placement, word matching, and history window.
- **Lils**: new-window link behavior, automatic close lifetime, hoverbar style (Glass or Solid), optional tint, and reveal zone height.
- **Lil Nap**: on/off, idle minutes, overlay tint, and never-nap guards (audio, unsaved forms, local files and localhost, plus your site whitelist).
- **About**: version info, Welcome window, and GitHub links.

Stored at `~/.lilchromium/config.json`.

## Troubleshooting

- **Links open as normal tabs instead of lils** → the relay is down. Check the connection status in the menu bar icon (it offers a one-click fix), confirm the extension is loaded in your primary browser, or check `~/.lilchromium/host-<browser>.log`. Reloading the extension relaunches the host.
- **Palette has no history** → same relay check; palette still handles URLs + search.
- **⌘⌥N does nothing** → another app owns the hotkey (Arc uses the same one). Record a different shortcut in Settings → **Palette**.
- **No hoverbar on a page** → error pages/PDFs block content scripts; use **⌘⇧O** to promote. Local files need the extension's "Allow access to file URLs" toggle (opening one while it's off shows an **Allow Access** button).
- **Helium specifics** → Helium reads only its own manifest dir (`~/Library/Application Support/net.imput.helium/NativeMessagingHosts`); `make install-host` writes it when Helium is installed.

## Known limits

- **Mission Control**: with "Group windows by application" enabled (System Settings → Desktop & Dock), macOS stacks lils behind the main browser window, and no app can override this per window. App Exposé (Ctrl+↓, or a three-finger swipe down) spreads your browser's windows individually.
- **Other extensions' popups**: no Chrome API lets one extension open another extension's toolbar popup, so lils offer no extensions menu. Keyboard shortcuts you assign at `chrome://extensions/shortcuts` still work inside lils.
- The lil's title bar color follows the OS theme, not the page (Chromium limitation: no extension API for it).
- Universal Links (Zoom, Slack deep links) may bypass any default browser, this one included. That's macOS behavior.
- Promoting to a *different* browser opens the URL fresh there (live tab state can't cross browsers).
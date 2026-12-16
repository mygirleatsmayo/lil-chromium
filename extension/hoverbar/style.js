// The hoverbar's stylesheet. It lives in the closed shadow root, out of reach
// of page CSS. Colours are tokens on .wrap; the rules below never test for a
// scheme, a style or a preference, only the token blocks at the end do.

function hoverbarStyle() {
  return `
:host { all: initial; }
* { box-sizing: border-box; margin: 0; padding: 0; }

.wrap {
  --bar: rgba(252, 252, 253, 0.78);
  --bar-opaque: #f4f4f6;
  --wash: transparent; /* the tint, over either style */
  --bar-line: rgba(0, 0, 0, 0.12);
  --blur: blur(24px) saturate(1.6);
  --fg: #1d1d1f;
  --fg-2: rgba(0, 0, 0, 0.58);
  --field: rgba(0, 0, 0, 0.065);
  --field-hover: rgba(0, 0, 0, 0.09);
  --field-edit: rgba(255, 255, 255, 0.86);
  --field-line: rgba(0, 0, 0, 0.05);
  --hover: rgba(0, 0, 0, 0.075);
  --press: rgba(0, 0, 0, 0.14);
  --pop: rgba(252, 252, 253, 0.9);
  --pop-opaque: #fcfcfd;
  --pop-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.16), 0 10px 32px rgba(0, 0, 0, 0.2), 0 2px 6px rgba(0, 0, 0, 0.08);
  --sel: rgba(0, 0, 0, 0.075);
  --line: rgba(0, 0, 0, 0.1);
  --accent: #0a64e0;
  --on-accent: #fff;
  --ico: 18px;

  font: 400 13px/1.25 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  color: var(--fg);
  cursor: default;
  user-select: none;
  -webkit-user-select: none;
  -webkit-font-smoothing: antialiased;
}

button, input, select { font: inherit; color: inherit; border: 0; background: none; outline: none; cursor: inherit; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
.hidden { display: none !important; }

/* ---- Bar ---------------------------------------------------------------- */

.bar {
  position: fixed;
  inset: 0 0 auto;
  height: 44px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 8px;
  pointer-events: auto;
  background: linear-gradient(var(--wash), var(--wash)), var(--bar);
  backdrop-filter: var(--blur);
  box-shadow: 0 0.5px 0 var(--bar-line);
  opacity: 0;
  transform: translateY(-100%);
  visibility: hidden; /* a hidden bar is not a Tab stop */
  transition: transform 160ms cubic-bezier(0.22, 1, 0.36, 1), opacity 160ms ease, visibility 0s 160ms;
}
.bar.show { opacity: 1; transform: none; visibility: visible; transition-delay: 0s; }

.btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  gap: 7px;
  height: 30px;
  padding: 0 10px;
  border-radius: 8px;
  font-weight: 500;
  white-space: nowrap;
  transition: background 100ms ease;
}
.btn.icon { width: 30px; padding: 0; }
.btn:hover { background: var(--hover); }
.btn:active, .btn[aria-expanded="true"] { background: var(--press); }
.btn[aria-disabled="true"] { opacity: 0.32; background: none; }
.trail { display: flex; align-items: center; gap: 2px; flex: none; }
.key { color: var(--fg-2); font-size: 12px; font-weight: 400; font-variant-numeric: tabular-nums; }
.promote .ico { display: none; }

/* One grid, one optical size, one tint for every glyph. Rows step --ico down;
   nothing else may size an icon. */
.ico { width: var(--ico); height: var(--ico); display: block; flex: none; fill: currentColor; }
.omni, .menu, .inset { --ico: 16px; }

/* ---- Address field ------------------------------------------------------ */

.addrwrap { position: relative; flex: 1 1 auto; min-width: 0; height: 30px; }
.url, .addr {
  width: 100%;
  height: 30px;
  border-radius: 9px;
  background: var(--field);
  box-shadow: inset 0 0 0 0.5px var(--field-line);
  transition: background 100ms ease;
}
/* Room for the inset controls on both sides keeps the address centred. */
.url { display: flex; align-items: center; justify-content: center; padding: 0 62px; white-space: nowrap; cursor: text; }
.url:hover { background: var(--field-hover); }
.url span { overflow: hidden; text-overflow: ellipsis; }
/* The part that names the page gives way last. */
.url .strong { flex: none; max-width: 100%; font-weight: 600; }
.url .muted { flex: 0 1 auto; color: var(--fg-2); }
.addr { padding: 0 62px 0 12px; background: var(--field-edit); box-shadow: inset 0 0 0 0.5px var(--field-line), 0 0 0 2px var(--accent); cursor: text; user-select: text; -webkit-user-select: text; }
.addr:focus-visible { outline: none; } /* the ring above is drawn for the pointer too, as in the browser */
.addr::placeholder { color: var(--fg-2); }
.addr::selection, .bookmark input::selection { background: color-mix(in srgb, var(--accent) 30%, transparent); }
.inset { position: absolute; top: 2px; right: 2px; display: flex; gap: 1px; }
.inset .btn { width: 28px; height: 26px; border-radius: 7px; }
/* The star speaks for the page shown, not for an address being typed. */
.editing .star { display: none; }
.editing .addr { padding-right: 34px; }
.star.on { color: var(--accent); }

/* ---- Popovers: all hang just below the bar ------------------------------- */

.omni, .menu, .bookmark, .tip {
  position: fixed;
  top: 49px;
  background: var(--pop);
  backdrop-filter: blur(30px) saturate(1.6);
  box-shadow: var(--pop-shadow);
  border-radius: 12px;
}
.omni, .menu, .bookmark { display: none; max-height: calc(100vh - 57px); padding: 5px; overflow-y: auto; overscroll-behavior: contain; pointer-events: auto; outline: none; }
.omni.open, .menu.open, .bookmark.open { display: block; animation: appear 90ms ease-out; }
@keyframes appear { from { opacity: 0; } }

.menu { min-width: 220px; max-width: min(320px, calc(100vw - 16px)); }
.menu.history { width: min(320px, calc(100vw - 16px)); }
.item, .orow { display: flex; align-items: center; gap: 9px; height: 26px; padding: 0 9px; border-radius: 7px; white-space: nowrap; outline: none; }
.item:focus, .orow.sel { background: var(--sel); }
.item .name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
.item .key { margin-left: 18px; }
.item .check { margin-left: 18px; }
.heading, .note { padding: 5px 9px 3px; font-size: 11px; font-weight: 600; color: var(--fg-2); }
.note { font-weight: 400; padding-bottom: 5px; }
.sep { border-top: 1px solid var(--line); margin: 5px 9px; }
.dot { width: 10px; height: 10px; margin: 0 3px; border-radius: 50%; flex: none; }
.site { width: 16px; height: 16px; flex: none; color: var(--fg-2); }
.site img { width: 16px; height: 16px; display: block; border-radius: 3px; }

.omni .orow { height: 32px; }
.orow .title { flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; }
.orow .detail { flex: 1 1000 auto; min-width: 48px; overflow: hidden; text-overflow: ellipsis; color: var(--fg-2); }
.orow > .ico { color: var(--fg-2); }

/* ---- Bookmark panel ------------------------------------------------------ */

.bookmark { width: min(300px, calc(100vw - 16px)); }
.bookmark form { display: grid; grid-template-columns: auto 1fr; align-items: center; gap: 10px; padding: 9px; }
.bookmark h2 { grid-column: 1 / -1; font-size: 13px; font-weight: 600; }
.bookmark label { color: var(--fg-2); }
.bookmark input, .bookmark select {
  min-width: 0;
  width: 100%;
  height: 28px;
  padding: 0 8px;
  border-radius: 7px;
  background-color: var(--field);
  box-shadow: inset 0 0 0 0.5px var(--field-line);
}
.bookmark select { appearance: none; padding-right: 28px; text-overflow: ellipsis; }
.picker { position: relative; min-width: 0; }
.picker .ico { --ico: 16px; position: absolute; top: 6px; right: 7px; color: var(--fg-2); pointer-events: none; }
.bookmark input { cursor: text; user-select: text; -webkit-user-select: text; }
.bookmark option { background: var(--pop-opaque); color: var(--fg); }
.bookmark .buttons { grid-column: 1 / -1; display: flex; justify-content: flex-end; gap: 8px; margin-top: 2px; }
.bookmark .btn { height: 28px; padding: 0 14px; border-radius: 7px; }
.btn.quiet { background: var(--field); }
.btn.quiet:hover { background: var(--press); }
.btn.primary { background: var(--accent); color: var(--on-accent); }
.btn.primary:hover { background: color-mix(in srgb, var(--accent) 88%, #000); }

/* ---- Toast and tooltip --------------------------------------------------- */

.toast {
  position: fixed;
  top: 52px;
  left: 50%;
  display: flex;
  align-items: center;
  gap: 4px;
  width: max-content;
  max-width: min(440px, calc(100vw - 16px));
  min-height: 36px;
  padding: 5px;
  border-radius: 12px;
  background: #2a2a2d;
  color: #f5f5f7;
  box-shadow: 0 0 0 0.5px rgba(255, 255, 255, 0.12), 0 8px 28px rgba(0, 0, 0, 0.28);
  pointer-events: none;
  opacity: 0;
  visibility: hidden;
  transform: translate(-50%, -6px);
  transition: opacity 150ms ease, transform 150ms ease, visibility 0s 150ms;
}
.toast.show { opacity: 1; visibility: visible; transform: translate(-50%, 0); transition-delay: 0s; pointer-events: auto; }
.toast .text { padding: 4px 9px; line-height: 1.35; overflow-wrap: anywhere; }
.toast button { flex: none; height: 26px; padding: 0 9px; border-radius: 7px; font-weight: 600; color: #8ab8ff; }
.toast button:hover { background: rgba(255, 255, 255, 0.12); }
.toast button:active { background: rgba(255, 255, 255, 0.2); }
.toast button:focus-visible { outline-color: #8ab8ff; outline-offset: -2px; }

.tip {
  display: flex;
  gap: 8px;
  max-width: calc(100vw - 16px);
  padding: 4px 8px;
  border-radius: 7px;
  font-size: 12px;
  white-space: nowrap;
  pointer-events: none;
  visibility: hidden;
  opacity: 0;
}
.tip.show { visibility: visible; opacity: 1; transition: opacity 90ms ease; }

/* ---- Narrow lils: give the width to the address -------------------------- */

@media (max-width: 620px) {
  .promote { width: 30px; padding: 0; }
  .promote .label, .promote .key { display: none; }
  .promote .ico { display: block; }
}
@media (max-width: 420px) {
  .bar { gap: 4px; padding: 0 6px; }
  .trail { gap: 0; }
  /* Both are in the caret menu. */
  .inset { display: none; }
  .url, .addr, .editing .addr { padding: 0 10px; }
  .editing .reload, .editing .promote { display: none; }
}

/* ---- Tokens: style, scheme, preferences ----------------------------------- */

@media (prefers-color-scheme: dark) {
  .wrap {
    color-scheme: dark;
    --bar: rgba(34, 34, 37, 0.76);
    --bar-opaque: #2c2c2f;
    --bar-line: rgba(255, 255, 255, 0.13);
    --fg: #f5f5f7;
    --fg-2: rgba(255, 255, 255, 0.62);
    --field: rgba(255, 255, 255, 0.1);
    --field-hover: rgba(255, 255, 255, 0.14);
    --field-edit: rgba(18, 18, 20, 0.72);
    --field-line: rgba(255, 255, 255, 0.07);
    --hover: rgba(255, 255, 255, 0.11);
    --press: rgba(255, 255, 255, 0.19);
    --pop: rgba(42, 42, 45, 0.88);
    --pop-opaque: #2c2c2f;
    --pop-shadow: 0 0 0 0.5px rgba(0, 0, 0, 0.6), inset 0 0 0 0.5px rgba(255, 255, 255, 0.14), 0 10px 32px rgba(0, 0, 0, 0.5);
    --sel: rgba(255, 255, 255, 0.13);
    --line: rgba(255, 255, 255, 0.13);
    --accent: #6ea8ff;
    --on-accent: #0b1a33;
  }
}
.wrap.solid { --bar: var(--bar-opaque); --pop: var(--pop-opaque); --blur: none; }

@media (prefers-reduced-transparency: reduce) {
  .wrap { --bar: var(--bar-opaque); --pop: var(--pop-opaque); --blur: none; }
}
@media (prefers-contrast: more) {
  .wrap {
    --bar: var(--bar-opaque);
    --pop: var(--pop-opaque);
    --blur: none;
    --wash: transparent !important;
    --fg-2: var(--fg);
    --bar-line: var(--fg);
    --field-line: var(--fg);
    --line: var(--fg);
    --pop-shadow: 0 0 0 1px var(--fg), 0 10px 32px rgba(0, 0, 0, 0.3);
  }
  .url, .bookmark input, .bookmark select { box-shadow: inset 0 0 0 1px var(--field-line); }
  .toast { box-shadow: 0 0 0 1px #fff; }
}
@media (prefers-reduced-motion: reduce) {
  .bar, .toast { transition-property: opacity, visibility; transform: none; }
  .toast, .toast.show { transform: translateX(-50%); }
}
/* Forced colours drop shadows and translucent fills, so edges and the chosen
   row are drawn with system colours. */
@media (forced-colors: active) {
  .wrap { --accent: Highlight; --fg-2: CanvasText; }
  .bar { border-bottom: 1px solid CanvasText; background: Canvas; }
  .url, .omni, .menu, .bookmark, .tip, .toast, .bookmark input, .bookmark select, .buttons .btn { border: 1px solid CanvasText; }
  .addr { border: 2px solid Highlight; }
  .omni, .menu, .bookmark, .tip { background: Canvas; }
  .item:focus, .orow.sel { background: Highlight; color: HighlightText; forced-color-adjust: none; }
  .item:focus *, .orow.sel * { color: inherit; }
  .btn.primary { color: HighlightText; forced-color-adjust: none; }
  .btn:hover, .btn[aria-expanded="true"] { outline: 1px solid Highlight; }
  .btn[aria-disabled="true"] { color: GrayText; opacity: 1; }
  .dot { forced-color-adjust: none; }
}
`;
}

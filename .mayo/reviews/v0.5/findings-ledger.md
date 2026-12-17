# v0.5 findings ledger

Whole-branch review of v0.5 on `perf/fetch-new-history`.

Original fixed point: `5a2ba5c`
Initial reviewed point: the commit that adds this file

## Settled before the review

Decisions by mygirleatsmayo that replace older spec text.

- D1 · #2 stories 2 to 5 ask for a Fallback browser · #27 replaces this: there is no Fallback browser. With no browser relay, links open as tabs in the Primary browser.
- D2 · #31 and #32 ask for public platform behavior only · ADR-0006 replaces this: a private call brings one lil forward.
- D3 · The app needs macOS 26 or later.
- D4 · An incognito link never opens in a normal window. With no browser open, the palette stays open and shows a short message.
- D5 · With "Allow in Incognito" off, an incognito link opens nothing and shows a message. This replaces v0.4's normal lil with a notice. Decided on 2026-12-16; not built yet.
- D6 · The speed and memory work changes no feature, look, or behavior. What we chose to leave out stays out: Settings teardown, the focus fast path, SIMD search, a custom URL parser, a custom streaming JSON decoder, and a baked nap blur.

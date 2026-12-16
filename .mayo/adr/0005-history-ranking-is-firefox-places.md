# Rank history as Firefox Places does

The palette's own ranking rules put a rarely visited site above a page opened every day, so typed text now ranks history by a model production software already uses (#59). We chose Firefox's Places: every typed word must occur in the title or URL, pages where the words start words come first, and frecency orders the rest. It is the smallest complete model, and it needs only three numbers per page.

Chromium's `HistoryQuickProvider` was the obvious alternative for a Chromium companion. It scores each visit's age and type, which `chrome.history.search` doesn't give, and it drops weak matches: `hub` would not find `github.com`. Firefox's origin score also needs per-visit data (the days an origin was typed on), so we use the total of the origin's pages instead.

Firefox's code is MPL-2.0, so this is a port of the algorithm and no code is copied. The palette ranks in Swift and the hoverbar in JavaScript (#61); `fixtures/history-ranking.json` keeps them the same.

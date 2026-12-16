// Back ledger: what the extension knows of a lil tab's session history.
//
// No extension API lists a tab's back entries, so the worker keeps its own,
// from two sources:
//   - webNavigation.onCommitted, for every document the tab loads. It cannot
//     say whether a load pushed an entry or replaced one, nor where a
//     traversal landed, so its answer is a guess.
//   - the page's own report (overlay.js): `history.length`, and
//     `navigation.entries()`, the same-origin run around the current entry,
//     each with a stable key. It settles the guess.
// When the two cannot be made to agree, something was missed, and every entry
// the page itself does not vouch for is dropped. A row in the Back menu jumps
// by count, so a missing row is better than a wrong one.
//
// A ledger: { entries: [{url, key?, title?}], index, skipped, documentId,
//             other?, carried? }
//   skipped  entries older than entries[0] that were never seen
//   other    the ledger as it stands if the last commit was the other kind
//   carried  pages from before a Lil Nap, nearest first. Waking loads the page
//            in a new tab, which has no history of its own.
//
// verified (Chrome 159): pushState and replaceState raise the same event with
// the same qualifiers; location.replace() and a scripted location change both
// report client_redirect; a failed load adds an entry but is never committed.

const LEDGER_MAX = 50; // Chromium's own cap on a tab's session history
const BACK_ROWS = 12; // as many as Chromium's Back menu
const EMPTY_LEDGER = { entries: [], index: -1, skipped: 0 };

const ledgerLength = (ledger) => ledger.skipped + ledger.entries.length;

// A main-frame document committed in the tab.
function ledgerCommit(ledger, { url, transitionType, transitionQualifiers = [], documentId }) {
  const { entries, index, other, ...rest } = ledger || EMPTY_LEDGER;
  const here = entries[index];
  if (transitionQualifiers.includes("forward_back")) {
    const to = nearestEntry(entries, index, url);
    if (to >= 0) return { ...rest, entries, index: to, documentId };
    return { ...rest, entries: [{ url }], index: 0, skipped: ledgerLength(ledger || EMPTY_LEDGER), documentId };
  }
  if (here && transitionType === "reload" && here.url === url) return { ...rest, entries, index, documentId };

  const pushed = { ...rest, entries: [...entries.slice(0, index + 1), { url }], index: index + 1, documentId };
  if (ledgerLength(pushed) > LEDGER_MAX) {
    if (pushed.skipped) pushed.skipped -= 1;
    else pushed.entries.shift(), (pushed.index -= 1);
  }
  if (!here) return pushed;
  const replaced = { ...rest, entries: entries.with(index, { url }), index, documentId };
  return transitionQualifiers.includes("client_redirect")
    ? { ...replaced, other: pushed }
    : { ...pushed, other: replaced };
}

// The entry a traversal to `url` most likely reached: the nearest one that is
// not the current entry, a step back before a step forward. The current one
// counts last: Back from a failed load returns to it.
function nearestEntry(entries, index, url) {
  for (let step = 1; step < LEDGER_MAX; step++) {
    if (entries[index - step]?.url === url) return index - step;
    if (entries[index + step]?.url === url) return index + step;
  }
  return entries[index]?.url === url ? index : -1;
}

// The page's report: `entries` is its same-origin run, `index` its place in it.
function ledgerReport(ledger, { title, entries: run, index: at, length }) {
  const { carried, documentId } = ledger || EMPTY_LEDGER;
  const place = placeRun(ledger || EMPTY_LEDGER, run, at, length);
  const known = place ? place.ledger.entries : [];
  const start = place ? place.start : 0;
  const titles = new Map(known.filter((e) => e.key && e.title).map((e) => [e.key, e.title]));
  const seen = run.map(({ key, url }, i) => {
    const before = known[start + i];
    return {
      key,
      url: url || (before && before.url), // hidden by a page with a no-referrer policy
      title: (i === at && title) || titles.get(key) || (before && before.url === url ? before.title : undefined),
    };
  });
  const head = known.slice(0, Math.max(0, start));
  const skipped = place ? Math.max(0, place.ledger.skipped + Math.min(0, start)) : Math.max(0, length - run.length);
  // Forward entries survive a traversal, not a push, after which the history
  // is too short to hold them. It may be longer: a failed load is in it.
  const ahead = known.slice(Math.max(0, start + run.length));
  const tail = skipped + head.length + run.length + ahead.length <= length ? ahead : [];
  return { entries: [...head, ...seen, ...tail], index: head.length + at, skipped, documentId, carried };
}

// Where the page's run begins among the ledger's entries; null when the two
// cannot be matched.
function placeRun(ledger, run, at, length) {
  for (let i = 0; i < run.length; i++) {
    const found = ledger.entries.findIndex((e) => e.key === run[i].key);
    if (found >= 0) return { ledger, start: found - i };
  }
  const guesses = [ledger, ledger.other].filter((g) => g && g.entries.length);
  const exact = guesses.find((g) => ledgerLength(g) === length);
  if (exact) return { ledger: exact, start: exact.index - at };
  // The page added entries of its own before it could report.
  const grown = guesses.find((g) => ledgerLength(g) + at === length);
  return grown ? { ledger: grown, start: grown.index } : null;
}

function ledgerTitle(ledger, title) {
  const entries = ledger.entries.with(ledger.index, { ...ledger.entries[ledger.index], title });
  return { ...ledger, entries };
}

// The Back menu: nearest first. `steps` counts entries back in this tab's own
// history; `carried` indexes a page from before a nap. `more`: older entries
// exist that cannot be listed.
function ledgerBack(ledger) {
  const { entries, index, skipped, carried = [] } = ledger || EMPTY_LEDGER;
  const own = entries.slice(0, Math.max(0, index)).reverse();
  const rows = own.map(({ url, title }, i) => ({ url, title, steps: i + 1 })).filter((row) => row.url);
  if (!skipped) rows.push(...carried.map(({ url, title }, i) => ({ url, title, carried: i })));
  return { rows: rows.slice(0, BACK_ROWS), more: skipped > 0 && rows.length < BACK_ROWS };
}

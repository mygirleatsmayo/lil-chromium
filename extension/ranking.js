// History ranking for the hoverbar's address suggestions (issue #61): Firefox's
// model, Places, as the palette ranks. A port of #59's
// `mac/Sources/LilChromiumApp/Ranking.swift`, which names Firefox's functions and
// says where the model is adapted. `fixtures/history-ranking.json` keeps the two
// in step.
//
// Where it differs from the Swift code, and why:
//   - Strings stay UTF-16, and folding one keeps its length, so the text before
//     its case is dropped tells where words start. UTF-8 needs a table for that.
//   - Pages only. The hoverbar has no origin rows and no inline completion.
//   - Words match in any order: `palette.wordMatch` is the palette's setting.
//   - `file:` pages count. The palette groups history by host, so it has none.
//
// A classic script: background.js loads it with importScripts.

// Chromium can omit fields that the palette and hoverbar both need.
function historyItem({ url, title = "", lastVisitTime = 0, visitCount = 0, typedCount = 0 }) {
  return { url, title, lastVisitTime, visitCount, typedCount };
}

/** What `rankHistory` reads, built once per history load. */
function buildHistoryIndex(items, nowMs) {
  const pages = [];
  for (const item of items) {
    try {
      pages.push(historyPage(historyItem(item), new URL(item.url), nowMs));
    } catch {
      // Not a URL: no page to suggest.
    }
  }
  pages.sort((a, b) => b.frecency - a.frecency || (a.url < b.url ? -1 : 1));
  // Only matching spellings compete for the row (#51). Keep the preference
  // order for duplicates so unique pages need no extra matching.
  const variants = new Map();
  for (const group of Map.groupBy(pages.keys(), (i) => pages[i].key).values()) {
    if (group.length < 2) continue;
    group.sort((i, j) => pages[j].visitCount - pages[i].visitCount || pages[j].frecency - pages[i].frecency ||
      pages[j].lastVisitTime - pages[i].lastVisitTime || i - j);
    for (const i of group) variants.set(i, group);
  }

  // Each page's title, NUL, URL, NUL, end to end. No term spans a NUL.
  const texts = pages.map((page) =>
    withoutDiacritics(`${first255(page.title)}\0${first255(withoutEscapesOrScheme(page.url))}\0`)
  );
  const starts = [0];
  for (const text of texts) starts.push(starts.at(-1) + text.length);
  const cased = texts.join("");
  return { pages, variants, starts, cased, text: lowercased(cased) };
}

function historyPage({ url: href, title, lastVisitTime, visitCount, typedCount }, url, nowMs) {
  // `Ranking.frecency`: every visit is dated at the last one, and a typed visit
  // counts double.
  const visits = Math.max(visitCount, typedCount, 1);
  const ageDays = Math.max(0, nowMs - lastVisitTime) / 86_400_000;
  return {
    url: href,
    title,
    host: url.host.replace(/^www\./, ""),
    // `URLParts.pageKey`. `URL` has already done the host's case, the default
    // port and the empty path.
    key: url.href.replace(/#.*/, "").replace(/^https?:\/\/(?:www\.)?/, "https://"),
    visitCount,
    lastVisitTime,
    frecency: (100 * typedCount + 50 * (visits - typedCount)) * 0.5 ** (ageDays / 30),
  };
}

/**
 * Up to `rows` pages for `query`, best first, at most `perHost` from one host:
 * those where every word starts a word, then those where some word doesn't.
 */
function rankHistory(index, query, { rows, perHost }) {
  const terms = withoutEscapesOrScheme(lowercased(query).replace(/^\p{White_Space}+/u, ""))
    .split(/\p{White_Space}+/u)
    .map((word) => lowercased(withoutDiacritics(word)))
    .filter(Boolean);
  if (!terms.length) return [];

  const found = [];
  const hostRows = new Map();
  const add = (page) => {
    const count = hostRows.get(page.host) ?? 0;
    if (count === perHost) return;
    hostRows.set(page.host, count + 1);
    found.push(page);
  };
  const insideWords = [];
  const winners = new Map();
  for (let i = nextPage(index, terms, 0); i !== -1 && found.length < rows; i = nextPage(index, terms, i + 1)) {
    const variants = index.variants.get(i);
    if (variants) {
      if (!winners.has(variants)) {
        const winner = variants.find((j) => {
          const text = index.text.slice(index.starts[j], index.starts[j + 1]);
          return terms.every((term) => text.includes(term));
        });
        winners.set(variants, winner);
      }
      if (winners.get(variants) !== i) continue;
    }
    if (terms.every((term) => startsWordIn(index, term, i))) add(index.pages[i]);
    else insideWords.push(index.pages[i]);
  }
  for (const page of insideWords) {
    if (found.length === rows) break;
    add(page);
  }
  return found;
}

/**
 * The first page, from `page` on, that contains every term; -1 if none does.
 * Each term in turn jumps to the next page that has it, until all agree on one,
 * so the rarest term sets the pace.
 */
function nextPage({ starts, text }, terms, page) {
  for (let agreeing = 0, i = 0; agreeing < terms.length; i = (i + 1) % terms.length) {
    const at = text.indexOf(terms[i], starts[page]);
    if (at === -1) return -1;
    if (at >= starts[page + 1]) {
      do page++;
      while (at >= starts[page + 1]);
      agreeing = 0;
    }
    agreeing++;
  }
  return page;
}

/** Whether `term`, which the page contains, starts a word somewhere in it. */
function startsWordIn({ starts, text, cased }, term, page) {
  const isLowercase = (code) => code >= 97 && code <= 122;
  const start = starts[page];
  const pageText = text.slice(start, starts[page + 1]);
  for (let at = pageText.indexOf(term); at !== -1; at = pageText.indexOf(term, at + 1)) {
    // Anywhere but at a lowercase a–z after a letter (32 is the case bit).
    if (!isLowercase(cased.charCodeAt(start + at)) || !isLowercase(cased.charCodeAt(start + at - 1) | 32)) return true;
  }
  return false;
}

/** Percent-decoded, if that gives valid text, and without its web scheme. */
function withoutEscapesOrScheme(url) {
  let decoded = url;
  try {
    decoded = decodeURIComponent(url);
  } catch {
    // Not percent-encoded text: it is matched as it is.
  }
  return decoded.replace(/^(?:https?|ftp):\/\//, "");
}

function withoutDiacritics(text) {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

/** `toLowerCase`, but Σ is always σ, wherever in a word it is, as in Swift. */
function lowercased(text) {
  return text.replaceAll("Σ", "σ").toLowerCase();
}

/** By code point, as Swift counts. */
function first255(text) {
  return text.length > 255 ? [...text].slice(0, 255).join("") : text;
}

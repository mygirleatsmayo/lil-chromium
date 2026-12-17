import { test } from "node:test";
import assert from "node:assert/strict";
import { boot } from "./harness.js";
import { fixture } from "./fixture.js";

// The hoverbar's address suggestions rank history as the palette does (issue
// #61): the Swift suite ranks the same fixture. The production worker answers
// each query.

const { nowMs, cases } = fixture("history-ranking");
const DAY_MS = 86_400_000;

const visit = ({ url, title, visits, typed, daysAgo = 1 }) => ({
  url,
  title,
  visitCount: visits,
  typedCount: typed,
  lastVisitTime: nowMs - daysAgo * DAY_MS,
});

async function bootWith(history) {
  // Everything the browser keeps: the fixture has visits older than 90 days.
  const env = await boot({ history, clock: true });
  assert.equal(env.clock.now(), nowMs, "the worker's clock is the fixture's");
  await env.deliver({ ...fixture("message-config-update"), history: { windowDays: 0 } });
  return env;
}

async function suggest(env, query) {
  const { suggestions } = await env.message({ action: "omnibox", query });
  return Array.from(suggestions, (s) => s.url);
}

for (const { name, history, queries } of cases) {
  test(`shared ranking: ${name} (#61)`, async () => {
    const env = await bootWith(history.map(visit));
    for (const { query, pages } of queries) assert.deepEqual(await suggest(env, query), pages, query);
  });
}

test("a page visited daily months ago is found behind hundreds of newer matches (#61)", async () => {
  const newer = Array.from({ length: 300 }, (_, i) => visit({ url: `https://site${i}.example/a`, title: "Gizmo", visits: 1 }));
  const daily = visit({ url: "https://daily.example/a", title: "Gizmo", visits: 900, daysAgo: 80 });
  const env = await bootWith([...newer, daily]);

  assert.equal((await suggest(env, "gizmo"))[0], daily.url);
});

test("at most 3 suggestions per host and 7 in all (#61)", async () => {
  const pages = (host) => ["a", "b", "c", "d"].map((path) => visit({ url: `https://${host}/${path}`, title: "Gizmo" }));
  const env = await bootWith(["one.example", "www.one.example", "two.example", "three.example"].flatMap(pages));

  const hosts = (await suggest(env, "gizmo")).map((url) => new URL(url).host.replace("www.", ""));
  assert.deepEqual(hosts, ["one.example", "one.example", "one.example", "three.example", "three.example", "three.example", "two.example"]);
});

test("a page with no title is suggested without one, for the hoverbar to name by its address", async () => {
  const env = await bootWith([visit({ url: "https://github.com/pulls", title: "" })]);
  const { suggestions } = await env.message({ action: "omnibox", query: "git" });
  assert.deepEqual({ ...suggestions[0] }, { url: "https://github.com/pulls", title: "", host: "github.com" });
});

test("one typing burst reads history once, and the next reads it afresh (#61)", async () => {
  const env = await bootWith([visit({ url: "https://old.example/a", title: "Gizmo" })]);
  const history = env.chrome.history;
  const search = history.search;
  let reads = 0;
  history.search = async (query) => {
    reads++;
    return [...(await search(query)), visit({ url: `https://read${reads}.example/a`, title: "Gizmo", visits: 1 })];
  };

  await Promise.all([suggest(env, "g"), suggest(env, "gi")]);
  await env.clock.advance(9_000);
  assert.deepEqual(await suggest(env, "gizmo"), ["https://old.example/a", "https://read1.example/a"]);
  await env.clock.advance(9_000);
  await suggest(env, "gizmo");
  assert.equal(reads, 1, "each keystroke extends the burst");

  env.clock.clearAll(); // Simulate a suspended worker whose expiry timer hasn't run.
  await env.clock.advance(11_000);
  assert.deepEqual(await suggest(env, "gizmo"), ["https://old.example/a", "https://read2.example/a"]);
});

test("deletion during a suggestion read drops the stale reply", async () => {
  const page = visit({ url: "https://old.example/a", title: "Gizmo" });
  const env = await bootWith([page]);
  const history = env.chrome.history;
  const search = history.search;
  history.search = async (query) => {
    const stale = await search(query);
    await history.deleteUrl({ url: page.url });
    await history.onVisitRemoved.fire({ allHistory: false, urls: [page.url] });
    return stale;
  };
  assert.deepEqual(await suggest(env, "gizmo"), []);
});

test("a failed history read is tried again on the next keystroke (#61)", async () => {
  const env = await bootWith([visit({ url: "https://a.example/a", title: "Gizmo" })]);
  const history = env.chrome.history;
  const search = history.search;
  history.search = async () => {
    throw new Error("history.search rejected");
  };
  assert.deepEqual(await suggest(env, "giz"), []);

  history.search = search;
  assert.deepEqual(await suggest(env, "gizm"), ["https://a.example/a"]);
});

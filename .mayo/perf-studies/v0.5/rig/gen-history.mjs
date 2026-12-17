#!/usr/bin/env node
// gen-history.mjs <profileDir> [itemCount=40000]
// Boots throwaway Chrome briefly to initialize its exact SQLite History schema,
// closes it, then bulk-inserts `itemCount` deterministic synthetic history rows
// within the last 85 days (matching scripts/ranking-timing.mjs distribution).
// NEVER reads or touches any user profile or real history.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Chrome, sleep } from "./harness.mjs";

const RARE = ["gizmo", "periscope", "quokka", "marzipan"];

function generateItems(count, nowMs) {
  let seed = 42;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 2 ** 32;
  const common = (
    "the fix release review app team notes guide issue pull request project design status report " +
    "weekly plan docs search music video travel recipe budget photo market python swift browser window"
  ).split(" ");
  const word = () => common[Math.floor(random() ** 1.5 * common.length)];
  const words = (n) => Array.from({ length: n }, word);
  const hosts = Array.from({ length: 1500 }, (_, i) => {
    const site = i === 0 ? "github" : `${word()}${word()}${i}`;
    return `${["", "www.", "", "docs."][i % 4]}${site}.${["com", "org", "dev", "co.uk"][i % 4]}`;
  });
  return Array.from({ length: count }, (_, i) => {
    const title = words(3 + Math.floor(random() * 6));
    if (i % Math.max(1, Math.floor(count / 5)) < RARE.length) title.push(RARE[i % Math.max(1, Math.floor(count / 5))]);
    const query = random() < 0.3 ? `?id=${i}&ref=${word()}` : "";
    const visits = 1 + Math.floor(40 * random() ** 6);
    return {
      url: `https://${hosts[Math.floor(random() ** 3 * hosts.length)]}/${words(2).join("/")}/${words(2).join("-")}-${i}${query}`,
      title: title.map((w) => w[0].toUpperCase() + w.slice(1)).join(" "),
      lastVisitTime: nowMs - Math.floor(random() * 85 * 86_400_000),
      visitCount: visits,
      typedCount: random() < 0.05 ? Math.ceil(visits / 2) : 0,
    };
  });
}

export async function createProfileWithHistory(profileDir, count = 40_000) {
  fs.rmSync(profileDir, { recursive: true, force: true });
  fs.mkdirSync(profileDir, { recursive: true });

  // Launch Chrome headless-style briefly (no extension) so it creates Default/History with exact schema
  const c = await Chrome.start({ profile: profileDir, ext: null, args: ["--headless=new", "about:blank"] });
  await sleep(800);
  await c.close();
  await sleep(400);

  const histDb = path.join(profileDir, "Default", "History");
  if (!fs.existsSync(histDb)) {
    throw new Error(`Expected Chrome History DB at ${histDb}`);
  }

  const nowMs = Date.now() - 60_000; // 1 min ago so delta tests can add newer visits cleanly
  const items = generateItems(count, nowMs);

  // Chrome timestamp: microseconds since 1601-01-01T00:00:00Z
  const toChromeUs = (unixMs) => Math.floor((unixMs + 11_644_473_600_000) * 1000);
  const esc = (s) => s.replace(/'/g, "''");

  const sqlPath = path.join(profileDir, "seed.sql");
  const chunks = ["PRAGMA synchronous = OFF; PRAGMA journal_mode = MEMORY; BEGIN TRANSACTION;"];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const id = i + 100;
    const ts = toChromeUs(it.lastVisitTime);
    chunks.push(
      `INSERT INTO urls (id, url, title, visit_count, typed_count, last_visit_time, hidden) VALUES (${id}, '${esc(it.url)}', '${esc(it.title)}', ${it.visitCount}, ${it.typedCount}, ${ts}, 0);`
    );
    chunks.push(
      `INSERT INTO visits (url, visit_time, from_visit, transition, segment_id, visit_duration, incremented_omnibox_typed_score) VALUES (${id}, ${ts}, 0, 805306368, 0, 0, 0);`
    );
  }
  chunks.push("COMMIT;");
  fs.writeFileSync(sqlPath, chunks.join("\n"));

  execFileSync("sqlite3", [histDb, `.read ${sqlPath}`], { stdio: "pipe" });
  fs.rmSync(sqlPath, { force: true });

  const rowCount = execFileSync("sqlite3", [histDb, "SELECT COUNT(*) FROM urls WHERE hidden = 0;"], { encoding: "utf8" }).trim();
  return { histDb, count: Number(rowCount), nowMs };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const dir = process.argv[2];
  const n = +(process.argv[3] || 40000);
  if (!dir) { console.error("usage: gen-history.mjs <profileDir> [count]"); process.exit(1); }
  const res = await createProfileWithHistory(dir, n);
  console.log(JSON.stringify(res));
}

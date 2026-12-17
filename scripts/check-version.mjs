#!/usr/bin/env node
// Fails a change to extension/ that does not name a new extension build: its
// `version_name` must differ from the base's, and its leading number must not
// go down (v0.5 shipped 0.5.0-final-review after 0.5.5-review-fixes).
// CI runs it on every pull request; it works on any branch too:
//
//   node scripts/check-version-name.mjs origin/main

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const MANIFEST = "extension/manifest.json";

/** The leading dotted number of a build name: "0.5.6-history-titles" → [0, 5, 6]. */
export function buildNumber(name) {
  const match = /^\d+(?:\.\d+)*/.exec(name);
  return match && match[0].split(".").map(Number);
}

function compare(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const difference = (a[i] ?? 0) - (b[i] ?? 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

/** Why the change's build name fails, or null when it passes. */
export function versionNameProblem({ before, after, extensionChanged }) {
  if (!extensionChanged) return null;
  if (after === before) return `extension/ changed, but version_name is still "${after}": name the new build.`;
  const number = buildNumber(after);
  if (!number) return `version_name "${after}" must start with a version number, as in "0.5.6-history-titles".`;
  const prior = buildNumber(before);
  if (prior && compare(number, prior) < 0) return `version_name went down, from "${before}" to "${after}".`;
  return null;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.argv[2];
  if (!base) {
    console.error("usage: node scripts/check-version-name.mjs <base-ref>");
    process.exit(2);
  }
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  const nameAt = (ref) => JSON.parse(git("show", `${ref}:${MANIFEST}`)).version_name;
  const problem = versionNameProblem({
    before: nameAt(base),
    after: nameAt("HEAD"),
    extensionChanged: git("diff", "--name-only", `${base}...HEAD`, "--", "extension/") !== "",
  });
  if (problem) {
    // An annotation puts the message on the manifest in the pull request.
    console.error(`${process.env.GITHUB_ACTIONS ? `::error file=${MANIFEST}::` : ""}${problem}`);
    process.exit(1);
  }
}

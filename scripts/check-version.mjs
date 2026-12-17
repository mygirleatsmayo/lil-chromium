#!/usr/bin/env node
// Fails a change to shipped files that does not name a new build: `version` in
// the extension manifest must be three-number SemVer above the base's, and
// `version_name` that version plus a slug, as in "0.5.7-lint". The app ships
// the same `version` as CFBundleShortVersionString (scripts/bundle-app.sh), so
// a change to the app counts too. v0.5 shipped 0.5.0-final-review after
// 0.5.5-review-fixes (R12).
// CI runs it on every pull request; it works on any branch too:
//
//   node scripts/check-version.mjs origin/main

import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

const MANIFEST = "extension/manifest.json";
// Follow the inputs to make app. Keep the probe exclusions in sync with
// the targets in mac/Package.swift and the binaries copied by scripts/bundle-app.sh.
const SHIPPED = [
  "Makefile",
  "scripts/bundle-app.sh",
  "scripts/channel.sh",
  "brand/",
  "extension/",
  ":!extension/test/",
  "mac/",
  ":!mac/Tests/",
  ":!mac/Sources/LilFocusProbe/",
  ":!mac/Sources/lil-focus-probe/",
];
const SEMVER = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)$/;
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** Dotted numbers compared part by part, as numbers: 1 when a > b. */
function compare(a, b) {
  const [x, y] = [a, b].map((v) => v.split(".").map(Number));
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const difference = (x[i] ?? 0) - (y[i] ?? 0);
    if (difference) return Math.sign(difference);
  }
  return 0;
}

/** Why the change's build fails, or null when it passes. `before` and `after` are manifests. */
export function versionProblem({ before, after, shippedChanged }) {
  if (!shippedChanged) return null;
  const { version, version_name: name } = after;
  if (!SEMVER.test(version)) return `version "${version}" must be three numbers, as in "0.5.7".`;
  if (compare(version, before.version) <= 0)
    return `shipped files changed, but version went from "${before.version}" to "${version}": raise it.`;
  const slug = name?.startsWith(`${version}-`) && name.slice(version.length + 1);
  if (!slug || !SLUG.test(slug))
    return `version_name "${name}" must be the version plus a slug, as in "${version}-lint".`;
  return null;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = process.argv[2];
  if (!base) {
    console.error("usage: node scripts/check-version.mjs <base-ref>");
    process.exit(2);
  }
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" });
  const manifestAt = (ref) => JSON.parse(git("show", `${ref}:${MANIFEST}`));
  const problem = versionProblem({
    before: manifestAt(base),
    after: manifestAt("HEAD"),
    shippedChanged: git("diff", "--name-only", `${base}...HEAD`, "--", ...SHIPPED) !== "",
  });
  if (problem) {
    // An annotation puts the message on the manifest in the pull request.
    console.error(`${process.env.GITHUB_ACTIONS ? `::error file=${MANIFEST}::` : ""}${problem}`);
    process.exit(1);
  }
}

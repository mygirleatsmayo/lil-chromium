import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";

import { versionProblem } from "./check-version.mjs";

const build = (version, version_name) => ({ version, version_name });
const check = (before, after, shippedChanged = true) => versionProblem({ before, after, shippedChanged });
const main = build("0.5.6", "0.5.6-history-titles");

test("a change to shipped files must raise version", () => {
  assert.equal(check(main, build("0.5.7", "0.5.7-lint")), null);
  assert.match(check(main, build("0.5.6", "0.5.6-lint")), /went from "0\.5\.6" to "0\.5\.6"/);
  assert.match(check(build("0.5.5", "0.5.5-review-fixes"), build("0.5.0", "0.5.0-final-review")), /raise it/, "R12");
  assert.equal(check(build("0.5.9", "0.5.9-x"), build("0.5.10", "0.5.10-y")), null, "parts compare as numbers");
});

test("no shipped change, nothing to name", () => {
  assert.equal(check(main, main, false), null, "a change only to tests or the focus probe");
});

test("version is three-number SemVer", () => {
  for (const version of ["0.6", "0.6.0.1", "0.06.0", "v0.6.0", "0.6.0-beta"]) {
    assert.match(check(main, build(version, `${version}-x`)), /three numbers/, version);
  }
});

test("version_name is the version plus a slug", () => {
  for (const name of [undefined, "0.5.7", "0.5.7-", "0.5.6-lint", "lint", "0.5.7-Lint", "0.5.7_lint"]) {
    assert.match(check(main, build("0.5.7", name)), /must be the version plus a slug/, String(name));
  }
  assert.equal(check(main, build("0.5.7", "0.5.7-palette-hoverbar")), null);
});

test("the version check covers the bundle inputs and skips tests and the focus probe", (t) => {
  const cwd = mkdtempSync(join(tmpdir(), "check-version-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  // Keep the fixture independent of the caller's Git directory, index and hooks.
  const options = { cwd, env: { PATH: process.env.PATH, HOME: cwd }, encoding: "utf8" };
  const git = (...args) => execFileSync("git", args, options);
  git("init", "-q");
  const commit = (file, content = "") => {
    mkdirSync(join(cwd, dirname(file)), { recursive: true });
    writeFileSync(join(cwd, file), content);
    git("add", file);
    git("commit", "-qm", file);
  };
  git("config", "user.name", "Test");
  git("config", "user.email", "test@example.com");
  commit("extension/manifest.json", JSON.stringify(main));

  const shipped = [
    "scripts/bundle-app.sh", "scripts/channel.sh", "Makefile", "brand/AppIcon.icon/icon.json",
    "brand/next/icon-16.png", "extension/background.js", "mac/Sources/LilShared/Config.swift",
  ];
  const excluded = [
    "extension/test/fixture.js", "mac/Tests/T.swift", "mac/Sources/LilFocusProbe/P.swift",
    "mac/Sources/lil-focus-probe/main.swift",
  ];
  const script = join(import.meta.dirname, "check-version.mjs");
  for (const file of [...shipped, ...excluded]) {
    commit(file);
    const result = spawnSync(process.execPath, [script, "HEAD^"], options);
    assert.equal(result.status, shipped.includes(file) ? 1 : 0, file + ": " + result.stderr);
    if (shipped.includes(file)) assert.match(result.stderr, /raise it/, file);
  }
});

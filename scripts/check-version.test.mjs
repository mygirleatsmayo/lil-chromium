import { test } from "node:test";
import assert from "node:assert/strict";

import { versionProblem } from "./check-version.mjs";

const build = (version, version_name) => ({ version, version_name });
const check = (before, after, shippedChanged = true) => versionProblem({ before, after, shippedChanged });
const main = build("0.5.6", "0.5.6-history-titles");

test("a change to the shipped extension must raise version", () => {
  assert.equal(check(main, build("0.5.7", "0.5.7-lint")), null);
  assert.match(check(main, build("0.5.6", "0.5.6-lint")), /went from "0\.5\.6" to "0\.5\.6"/);
  assert.match(check(build("0.5.5", "0.5.5-review-fixes"), build("0.5.0", "0.5.0-final-review")), /raise it/, "R12");
  assert.equal(check(build("0.5.9", "0.5.9-x"), build("0.5.10", "0.5.10-y")), null, "parts compare as numbers");
});

test("no shipped change, nothing to name", () => {
  assert.equal(check(main, main, false), null, "a change only under extension/test/");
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

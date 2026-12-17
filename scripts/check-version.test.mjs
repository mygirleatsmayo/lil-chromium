import { test } from "node:test";
import assert from "node:assert/strict";

import { versionNameProblem } from "./check-version-name.mjs";

const check = (before, after, extensionChanged = true) => versionNameProblem({ before, after, extensionChanged });

test("a change to extension/ must name a new build", () => {
  assert.match(check("0.5.6-history-titles", "0.5.6-history-titles"), /still "0\.5\.6-history-titles"/);
  assert.equal(check("0.5.6-history-titles", "0.5.6-history-titles", false), null, "no change, nothing to name");
});

test("a new slug may keep the number; the number may only go up", () => {
  assert.equal(check("0.5.0", "0.5.0-message-docs"), null);
  assert.equal(check("0.5.6-history-titles", "0.5.7-linter"), null);
  assert.equal(check("0.5.9-x", "0.5.10-y"), null, "parts compare as numbers, not text");
  assert.equal(check("0.5.6-x", "0.6-y"), null);
  assert.match(check("0.5.5-review-fixes", "0.5.0-final-review"), /went down/, "v0.5 defect R12");
  assert.match(check("0.5.1", "0.5-x"), /went down/, "a missing part counts as 0");
});

test("a build name starts with its number", () => {
  assert.match(check("0.5.6-history-titles", "history-titles"), /must start with a version number/);
});

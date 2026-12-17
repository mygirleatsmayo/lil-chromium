import { fileURLToPath } from "node:url";
import js from "@eslint/js";
import { includeIgnoreFile } from "eslint/config";
import globals from "globals";

// The extension's own files are classic scripts that share one global scope per
// load: the worker pulls its helpers in with importScripts, and the worker
// injects the hoverbar files ahead of overlay.js. Each list names what a
// load's other files define, so `no-undef` still catches a typo.
const workerHelpers = [
  // ranking.js
  "historyItem",
  "buildHistoryIndex",
  "rankHistory",
  // back-ledger.js
  "EMPTY_LEDGER",
  "ledgerCommit",
  "ledgerReport",
  "ledgerTitle",
  "ledgerBack",
  // focus-trace.js
  "focusTrace",
  "focusTraceInit",
  "focusTraceControl",
  "focusTraceLilCreated",
];
const hoverbarHelpers = [
  // icons.js
  "icon",
  "setIcon",
  "element",
  "siteIconSlot",
  "createSiteIcons",
  // style.js
  "hoverbarStyle",
  // menu.js
  "createPopover",
  "createMenu",
  "attachMenu",
  // feedback.js
  "createToasts",
  "createTooltips",
  // bookmark.js
  "createBookmarks",
  // address.js
  "createAddress",
  "addressParts",
  // bar.js
  "createHoverbar",
];
const readonly = (names) => Object.fromEntries(names.map((name) => [name, "readonly"]));

const unusedVars = { argsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_", ignoreRestSiblings: true };

export default [
  // Skip what git ignores: build output holds copies of the extension, and
  // installed skills are third-party code.
  includeIgnoreFile(fileURLToPath(new URL(".gitignore", import.meta.url))),
  { ignores: [".mayo/"] },
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  js.configs.recommended,
  {
    rules: {
      // Independent async work belongs in Promise.all. Where order matters,
      // say why in an eslint-disable comment (v0.5 defect R13).
      "no-await-in-loop": "error",
      "no-unused-vars": ["error", unusedVars],
    },
  },
  {
    files: ["extension/**/*.js"],
    ignores: ["extension/test/**"],
    languageOptions: {
      sourceType: "script",
      globals: { ...globals.browser, ...globals.serviceworker, chrome: "readonly" },
    },
    rules: {
      // A top-level function is another file's import.
      "no-unused-vars": ["error", { ...unusedVars, vars: "local" }],
      // The helper lists below reach the file that defines each helper too.
      "no-redeclare": ["error", { builtinGlobals: false }],
    },
  },
  { files: ["extension/background.js"], languageOptions: { globals: readonly(workerHelpers) } },
  { files: ["extension/hoverbar/*.js", "extension/overlay.js"], languageOptions: { globals: readonly(hoverbarHelpers) } },
  {
    files: ["extension/test/**", "scripts/**", "eslint.config.js"],
    languageOptions: { globals: globals.node },
  },
  // A test drives the worker one event at a time: the order is the test.
  { files: ["extension/test/**"], rules: { "no-await-in-loop": "off" } },
  // ranking-timing.mjs runs ranking.js in its own global scope.
  { files: ["scripts/ranking-timing.mjs"], languageOptions: { globals: readonly(["buildHistoryIndex", "rankHistory"]) } },
];

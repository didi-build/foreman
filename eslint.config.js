import eslint from "@eslint/js";
import globals from "globals";
import tseslint from "typescript-eslint";

import foremanBoundaries, { CORE_ALLOWED_MODULES } from "./eslint/core-boundary.mjs";
import layerBoundaries from "./eslint/layer-boundary.mjs";

// Boundaries from docs/decisions/0101-repo-layout-and-tooling.md (essentials 5 and 9).
const CODE_FILES = "**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}";
const CORE_FILES = "src/core/**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}";
const CORE_TEST_FILES = "src/core/**/*.test.{js,mjs,cjs,jsx,ts,mts,cts,tsx}";
const FLOW_ENTRY_FILES = "flows/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}";
const FLOW_LIB_FILES = "flows/lib/**/*.{js,mjs,cjs,jsx,ts,mts,cts,tsx}";
/** What the flow layer may import (build plan M3.1): itself, the core and the adapters. */
const FLOW_DIRS = ["flows/lib", "src/core", "src/adapters"];

const cloudflareImports = {
  group: [
    "cloudflare",
    "cloudflare/*",
    "cloudflare:*",
    "@cloudflare/*",
    "wrangler",
    "wrangler/*",
  ],
  message:
    "Cloudflare code belongs only in src/adapters/deploy/ (essential 9, ADR 0101).",
};

/** Globals that reach the network, the process or a runtime outside plain logic. */
const coreForbiddenGlobals = [
  "fetch",
  "WebSocket",
  "XMLHttpRequest",
  "EventSource",
  "process",
  "globalThis",
  "global",
  "require",
  "module",
  "Bun",
  "Deno",
  "Function",
  "performance",
  "crypto",
].map((name) => ({
  name,
  message:
    "src/core/ is plain logic: no network, process or runtime access. Use an adapter (ADR 0101).",
}));

export default tseslint.config(
  {
    ignores: ["node_modules/", "dist/", "coverage/", "test-results/"],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,cjs,ts}"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.node,
    },
  },
  {
    // The browser canary's fixture site runs in Chromium, not in Node (ADR 0119 slice 5b).
    files: ["test/fixtures/browser-canary/site/**/*.js"],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser, ...globals.worker },
    },
  },
  {
    // The gallery's code, which runs in the browser: its components, and its screen entries under
    // screens/ and in exploration option folders, with the option's own components (ADR 0120).
    files: [
      "gallery/**/*.{ts,tsx}",
      "components/**/*.{ts,tsx}",
      "screens/**/*.{ts,tsx}",
      "design/*/*/options/*/**/*.{ts,tsx}",
    ],
    languageOptions: {
      ecmaVersion: 2022,
      globals: globals.browser,
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
  },
  {
    files: [CODE_FILES],
    ignores: ["src/adapters/deploy/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: [cloudflareImports] }],
    },
  },
  {
    files: [CORE_FILES],
    // Inline comments cannot switch the boundary off (an agent could otherwise add one).
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "error" },
    plugins: { foreman: foremanBoundaries },
    rules: {
      "foreman/core-imports": "error",
      "no-restricted-globals": ["error", ...coreForbiddenGlobals],
      // Code built from strings would slip past every check above.
      "no-eval": "error",
      "no-implied-eval": "error",
      "no-new-func": "error",
      "no-restricted-syntax": [
        "error",
        {
          selector:
            ":matches(CallExpression, NewExpression)[callee.property.name='constructor']",
          message: "src/core/ may not build functions through .constructor (ADR 0101).",
        },
        // The core is deterministic (D-162): time and ids come in through injected sources.
        {
          selector:
            "MemberExpression[object.name='Date'][property.name='now'], NewExpression[callee.name='Date'][arguments.length=0], CallExpression[callee.name='Date']",
          message:
            "src/core/ may not read the clock. Take the time from the injected clock (D-162, ADR 0101).",
        },
        {
          selector: "MemberExpression[object.name='Math'][property.name='random']",
          message:
            "src/core/ may not use Math.random. Take ids from the injected id source (D-162, ADR 0101).",
        },
        {
          selector:
            ":matches(ImportSpecifier[imported.name=/^(randomUUID|randomBytes|randomInt|randomFillSync|randomFill|getRandomValues|webcrypto)$/], MemberExpression[property.name=/^(randomUUID|randomBytes|randomInt|randomFillSync|randomFill|getRandomValues|webcrypto)$/])",
          message:
            "src/core/ may not generate random values. Take ids from the injected id source (D-162, ADR 0101).",
        },
      ],
    },
  },
  {
    // A flow entry calls the composition module, the core and the adapters, nothing else (M3.1).
    files: [FLOW_ENTRY_FILES],
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "error" },
    plugins: { layers: layerBoundaries },
    rules: {
      "layers/layer-imports": ["error", { allowedDirs: FLOW_DIRS, allowedModules: [] }],
    },
  },
  {
    // The composition module also builds the database pool and the id source.
    files: [FLOW_LIB_FILES],
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "error" },
    plugins: { layers: layerBoundaries },
    rules: {
      "layers/layer-imports": [
        "error",
        { allowedDirs: FLOW_DIRS, allowedModules: ["pg", "node:crypto"] },
      ],
    },
  },
  {
    // Nothing outside the flow layer imports a flow: flows sit around the code, not inside it. The
    // checks of a building case load the work they are given, by its path (ADR 0141).
    files: [CODE_FILES],
    ignores: ["flows/**", "test/**", "eval/cases/*/checks/**"],
    plugins: { layers: layerBoundaries },
    rules: { "layers/layer-imports": ["error", { forbiddenDirs: ["flows"] }] },
  },
  {
    // Unit tests sit next to the code (ADR 0101), so a core test file may also import the test runner.
    files: [CORE_TEST_FILES],
    rules: {
      "foreman/core-imports": [
        "error",
        { allowedModules: [...CORE_ALLOWED_MODULES, "vitest"] },
      ],
    },
  },
);

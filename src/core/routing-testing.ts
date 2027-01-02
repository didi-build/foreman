// Test support for model routing (ADR 0114): the routing settings migrations 0005, 0019, 0024, 0025,
// 0026, 0027, 0029, 0038 and 0039 seed, each earlier state as its own constant, the task types in
// contracts/task-types.yaml and the bot files, and the route columns of a run on an Anthropic
// route. Tests only. Tests seed the SEEDED_* settings; test/db/runs.test.ts and
// test/db/schema.test.ts check they equal a migrated store, and test/contracts-task-types.test.ts
// checks the files equal TEST_TASK_TYPES, so neither copy can drift from the source it stands in
// for.
import { ROUTING_SETTINGS, type RunPrice } from "./routing.ts";
import type { Json, Run, StoreOps } from "./store.ts";
import type { TaskTypes } from "./task-types.ts";

const SONNET = "claude-sonnet-5-5";
const OPUS = "claude-opus-5-5";
/** The Developer's model since migration 0024 (D-421); the Designer's from 0024 to 0039. */
export const QWEN_CODER = "Qwen/Qwen3-Coder-480B-A35B-Instruct-Turbo";
/** The chat's model since 0054 (D-609); QA's review and the Council's from 0026 to 0068. */
export const DEEPSEEK_PRO = "deepseek-ai/DeepSeek-V4-Pro-0813";
/** QA's review and the Council's model since migration 0068 (D-666), in the catalog since 0027. */
export const DEEPSEEK_FLASH = "deepseek-ai/DeepSeek-V4.1-Flash-1017";
/** Triage's model since migration 0040 (D-531), in the catalog since 0027. */
export const KIMI = "moonshotai/Kimi-K2.6";
/** QA's visual comparison's model since migration 0038 (D-525). */
export const NEMOTRON = "nvidia/NVIDIA-Nemotron-3.5-Super-VL";
/** The Designer's model since migration 0039 (D-527). */
export const MINIMAX = "MiniMaxAI/MiniMax-M3";

const anthropic = (model: string) => ({
  candidates: [{ provider: "anthropic", model, tier: "standard" }],
  onCapacity: "wait",
});

/** The first routing policy: today's models (D-185, D-186). */
export const FIRST_ROUTING_POLICY = {
  version: "2026-10-31.1",
  qaIndependence: "model_id",
  taskTypes: {
    "developer:code": anthropic(SONNET),
    "developer:infra": anthropic(SONNET),
    designer: anthropic(SONNET),
    "qa:review": anthropic(OPUS),
    council: anthropic(SONNET),
    triage: anthropic(SONNET),
  },
} satisfies Json;

// `priceSource` names src/agent-images/claude-api/pricing.ts, where these prices were read when
// migration 0005 seeded them. That table is gone (the catalog is the one source of prices), but
// the text stays as seeded: test/db/runs.test.ts checks this copy equals the seed.
const claude = (input: number, cacheWrite: number, output: number) => ({
  provider: "anthropic",
  family: "claude",
  tiers: ["standard"],
  pricePerMTok: { standard: { input, cachedInput: 0.2, cacheWrite, output } },
  maxOutputTokens: null,
  resold: false,
  priceSource: "Anthropic list price (docs/costs.md section 2, claude-api/pricing.ts)",
  priceReadOn: "2026-10-31",
});

/** The first model catalog: only the models the first policy uses. */
export const FIRST_MODEL_CATALOG = {
  version: "2026-10-31.1",
  models: { [SONNET]: claude(2, 2.5, 10), [OPUS]: claude(4, 5, 20) },
} satisfies Json;

export const FIRST_APPROVED_PROVIDERS = {
  anthropic: { decision: "D-171", covers: "all" },
  deepinfra: {
    decision: "D-208",
    covers: "self_hosted",
    note: "Only models DeepInfra hosts itself. Anthropic and Google models resold through DeepInfra are not covered",
  },
} satisfies Json;

export const FIRST_OUTPUT_TOKEN_NEEDS = {
  "developer:code": 16000,
  "developer:infra": 16000,
  designer: 16000,
  "qa:review": 16000,
  council: 16000,
  triage: 16000,
} satisfies Json;

/**
 * The routing policy as migration 0019 leaves the first one (D-324): the close task types copy
 * their role's own entry, and the policy's version moves on. Every task type is on Anthropic.
 */
export const CLOSE_ROUTES_POLICY = {
  ...FIRST_ROUTING_POLICY,
  version: "2026-11-04.1",
  taskTypes: {
    ...FIRST_ROUTING_POLICY.taskTypes,
    "developer:close": FIRST_ROUTING_POLICY.taskTypes["developer:code"],
    "designer:close": FIRST_ROUTING_POLICY.taskTypes.designer,
  },
} satisfies Json;

/** One candidate on DeepInfra at Flex (D-207), waiting on a capacity end. */
const deepInfraFlex = (model: string) => ({
  candidates: [{ provider: "deepinfra", model, tier: "flex" }],
  onCapacity: "wait",
});

/**
 * The routing policy as migration 0024 leaves it (D-421): the Developer's and Designer's own task
 * types move to Qwen3 Coder on DeepInfra Flex; the close task types, QA, the Council and Triage
 * stay on Anthropic.
 */
export const DEEPINFRA_ROUTING_POLICY = {
  ...CLOSE_ROUTES_POLICY,
  version: "2026-11-18.1",
  taskTypes: {
    ...CLOSE_ROUTES_POLICY.taskTypes,
    "developer:code": deepInfraFlex(QWEN_CODER),
    "developer:infra": deepInfraFlex(QWEN_CODER),
    designer: deepInfraFlex(QWEN_CODER),
  },
} satisfies Json;

/**
 * The routing policy as migration 0026 leaves it (D-425): QA's review, the Council and Triage move
 * to DeepSeek V4 Pro on DeepInfra Flex; the Developer and the Designer stay on Qwen3 Coder, and the
 * close task types on Anthropic. The visual task types have no route.
 */
export const DEEPSEEK_PRO_ROUTING_POLICY = {
  ...DEEPINFRA_ROUTING_POLICY,
  version: "2026-11-18.2",
  taskTypes: {
    ...DEEPINFRA_ROUTING_POLICY.taskTypes,
    "qa:review": deepInfraFlex(DEEPSEEK_PRO),
    council: deepInfraFlex(DEEPSEEK_PRO),
    triage: deepInfraFlex(DEEPSEEK_PRO),
  },
} satisfies Json;

/**
 * The routing policy as migration 0029 leaves it (D-451, D-452): Triage is back on the entry 0005
 * seeded, Claude Sonnet 5.5 on Anthropic at Standard, and QA independence is by model family. QA's
 * review and the Council stay on DeepSeek V4 Pro. The visual task types still have no route.
 */
export const TRIAGE_SONNET_ROUTING_POLICY = {
  ...DEEPSEEK_PRO_ROUTING_POLICY,
  version: "2026-11-21.1",
  qaIndependence: "family",
  taskTypes: {
    ...DEEPSEEK_PRO_ROUTING_POLICY.taskTypes,
    triage: FIRST_ROUTING_POLICY.taskTypes.triage,
  },
} satisfies Json;

/**
 * The routing policy as migration 0038 leaves it (D-525): QA's visual comparison gets its first
 * route, Nemotron 3.5 Super VL on DeepInfra at Standard, waiting on a capacity end. The Council's
 * visual call still has no route, and every other entry is as 0029 left it.
 */
export const QA_VISUAL_ROUTING_POLICY = {
  ...TRIAGE_SONNET_ROUTING_POLICY,
  version: "2026-12-05.1",
  taskTypes: {
    ...TRIAGE_SONNET_ROUTING_POLICY.taskTypes,
    "qa:visual": {
      candidates: [{ provider: "deepinfra", model: NEMOTRON, tier: "standard" }],
      onCapacity: "wait",
    },
  },
} satisfies Json;

/**
 * The routing policy as migration 0039 leaves it (D-527): the Designer moves to MiniMax M3 on
 * DeepInfra Flex; every other entry is as 0038 left it, the Developer still on Qwen3 Coder.
 */
export const DESIGNER_MINIMAX_ROUTING_POLICY = {
  ...QA_VISUAL_ROUTING_POLICY,
  version: "2026-12-06.1",
  taskTypes: {
    ...QA_VISUAL_ROUTING_POLICY.taskTypes,
    designer: deepInfraFlex(MINIMAX),
  },
} satisfies Json;

/**
 * The routing policy as migration 0040 leaves it (D-531): Triage moves to Kimi K2.6 on DeepInfra
 * Flex; every other entry is as 0039 left it.
 */
export const TRIAGE_KIMI_ROUTING_POLICY = {
  ...DESIGNER_MINIMAX_ROUTING_POLICY,
  version: "2026-12-07.1",
  taskTypes: {
    ...DESIGNER_MINIMAX_ROUTING_POLICY.taskTypes,
    triage: deepInfraFlex(KIMI),
  },
} satisfies Json;

/**
 * The routing policy as migration 0041 leaves it (D-551): the entry 0038 added for QA's visual
 * comparison is removed, since ADR 0120 slice 6a removed that run; every other entry is as 0040
 * left it.
 */
export const QA_VISUAL_REMOVED_ROUTING_POLICY = {
  ...TRIAGE_KIMI_ROUTING_POLICY,
  version: "2026-12-10.1",
  taskTypes: {
    ...TRIAGE_SONNET_ROUTING_POLICY.taskTypes,
    designer: deepInfraFlex(MINIMAX),
    triage: deepInfraFlex(KIMI),
  },
} satisfies Json;

/**
 * The routing policy as migration 0045 leaves it (D-566): Triage stays on Kimi K2.6 on DeepInfra,
 * at Standard instead of Flex; every other entry is as 0041 left it.
 */
export const TRIAGE_STANDARD_ROUTING_POLICY = {
  ...QA_VISUAL_REMOVED_ROUTING_POLICY,
  version: "2026-12-15.1",
  taskTypes: {
    ...QA_VISUAL_REMOVED_ROUTING_POLICY.taskTypes,
    triage: {
      candidates: [{ provider: "deepinfra", model: KIMI, tier: "standard" }],
      onCapacity: "wait",
    },
  },
} satisfies Json;

/**
 * The routing policy as migration 0050 leaves it (D-595): the app's chat added, on Claude Sonnet
 * 5.5.
 */
export const CHAT_SONNET_ROUTING_POLICY = {
  ...TRIAGE_STANDARD_ROUTING_POLICY,
  version: "2026-12-22.1",
  taskTypes: {
    ...TRIAGE_STANDARD_ROUTING_POLICY.taskTypes,
    chat: {
      candidates: [{ provider: "anthropic", model: SONNET, tier: "standard" }],
      onCapacity: "wait",
    },
  },
} satisfies Json;

/**
 * The routing policy as migration 0054 leaves it (D-609): the app's chat on DeepSeek V4 Pro on
 * DeepInfra, at Standard; every other entry is as 0050 left it.
 */
export const CHAT_DEEPSEEK_ROUTING_POLICY = {
  ...CHAT_SONNET_ROUTING_POLICY,
  version: "2026-12-28.1",
  taskTypes: {
    ...CHAT_SONNET_ROUTING_POLICY.taskTypes,
    chat: {
      candidates: [{ provider: "deepinfra", model: DEEPSEEK_PRO, tier: "standard" }],
      onCapacity: "wait",
    },
  },
} satisfies Json;

/**
 * The routing policy as migration 0068 leaves it (D-666): QA's review and the Council on DeepSeek
 * V4.1 Flash on DeepInfra Flex; every other entry is as 0054 left it. This is what a migrated store
 * holds, so the tests seed it; test/db/runs.test.ts and test/db/schema.test.ts check it is equal.
 */
export const SEEDED_ROUTING_POLICY = {
  ...CHAT_DEEPSEEK_ROUTING_POLICY,
  version: "2026-12-31.1",
  taskTypes: {
    ...CHAT_DEEPSEEK_ROUTING_POLICY.taskTypes,
    "qa:review": deepInfraFlex(DEEPSEEK_FLASH),
    council: deepInfraFlex(DEEPSEEK_FLASH),
  },
} satisfies Json;

/**
 * Qwen3 Coder's catalog entry from migration 0024 (D-421): DeepInfra's prices from its public
 * model list, read on 2026-11-18, with Flex at 0.8 times Standard and no cache-write price, and
 * DeepInfra's output cap of 16,384 tokens per response.
 */
const QWEN_CODER_ENTRY = {
  provider: "deepinfra",
  family: "qwen",
  tiers: ["standard", "flex"],
  pricePerMTok: {
    standard: { input: 0.3, cachedInput: 0.1, output: 1 },
    flex: { input: 0.24, cachedInput: 0.08, output: 0.8 },
  },
  maxOutputTokens: 16384,
  resold: false,
  priceSource:
    "DeepInfra public model list (api.deepinfra.com/models/list): input and output prices, the cached input rate and the Flex rate",
  priceReadOn: "2026-11-18",
};

/** The model catalog as migration 0024 leaves the first one: Qwen3 Coder added, a new version. */
export const DEEPINFRA_MODEL_CATALOG = {
  version: "2026-11-18.1",
  models: { ...FIRST_MODEL_CATALOG.models, [QWEN_CODER]: QWEN_CODER_ENTRY },
} satisfies Json;

/**
 * The model catalog as migration 0025 leaves it (O-150): Claude Sonnet 5.5's cache read price at
 * its list price since 2026-11-06, 0.10, and nothing else changed but the version.
 */
export const SONNET_CACHE_MODEL_CATALOG = {
  version: "2026-11-18.2",
  models: {
    ...DEEPINFRA_MODEL_CATALOG.models,
    [SONNET]: {
      ...FIRST_MODEL_CATALOG.models[SONNET],
      pricePerMTok: {
        standard: {
          ...FIRST_MODEL_CATALOG.models[SONNET].pricePerMTok.standard,
          cachedInput: 0.1,
        },
      },
    },
  },
} satisfies Json;

/**
 * DeepSeek V4 Pro's catalog entry from migration 0026 (D-425): DeepInfra's prices from its public
 * model list, read on 2026-11-18 (1.30 input, 0.10 cached input, 2.60 output per million), with
 * Flex at 0.8 times Standard and no cache-write price, and the output cap of 16,384 tokens the Qwen3
 * Coder entry records.
 */
const DEEPSEEK_PRO_ENTRY = {
  provider: "deepinfra",
  family: "deepseek",
  tiers: ["standard", "flex"],
  pricePerMTok: {
    standard: { input: 1.3, cachedInput: 0.1, output: 2.6 },
    flex: { input: 1.04, cachedInput: 0.08, output: 2.08 },
  },
  maxOutputTokens: 16384,
  resold: false,
  priceSource:
    "DeepInfra public model list (api.deepinfra.com/models/list): input and output prices, the cached input rate and the Flex rate",
  priceReadOn: "2026-11-18",
};

/** The model catalog as migration 0026 leaves it (D-425): DeepSeek V4 Pro added, a new version. */
export const DEEPSEEK_PRO_MODEL_CATALOG = {
  version: "2026-11-18.3",
  models: { ...SONNET_CACHE_MODEL_CATALOG.models, [DEEPSEEK_PRO]: DEEPSEEK_PRO_ENTRY },
} satisfies Json;

/** A DeepInfra entry migration 0027 adds (D-429): prices read on 2026-11-19, Flex at 0.8. */
const evalEntry = (
  family: string,
  standard: { input: number; cachedInput: number; output: number },
  flex: { input: number; cachedInput: number; output: number },
) => ({
  provider: "deepinfra",
  family,
  tiers: ["standard", "flex"],
  pricePerMTok: { standard, flex },
  maxOutputTokens: 16384,
  resold: false,
  priceSource:
    "DeepInfra public model list (api.deepinfra.com/models/list): input and output prices, the cached input rate and the Flex rate",
  priceReadOn: "2026-11-19",
});

/**
 * DeepSeek V4.1 Flash's and Kimi K2.6's catalog entries from migration 0027 (D-429): 0.20, 0.006
 * and 0.60, and 0.75, 0.15 and 3.50 USD per million input, cached input and output tokens.
 */
export const DEEPSEEK_FLASH_ENTRY = evalEntry(
  "deepseek",
  { input: 0.2, cachedInput: 0.006, output: 0.6 },
  { input: 0.16, cachedInput: 0.0048, output: 0.48 },
);
export const KIMI_ENTRY = evalEntry(
  "kimi",
  { input: 0.75, cachedInput: 0.15, output: 3.5 },
  { input: 0.6, cachedInput: 0.12, output: 2.8 },
);

/**
 * The model catalog as migration 0027 leaves it (D-429): the weekly model test's two other
 * models added, a new version.
 */
export const WEEKLY_TEST_MODEL_CATALOG = {
  version: "2026-11-19.1",
  models: {
    ...DEEPSEEK_PRO_MODEL_CATALOG.models,
    [DEEPSEEK_FLASH]: DEEPSEEK_FLASH_ENTRY,
    [KIMI]: KIMI_ENTRY,
  },
} satisfies Json;

/**
 * Nemotron 3.5 Super VL's catalog entry from migration 0038 (D-525): DeepInfra's prices from its
 * public model list, read on 2026-12-05 (0.15 input, 0.02 cached input, 0.50 output per million),
 * Standard only (DeepInfra lists no Flex for it), no cache-write price, and the output cap of 16,384
 * tokens the catalog records for DeepInfra.
 */
export const NEMOTRON_ENTRY = {
  provider: "deepinfra",
  family: "nemotron",
  tiers: ["standard"],
  pricePerMTok: { standard: { input: 0.15, cachedInput: 0.02, output: 0.5 } },
  maxOutputTokens: 16384,
  resold: false,
  priceSource:
    "DeepInfra public model list (api.deepinfra.com/models/list): input and output prices and the cached input rate",
  priceReadOn: "2026-12-05",
};

/**
 * The model catalog as migration 0038 leaves it (D-525): Nemotron 3.5 Super VL added, a new
 * version.
 */
export const NEMOTRON_MODEL_CATALOG = {
  version: "2026-12-05.1",
  models: { ...WEEKLY_TEST_MODEL_CATALOG.models, [NEMOTRON]: NEMOTRON_ENTRY },
} satisfies Json;

/**
 * MiniMax M3's catalog entry from migration 0039 (D-527): DeepInfra's prices from its public model
 * list, read on 2026-12-06 (0.28 input, 0.056 cached input, 1.10 output per million), with Flex at
 * 0.8 times Standard and no cache-write price, and the output cap of 16,384 tokens the catalog
 * records for DeepInfra.
 */
export const MINIMAX_ENTRY = {
  provider: "deepinfra",
  family: "minimax",
  tiers: ["standard", "flex"],
  pricePerMTok: {
    standard: { input: 0.28, cachedInput: 0.056, output: 1.1 },
    flex: { input: 0.224, cachedInput: 0.0448, output: 0.88 },
  },
  maxOutputTokens: 16384,
  resold: false,
  priceSource:
    "DeepInfra public model list (api.deepinfra.com/models/list): input and output prices, the cached input rate and the Flex rate",
  priceReadOn: "2026-12-06",
};

/** The model catalog as migration 0039 leaves it (D-527): MiniMax M3 added, a new version. */
export const MINIMAX_MODEL_CATALOG = {
  version: "2026-12-06.1",
  models: { ...NEMOTRON_MODEL_CATALOG.models, [MINIMAX]: MINIMAX_ENTRY },
} satisfies Json;

export const MIMO = "XiaomiMiMo/MiMo-V2.6-Pro";
export const GLM_FLASH = "zai-org/GLM-5.3-Flash";

/** What migration 0071 adds for the weekly test (D-671): DeepInfra lists no Flex rate for either. */
const standardOnly = (
  family: string,
  standard: { input: number; cachedInput: number; output: number },
) => ({
  provider: "deepinfra",
  family,
  tiers: ["standard"],
  pricePerMTok: { standard },
  maxOutputTokens: 16384,
  resold: false,
  priceSource:
    "DeepInfra public model list (api.deepinfra.com/models/list): input and output prices and the cached input rate",
  priceReadOn: "2026-12-31",
});

/**
 * The model catalog as migration 0071 leaves it (D-671): MiMo V2.6 Pro and GLM 5.3 Flash added, a
 * new version. This is what a migrated store holds, so the tests seed it; test/db/runs.test.ts and
 * test/db/schema.test.ts check it is equal.
 */
export const SEEDED_MODEL_CATALOG = {
  version: "2026-12-31.1",
  models: {
    ...MINIMAX_MODEL_CATALOG.models,
    [MIMO]: standardOnly("mimo", { input: 0.387, cachedInput: 0.00324, output: 0.783 }),
    [GLM_FLASH]: standardOnly("glm", { input: 0.15, cachedInput: 0.03, output: 0.5 }),
  },
} satisfies Json;

/** The `model_eval` setting migration 0027 seeds (D-204, D-429, D-433). */
export const SEEDED_MODEL_EVAL = {
  capUsd: 10,
  weekly: [DEEPSEEK_PRO, DEEPSEEK_FLASH, KIMI].map((model) => ({
    model,
    provider: "deepinfra",
    tier: "flex",
    roles: ["qa", "triage", "council"],
  })),
  baseline: [
    { model: OPUS, provider: "anthropic", tier: "standard", roles: ["qa"] },
    {
      model: SONNET,
      provider: "anthropic",
      tier: "standard",
      roles: ["triage", "council"],
    },
  ],
  baselineCadence: "first_run_of_month",
  keyPaths: { deepinfra: "eval/models/deepinfra", anthropic: "eval/models/anthropic" },
} satisfies Json;

/** The `model_eval` setting after migration 0042: three passes a week (D-553). */
export const MIGRATED_MODEL_EVAL = {
  ...SEEDED_MODEL_EVAL,
  passesPerWeek: 3,
} satisfies Json;

const EVERY_JOB = [
  "qa",
  "triage",
  "council",
  "chat",
  "developer",
  "platform",
  "designer",
];

/** The `model_eval` setting after migration 0071: every job's models (D-671). */
export const EVERY_JOB_MODEL_EVAL = {
  ...MIGRATED_MODEL_EVAL,
  weekly: (
    [
      [DEEPSEEK_PRO, "flex", ["chat"]],
      [DEEPSEEK_FLASH, "flex", ["qa", "triage", "council", "chat"]],
      [KIMI, "flex", EVERY_JOB],
      [MIMO, "standard", EVERY_JOB],
      [GLM_FLASH, "standard", EVERY_JOB],
      [QWEN_CODER, "flex", ["developer", "platform"]],
      [MINIMAX, "flex", ["developer", "platform", "designer"]],
    ] as const
  ).map(([model, tier, roles]) => ({
    model,
    provider: "deepinfra",
    tier,
    roles: [...roles],
  })),
} satisfies Json;

/**
 * The `model_eval` setting after migration 0073: no Claude baseline and no Anthropic key path
 * (D-685). This is what a migrated store holds.
 */
export const NO_BASELINE_MODEL_EVAL = {
  ...EVERY_JOB_MODEL_EVAL,
  baseline: [],
  keyPaths: { deepinfra: "eval/models/deepinfra" },
} satisfies Json;

/**
 * The output needs as migration 0019 leaves the first ones (D-324): the close task types need
 * what their role's own task type needs.
 */
export const CLOSE_ROUTES_OUTPUT_TOKEN_NEEDS = {
  ...FIRST_OUTPUT_TOKEN_NEEDS,
  "developer:close": FIRST_OUTPUT_TOKEN_NEEDS["developer:code"],
  "designer:close": FIRST_OUTPUT_TOKEN_NEEDS.designer,
} satisfies Json;

/**
 * The output needs as migration 0038 leaves them (D-525): QA's visual comparison needs 16000
 * tokens, below Nemotron's cap of 16,384.
 */
export const QA_VISUAL_OUTPUT_TOKEN_NEEDS = {
  ...CLOSE_ROUTES_OUTPUT_TOKEN_NEEDS,
  "qa:visual": 16000,
} satisfies Json;

/**
 * The output needs as migration 0050 leaves them (D-595). 0041 removed what 0038 added (D-551), so
 * they are as 0019 left them, with the app's chat added. This is what a migrated store holds, so
 * the tests seed it; test/db/runs.test.ts and test/db/schema.test.ts check it is equal.
 */
export const SEEDED_OUTPUT_TOKEN_NEEDS = {
  ...CLOSE_ROUTES_OUTPUT_TOKEN_NEEDS,
  chat: 8000,
} satisfies Json;

/**
 * Seeds the four routing settings as migrations 0005, 0019, 0024, 0025, 0026, 0027, 0029, 0038,
 * 0039, 0040, 0041, 0045, 0050 and 0054 leave them.
 */
export async function seedRoutingSettings(store: StoreOps, at: Date): Promise<void> {
  for (const [key, value] of [
    [ROUTING_SETTINGS.policy, SEEDED_ROUTING_POLICY],
    [ROUTING_SETTINGS.catalog, SEEDED_MODEL_CATALOG],
    [ROUTING_SETTINGS.providers, FIRST_APPROVED_PROVIDERS],
    [ROUTING_SETTINGS.outputNeeds, SEEDED_OUTPUT_TOKEN_NEEDS],
  ] as const) {
    await store.setSetting({ key, value, updatedBy: "test", updatedAt: at });
  }
}

/** The task types in contracts/task-types.yaml, with each bot file's roles. */
export const TEST_TASK_TYPES: TaskTypes = {
  version: "e".repeat(40),
  meanings: {
    "developer:code": "Developer work on application code. The Developer's default.",
    "developer:infra":
      "Developer work on infrastructure code, workflows or migrations.",
    "developer:close":
      "The Developer's close-only run of a cancelled item's pull request, with no model (D-318).",
    designer: "Designer work.",
    "designer:close":
      "The Designer's close-only run of a cancelled item's pull request, with no model (D-318).",
    "qa:review": "QA review of a pull request.",
    council: "A Council question.",
    "council:visual":
      "The Council's call on a visual approval, from the option screenshots (D-263, D-270).",
    triage: "Triage, and similar short classification or breakdown work.",
  },
  roles: {
    developer: {
      allowed: ["developer:code", "developer:infra", "developer:close"],
      default: "developer:code",
    },
    designer: { allowed: ["designer", "designer:close"], default: "designer" },
    qa: { allowed: ["qa:review"], default: "qa:review" },
    council: { allowed: ["council", "council:visual"], default: "council" },
    triage: { allowed: ["triage"], default: "triage" },
  },
};

type RouteColumns = Pick<
  Run,
  | "taskType"
  | "provider"
  | "modelFamily"
  | "serviceTierRequested"
  | "serviceTierServed"
  | "routingPolicyVersion"
  | "modelCatalogVersion"
  | "capacityRetries"
  | "capacityWaitSeconds"
  | "firstTokenMs"
  | "reportedCostUsd"
  | "modelPrice"
>;

/** The price a run on the first policy records for `model` (Sonnet or Opus 5.5). */
export function firstRunPrice(model: string): RunPrice {
  const entry =
    model === OPUS
      ? FIRST_MODEL_CATALOG.models[OPUS]
      : FIRST_MODEL_CATALOG.models[SONNET];
  return {
    tiers: ["standard"],
    pricePerMTok: { standard: { ...entry.pricePerMTok.standard } },
  };
}

/**
 * The price `model` (Sonnet or Opus 5.5) has in the seeded catalog, which a run routed to it
 * records: Sonnet at the cache read price migration 0025 set (O-150), Opus as 0005 seeded it.
 */
export function seededRunPrice(model: string): RunPrice {
  const entry =
    model === OPUS
      ? SEEDED_MODEL_CATALOG.models[OPUS]
      : SEEDED_MODEL_CATALOG.models[SONNET];
  return {
    tiers: ["standard"],
    pricePerMTok: { standard: { ...entry.pricePerMTok.standard } },
  };
}

/** The price a run on a DeepInfra catalog entry records: Standard and Flex. */
function deepInfraRunPrice(entry: typeof QWEN_CODER_ENTRY): RunPrice {
  const { standard, flex } = entry.pricePerMTok;
  return {
    tiers: ["standard", "flex"],
    pricePerMTok: { standard: { ...standard }, flex: { ...flex } },
  };
}

/** The price a run on Qwen3 Coder records (migration 0024): Standard and Flex. */
export function qwenCoderRunPrice(): RunPrice {
  return deepInfraRunPrice(QWEN_CODER_ENTRY);
}

/** The price a run on DeepSeek V4 Pro records (migration 0026): Standard and Flex. */
export function deepSeekProRunPrice(): RunPrice {
  return deepInfraRunPrice(DEEPSEEK_PRO_ENTRY);
}

/** The price a run on DeepSeek V4.1 Flash records (catalog 0027, QA and the Council since 0068). */
export function deepSeekFlashRunPrice(): RunPrice {
  return deepInfraRunPrice(DEEPSEEK_FLASH_ENTRY);
}

/** The price a run on MiniMax M3 records (migration 0039): Standard and Flex. */
export function miniMaxRunPrice(): RunPrice {
  return deepInfraRunPrice(MINIMAX_ENTRY);
}

/** The price a run on Kimi K2.6 records (catalog 0027, Triage's route since 0040): Standard and Flex. */
export function kimiRunPrice(): RunPrice {
  return deepInfraRunPrice(KIMI_ENTRY);
}

/** The price a run on Nemotron 3.5 Super VL records (migration 0038): Standard only. */
export function nemotronRunPrice(): RunPrice {
  return {
    tiers: ["standard"],
    pricePerMTok: { standard: { ...NEMOTRON_ENTRY.pricePerMTok.standard } },
  };
}

/**
 * The route columns of a run on the first policy's Anthropic routes, as recorded under the policy
 * migration 0019 left (before the Developer and the Designer moved to DeepInfra, D-421), for tests
 * that insert runs directly.
 */
export function testRouteColumns(
  bot: string,
  overrides: Partial<RouteColumns> = {},
): RouteColumns {
  return {
    taskType: bot === "developer" ? "developer:code" : bot === "qa" ? "qa:review" : bot,
    provider: "anthropic",
    modelFamily: "claude",
    serviceTierRequested: "standard",
    serviceTierServed: null,
    routingPolicyVersion: CLOSE_ROUTES_POLICY.version,
    modelCatalogVersion: FIRST_MODEL_CATALOG.version,
    capacityRetries: null,
    capacityWaitSeconds: null,
    firstTokenMs: null,
    reportedCostUsd: null,
    modelPrice: firstRunPrice(bot === "qa" ? OPUS : SONNET),
    ...overrides,
  };
}

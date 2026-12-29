// Reads what the app's Team page shows (ADR 0137): contracts/team-guide.yaml, with the persona
// files, the bot files and the chat's instructions it points to.
//
// It takes only the instructions and the limits from the bot files, so the app's image does not
// carry the runner's whole reader (./bot-files.ts). test/team-guide.test.ts holds both to the same
// text and limits, and checks the guide's own words.
import { join } from "node:path";
import { parse } from "yaml";

import {
  composeDiscussionInstructions,
  composeInstructions,
  type PersonaId,
  type Personas,
} from "../../core/personas.ts";
import {
  teamGuide,
  type TaskTypeRun,
  type TeamGuide,
  type TeamGuideFile,
} from "../../core/team-guide.ts";
import { listBundledFolder, readBundledFile } from "../bundle-files/files.ts";
import { readChatInstructions } from "./chat.ts";
import { readPersonas } from "./personas.ts";

export const TEAM_GUIDE_FILE = "contracts/team-guide.yaml";
const BOTS_DIR = "contracts/bots";

/** The parts of a bot file that the page needs. */
interface BotFileParts {
  role: string;
  instructions: string;
  limits: { max_minutes: number; max_usd: number };
  task_personas?: Record<
    string,
    { persona: PersonaId; with_craft_standards_of?: PersonaId }
  >;
  /** The Council's. Each of its runs is a discussion. */
  discussion?: { chair: PersonaId };
}

const readYaml = (path: string): unknown =>
  parse(readBundledFile(path).toString("utf8"));

export const readTeamGuideFile = (): TeamGuideFile =>
  readYaml(TEAM_GUIDE_FILE) as TeamGuideFile;

/** What a run of each task type with a persona gets, and of the Council. */
export function readTaskTypeRuns(personas: Personas): Record<string, TaskTypeRun> {
  const runs: Record<string, TaskTypeRun> = {};
  for (const name of listBundledFolder(BOTS_DIR)) {
    if (!name.endsWith(".yaml")) continue;
    const bot = readYaml(join(BOTS_DIR, name)) as BotFileParts;
    const task = bot.instructions;
    const limits = { maxMinutes: bot.limits.max_minutes, maxUsd: bot.limits.max_usd };
    for (const [taskType, its] of Object.entries(bot.task_personas ?? {}))
      runs[taskType] = {
        ...limits,
        instructions: composeInstructions({
          personas,
          persona: its.persona,
          ...(its.with_craft_standards_of
            ? { withCraftStandardsOf: its.with_craft_standards_of }
            : {}),
          task,
        }),
      };
    if (bot.discussion)
      runs[bot.role] = {
        ...limits,
        instructions: composeDiscussionInstructions({
          personas,
          chair: bot.discussion.chair,
          task,
        }),
      };
  }
  return runs;
}

export function readTeamGuide(): TeamGuide {
  const personas = readPersonas();
  const { main, thread } = readChatInstructions();
  return teamGuide({
    file: readTeamGuideFile(),
    personas,
    runs: readTaskTypeRuns(personas),
    chats: { "chat:main": main, "chat:thread": thread },
  });
}

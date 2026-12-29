// The Team page of Foreman's app (ADR 0137): who is on the team, what each member is told, and how
// a plan gets built. Pure: the contracts-file adapter reads the files
// (src/adapters/contracts-file/team-guide.ts) and hands them over.
//
// The plain words come from contracts/team-guide.yaml. The rest is taken from what the runs read,
// so the page cannot say something else than the team is told.
import { PERSONAS, type Persona, type PersonaId, type Personas } from "./personas.ts";

/** Foreman is plain code with a chat, so it has no persona file. */
export type TeamMemberId = PersonaId | "foreman";
export const TEAM_MEMBERS: readonly TeamMemberId[] = ["foreman", ...PERSONAS];

/** contracts/team-guide.yaml, as it is written. */
export interface TeamGuideFile {
  members: Record<
    TeamMemberId,
    {
      role: string;
      does: string[];
      limits_of?: string;
      instructions: { when: string; text: string }[];
    }
  >;
  path: {
    who: TeamMemberId | "you";
    with?: TeamMemberId[];
    title: string;
    detail: string;
    only_when?: string;
    starts_with?: string;
    hands_over?: string;
    goes_wrong?: string;
    states: string[];
  }[];
  stuck: { who: TeamMemberId[]; title: string; text: string; states: string[] };
  over: string[];
}

/** What a run of one task type gets. */
export interface TaskTypeRun {
  instructions: string;
  maxMinutes: number;
  maxUsd: number;
}

export interface TeamGuideInput {
  file: TeamGuideFile;
  personas: Personas;
  /** Every task type that the file names. */
  runs: Readonly<Record<string, TaskTypeRun>>;
  /** `chat:main` and `chat:thread`. */
  chats: Readonly<Record<string, string>>;
}

export interface TeamGuide {
  members: {
    id: TeamMemberId;
    role: string;
    does: string[];
    /** Most important first. */
    caresMostAbout: string[];
    never: string[];
    /** Each time they start. */
    limits: { minutes: number; usd: number } | null;
    /** `text` is a key of `texts`. */
    instructions: { when: string; text: string }[];
  }[];
  path: {
    who: TeamMemberId | "you";
    with: TeamMemberId[];
    title: string;
    detail: string;
    onlyWhen: string | null;
    /** Null for a step that is Didi's. */
    handover: { startsWith: string; handsOver: string; goesWrong: string } | null;
  }[];
  stuck: { who: TeamMemberId[]; title: string; text: string };
  /** The full instructions, word for word. Several members get the same one. */
  texts: Record<string, string>;
}

/** How many of the things a persona cares about the page shows. The full text has them all. */
const SHOWN_CARES = 3;

/** What follows the first sentence of a "Never" line is how to do it instead. */
const firstSentence = (line: string): string =>
  (/^.*?[.!?](?=\s|$)/.exec(line)?.[0] ?? line).replace(/\.$/, "");

/** "Never skip a test." under "What they never do" is "Skip a test". */
const withoutNever = (line: string): string => {
  const rest = line.replace(/^Never /, "");
  return rest.charAt(0).toUpperCase() + rest.slice(1);
};

const wordsOf = (persona: Persona | undefined) => ({
  caresMostAbout: (persona?.caresMostAbout ?? []).slice(0, SHOWN_CARES),
  never: (persona?.never ?? []).map(firstSentence).map(withoutNever),
});

function known<T>(from: Readonly<Record<string, T>>, key: string): T {
  if (!Object.hasOwn(from, key)) throw new Error(`the team guide names no text ${key}`);
  return from[key]!;
}

export function teamGuide({ file, personas, runs, chats }: TeamGuideInput): TeamGuide {
  const texts: Record<string, string> = {};
  const members = TEAM_MEMBERS.map((id) => {
    const member = file.members[id];
    for (const { text } of member.instructions)
      texts[text] = Object.hasOwn(chats, text)
        ? chats[text]!
        : known(runs, text).instructions;
    const run = member.limits_of === undefined ? null : known(runs, member.limits_of);
    return {
      id,
      role: member.role,
      does: member.does,
      ...wordsOf(id === "foreman" ? undefined : personas.personas[id]),
      limits: run && { minutes: run.maxMinutes, usd: run.maxUsd },
      instructions: member.instructions.map(({ when, text }) => ({ when, text })),
    };
  });
  return {
    members,
    path: file.path.map((step) => ({
      who: step.who,
      with: step.with ?? [],
      title: step.title,
      detail: step.detail,
      onlyWhen: step.only_when ?? null,
      handover:
        step.starts_with && step.hands_over && step.goes_wrong
          ? {
              startsWith: step.starts_with,
              handsOver: step.hands_over,
              goesWrong: step.goes_wrong,
            }
          : null,
    })),
    stuck: { who: file.stuck.who, title: file.stuck.title, text: file.stuck.text },
    texts,
  };
}

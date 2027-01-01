// What a chat's model call reads after its instructions (ADR 0128): the conversation as data, then
// one closing part that says how things stand and who speaks now. Pure. Every quoted text sits
// between tags that no text inside can close.
import type { AppHealth, AppWork, AppWorkspace } from "./app-workspace.ts";
import type { ChatEvent, ChatPlan, NextTurn } from "./chat.ts";
import { drawingLine } from "./drawings.ts";
import type { ProjectProposal } from "./project-proposals.ts";
import { PERSONA_NAMES, type PersonaId } from "./personas.ts";

/** The main chat has no end, so a call reads only its newest events. */
export const MAIN_CHAT_EVENTS = 40;

/** A thread longer than this is not sent. About 150,000 tokens (D-405). */
export const MAX_THREAD_CHARS = 500_000;

/** Text as data, between tags that nothing inside can close. */
export const quoted = (tag: string, text: string, attributes = ""): string =>
  `<${tag}${attributes}>\n${text.replaceAll("</", "<\\/")}\n</${tag}>`;

const attribute = (name: string, value: string): string =>
  ` ${name}=${JSON.stringify(value)}`;

const yesOrNo = (value: boolean): string => (value ? "yes" : "no");

const proposalCard = (proposal: ProjectProposal): string =>
  `[card of a new project: name ${proposal.displayName}, short name ${proposal.slug}, purpose ${proposal.purpose}, personal data ${yesOrNo(proposal.collectsPersonalData)}, files ${yesOrNo(proposal.objectStorage)}, first idea ${proposal.idea.title}]`;

function lineOf(event: ChatEvent): string[] {
  switch (event.kind) {
    case "didi":
      return [quoted("didi", event.text)];
    case "persona": {
      const { options = [], recommended } = event.choices ?? {};
      const offered = options.map(
        (option, index) =>
          `- ${option}${index === recommended ? " (recommended)" : ""}`,
      );
      const card =
        event.card?.kind === "work"
          ? [`[card of the work ${event.card.workId}]`]
          : event.card?.kind === "cost"
            ? ["[card of the costs]"]
            : event.card?.kind === "newProject"
              ? [proposalCard(event.card.proposal)]
              : event.card?.kind === "drawing"
                ? [drawingLine(event.card.drawing)]
                : [];
      const text = [...(event.text === "" ? [] : [event.text]), ...card].join("\n");
      // Apart from the text, or a model starts to write its choices into its own text.
      return [
        quoted(event.persona, text),
        ...(offered.length === 0 ? [] : [quoted("choices", offered.join("\n"))]),
      ];
    }
    case "asked":
      return [
        quoted(
          "asked",
          event.reason,
          attribute("by", event.by) + attribute("persona", event.persona),
        ),
      ];
    // Neither says anything about the work.
    case "retry":
    case "failed":
      return [];
  }
}

/** The conversation, oldest first. */
export const chatTranscript = (events: readonly ChatEvent[]): string =>
  ["<conversation>", ...events.flatMap(lineOf), "</conversation>"].join("\n");

const LAST_TURN =
  "Didi has not written for a while, so finish this turn without asking another persona: say where things stand and what Didi has to decide.";

const BUILT =
  "Didi has tapped Build it, so this plan is being built and can no longer change. Answer what Didi asks about it. When Didi wants something changed or added, say that it starts as a new idea in the main chat. A plan that waits for other work starts by itself once that is done. You cannot see how far the build is: its card shows that.";

const speakerLine = (speaker: PersonaId): string =>
  `You speak now as ${PERSONA_NAMES[speaker]}, and only as ${PERSONA_NAMES[speaker]}.`;

/** The most other pieces of work a thread's personas read. */
export const OTHER_WORKS = 25;

/** What was settled in another thread is all that is known of it until its plan is accepted. */
const otherWork = (work: AppWork): string => {
  const { id, title, stage, settled, closed } = work;
  return [
    `- id ${id}: ${title}: ${standing(work)}`,
    ...(closed === null && (stage === "planning" || stage === "ready")
      ? settled.map(({ text }) => `  settled there: ${text}`)
      : []),
  ].join("\n");
};

/** What is broken in a project's repository, one line each (ADR 0140). */
function brokenIn(health: AppHealth | null): string[] {
  if (health === null) return [];
  const { mainPasses, pullRequests, securityHoles, codeFindings } = health;
  return [
    ...(mainPasses === false ? ["the main code fails its checks"] : []),
    ...pullRequests
      .filter(({ passes }) => passes === false)
      .map(
        ({ number, title, isUpdate }) =>
          `${isUpdate ? "version update, " : ""}pull request ${number} fails its checks: ${title}`,
      ),
    ...(securityHoles ? [`known security holes: ${securityHoles}`] : []),
    ...(codeFindings ? [`problems the code scan found: ${codeFindings}`] : []),
  ];
}

/** How a thread stands, and who speaks. */
export function threadTurn(options: {
  project: { name: string; hosting: string; health: AppHealth | null };
  title: string;
  plan: ChatPlan;
  team: readonly PersonaId[];
  turn: NextTurn;
  isBuilt: boolean;
  /** The project's other work, newest first. */
  others: readonly AppWork[];
  /** Work in the other projects, newest first. */
  elsewhere: readonly (Pick<AppWork, "id" | "title" | "stage" | "closed"> & {
    projectName: string;
  })[];
}): string {
  const { project, title, plan, team, turn, isBuilt, others, elsewhere } = options;
  const { draft } = plan;
  return [
    quoted("project", `${project.name}, hosted on ${project.hosting}`),
    quoted(
      "broken_on_github",
      brokenIn(project.health)
        .map((line) => `- ${line}`)
        .join("\n") || "nothing known",
    ),
    quoted("idea", title),
    quoted(
      "other_work_in_this_project",
      others.slice(0, OTHER_WORKS).map(otherWork).join("\n") || "none",
    ),
    quoted(
      "unfinished_work_in_other_projects",
      elsewhere
        .filter(({ stage, closed }) => stage !== "done" && closed === null)
        .slice(0, OTHER_WORKS)
        .map(
          ({ id, title, stage, projectName }) =>
            `- id ${id}: ${title} (${projectName}): ${STAGES[stage]}`,
        )
        .join("\n") || "none",
    ),
    `In the thread so far: ${team.map((persona) => PERSONA_NAMES[persona]).join(", ") || "nobody yet"}.`,
    plan.settled.length === 0
      ? "Nothing is settled yet."
      : quoted(
          "settled",
          plan.settled.map(({ text }, index) => `${index + 1}. ${text}`).join("\n"),
        ),
    draft === null
      ? "There is no plan yet."
      : quoted(
          "plan",
          [
            `Title: ${draft.title}`,
            `Changes the UI: ${draft.changesUi ? "yes" : "no"}`,
            `Ready to build: ${plan.ready ? "yes" : "no"}`,
            `Waits for: ${draft.waitsOn?.join(", ") ?? "nothing"}`,
            `Product direction:\n${draft.productDirection}`,
            `Plan:\n${draft.plan}`,
          ].join("\n\n"),
        ),
    ...(isBuilt ? [BUILT] : []),
    speakerLine(turn.speaker),
    ...(turn.asked === undefined
      ? []
      : [
          `${PERSONA_NAMES[turn.asked.by]} asked you to speak:`,
          quoted("reason", turn.asked.reason),
        ]),
    ...(turn.last ? [LAST_TURN] : []),
  ].join("\n");
}

/** The most pieces of work the main chat's model reads, newest first. */
export const STATUS_WORKS = 60;

const STAGES: Readonly<Record<AppWork["stage"], string>> = {
  planning: "being planned",
  ready: "planned, waiting for Didi to tap Build it",
  building: "being built",
  done: "done",
};

/** Where the work stands. What Didi closed is over, whatever its stage was. */
const standing = ({ stage, closed }: AppWork): string =>
  closed === null
    ? STAGES[stage]
    : closed.mark === "wont_do"
      ? "closed by Didi, who decided not to do it"
      : "closed by Didi, who said it was already done";

function statusOf(work: AppWork, projectName: string): string {
  const current = work.steps.find(({ tasks }) =>
    tasks.some(({ state }) => state === "active"),
  );
  const done = work.steps.filter(({ tasks }) =>
    tasks.every(({ state }) => state === "done"),
  ).length;
  return [
    `- id ${work.id}, project ${projectName}: ${work.title}`,
    standing(work),
    ...(work.steps.length > 0 ? [`${done} of ${work.steps.length} steps done`] : []),
    ...(current ? [`now: ${current.title}`] : []),
    work.working ? "someone is on it now" : "nobody is on it right now",
    ...work.waitsOn.map(({ title, ended }) =>
      ended
        ? `waited for ${title}, which will not be finished, so Didi has to say how to go on`
        : `waits for: ${title}`,
    ),
    ...work.needs.map(({ text, request }) =>
      request?.answered ? `Didi answered: ${text}` : `needs Didi: ${text}`,
    ),
  ].join("; ");
}

/** Whether it waits for Didi, by the rule of the app's own list. */
const needsDidi = ({ needs, waitsOn }: AppWork): boolean =>
  needs.some(({ request }) => request?.answered !== true) ||
  waitsOn.some(({ ended }) => ended);

/** What Didi wrote that nobody has answered yet, oldest first. */
function unanswered(events: readonly ChatEvent[]): string[] {
  const seen = Math.max(
    0,
    ...events.map((event) => (event.kind === "persona" ? event.seen : 0)),
  );
  return events.flatMap((event) =>
    event.kind === "didi" && event.seq > seen ? [event.text] : [],
  );
}

/** What the main chat knows of every project: the short status list of ADR 0125. */
export function mainTurn(
  workspace: Pick<AppWorkspace, "today" | "projects" | "works" | "costs" | "settings">,
  /** The projects proposed in the chat (./project-proposals.ts). */
  proposals: readonly string[] = [],
  events: readonly ChatEvent[] = [],
): string {
  const asked = unanswered(events);
  const names = new Map(workspace.projects.map(({ id, name }) => [id, name]));
  const nameOf = (id: string | null): string =>
    id === null ? "the main chat" : (names.get(id) ?? "a removed project");
  const projects = workspace.projects.filter(({ archivedAt }) => archivedAt === null);
  const works = workspace.works.slice(0, STATUS_WORKS);
  // Counted here, since a model that picks them out of the status list leaves some out.
  const needing = workspace.works.filter(needsDidi);
  const broken = projects.flatMap(({ name, health }) =>
    brokenIn(health).map((line) => `- ${name}: ${line}`),
  );
  const spent = new Map<string, number>();
  for (const { projectId, usd } of workspace.costs)
    spent.set(nameOf(projectId), (spent.get(nameOf(projectId)) ?? 0) + usd);
  const costs = [...spent].map(([name, usd]) => `- ${name}: ${usd.toFixed(2)} dollars`);
  return [
    `Today is ${workspace.today}.`,
    ...(workspace.settings.paused ? ["Everything is paused by Didi's setting."] : []),
    quoted(
      "projects",
      projects
        .map(
          ({ id, name, paused }) => `- id ${id}: ${name}${paused ? " (paused)" : ""}`,
        )
        .join("\n") || "none",
    ),
    ...(proposals.length > 0
      ? [quoted("proposed_projects", proposals.join("\n"))]
      : []),
    quoted(
      "status",
      works.map((work) => statusOf(work, nameOf(work.projectId))).join("\n") || "none",
    ),
    ...(workspace.works.length > works.length
      ? [`The list shows the newest ${works.length} of ${workspace.works.length}.`]
      : []),
    quoted(
      "needs_didi_now",
      [
        `${needing.length} in all`,
        ...needing.map(
          ({ id, projectId, title }) =>
            `- id ${id}, project ${nameOf(projectId)}: ${title}`,
        ),
      ].join("\n"),
    ),
    quoted("broken_on_github", broken.join("\n") || "nothing known"),
    quoted("costs_of_the_last_seven_days", costs.join("\n") || "none"),
    // Said again after the lists, or a model answers an older message that they fit better.
    ...(asked.length > 0
      ? ["Answer this, and nothing older:", quoted("didi", asked.join("\n\n"))]
      : []),
    speakerLine("product"),
  ].join("\n");
}

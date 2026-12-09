// The design item's move on Didi's answer to its visual approval (D-501, contracts/machine-2,
// design.yaml). Didi's answer is recorded by the approval step as on any request: an approval
// page (M4.2), or until those exist, Didi's Answer a request form (flows/answer-request.ts). The
// contract's moves out of Waiting for Didi then follow from it, and nothing else took them: on
// Approve the move guarded by `approval_recorded` (into Finishing design); on Request changes or
// Reject the move guarded by `changes_requested_recorded` (back to In design exploration with
// Didi's words, where the builder runs pass starts the Designer's fix round, ./builder-runs.ts).
// Which states and moves those are comes from the contracts, never from a list of state names.
// The guards decide, as on every move: both read Didi's latest answer on the item's
// visual-approval topic since it entered its state (`latestVisualAnswer`, ./guards/design.ts),
// the same answer this step reads to pick the move.
//
// The approval step takes the move at once (flows/lib/approval.ts), and the reconcile flow's
// visual answer pass is the backstop for a step a switch held or that was cut short. The move's
// trigger names Didi's decision, so it is taken once whatever path asks. Under the kill switch or
// dry run nothing is asked: the move waits for both to be off, as an answer recorded under a
// switch does (D-201). Plain logic over an injected store, contracts, guards, clock and id source
// (D-162).
import { CHANGES_REQUESTED_GUARD } from "./builder-runs.ts";
import type { Contracts, GuardRegistry, TransitionContract } from "./contracts.ts";
import { switchesHolding } from "./finding-ideas.ts";
import { latestVisualAnswer } from "./guards/design.ts";
import {
  createLibrary,
  type Clock,
  type IdSource,
  type TransitionOutcome,
} from "./library.ts";
import type { Node, Store } from "./store.ts";

/** The guard of the move on Didi's Approve (contracts/machine-2/design.yaml). */
export const APPROVAL_GUARD = "approval_recorded";

const ACTOR = { kind: "runner" as const, id: "visual_approval" };
/** The trigger of the move, keyed by Didi's answer, so it is taken once. */
export const VISUAL_ANSWER_TRIGGER = "visual_answer:";

export type VisualAnswerStep =
  | {
      nodeId: string;
      step:
        | "no_item"
        /** The item is in no state with a move on Didi's visual answer. */
        | "not_waiting"
        /** No answer from Didi since the item entered its state. */
        | "waiting"
        | "kill_switch"
        | "dry_run";
    }
  | {
      nodeId: string;
      /** `approved`: the move on Approve; `returned`: the move on Request changes or Reject. */
      step: "approved" | "returned";
      decisionId: string;
      move: { outcome: TransitionOutcome; reason?: string };
    };

export interface VisualAnswersOptions {
  store: Store;
  contracts: Contracts;
  guards: GuardRegistry;
  clock: Clock;
  ids: IdSource;
}

export function createVisualAnswers(options: VisualAnswersOptions) {
  const { store, contracts } = options;
  const library = createLibrary(options);

  /** The contract's moves on a visual answer, for every track. */
  const answerMoves = contracts.transitions.filter(
    (move) =>
      !move.escalation &&
      (move.guards.includes(APPROVAL_GUARD) ||
        move.guards.includes(CHANGES_REQUESTED_GUARD)),
  );

  /** The node's move guarded by `guard`, out of its state and for its track. */
  const moveFor = (node: Node, guard: string): TransitionContract | undefined =>
    answerMoves.find(
      (move) =>
        move.from === node.state &&
        move.guards.includes(guard) &&
        (!move.tracks || (node.track !== null && move.tracks.includes(node.track))),
    );

  return {
    /** Items in a state with a move on Didi's visual answer: the ones the pass looks at. */
    async pending(): Promise<string[]> {
      const states = [...new Set(answerMoves.map((move) => move.from))];
      const nodes = (
        await Promise.all(states.map((state) => store.listNodes({ state })))
      ).flat();
      return nodes.map((n) => n.id);
    },

    /**
     * Takes the move Didi's latest visual answer calls for, through the library and its guards.
     * Repeating it writes nothing more.
     */
    async step(nodeId: string): Promise<VisualAnswerStep> {
      const node = await store.getNode(nodeId);
      if (!node) return { nodeId, step: "no_item" };
      if (!moveFor(node, APPROVAL_GUARD) && !moveFor(node, CHANGES_REQUESTED_GUARD)) {
        return { nodeId, step: "not_waiting" };
      }
      const answer = await latestVisualAnswer(store, node);
      if (!answer || answer.byActor !== "didi") return { nodeId, step: "waiting" };
      const held = await switchesHolding(store);
      if (held) return { nodeId, step: held };
      const approved = answer.kind === "approval";
      const guard = approved ? APPROVAL_GUARD : CHANGES_REQUESTED_GUARD;
      const move = moveFor(node, guard);
      if (!move) return { nodeId, step: "not_waiting" };
      const result = await library.requestTransitionOnce({
        nodeId,
        toState: move.to,
        trigger: { kind: "event", ref: `${VISUAL_ANSWER_TRIGGER}${answer.id}` },
        actor: ACTOR,
        guardedBy: guard,
        reason: approved
          ? "Didi approved an option"
          : "Didi asked for changes to the options or rejected them",
      });
      return {
        nodeId,
        step: approved ? "approved" : "returned",
        decisionId: answer.id,
        move: {
          outcome: result.outcome,
          ...(result.reason ? { reason: result.reason } : {}),
        },
      };
    },
  };
}

export type VisualAnswers = ReturnType<typeof createVisualAnswers>;

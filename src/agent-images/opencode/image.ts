// The OpenCode image's run (Developer and Designer, D-222, D-223): read the settings and the task,
// refuse a checkout that would load repository code into OpenCode, write the per-run config,
// run the pinned binary once, enforce the dollar cap and the turn limit from its events, and,
// once OpenCode has ended with success, remove the option folders Didi did not pick from a
// Designer run whose task names the approved one (./unpicked-options.ts, D-515), format the files
// the run changed with the project's Prettier and push that (./format-changes.ts, D-507), put the
// approved option's folder back as Didi approved it (./approved-option.ts, D-523), then open or
// reuse the run's PR and post its docs note from the final message (./finish.ts, N-44, D-235). It
// prints one result line. Any failure before or around OpenCode is still one result line with
// status `error`, so the runner always reads an end. Nothing is written before the settings and
// the task are read. Prompts, keys and tokens are never logged: the result line is the only
// output, with every credential value removed.
//
// A Designer run (D-538) keeps its last turn for its report: its main OpenCode run is held to one
// turn fewer (./limits.ts). Once that run ends, however it ended, unless it was stopped from
// outside, the wrapper commits and pushes the work it left uncommitted or unpushed, only under
// design/ on the spec step (./save-work.ts, D-526, D-535). Then, when the main run used its turns
// or ended without a usable report, the wrapper gives the model one more turn in the same session
// with every tool denied (./report-turn.ts), and only then finishes the run. A Designer run that
// does not end in success or `needs_decision` ends its error with one fixed sentence that says
// where its work is: saved at the pushed commit, nothing changed, or not saved. The Developer's
// run is unchanged.
//
// A task that lists context tools (ADR 0119 slice 3c) gets the local MCP server `foreman` in its
// config: OpenCode starts ./context-mcp.ts with this Node and the listed tools, and the server
// reads the state API's address and the run's token from the environment OpenCode passes on. A
// task that lists documentation hosts (ADR 0119 slice 4b) gets the documentation lookup from the
// same server, which reads the proxy's lookup route, FOREMAN_LOOKUP_URL, the same way; a run
// whose task lists hosts without that setting fails before OpenCode starts.
//
// A task in the close-only mode (`close_pull_request`, D-318) never starts OpenCode: once the
// settings and the task are read, the wrapper closes the one pull request its input names with
// the run's GitHub token (./close.ts) and prints that as its result line. Nothing is written to
// disk and the checkout is not read.
import { waitForProxy } from "../shared/proxy-ready.ts";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  errorResult,
  exitCode,
  printResult,
  type AgentResult,
} from "../shared/result.ts";
import { readConfig } from "../../service-kit/config.ts";
import { baseUrl, secretValues } from "../shared/settings.ts";
import { readTask } from "../shared/task.ts";
import { CLOSE_MODE } from "../../adapters/agent-runtime/kubernetes/task.ts";
import { closePullRequest, closeResult } from "./close.ts";
import { refuseRepositoryConfig } from "./checkout.ts";
import { checkoutRepository, type CheckoutOptions } from "./repo-checkout.ts";
import { openCodeCommand } from "./command.ts";
import { capTier, openCodeConfig, reportTurnConfig } from "./config.ts";
import { EMPTY_TALLY, addEventLine, type RunTally } from "./events.ts";
import { finishRun } from "./finish.ts";
import { restoreApprovedOption, type RestoreOptions } from "./approved-option.ts";
import { formatChangedFiles, headSha, type FormatOptions } from "./format-changes.ts";
import { removeUnpickedOptions, type RemoveOptions } from "./unpicked-options.ts";
import {
  saveRunWork,
  savedWorkSentence,
  type SaveOptions,
  type SaveOutcome,
} from "./save-work.ts";
import { proxiedGitHub, type SecureTunnel } from "./github.ts";
import { limitStop, mainRunLimits, type LimitStop } from "./limits.ts";
import { runOpenCode, SYSTEM_CLOCK, type StopClock } from "./process.ts";
import { runReportTurn, wantsReportTurn } from "./report-turn.ts";
import { openCodeResult } from "./result.ts";
import { readOpenCodeSettings } from "./settings.ts";

/**
 * How OpenCode starts the context tools' MCP server (ADR 0119 slice 3c): this Node, by its path,
 * and the server's file beside this one, by its path. No shell and no PATH lookup.
 */
const CONTEXT_SERVER = {
  node: process.execPath,
  script: fileURLToPath(new URL("./context-mcp.ts", import.meta.url)),
};

export interface OpenCodeImageDeps {
  write?: (line: string) => void;
  /** The SIGKILL grace timer. Tests pass a fake one. */
  clock?: StopClock;
  /** The time a retry-after date is measured from. */
  now?: () => Date;
  /** Tests turn MagicPath on to check the enabled config; the image never does. */
  magicPathEnabled?: boolean;
  /**
   * Tests only: the fake proxy tunnels to a plain HTTP fake GitHub, so the TLS step is skipped.
   * The image always speaks TLS to api.github.com inside the tunnel.
   */
  secureTunnel?: SecureTunnel;
  /** The wait for the run's egress proxy (O-133). Tests may pass their own. */
  waitForProxy?: (urlOnProxy: string) => Promise<void>;
  /** The checkout of the run's repository into the work folder (O-134). Tests pass their own. */
  checkout?: (options: CheckoutOptions) => Promise<unknown>;
  /** Committing and pushing the work a Designer run left behind (D-526, D-538). Tests pass their own. */
  saveWork?: (options: SaveOptions) => Promise<SaveOutcome>;
  /** Formatting the run's changed files before the pull request (D-507). Tests pass their own. */
  format?: (options: FormatOptions) => Promise<unknown>;
  /** Removing the option folders Didi did not pick (D-515). Tests pass their own. */
  removeOptions?: (options: RemoveOptions) => Promise<unknown>;
  /** Putting the approved option's folder back as Didi approved it (D-523). Tests pass their own. */
  restoreOption?: (options: RestoreOptions) => Promise<unknown>;
}

export async function runOpenCodeImage(
  env: NodeJS.ProcessEnv,
  deps: OpenCodeImageDeps = {},
): Promise<number> {
  let secrets: string[] = [];
  let result: AgentResult;
  try {
    const settings = readOpenCodeSettings(env);
    secrets = secretValues(settings, env);
    const task = readTask(settings.role, settings.taskFile);
    // The lookup's server reads its route from OpenCode's environment: check it is there first.
    if ((task.docsLookupHosts ?? []).length > 0) {
      readConfig({ lookupUrl: baseUrl("FOREMAN_LOOKUP_URL") }, env);
    }
    // The proxy may not answer yet when this pod starts (O-133).
    await (deps.waitForProxy ?? waitForProxy)(settings.egressProxyUrl);
    // The task file check already refused a Developer or Designer task without these.
    const nodeId = task.nodeId as string;
    const branch = task.branch as string;
    const github = proxiedGitHub({
      proxyUrl: settings.egressProxyUrl,
      token: settings.githubToken,
      ...(deps.secureTunnel ? { secure: deps.secureTunnel } : {}),
    });
    if (task.mode === CLOSE_MODE) {
      // No model: the close is plain code with the run's own token (D-318).
      result = closeResult(
        await closePullRequest({
          github,
          repository: settings.repository,
          branch,
          input: task.input,
        }),
      );
      printResult(result, secrets, deps.write);
      return exitCode(result);
    }
    // The run's repository on the run's branch, before anything reads the work folder (O-134).
    await (deps.checkout ?? checkoutRepository)({
      workDir: settings.workDir,
      repository: settings.repository,
      branch,
      role: settings.role === "designer" ? "designer" : "developer",
      env,
    });
    refuseRepositoryConfig(settings.workDir);
    // Where the run starts from, before OpenCode runs: so only the files this run changes are
    // formatted (D-507), and the unpicked options are removed only when the approved folder was
    // on the branch here or before (D-515, D-547, D-548).
    const startSha = await headSha(settings.workDir, env);
    const tmpDir = env.TMPDIR ?? "/tmp";
    // The config and instructions live outside the repository, readable by this user only. The
    // config is built first, so a task it refuses leaves nothing behind.
    const runDir = join(tmpDir, `foreman-opencode-${settings.runId}`);
    const instructionsPath = join(runDir, "instructions.md");
    const configPath = join(runDir, "opencode.json");
    const config = openCodeConfig(
      settings,
      task,
      instructionsPath,
      deps.magicPathEnabled,
      CONTEXT_SERVER,
    );
    mkdirSync(runDir, { mode: 0o700 });
    writeFileSync(instructionsPath, task.instructions, { mode: 0o600 });
    writeFileSync(configPath, JSON.stringify(config), { mode: 0o600 });
    const command = openCodeCommand(settings, configPath, tmpDir, env);

    const priceTier = capTier(settings.price, settings.serviceTier);
    const now = deps.now ?? (() => new Date());
    const addLine = (current: RunTally, line: string) =>
      addEventLine(current, line, settings.price, priceTier, now());
    // A Designer run's main run keeps its last turn for the report turn (D-538).
    const limits = mainRunLimits(settings);
    let tally: RunTally = EMPTY_TALLY;
    let limit: LimitStop | null = null;
    let end;
    try {
      end = await runOpenCode(
        command,
        task.input,
        (line) => {
          tally = addLine(tally, line);
          limit = limitStop(tally, limits);
          return limit === null ? undefined : "stop";
        },
        deps.clock ?? SYSTEM_CLOCK,
      );
    } catch {
      throw new Error("OpenCode could not be started");
    }
    const stoppedFromOutside = end.stopped && limit === null;
    let ran = openCodeResult(
      tally,
      { exitCode: end.exitCode, limit, stoppedFromOutside },
      settings.serviceTier,
    );
    // The Designer's work committed and pushed whatever the end, unless the run was stopped from
    // outside (D-538), before the report turn, which cannot change it, and before every step and
    // the pull request (D-526); on the spec step only design/ is saved (D-535). A save that throws
    // is "not saved" and never fails the run.
    const saveRan = settings.role === "designer" && !stoppedFromOutside;
    let saved: SaveOutcome | null = null;
    if (saveRan && startSha) {
      saved = await (deps.saveWork ?? saveRunWork)({
        workDir: settings.workDir,
        branch,
        startSha,
        env,
        ...(task.specStep === true ? { specStep: true } : {}),
      }).catch(() => null);
    }
    // The run's last turn for its report (D-538); one that cannot be set up leaves the main
    // run's result as it is.
    const main = { result: ran, limit, tally };
    const sessionId = tally.sessionId;
    if (sessionId !== null && wantsReportTurn(settings, main)) {
      const reportConfigPath = join(runDir, "opencode-report.json");
      ran = await Promise.resolve()
        .then(() => {
          writeFileSync(reportConfigPath, JSON.stringify(reportTurnConfig(config)), {
            mode: 0o600,
          });
          return runReportTurn(main, {
            command: openCodeCommand(
              settings,
              reportConfigPath,
              tmpDir,
              env,
              sessionId,
            ),
            clock: deps.clock ?? SYSTEM_CLOCK,
            addLine,
            requestedTier: settings.serviceTier,
          });
        })
        .catch(() => main.result);
    }
    result = await finishRun(ran, {
      github,
      repository: settings.repository,
      branch,
      nodeId,
      stateApiUrl: settings.stateApiUrl,
      stateApiToken: settings.stateApiToken,
      secrets,
      docsLookupHosts: task.docsLookupHosts ?? [],
      beforePullRequest: async () => {
        // The removal first, so the pull request is in the shape the merge needs whatever the
        // model did (D-515); it reads the approved folder at the run's start or in the history up
        // to it, so a run that moved it, or an earlier run that did, still has the others removed
        // (D-547, D-548), and a missing start removes nothing. A removal that throws still lets the
        // format step run.
        if (task.approvedOptionFolder !== undefined) {
          await (deps.removeOptions ?? removeUnpickedOptions)({
            workDir: settings.workDir,
            approvedFolder: task.approvedOptionFolder,
            startSha,
            env,
          }).catch(() => undefined);
        }
        if (startSha) {
          await (deps.format ?? formatChangedFiles)({
            workDir: settings.workDir,
            startSha,
            env,
            tmpDir,
          });
        }
        // Last, so neither step before it can change the approved folder again (D-523); one
        // that throws still lets the pull request open.
        if (task.approvedOptionCommit !== undefined) {
          await (deps.restoreOption ?? restoreApprovedOption)({
            workDir: settings.workDir,
            approvedFolder: task.approvedOptionFolder,
            approvedCommit: task.approvedOptionCommit,
            env,
          }).catch(() => undefined);
        }
      },
    });
    // Where the work of a Designer run that did not succeed is, in one fixed sentence (D-538).
    if (saveRan && result.status !== "success" && result.status !== "needs_decision") {
      result = {
        ...result,
        errorText: `${result.errorText}; ${savedWorkSentence(saved)}`,
      };
    }
  } catch (error) {
    // Setting, task and checkout errors name the problem, never a value.
    result = errorResult(
      error instanceof Error ? error.message : "the run failed before OpenCode started",
    );
  }
  printResult(result, secrets, deps.write);
  return exitCode(result);
}

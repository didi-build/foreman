// The daily check flow (build plan M4.4, spec section 6, O-91, D-319, D-320, O-100). Once a day, or
// started by hand, it generates Didi's daily check from the store (src/core/daily-check.ts). Didi
// reads its run's result, as Windmill's `render_all`: a page for a phone (`html`), whose links are
// the staging addresses and each held item's release request page (D-295), then the check as data
// and as plain text (`json`). It answers no request (D-272), sends no alert (D-319) and runs
// whatever the switches say. It writes what the app shows: one row of
// the check's numbers (ADR 0126) and the finished days of DeepInfra's bill (ADR 0132, D-623), and
// DigitalOcean's bill with its servers' use (D-648).
import { type DailyCheck, generateDailyCheck } from "../src/core/daily-check.ts";
import {
  renderDailyCheck,
  renderDailyCheckHtml,
} from "../src/core/daily-check-render.ts";
import { saveAppNumbers, type AppNumbersSaved } from "./lib/app-numbers.ts";
import { withFlowDeps, type FlowDeps } from "./lib/compose.ts";
import {
  HOLD_RELEASE_REQUEST_FLOW_PATH,
  HOLD_RELEASE_REQUEST_PAGE,
} from "./lib/held-items.ts";
import { windmillEnvironment } from "./lib/windmill.ts";

/** The check as data: what the page shows, for reading in Windmill's JSON view or by code. */
export interface DailyCheckData extends AppNumbersSaved {
  check: DailyCheck;
  /** The same check as short plain text. */
  text: string;
}

/**
 * Windmill renders a result with only a `render_all` key as each view in turn: the page first,
 * then the data as JSON. The data is always at `render_all[1].json`.
 */
export interface DailyCheckFlowResult {
  render_all: [{ html: string }, { json: DailyCheckData }];
}

export async function run(deps: FlowDeps): Promise<DailyCheckFlowResult> {
  const check = await generateDailyCheck(deps, {
    holdReleaseRequestFlow: HOLD_RELEASE_REQUEST_FLOW_PATH,
  });
  const html = renderDailyCheckHtml(check, {
    flowPages: { [HOLD_RELEASE_REQUEST_FLOW_PATH]: HOLD_RELEASE_REQUEST_PAGE },
  });
  return {
    render_all: [
      { html },
      {
        json: {
          check,
          text: renderDailyCheck(check),
          ...(await saveAppNumbers(deps, check)),
        },
      },
    ],
  };
}

export async function main(): Promise<DailyCheckFlowResult> {
  return withFlowDeps(windmillEnvironment(), (deps) => run(deps));
}

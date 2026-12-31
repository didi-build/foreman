# 0141. The weekly model test covers every persona

- **Status:** the scope and the question it answers are Didi's, 2026-12-31 (D-668). How it is built (D-669, D-670) is the implementing agent's; merging its pull request accepts it. Didi decided the same day which models run when (D-671), which costs less than the test before it.
- **Date:** 2026-12-31
- **Related:** D-158, D-204, D-222, D-427, D-428, D-554, D-555, D-667, [ADR 0106](./0106-agent-execution-environment.md), [ADR 0114](./0114-model-evaluation-routing-and-tiers.md), [ADR 0117](./0117-weekly-model-test-set.md), [ADR 0128](./0128-live-planning.md), [ADR 0132](./0132-insights-graphs.md), [ADR 0138](./0138-platform-persona.md)

## Summary for Didi

- The weekly test can now also test the chat, the Developer, Platform and the Designer.
- A chat test is one message in a made-up conversation. A building test is a small made-up project with one task, and the tests we wrote decide whether the work is right.
- No model judges another one.
- It answers your question with one number: what one job done right costs, with the failed tries paid for.
- Every week it tests the model in use and the cheaper ones, once a month the dearer ones, and it stops testing a model that keeps losing to a cheaper one.
- It costs about 8 USD a month instead of about 15, before Claude's monthly comparison.

## Context

Didi, 2026-12-31: "the chat and all the other personas should also be part of the weekly model test". And what it is for: "are we doing the best work we can at the cheapest price?" Is a cheaper model as good, and does a dearer one pay for itself by preventing back and forth?

ADR 0117 tests QA's review, Triage and the Council. It left the Developer for later, "since judging code needs running it". The chat did not exist then.

## Decision

1. **Four new jobs: `chat`, `developer`, `platform` and `designer` (D-668).** They sit beside `qa`, `triage` and `council` in the same Job, cap, results table and Insights card. Platform is a job of its own, because its route (`developer:infra`) can have a model of its own.
2. **A chat case is one turn, asked and read by the app's own code (D-669).** `src/core/chat-question.ts` makes the question for the app's service and for the test, so both read `contracts/chat.yaml`, the same form and the same check, with its one second try. Plain code compares what the turn did (opened a thread, asked a persona, wrote a plan) with what the case expects, and looks for the point its words have to name.
   - Rejected: a model that grades the answers. It would add its own errors and its own cost, and its taste would change with its version.
   - What this does not measure: whether an answer reads well.
3. **A building case is a small repository and one item (D-669).** The run is a real one: OpenCode, the bot file's instructions, tools and limits (`src/agent-images/opencode/session.ts`), in a repository in a temporary folder that takes the place of GitHub. What counts is what was pushed. On a fresh checkout the repository's own check and the case's checks run, and every changed file has to be in the item's scope. Some cases are right only when the run stops for a decision.
   - The checks are proven: this repository's tests run them on the tree as it was, where they fail, and on one right answer, where they pass.
   - The Designer's case checks what can be counted: two options that differ, each with its screen, its plan and the project's colours, and controls with names. Nobody judges there how it looks.
   - The projects have no dependencies, so the Job needs no package registry.
   - Rejected: replaying whole items through Foreman on a scratch project (as in ADR 0117). It costs more, and one job's failure would hide in another's.
4. **The building jobs get a route of their own on the test's proxy (D-669).** The coding runtime speaks another API of the same provider. It uses the same key path, so there is no new key.
5. **Models are compared by the cost of a job done right (D-668):** everything a model's runs cost, divided by its right answers. A cheap model that needs three tries pays for three. The review and the replanning that a wrong build causes come on top and are not in the number.
6. **Didi can change these jobs' models in the app once they are tested (D-667, migration 0070).** The builders never get a model of the family that reviews their work, and the reviewer never one of theirs (D-158).
7. **The new jobs start with open cases only.** D-554 has the holdout written in a pull request of its own, by a run that changes nothing the set reads. Until then a change of model for these jobs rests on the open cases, and says so.
8. **A report right after a reasoning mark counts (D-670).** The trial below showed MiniMax M3 writing `</mm:think>` in front of its report, which made good work count as failed, in real runs too.

9. **The test picks its models for each job (D-671).** Didi, 2026-12-31: the week compares "the current model and cheaper models", a monthly test "compares more expensive models", and "if consistently a cheaper one is better than a more expensive one, we don't need to retest the more expensive one each time". So for each job (`src/core/model-eval-pick.ts`):
   - the model in use, and each model whose runs cost no more than its runs, are tested every week;
   - a model whose runs cost more is tested in the first week that starts in a month;
   - a model with no full test yet is tested in the next week, to see where it belongs;
   - a model rests when one and the same cheaper model got at least as many right in each of its last three tests. The model in use never rests.
   - A test counts only when it holds today's cases at today's prices. So a new case, an edited one or a new price tests a resting model again, and a new version of a model starts fresh. The runner reads half a year of results, so a model that rests longer is tested once more then.
   - Costs are the measured ones. Rejected: the catalog's price per token, which misses how much a model reads and writes to do the job.
   - "Three tests" and "half a year" are the implementing agent's choice.
10. **Which models it picks from (migration 0071).** For every job Kimi K2.6, MiMo V2.6 Pro and GLM 5.3 Flash; DeepSeek V4.1 Flash for the reviews, the plans, the Council and the chat, not the builders, whose work it reviews; Qwen3 Coder and MiniMax M3 for the builders. DeepSeek V4 Pro stays only for the chat, which runs on it: the weeks before D-666 answered the question for the other three jobs. GLM 5.4 is left out after the trial below.

## The trial

On 2026-12-31 each job ran on up to six models at DeepInfra's Standard price, three rounds of the chat and up to three of the builders, for about 2.65 USD. The cases are few, so this is a first look and changes no route.

| Job                    | Model               | Right    | USD per right answer |
| ---------------------- | ------------------- | -------- | -------------------- |
| Developer and Platform | Qwen3 Coder 480B    | 3 of 12  | 0.12 or more         |
|                        | MiniMax M3          | 6 of 12  | 0.04                 |
|                        | GLM 5.3 Flash       | 7 of 12  | 0.008                |
|                        | MiMo V2.6 Pro       | 11 of 12 | 0.025                |
|                        | Kimi K2.6           | 3 of 4   | 0.036                |
|                        | GLM 5.4             | 2 of 4   | 0.22                 |
| Chat                   | DeepSeek V4 Pro     | 36 of 39 | 0.0022               |
|                        | DeepSeek V4.1 Flash | 34 of 39 | 0.0001               |
|                        | GLM 5.3 Flash       | 34 of 39 | 0.0005               |
|                        | MiMo V2.6 Pro       | 38 of 39 | 0.0009               |
|                        | Kimi K2.6           | 37 of 39 | 0.005                |
|                        | GLM 5.4             | 38 of 39 | 0.014                |

- Qwen3 Coder, today's Developer, reported finished work in 5 of 12 runs without having pushed anything.
- Five runs built the item that should have stopped. A mistake in the trial's code lost their cost, so the numbers of Qwen3 Coder, MiniMax M3 and Kimi K2.6 are a little too low.
- Three of MiniMax M3's failures were the reasoning mark of D-670.
- GLM 5.4 failed by reaching our limit of 16,000 output tokens for one step, which a real run has too.

## Constraints

- The new plan may not cost more than the one before it. The cap of 10 USD a week stays.
- Results hold fixed codes, counts and answers, never a word a model wrote.
- The code a model wrote runs in the Job's own container, which holds no credential and reaches only the test's proxy. The checks get no address and a minute each.

## How success is judged

- Insights shows for every job which model does it right at the lowest cost.
- A model that reports work it did not do is found by the test, and not by a failed build.
- A case's checks never pass on the tree as it was.

## Consequences

- The test's image also holds git and the OpenCode CLI, by the same steps as the OpenCode image, and a test keeps the two equal.
- A building run takes 20 seconds to 8 minutes, so a week's Job runs longer. It still has one day (D-562).
- Changing the chat's text or the coding runtime now also changes what the weekly set reads, so neither may share a pull request with a holdout case (`scripts/lib/holdout-separation.mjs`).

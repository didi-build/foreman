# 0142. Draw first: Didi picks on a live picture, and the Designer builds one

- **Status:** proposed on 2027-01-01 (D-678 to D-681). Didi decided the direction that day: drawings before building, a live picture that changes with the picks, and MiMo as the model that draws. The rest is the implementing agent's proposal. Merging the pull request that adds this ADR accepts it. Nothing is built yet.
- **Date:** 2027-01-01
- **Related:** D-162, D-278, D-279, D-527, D-539, D-543, D-550, D-610, D-613, D-671, [ADR 0106](./0106-agent-execution-environment.md), [ADR 0120](./0120-design-track-built-screens.md) (amended by this one), [ADR 0121](./0121-screen-lock-on-the-pull-request.md), [ADR 0131](./0131-answer-requests-in-the-app.md), [ADR 0141](./0141-model-test-for-every-persona.md)

## Summary for Didi

- A new screen starts as a drawing that works. In the thread you see one large picture of the screen, with its parts and their choices below. Tap a choice and the picture changes at once.
- When you like it, you tap the button, and the Designer builds that one combination as a real screen.
- You see the built screen next to your drawing. "Looks right" locks the built screen, as your pick does today.
- A small change to an existing screen skips the drawing.
- MiMo V2.6 Pro draws. In the trial a drawing with one round of fixes cost about 6 cents and took about 10 minutes.

## Context

Under ADR 0120 the Designer codes two full options before Didi sees anything. Half of that work is thrown away, and Didi can only choose between two finished things. The app shows the options by name and links to GitHub for the pictures (ADR 0131, order of the work, item 4).

Didi's decisions on 2027-01-01:

1. "Drawings first, then build one", on how designs should be explored.
2. On three drawings of the picking screen: "what I would ideally want is something similar to B where the large image is a live render of me picking the options to build it out together interactively". B had one large picture above three small ones.
3. MiMo, after trying that idea as made by three models.

The trial was run by hand against DeepInfra, outside Foreman's runner, with one try per model on one screen:

| Model          | Result                                           | Cost     | Time   |
| -------------- | ------------------------------------------------ | -------- | ------ |
| MiMo V2.6 Pro  | Good. All 18 combinations passed the checks      | 0.06 USD | 10 min |
| Kimi K3.1 Pro  | The most polished. All 18 combinations passed    | 0.67 USD | 21 min |
| MiniMax M3 (1) | First version only. 6 of 18 combinations cut off | 0.04 USD | 22 min |

(1) Stopped before its round of fixes. It is the Designer's model today (D-527).

What the trial taught:

- An output limit of 16,000 tokens, the Designer's today, gave no drawing at all from MiniMax M3: thinking used it up. 48,000 was enough for MiMo and Kimi.
- A call that is not streamed was cut after about five minutes.
- A second call in which the model sees its own drawing fixed real faults. Kimi's first version let the picture scroll out of sight while picking, and its second did not.

## Decision

1. **A design item starts with Draw (D-678).** The track becomes Ready for design exploration, Drawing, Waiting for Didi's pick, Building the pick, Waiting for Didi's look, then Finishing design and the rest of ADR 0120 as it is.
   - Draw makes one working page for one screen: the large picture, and 2 to 4 parts with 2 or 3 choices each. The choices differ in structure, such as what comes first, and not only in colour.
   - Didi picks a combination, adds words if needed, or asks for another round. Each new round waits for Didi's tap.
   - The Designer then builds that combination once, as real components and screens. Capture takes exactly one option instead of two (amends D-543).
   - Didi sees the built screen beside the drawing. "Looks right" is the visual approval of ADR 0120, and only the built screen is locked, pixel for pixel. A drawing is never a baseline and nothing is compared with it by machine.
   - A fix inside an existing screen, with existing parts, skips Draw. Product suggests the size on the plan, and Didi can change it before "Build it".
   - Rejected: three separate drawings. Didi asked to put the design together, not to choose between finished ones.
   - Rejected: building every combination as real components. That is the cost this ADR removes.
2. **Drawing is a job of its own, and it cannot touch code (D-679).** Plain code gives the model the item, the project's design brief, its tokens and basic parts as CSS, and pictures of the screens around it. The model answers with one HTML page. Plain code opens the page in a browser, taps every combination, and sends the faults and the pictures back to the model once.
   - The job has no shell, no checkout and no GitHub token. It needs the model's endpoint and a browser.
   - It checks that every choice changes the picture, that nothing is cut off in any combination, that the picture stays in sight while picking, that no colour or font is the page's own, that controls are at least 44 pixels high, and that it works in light and dark.
   - A page that still fails after its second version goes to the Council as any failed run does. Didi never gets a page with a known fault.
   - Rejected: the coding runtime (OpenCode). Its image has no browser, and a drawing needs no repository.
3. **MiMo V2.6 Pro draws (D-680).** Draw gets its own task type and its own route, on the standard tier, since MiMo has no Flex. Its output limit is 48,000 tokens, and its calls are streamed.
   - The Designer's model for building does not change here. The weekly test decides on that one (ADR 0141), and Didi switches it in Insights.
   - Draw joins the weekly test later, with cases of its own.
4. **The page is stored by the runner and shown in a closed frame (D-681).** A model wrote it, so the app treats it as untrusted.
   - The runner keeps the page as evidence on the item. The app's service sends it with the request, because the service holds no GitHub key.
   - The app shows it in a frame without the app's origin, session or storage. A content policy allows only what is inside the page: no network, no links out, no forms.
   - The page can tell the app one thing: which choice is picked for each part. The app checks it against the list that the runner stored, and shows the pick in its own words on its own button. So a page cannot approve anything.
   - Didi's answer is stored as the choices and Didi's words, through the route of ADR 0131. The Designer's build gets both, and a picture of that combination.

## Constraints

- The runner decides every move. The drawing model only proposes, and no model judges whether the built screen matches the drawing. Didi does.
- No new key and no new server. Draw runs in the agents' pool.
- The checks are plain code. The browser stays behind an adapter, and `src/core/` has no clock and no randomness (D-162).
- A drawing uses the project's own tokens. A project without a tokens file cannot use Draw yet and keeps today's track.
- The wording for the model and the new states need Didi's yes in their own pull requests, as ADR 0120 has it.

## Order of the work

Each is its own pull request, or one per repository.

1. **The live picture in the app.** The thread shows a stored page in the closed frame, and Didi's pick comes back as an answer. Tried with the page from the trial.
2. **The Draw job.** MiMo draws a screen of the Foreman app, which has a brief and tokens, and it arrives in the thread.
3. **Tokens in the template.** One tokens file per project, a script that turns it into CSS and Dart, and a check that refuses a typed-in colour. Then Form trial.
4. **Build one.** The new states in the contract, capture of one option, and Didi's look at the built screen next to the drawing. Until this is live, items stay on ADR 0120's two options.
5. **Look.** A new project gets its brief, tokens and basic parts from one pick.
6. **Flutter.** The Designer can build for the Foreman app itself.

## How success is judged

- Didi picks a design on the phone without opening GitHub or a computer.
- One Form trial screen goes from idea to merged with two taps on the design.
- A drawing costs at most 0.15 USD and is in the thread within 15 minutes, not counting the start of a server.
- A page that tries to load something, read the app's session or send another answer than its choices gets nowhere, shown by a test for each.

## Consequences

- Easier: Didi shapes the design before it costs a build, and the Designer builds one thing and not two.
- Harder: two taps on a design in place of one, and a new kind of job with a browser in it.
- Different: the drawing and the built screen can differ. That is meant: the drawing settles the direction, and the lock holds the build.

## What changes for earlier decisions

| Decision              | What happens to it                                                                       |
| --------------------- | ---------------------------------------------------------------------------------------- |
| ADR 0120, two options | Replaced by one drawing with choices and one built screen, from step 4 on                |
| ADR 0120, pixel lock  | Kept. Its baseline is the built screen that Didi says looks right                        |
| D-543                 | Capture takes exactly 1 option instead of 2, from step 4 on                              |
| D-527                 | Kept for building. Drawing has its own route                                             |
| ADR 0131, work item 4 | Widened: the app shows the live picture first, and the built screen's pictures at step 4 |

## Open points

- The trial is one screen and one try per model. If MiMo's drawings disappoint in use, Kimi K3.1 Pro is the next choice, at about ten times the price. That needs Didi's yes.
- On the phone, the closed frame is a web view inside the Flutter app. Whether it can be closed as tightly there as in the browser is checked first, in step 1.
- How a drawing handles a flow of several screens is not decided. The first version draws one screen.

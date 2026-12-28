# 0127. Build the app in Flutter, for the web and Android from one codebase

- **Status:** accepted on 2026-12-22, when the pull request that added it merged (PR 371). Proposed on 2026-12-22 (D-585 to D-590). Didi chose Flutter that day ("flutter please. create a build plan to port over in flutter"), wanting the Android features below to stay possible. Merging the pull request that adds this ADR accepts it, with option A for the one choice unless Didi says otherwise. Only the trial described under "What was checked" is built.
- **Date:** 2026-12-22
- **Related:** D-390, D-392, D-393, D-395, D-478, D-498, D-581, D-582, D-584, [ADR 0004](./0004-component-gallery.md), [ADR 0115](./0115-foreman-app.md), [ADR 0119](./0119-personas-and-tasks.md), [ADR 0120](./0120-design-track-built-screens.md), [ADR 0124](https://github.com/didi-build/foreman/pull/365) (open), [ADR 0125](./0125-chat-first-app.md), [ADR 0126](./0126-app-server.md)

## Summary for Didi

**Nothing you asked for is ruled out.** A home screen widget, a full-screen notification and a chat over other apps are all possible in a Flutter app. Each needs a small piece of Android code beside the Flutter code, and most need you to allow something once in the phone's settings.

**What you get:** one codebase that makes the Android app and the web app, with the look, layout and words you already picked.

**What it costs**

- The screens built this week are written again. The rules, sample data, design and service carry over.
- The web version is slower to open the first time: about 2.1 MB to download, against about 0.15 MB today. After that the browser keeps it. The Android app has no such wait.
- Foreman's own agents cannot work on a Flutter project yet. That does not matter while the app is built directly, and has to be solved before they take it over.

**One choice (recommended first): how the Android app reaches your phone**

- A (recommended): you install it from a link. Free, no review, and a new version is a tap on a link. On Android 15 and newer, the chat over other apps needs one more switch in Settings.
- B: Google Play's private testing. It updates by itself, but costs 25 dollars once, and Google removes the full-screen permission at install, so you switch it on by hand.

**What only you can do**

1. Merge this.
2. Store the app's signing key when it is made, and keep a copy. Without it, a new version cannot replace the installed one.
3. Before Google's worldwide check of app makers arrives in 2027, register for its free personal account (up to 50 phones, no ID).

## Context

ADR 0115 decided on a progressive web app (D-392), and `foreman-app` was built that way in React. On 2026-12-22 Didi said:

> No, I would like to move to Flutter because speed, reliability is important. I don't want to limit myself now because, like, I know PWA doesn't have access to as many, like, system permissions. For example, if I wanted an Android widget or like a full screen notification, or if I wanted like to draw over other apps and have like a pop-out chat, I know I can't do that with a PWA. And I know we're not doing those now, but eventually I think I would like that. And before I test and build and everything, I would like to make sure the stack we choose makes all those possible for the future.

The app is still small: about 6,000 lines of screens, components and app code, on sample data, with a live read-only client in an open pull request (`foreman-app` 27).

## What was checked

A trial app with all of these features was built on 2026-12-22 with Flutter 3.50.4. It ran on a simulated Android 14 phone, and all four rows below worked: the widget was placed and changed its number, the full-screen page turned the screen on by itself, and the chat could be typed in over the home screen. The code is in `foreman-app`, on branch `claude/project-thread-rzy3wk`, folder `spikes/android-features`. It has not run on a real phone or on a newer Android yet, so those limits come from Google's documentation unless the table says otherwise.

| Feature                      | How it is built                                                                                                                                 | What Didi allows                                                        | Limits                                                                                                                                                                                                                                                                                                          |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home screen widget           | The `home_widget` package passes the data. The widget itself is a small Kotlin class and an Android layout, since Android draws it, not Flutter | Nothing. Didi places it                                                 | It cannot hold a text field or run Flutter screens. It shows what the app last saved, so it needs a push or a periodic refresh to stay current                                                                                                                                                                  |
| Full-screen notification     | The `flutter_local_notifications` package                                                                                                       | Notifications. On Android 14 and newer also "Full-screen notifications" | It takes the whole screen only when the phone is locked or its screen is off; otherwise it is a banner. [Google Play removes the permission](https://source.android.com/docs/core/permissions/fsi-limits) from apps that are not for calls or alarms, and Didi can switch it back on. A direct install keeps it |
| Chat drawn over other apps   | About 100 lines of Kotlin that put a Flutter screen in an overlay window. No package needed                                                     | "Display over other apps", in Settings                                  | It needs a permanent notification while open. On Android 15 and newer an app installed from a file is first blocked from this, until Didi picks "Allow restricted settings" on the app's info page (from press reports, to be confirmed on Didi's phone)                                                        |
| Chat in Android's own bubble | A conversation notification and a second small screen, in Kotlin                                                                                | Notifications, then a tap on the bubble icon                            | Android 11 and newer. [Android 17 lets people put any app in a bubble](https://developer.android.com/develop/ui/views/notifications/bubbles), with no work from the app                                                                                                                                         |

For the pop-out chat, start with the bubble. It needs no special permission and Android keeps improving it. The overlay stays possible if the bubble turns out too limited.

A notification that starts on Foreman's side also needs a push channel into the app. ADR 0124 plans alerts through the separate ntfy app, which cannot open Foreman's own full-screen page. Choosing that channel belongs to the feature, not to this ADR.

## Decision

1. **One Flutter codebase makes the Android app and the web app (D-585).** It replaces React in `foreman-app`. iPhone is not planned, and Flutter leaves it open. This changes D-392: the phone app is an installed Android app, and the web version is for a computer or a borrowed device.
2. **The Flutter app grows beside the React app and replaces it once it does as much (D-586).** Same repository, in `app/`. Until then `/` stays React and the Flutter web build is at `/next/`. At the switch, the React app and its build are removed in one pull request, so there is never a long period with two apps to maintain.
3. **Four layers, with Android features behind one of them (D-587).**
   - `workspace/`: the data types, the display rules, the client interface, and the sample and live clients. Plain Dart, no Flutter.
   - `design/`: the tokens and components of `design/BRIEF.md`.
   - `screens/`: the pages. They reach Foreman only through the client, as today.
   - `platform/`: one Dart interface for each thing only a device can do, such as opening the sign-in page or keeping the session. Each has an Android and a web version. A widget, a full-screen notification or a pop-out chat is added here later, with its Kotlin under `android/`, and no screen changes for it.
4. **A direct install first, choice A (D-588).** CI builds a signed app on every merge to `main` and attaches it to a GitHub release. The app says when a newer version exists and links to it. The signing key is a repository secret that only the release job on `main` can read.
5. **Android signs in through the phone's browser (D-589).** Google [refuses its sign-in inside an embedded web view](https://developers.google.com/identity/protocols/oauth2/native-app), and an app cannot read Chrome's cookie. So:
   - The app makes a random secret and opens the service's Android sign-in route in a browser tab, sending only the secret's hash.
   - Google returns to the service, as on the web. The one allowed account and all of D-581's checks stay the same, and so does the Google client.
   - The service sends the browser back to the app with a code that works once and for one minute. The app trades the code and its secret for a session. Another app that catches the link has no secret, so the code is useless to it.
   - The session follows D-582 and is kept in Android's encrypted storage. The app sends it in a header, never in an address.
   - The web version keeps the cookie. The service's side is built in this repository after pull request 370.
   - As built (2026-12-22): the link back is `build.didi.foreman:/signed-in`. Any app on the phone could claim that name, and could also start a sign-in with a secret of its own. So this route always shows Google's account page, and nothing finishes without Didi's tap there. A verified `https` link, which only Foreman's own app can open, needs the signing key and the open address. It joins the passkey slice, which needs the same file on `foreman.didi.build`.
   - The code is kept in the service's memory, not in the database. The service runs as one pod, and a restart in that minute only means signing in again.
6. **Foreman's agents do not work on the app until they can check Flutter (D-590).** The app keeps being built directly (`foreman-app` ADR 0008). What would have to change is listed below. New projects from Launchpad stay web projects.

## What carries over

| Today                                                               | In Flutter                                                           |
| ------------------------------------------------------------------- | -------------------------------------------------------------------- |
| `design/BRIEF.md`: look, characters, layout, words                  | Unchanged, apart from the lines on installing and platform           |
| `src/workspace/`: types, rules, sample data and script, live client | Translated line by line to Dart, with their tests                    |
| `components/`, `src/ui/`, `screens/`                                | Written again. The current screens are the reference to compare with |
| The service, its routes, the database, the address (ADR 0126)       | Unchanged, plus the Android sign-in route                            |
| The Worker, staging deploy and preview check                        | Unchanged: they serve whatever is in the built site                  |
| The gallery and its screenshots                                     | Replaced by Flutter's own image tests                                |

## Testing and CI

| Seam                      | Test                                                                                                                          |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| The rules and the clients | Unit tests in plain Dart                                                                                                      |
| The service's answer      | One example answer, written by a test in this repository and read by the Dart client's test, so a change on either side fails |
| A component or a page     | Widget tests that tap and type, with the sample client                                                                        |
| The look                  | Image tests of the main screens, light and dark, on one pinned Flutter version on Linux                                       |
| The Android parts         | A test on a simulated phone for each `platform/` feature, when it is added, and once by hand on Didi's phone                  |
| The built web app         | The preview check, as today, plus one browser test that the chat opens and sends a message                                    |

- `npm run check` stays the one command. It also runs `dart format`, `flutter analyze` and `flutter test`.
- The Flutter version is pinned in one file. Dependabot also watches `pub` and Gradle packages.
- CI builds the Android app on every pull request, so a break in the Android build shows before a merge.
- The web app turns on Flutter's accessibility support at start, because [it is off by default](https://docs.flutter.dev/ui/accessibility/web-accessibility).

## Order of the work

One pull request per step. Each leaves a working Android app and web app. The full plan, with what each step must show before it counts as done, is in the [build plan](https://claude.ai/artifact/C7UEP6Mz3cJ17FhAPpGYPd).

1. **Foundation:** the Flutter project, its checks and CI, the tokens and characters, the Android release, and `/next/`.
2. **Data and rules** in plain Dart, with their tests.
3. **The main chat and threads**, on sample data. Didi compares it with today's app on the phone. This is the point to stop if it does not feel right, before the rest is rebuilt.
4. **The menu and dashboard.**
5. **Insights, settings and the log.**
6. **Sign-in and real projects**, on both. It needs the service running and its Android sign-in route.
7. **The switch.** The Flutter web app moves to `/` and the React app is removed.

Then ADR 0125's order goes on with live planning, in Flutter only. No new React screens are built after `foreman-app` pull request 27, which is still worth merging: it shows the real projects sooner, and its client is what step 6 translates.

## What in Foreman assumes a web app

None of this blocks the steps above. All of it must be settled before Foreman's agents take over the app.

| Part                       | Assumption                                                                                    | With Flutter                                                                                                                                                                      |
| -------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| QA's browser (D-478)       | The site's zip is at most 900 KiB, and 32 MiB unpacked                                        | Flutter's empty starter app is a 13 MB zip and 34 MB unpacked, so QA would review without a browser. The site would have to reach the pod in another way than a Kubernetes Secret |
| Design track (ADR 0120)    | CI draws React components and screens in a browser, and the screen lock compares those images | Flutter's image tests can make the same images. The render script and the list of protected paths need a Flutter version                                                          |
| Repo map (D-251)           | It reads exports and imports from TypeScript and JavaScript only                              | Dart files are listed but not understood, so Triage and the builders see less                                                                                                     |
| The builders' image        | Node only, and `npm` as the only build command                                                | It needs Flutter and the Android tools, several GB, and their download addresses on the proxy's list                                                                              |
| Triage's checks (D-262)    | Each check is `npm run <script>`                                                              | Works, since `npm run check` stays the one command                                                                                                                                |
| Staging deploy (D-353)     | A static site, at most 25 MiB a file and 200 MiB in all                                       | Works. Flutter's largest file is about 7 MB                                                                                                                                       |
| Generative screens (D-390) | The catalog is React components with an input schema                                          | Same idea with Flutter components. No catalog format is built yet, so nothing is lost                                                                                             |

## Constraints

- The Android app and the public release hold no secret and no real data. `foreman-app` is a public repository.
- No page of Google's sign-in is ever shown inside the app.
- The signing key is never in the repository, a log or a pull request's job.
- A permission is asked for only by the feature that needs it, when Didi first uses it.
- Every screen works with the keyboard open, at large text sizes, and in light and dark, as `design/BRIEF.md` says.

## How success is judged

- Didi opens the installed app and the chat is ready to type in within two seconds, with or without a signal.
- Didi says the Flutter chat feels at least as good as today's on the phone. Only Didi can judge this.
- The same pull request changes a screen in both the Android app and the web app.
- After the switch, no React code is left in `foreman-app`.
- The first version installs over an older one without losing the session.

## Consequences

- One codebase covers both, and the Android features Didi named stay open.
- Kotlin joins the codebase for those features. It stays under `android/`.
- The web version loads more on its first visit. If that bothers Didi in step 3, keeping React for the web only is still possible, at the price of two apps.
- CI gets slower: the first Android build took about five minutes here.
- Passkeys (ADR 0126, slice 3c) need Android's own passkey support and a small file on `foreman.didi.build` that names the app. That is more work than on the web alone.
- Packages must keep up with Flutter. `home_widget` already warns that it needs an update for a future Flutter version. It is small enough to replace with our own Kotlin.

## What changes for earlier decisions

| Decision             | What happens to it                                                                                          |
| -------------------- | ----------------------------------------------------------------------------------------------------------- |
| D-392                | The installed app is an Android app, not a progressive web app. Working offline stays a goal, Android first |
| ADR 0115 constraints | "No credential is stored in the browser" stays. The Android app keeps its own session, encrypted            |
| D-393, D-581, D-582  | Kept, with one more way back from Google for Android                                                        |
| D-584                | Kept for the web. The Android app changes when Didi installs the new version                                |
| ADR 0125             | The product and its order of work stay. Live planning waits for step 7                                      |

## Open points

- Google's [check of app makers](https://developer.android.com/developer-verification/guides/faq) becomes worldwide in 2027. Until then a direct install works as today. After it, an app from an unregistered maker needs a one-time setup on the phone with a one-day wait.
- The push channel, once a feature needs it.
- Whether the web version should also open with no signal. Flutter no longer makes a service worker for this, so it would be our own.

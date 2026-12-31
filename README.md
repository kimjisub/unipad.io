# UniPad - unipad.io

스마트폰으로 Launchpad를 연주할 수 있는 앱, [UniPad](https://play.google.com/store/apps/details?id=com.kimjisub.launchpad)의 공식 웹사이트입니다.

## Tech Stack

- **Framework**: Next.js 16 (App Router, Turbopack)
- **Language**: TypeScript, React 19
- **Styling**: Tailwind CSS, Radix UI
- **Animation**: Framer Motion
- **i18n**: next-intl (한국어 / English)

## Getting Started

```bash
pnpm install
pnpm dev
```

## Environment Variables

The store downloads packs straight from the file host in the browser. `/api/store/download?url=…`
remains only to redirect old clients there, and redirects only to allowed hosts; that allowlist can be
extended by setting:

```bash
STORE_DOWNLOAD_ALLOWED_HOSTS=example.com,cdn.example.com,*.googleusercontent.com
# note: *.unipad.io is allowed by default
```

Firebase web config should be provided in `.env.local` with `NEXT_PUBLIC_FIREBASE_*` keys.

## Project Structure

```
src/
├── app/[locale]/(with-layout)/
│   ├── page.tsx          # 홈
│   ├── docs/             # UniPack 문서, 이용약관
│   └── notices/          # 공지사항
├── components/           # UI 컴포넌트
├── data/                 # 공지사항 데이터
└── i18n/                 # 다국어 설정 및 번역 파일
```

## Links

- [Google Play](https://play.google.com/store/apps/details?id=com.kimjisub.launchpad)
- [Discord](https://discord.gg/ESDgyNs)
- [Facebook](https://www.facebook.com/playunipad)

## Verification

Use Node.js **24.15.0** and pnpm **10.34.9**, matching GitHub Actions:

```bash
pnpm install --frozen-lockfile
pnpm exec tsc --noEmit
pnpm lint
pnpm test
pnpm build
pnpm exec playwright install --with-deps chromium webkit firefox
pnpm test:e2e
```

`pnpm test` runs every existing `src/**/*.test.ts`, `src/**/*.test.tsx`, and
`src/**/*.test.mjs` test, plus the tooling checks in `scripts/*.test.mjs`.
TypeScript tests are compiled first so LED hang checks can run the real player
in worker threads; `tsx` loads TypeScript imports in the existing `.mjs` tests.
`pnpm test:unipack` remains available for a focused parser/player check.

Every pull request (including drafts) runs the fixed **Web checks** job in
**Web CI**: install, type check, lint, unit tests and build. It runs the production
dependency audit (`pnpm audit --prod`) only when the change touches `package.json`,
`pnpm-lock.yaml` or `pnpm-workspace.yaml`, or when the changed files cannot be read; the
step log says why it was skipped. The **Dependency advisories** workflow runs the same
audit on `main` daily, by hand, and on changes to those files, so a newly published
advisory fails that one workflow instead of every unrelated pull request. A separate
**Browser playback tests** job builds with the browser-test configuration below and
runs `e2e/play.spec.ts`, `e2e/offline-play.spec.ts`, `e2e/sound-formats.spec.ts`,
`e2e/socket-failure-record.spec.ts`, `e2e/multi-touch.spec.ts`, `e2e/pad-layout.spec.ts`,
`e2e/rectangular-pad-layout.spec.ts`, `e2e/large-text.spec.ts`, `e2e/home.spec.ts`,
`e2e/notice-placement.spec.ts`, `e2e/viewport-units.spec.ts`, and `e2e/pack-folders.spec.ts`
on Linux in Chromium; on failure it
uploads the Playwright report and traces as an artifact. A separate **Windows playback**
workflow runs `e2e/play.spec.ts`, `e2e/multi-touch.spec.ts`, `e2e/pad-layout.spec.ts`,
`e2e/rectangular-pad-layout.spec.ts`, `e2e/large-text.spec.ts`, and `e2e/home.spec.ts`
on Windows 2025 with Chromium, Firefox and the installed Chrome and Edge channels;
Ordinary Firefox tests split across two jobs, and its stationary grid uses a separate job. Failures fail their jobs, with no retries. None of these
browser jobs is a required check yet. The other browser tests do not run in CI; run
`pnpm test:e2e` locally before pushing. Every job also runs after a merge to `main`.
GitHub records each step's duration; each job summary records elapsed time from setup
through verification. Required-check configuration is a separate step after these
workflows are merged.
For a single-case Windows reproduction, dispatch **Windows playback** with a full
`isolated_home_sha` source commit and `isolated_case=multi-touch-edge`. It runs only
the phone edge-contact test in Firefox five times and retains every trace and screenshot.
Use `isolated_case=playback-preferences` on a source containing the stalled-settings
regression to check saved volume and playback while subsequent opens are held.
Use `isolated_case=midi-model` to repeat only the matrix controller selection and
reload test at the exact source commit, retaining the five results and timings.
The default `home-analytics` case keeps the existing home-button reproduction.
Both use the selected source's assertion limits, audio options and retry settings.

For a single real screen-reader reproduction, dispatch **VoiceOver** with
`isolated_source_sha` set to a full lowercase source commit SHA. This runs only
the Chromium English audio-start state test, once, with no retries, on a hosted
macOS 15 runner. Leave the input empty for the existing three-browser suite.
The workflow tools come from the dispatched workflow commit; the app, test,
locked dependencies and build come from the requested source commit in a separate
checkout. `voiceover-state-isolated` retains both commit IDs, the selected test,
every attempt's duration and exit code, real spoken phrases, and reports outside
the source checkout. The build/source guard remains active. A missing speech
record, source mismatch, extra test or retry fails the isolated job. This diagnostic
run does not replace or clear the source commit's complete check results.
Supported source commits are those that already contain `playwright.voiceover.config.ts`
and the English state test; an older commit fails before the build check with
`Unsupported source commit`. The workflow tools and the source are checked out as
sibling folders (`tools/`, `source/`), so the source build uses only its own lockfile
and dependencies. Each isolated dispatch runs in its own concurrency group, so a
repeated reproduction does not cancel an earlier one or a three-browser run.

Vercel builds only `main` (preview) and `prod` (production); `vercel.json` turns off
automatic deployments for every other branch, so feature branches get no preview URL.

The workflow uses deliberately fake Firebase public configuration with `.invalid`
hosts and `FAKE_CI_KEY_DO_NOT_USE`; it reads no GitHub secrets. To reproduce that
build locally, override any local public Firebase configuration in your shell:

```bash
export NEXT_TELEMETRY_DISABLED=1
export NEXT_PUBLIC_FIREBASE_API_KEY=FAKE_CI_KEY_DO_NOT_USE
export NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN=unipad-ci.invalid
export NEXT_PUBLIC_FIREBASE_DATABASE_URL=https://unipad-ci.invalid
export NEXT_PUBLIC_FIREBASE_PROJECT_ID=unipad-ci-placeholder
export NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET=unipad-ci.invalid
export NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID=000000000000
export NEXT_PUBLIC_FIREBASE_APP_ID=1:000000000000:web:fake-ci-placeholder
export NEXT_PUBLIC_FIREBASE_MEASUREMENT_ID=G-FAKE-CI
pnpm build
```

### Firebase Performance installation failures

`patches/@firebase__performance@0.7.14.patch` removes an unused success-only
continuation of the installation token promise in both SDK entry points. That
continuation creates an unhandled rejection when registration fails, even though
Performance handles the original token failure and falls back to its defaults.
The patch returns the original promise unchanged, preserving its value and error.
It does not suppress window errors or change Analytics collection.

The version-pinned patch is applied by pnpm, including frozen-lockfile installs.
Remove it when a future SDK version fixes this continuation, after running:

```bash
pnpm test:e2e --project=webkit e2e/page-errors.spec.ts
```

The regression holds installation requests, rejects registration and its retries,
waits for the real Performance fallback, and checks both a stationary guide and
language switching. Existing controls still require unrelated fetch failures and
unhandled rejections to be reported.

### Firebase support-check storage

`patches/@firebase__util@1.15.3.patch` keeps the SDK's empty IndexedDB support-check
database after closing each probe connection. Analytics, Performance and Messaging
can probe it concurrently. Deleting it between those probes can leave a pending
deletion across document replacement, which blocks the next document's support
check and analytics initialization. Each check still opens and closes the real
database and preserves its errors; no support check is skipped or forced successful.
The retained database has no object stores or records and stores no identifier.

The pinned patch covers browser and Node ESM/CommonJS entry points. A native
browser regression holds a probe connection open and requires the next check to
complete; the original deletion queues that check indefinitely. Unit tests retain
native denial, immediate exceptions and pending-request behavior in all four bundles.
Remove the patch after an upstream change fixes this boundary and these checks pass:

```bash
pnpm test:e2e e2e/home.spec.ts --grep 'analytics support can reopen|start button presses on a phone'
```

### Browser playback checks

In a Git checkout, `pnpm build` records the commit and a content fingerprint of tracked and
untracked, non-ignored files in `.next/build-source.json` after a successful build.
The browser launcher checks both before opening a port. A missing, invalid or stale
record stops the tests, prints the built and current commits, and asks you to run
`pnpm build` first. This also catches another edit to an already modified file.
Source changes during a build fail that build instead of recording mixed inputs.
Ignored files (including local environment files) and shell environment values are
outside this fingerprint; rebuild after changing those. Use `pnpm build` rather
than calling `next build` directly to create the record. Source archives without
Git metadata still build, but do not receive a browser-test record. Browser tests
require rebuilding in a Git checkout. There is no bypass flag.

`pnpm test:e2e` starts the production build on a free `localhost` port between
20000 and 32767 (below the operating systems' ephemeral port ranges; a taken port
is retried with another, up to 10 times), reads the address from that server's own
output, runs the headless browser tests against it, then stops only that server.
Before reporting ready, the launcher binds the other localhost loopback address
and forwards its TCP connections to Next, so both IPv4 and IPv6 reach this run's
server. A conflict on either address retries the port (or fails a pinned port);
an unavailable address family is logged and skipped. The relay and its connections
close along with the server.
Several runs can share one machine; set `E2E_PORT=<port>` to pin the port instead
(the run fails at start if the port is taken). Use the fake Firebase configuration
above, with a syntactically valid, unused database hostname for these tests:

```bash
NEXT_PUBLIC_FIREBASE_DATABASE_URL=https://unipad-browser-test.firebaseio.com pnpm build
pnpm test:e2e
```

The database hostname lets the SDK initialize a database client; all connections
are intercepted locally. Each offline test first requires a working database
subscription, then imports a pack through the normal file input before blocking
external requests and reopening the saved list. A build with the CI-only
`https://unipad-ci.invalid` database URL fails these checks with a message
pointing to the browser-build command above; it cannot silently pass as offline.
The offline tests abort every external HTTP request and
WebSocket, open a saved pack within five seconds, and check real audio start/stop
calls. Three more tests open a saved pack, play its first pad and quit back to
the saved list with the default external-service blocking (including the database),
with the database working while analytics requests are blocked, and with external
HTTP requests held and WebSockets connected but silent. The last condition still
receives the inert installation token so the SDK reaches the held Remote Config
request. Each condition starts observing requests after leaving the import page
for `about:blank`, so only the reopened saved-list page supplies network evidence.
Separate tests
supply realtime database messages to check the cached store badge is refreshed,
and that the first delayed count does not announce old items after a store visit
while a later increase still does.
The suite supplies inert responses for Firebase analytics configuration and
installation, blocks all other non-local HTTP requests and WebSocket
connections, and never needs the store or analytics servers.

The committed `e2e/fixtures/basic.uni` is an original 8×8, one-chain synthetic
pack with a 100 ms PCM tone, two looping sound mappings, two LED scripts and
a short auto-play sequence. `e2e/fixtures/multi-touch.uni` uses the same tone
on all 64 pads, each looping until released and without LED scripts, so every
held finger shows as a lit pad and a started-but-not-stopped sound. Regenerate
both with `node e2e/fixtures/generate.mjs`. There are no downloaded songs or assets.

| Feature | Coverage | What is checked |
| --- | --- | --- |
| Import and local persistence | Automatic | File input, 64 pads, successful real WAV decoding, local pack URL and reload restore, no warnings or automatic sound |
| Basic feature 3: pointer input and multiple contacts | Automatic | Press/release; two simultaneous screen contacts; second-finger chain selection; partial release; delayed chain move; cancellation, late duplicate release and repress |
| Multi-touch play A–I | Automatic (synthetic touch) | Two and five pads together; taps beside a held pad; dragging one and two fingers across pads; lifting one of two fingers; touch cancel, hidden tab and lost window focus; loop held through a chain change (CR tests); a finger resting on the edge |
| Keyboard input | Automatic | Physical Q key mapping, release and repeat suppression |
| keyLed | Automatic | Red/green overlays on a different pad and timed removal |
| Auto-play | Automatic | Start, pause with frozen progress/no new notes, resume, stop and loop-source cleanup |
| Web MIDI | Native API capability check; explicitly skipped as not applicable when absent | Fake `requestMIDIAccess`, input/output names, auto-detected X profile, init SysEx, note input/release, exact LED on/off bytes, disconnect/reconnect |
| Audio output signal | Automatic on all three engines and Windows channels | An analyser after the application output gain measures nonzero RMS on a held pad, silence after release, and silence at zero volume despite a running source |
| Audible sound quality | Unverified | No person listened. Speaker output, latency and perceived quality are not established by the signal measurement |
| Physical USB MIDI | Unavailable in headless CI | A fake browser MIDI access object replaces hardware; cable/driver/permission prompts and real hardware LEDs need a physical device |

`e2e/store-connection.spec.ts` keeps the real Firebase SDK and checks stalled
responses, refused HTTP/WebSocket connections, cached lists and manual retries.
It also checks a pending Firebase initialization, shared-link install confirmation
on the pack list, successful install/playback and a stalled download with retry.
Store lookup returns cached items or a connection message within five seconds;
downloads stop after five seconds without incoming data, so longer transfers can
continue while chunks arrive. Unit tests cover stalled headers, bodies and direct
fallbacks, progress across that idle limit, and cancellation.
Store loading, connection errors and completed results replace one another immediately;
these network states do not wait for an exit animation. A regression test holds
real database replies until the loading view is shown, pauses only its native
exit animation, then requires the completed list within the same 6.5-second
limit. The clocks remain real. Transition attachments record both clocks and
native animation creation, finish and cancellation for the reconnect tests.
The cached and uncached store-list reconnect tests wait for an actual stalled SDK
request, then wait on the real clock for the five-second request deadline and
require fresh server data. Reload readiness and the completed list are checked
concurrently within one 6.5-second limit. The shared-link retry test also uses
the real clock.

No test-only application hooks are added.
The browser probes observe native decoding and start/stop calls, and insert a
transparent analyser between the application output gain and the native destination.
No audio mock or forced context resume is used. Device output stays silent where the
engine allows it without touching the graph: Chromium keeps its default headless
`--mute-audio`, and Firefox sets `media.volume_scale` to 0, which scales only the
device stream. Playwright mutes Chromium only in headless runs, so `--headed` and
`--ui` runs play pad sound. WebKit has no such switch, so its pad sound can reach the
speakers. The signal test
attaches its measured RMS with `humanListening: false`. Web MIDI is mocked only
when the native API exists; unsupported engines keep their real unsupported path.
Auto-play checks wait across the fixture's next-note deadline to prove that
pause and stop produce no further playback requests.
Each test uses fresh browser storage. Uncaught page errors fail the suite.
Tests have zero retries and `test.only` is forbidden.

`play.spec.ts` covers import/reload, pointer and keyboard input, keyLed, chain
changes while holding a loop, auto-play, quitting, MIDI capability and audio RMS.
It runs on Chromium, WebKit and Firefox locally. Chromium runs the full suite;
WebKit and Firefox also run the shared multi-touch and page/layout files, with
explicit skips for unsupported test capabilities. Firefox allows
90 seconds overall for page setup and playback. Pack-open assertions use the
shared 15-second state limit from `expectPads`, including import and reload.
Saved-pack tail cases retain that project's 90-second limit (60 seconds in the
other projects), and their pack URL assertion uses the same 15-second state limit.
Settings responses held for six seconds check the import and reopening URL waits
without slowing the app.
The one-Tab-stop pack-list check uses a short list; with an overflowing list,
Firefox can focus the native scroll container before the selected row.
A missing saved pack fails the pad-count assertion with the observed value,
rather than waiting for a successful screen until the entire test times out.
Restoration can briefly show the pack list while a local pack URL is still pending;
a held native storage response covers that transition. A deliberately delayed native
decode checks that opening still works beyond the former five-second assertion.
Native multi-touch CDP tests remain Chromium-only. The same A–G and I assertions
also run in a separately labeled `DOM pointer supplement` group on every engine.
Item H remains in the Chromium-only `chain-release.spec.ts` browser-touch tests.
`e2e/pointer-touch.ts` dispatches untrusted PointerEvents to the original hit-test
target, retaining that target for moves and releases to model capture. This checks
the actual application listeners, pad lights and native Web Audio start/stop calls.
It bypasses the browser's touch-to-pointer conversion, native capture, gesture
arbitration and user activation. Multiple events run sequentially in one page task;
they are not simultaneous hardware contacts. Unsupported browser-touch cases stay
skipped in WebKit and Firefox; supplemental passes do not replace them or establish
complete input compatibility. Each result records its input-evidence annotation.

The seven `with 200% text` layout cases run in Chromium via `Page.setFontSizes` and
in Firefox via launch preferences for both Korean and Western variable/monospace
fonts. A separate probe requires a 32px initial font and an em media query based on
that font, in Korean and English. Changing the root CSS alone would fail the latter.
Only that test group changes Firefox's defaults; the default-text and scroll sweeps
retain their existing settings. WebKit's browser-default-font cases stay skipped:
Playwright exposes neither CDP nor an equivalent font preference for that engine.
The existing root-CSS enlargement checks remain supplemental. Safari's mobile page
zoom changes the page presentation on an iOS device; it is not evidence for Mac
Safari default-font behavior at the specified desktop viewport sizes.
Windows Firefox reports the same explicit browser-touch skips as local Firefox;
skipped tests are not evidence of that capability.
On Linux, reproduce the browser job with:

```bash
pnpm test:e2e --project=chromium e2e/play.spec.ts e2e/offline-play.spec.ts e2e/sound-formats.spec.ts e2e/socket-failure-record.spec.ts e2e/multi-touch.spec.ts e2e/pad-layout.spec.ts e2e/rectangular-pad-layout.spec.ts e2e/large-text.spec.ts e2e/home.spec.ts
```

On Windows, reproduce the smoke jobs with:

```bash
pnpm exec playwright test e2e/play.spec.ts e2e/multi-touch.spec.ts e2e/pad-layout.spec.ts e2e/rectangular-pad-layout.spec.ts e2e/large-text.spec.ts e2e/home.spec.ts e2e/firefox-motion.spec.ts --project=chromium --project=chrome --project=msedge --project=firefox --project=firefox-grid
node scripts/playback-summary.mjs
```

The machine needs an audio output device. GitHub's hosted Windows runners have none,
so the workflow installs the Scream virtual sound card and starts Windows Audio first.
Without an output, Firefox never starts Web Audio: the output-signal and auto-play
tests then fail on "the browser did not start the audio output of the opened pack".

For a native Firefox input comparison, manually run **Windows playback** on the branch
with `firefox_comparison=true`. It runs only the compact-phone and phone 8×8 square
and rectangular grid cases, five times per audio path, in separate Windows jobs.
`E2E_FIREFOX_AUDIO_PROCESS=page` uses the current page-process audio settings;
`broker` uses Firefox's normal audio broker and content sandbox. Both keep real audio,
zero retries and the existing test deadlines. Locally, set the same variable and run:

```bash
pnpm test:e2e e2e/rectangular-pad-layout.spec.ts --project=firefox-grid --grep 'phone: 8x8' --repeat-each=5
```

Grid-test failures attach input coordinates, the pad and its bounds at event time,
audio calls and a screenshot from teardown, including when a press times out.
Firefox displays a native warning bar when its content sandbox is disabled. After
opening the input pack, the fixture reapplies the same viewport once so the browser
window includes that bar outside the content area. Without this adjustment,
Playwright can scroll its own browser stack during edge presses and deliver a
mouse event 48 CSS pixels away from the requested position. The tests also verify
the received coordinates. The `firefox-grid` project alone disables native Firefox UI motion to keep the warning
stationary during preparation. This also makes smooth page scrolling jump immediately,
even though media-query emulation reports `no-preference`, so only the stationary
`rectangular-pad-layout.spec.ts` runs there. Ordinary `firefox` tests keep normal browser
motion; `firefox-motion.spec.ts` rejects a project-wide native motion override and
checks a smooth scroll in an isolated browser whose native motion is explicitly enabled.
That single audio-free test uses native preference `0`; ordinary Firefox tests keep
the host default. CSS media emulation alone does not enable native scrolling animation.
Windows runs that regression and the grid in separate jobs.
Lights and audio calls are read together on each press and release to reduce browser
round trips without dropping any playback checks.

The list/HTML reports and `test-results/results.json` retain skip counts and
reasons. The summary separates intentional skips from interrupted and unrun tests,
and fails on incomplete execution. Windows uploads them, signal attachments and failure traces for 14 days,
and writes counts and measurement limits to the job summary.

On failure, traces and screenshots remain in `test-results/` and the HTML
report is in `playwright-report/`. Open a trace with
`pnpm exec playwright show-trace <trace.zip>`.

### Chain-release regression checks (basic feature 3)

`src/lib/unipack/SoundEngine.test.ts` imports the committed
[`chain-release-v1` packs and expectations](meta/unipack-conformance/chain-release-v1/README.md)
and checks all six groups against the real `SoundEngine`, with a fake audio device
and a logical clock. It checks the exact started buffer, infinite/finite duration,
release-stop requests, natural ends and remaining playback after every step. Held
input IDs in this unit adapter model the existing pointer lifetime filtering;
they are not screen-feedback evidence. A late `onended` check protects the newer
source registered at the same pad. Run it with `pnpm test` or `pnpm test:unipack`.

`e2e/chain-release.spec.ts` is included in `pnpm test:e2e`. It uses the same
`packs/manual.uni` and `packs/delayed.uni`, through normal file import, then
Chromium's native touch dispatch for two simultaneous contacts, another contact
on the chain button, and partial release (CR-001/002/003). CR-004 sends synthetic
pointer cancel, up and lost-capture events through the actual `PadGrid` listeners
to cancel only one contact and inject a late duplicate after repress. The unit
suite additionally covers the unchanged single/three-play sound sequence and
no-chain-change baseline (CR-005/006). No app-only test hooks are used.

The CR-001 browser test attaches screenshots and real Web Audio start/stop call
records before and after partial release. These are program input and playback
request evidence. Audio output is checked separately by the RMS test; no physical
fingers, MIDI hardware, speaker quality, audible stop or latency is certified.
The exact 99/100 ms delayed move and finite-play deadlines are checked only by the logical-clock unit suite.

The common corpus bytes/expectations and their SHA-256 manifest stay unchanged.
These new results remain separate from the 124 historical parser cases, KS-003,
and the 60 preserved result rows. Same-coordinate simultaneous ownership remains
outside this change; existing input filtering and visual release rules are kept.

### Multi-touch play checks (A–I)

`e2e/multi-touch.spec.ts` imports `multi-touch.uni` and sends several touch
contacts at once through Chromium's native touch dispatch, so the browser's own
pointer events reach the `PadGrid` listeners. Each item is one test named after
its letter (A–G, I); item H is the CR tests above. Both files run on a landscape
phone (844×390), a landscape tablet (1180×820) and a portrait tablet (834×1210)
screen; `e2e/touch.ts` holds the shared touch helpers. Headless Chromium never
hides the tab or blurs the window by itself, so test G sends the
`visibilitychange` and `blur` events a browser sends when the notification shade
or another app takes over. These are synthetic-input results; real fingers on a
physical device are not certified.

### Held resize and input boundary checks

`e2e/input-boundaries.spec.ts` runs in the default local `pnpm test:e2e`
suite. `input-fixture.ts` builds a two-chain looping pack automatically from
`multi-touch.uni`'s original PCM tone. Every pad and chain has a different
buffer duration, so an unexpected playback request identifies the wrong mapping.
The unchanged press overlay distinguishes held and released pads.

The resize tests first prove a pad is sounding and lit at the laptop size, keep
the input down from there through phone portrait (390×844), phone landscape
(844×390), tablet (1180×820), portrait tablet (834×1210), back to laptop
(1280×800) and on to phone landscape, then release in that different layout and
play another pad. The existing grid remains mounted beneath the phone portrait
overlay. These are viewport changes, not a physical device rotation test. Mouse
dragging and chain clicks run in both Chromium and WebKit. Chromium additionally
runs native CDP touch resizing and both mouse/touch hold orders: both inputs must succeed and
remain active together, and releasing the second must preserve the first.

WebKit's public Playwright touchscreen API only supports `tap()`; creating a
CDP session fails because CDP is Chromium-only. Held touch resizing and mixed
input in WebKit are explicitly skipped as unverified, not counted as passes.
Screenshots and playback request records are attached during held and released
states. No engine methods or app test hooks are used to inject these inputs.
Physical fingers, physical rotation, speaker quality and latency remain outside
these automated checks.

The margin tests keep a browser-native background touch down while another
finger selects chain 2 exactly once, then verify the new chain's pad mapping
and complete cleanup. The background finger must produce one trusted touch
`pointerdown` outside every pad and control, and no `pointerup`,
`pointercancel` or `lostpointercapture` for that finger until the last
`touchEnd`. They run at the existing phone and tablet sizes in Chromium;
WebKit's two-contact margin case remains unverified for the same API
limitation. Pointer records observe browser events, including their trusted
flag and input type; they do not call input handlers.

`squareButton=true` and `false` packs, in 4-column/3-row and 8×8 shapes, are
covered by `rectangular-pad-layout.spec.ts`: every cell fits the screen at
eight screen sizes. The bottom and right edges play the mapped pad at the four
phone, landscape tablet and laptop sizes, and every pad plays at the four
portrait tablet sizes.

Focused command: `pnpm test:e2e e2e/input-boundaries.spec.ts` after the build.
The default suite includes all these cases; the GitHub workflow is unchanged.

### Saved pack storage

IndexedDB version 2 keeps archive bytes in `unipacks` and the pack's small fields
(including recent-open history, bookmarks and custom autoPlay) in `unipackMetadata`.
Listing or updating these fields never reads or rewrites an archive. Saving,
replacing and deleting a pack changes both stores in one transaction.

The version 1 upgrade reads each legacy record once to copy its metadata. It does
not rewrite or delete the original archive records. A failed or aborted upgrade
rolls back all metadata copies and the database version; the next open retries.
An already upgraded database needs a version 2 reader: reverting to code that
explicitly opens version 1 will fail with `VersionError`. Keep the version 2
reader when rolling back other changes.

`e2e/storage-migration.spec.ts` covers migration, quota failure, explicit
transaction interruption, retry, existing theme/settings preservation and pack
reopening in Chromium, WebKit and Firefox. It does not simulate an OS crash.
The six interrupted archive-write checks attach a `storage-rollback` report with the
last operation, replacement chunk count, injected write error and unexpected error.
A failure while saving the initial archive is a setup failure; it does not show that
a replacement or rollback ever ran. Unexpected setup and verification failures both
fail the check, without retries. A Firefox-only regression unlinks `storage.sqlite`
in its own disposable profile after warmup to reproduce a read-only quota-cache
connection: the first app database open must be identified as `save-previous`, with
zero replacement chunks. A separate check keeps a read failure after the second
chunk's injected quota error classified as a verification failure.

Its legacy database is written by `seedDatabase` (`e2e/storage-seed.ts`) on an
empty page; when that fails, the test gets a `storage-seed-failure` attachment
with the error name, the failing request (open, upgrade or write), whether the
upgrade had started, and each request event with its time.

Firefox runs write the browser's own storage logs under the result folder,
`<output>/firefox-logs/worker-<n>/`: `firefox.moz_log` and
`firefox.child-<n>.moz_log` (MOZ_LOG with `PageMessages`, which carries Firefox's
`QM_TRY failure` storage reasons, plus `QuotaManager` and `IndexedDB` requests)
and `stderr.log` (the browser's standard error). A failing Firefox test also gets
the lines each log gained during that test as `firefox-log-*` attachments.
`e2e/storage-seed.spec.ts` turns a real Firefox storage failure into an
`UnknownError` and checks that the reason reaches those attachments. Set
`E2E_FIREFOX_LOGS=0` to launch Firefox without the logs; Windows runs never write
them.
For an optional large-pack measurement on macOS or Linux, run after building:

```bash
STORAGE_MEMORY_PROBE=1 pnpm test:e2e e2e/storage-memory.probe.spec.ts --project=chromium
```

The probe generates a 96 MiB archive containing 32 original PCM sounds, imports
it normally, then compares opening with recent-history writes enabled or disabled
three times each. Attachments include sampled CDP backing-store/heap sizes and
renderer RSS from `ps`; the maximum is a sampled peak, not a memory limit or a
measurement on a physical phone. The normal suite skips this diagnostic.

### Pack folders

Folders only organize the list. One `settings` record, `packFolders`, holds the folder names, which
folder each pack id is in and a revision; pack records and archives are never read or written for it.
It is deliberately not an object store of its own: that would raise the database version, and an
earlier release put back online could then not open anyone's saved packs. A release without folders
ignores the record.

Every change (create, rename, move, delete, undo) is one transaction that checks the folders and packs
the person saw against what is saved now, so a retry or an undo from an outdated list is refused
instead of overwriting a newer choice. Each membership keeps the revision that made it, which is how
undo leaves packs filed since alone. A record that cannot be read is an error, never an empty one: All
packs stays usable and nothing is written over it. New packs get a random UUID and no membership, so
imports and downloads are in Unfiled without a write that could fail.

Names follow Unicode 15.1 whatever version the browser ships: `src/lib/unipack/folderNameUnicode.ts`
is generated by `scripts/folder-name-unicode.mjs`. `src/lib/unipack/__fixtures__/folder-cases.json`
holds the expected values the Android, iOS and web apps share; change it in all three or not at all.
`e2e/pack-folders.spec.ts` covers the screens, write and read failures, changes from another tab and
undo in Chromium, WebKit and Firefox; CI runs it in Chromium.

### Excluding browser tests from Google Analytics

Google Analytics collection is disabled when `navigator.webdriver` is true or a
visit starts with `?no_analytics=1` (use `&no_analytics=1` after other parameters).
The marker is remembered in `sessionStorage` for that tab, including full document
navigation to URLs without the marker, for the lifetime of that page session. If
the browser denies session storage, the marker still works on the current document;
keep the marker on subsequent URLs in that case. Existing independent tabs and
ordinary visits are unaffected. Duplicating the marked tab or opening a new tab
from it can copy the session storage and its opt-out. Events remain queued in
`dataLayer` for playback checks, while `ga-disable-<measurement ID>` prevents
transmission before the first config,
including when Firebase returns a different measurement ID from the build config.
The initial marked URL and its queued page path keep the marker; those events are
not transmitted. Subsequent internal URLs need not carry it.

`e2e/analytics-collection.spec.ts` runs on Chromium, Firefox and WebKit. Unlike the
common browser fixture, it downloads and executes Google's actual tag script for
an unused test measurement ID, so running this file requires access to the tag
script host. Firebase replies are local, and the tag's collection transport points
to a separate local HTTP server per test that stays alive through page and context
close. Late requests from an earlier test cannot enter another test's collector.
The ordinary-visit control shadows only `navigator.webdriver` before application code, and must
produce page-view deliveries with the same tag and collector. Independent native
`pagehide` probes prove that the observation path remains alive during navigation
and page close. The test polls for both beacon and keepalive deliveries on Firefox
and WebKit. Chromium can drop the beacon on page close, so its required signal is
the keepalive delivery; both probe results remain in every test's attachment.
Both opt-out conditions must deliver zero requests, including after full
navigation without the marker. This checks real tag execution rather than
counting requests blocked by Playwright routing. Vercel Analytics and Firebase
Performance are unaffected by this Google Analytics policy.

### Screen reader entry and attempt evidence

The hosted Mac VoiceOver workflow confirms entry by focusing a temporary, unique
page probe and asking VoiceOver to move its cursor to keyboard focus. Chromium
first uses Guidepup's established native web-content navigation because DOM focus
can leave its native reader in the toolbar. WebKit and Firefox synchronize directly
to the probe, avoiding the generic Item Chooser search.

The reader must identify the probe before notice checks start. Missed cursor moves
are recorded and re-sent within the existing 15-second page-state confirmation
limit after native preparation. Chromium's native navigation retains Guidepup's
original search limits; the overall test deadline is unchanged. Entry records
separate preparation time from total elapsed time. The probe is removed on success
or failure. No pointer input is injected and app assertions remain outside recovery.
Cursor movement and item/speech collection run in one disposable process group:
the remaining confirmation budget covers the entire capture, and timeout kills
and reaps the group, including native subprocesses, before probe cleanup. The
already-started reader remains owned by the existing fixture.

Every test attempt attaches `reader-observation` with its retry index and
phase (`page-setup`, `reader-entry` or `app-check`); real entry also attaches the
observed cursor items as `reader-entry`. `node scripts/voiceover-summary.mjs`
prints each attempt and separates first-attempt passes from retry passes. The
workflow fails on retry-only passes while retaining the original failed attempt.
The observation is explicitly taken in `afterEach`, before fixture teardown;
it never claims a final status, duration or error list. Those values come from
that test/retry's final Playwright JSON result, including teardown failures.
Test deadlines, both languages and all three browsers remain required.

`pnpm test` includes mocked missed-command checks, browser-specific native entry
requirements and a browser-free Playwright fault-injection run that requires entry
and application/fixture-teardown failures to keep distinct records and nonzero exit codes. Stalled
command, cursor and speech boundaries exercise the pinned capture queue with OS APIs mocked. Those
results and `VOICEOVER_DRY=1` page checks are supplemental; real speech and cursor
evidence comes only from the hosted Mac workflow. Do not start or configure
VoiceOver on a shared desktop to run it.

### Saved-download accounting

Store downloads request a receipt alongside the direct file transfer. Only a committed
library save queues a completion report. Issuance, reporting and list refresh do not
own the pack's success. Replaying or importing an external file never reports a store
save. An old cached item without a direct file URL refreshes its metadata; it never
falls back to the request-counting legacy redirect.

Production reporting requires the exact origin `https://unipad.io`, a production build
and a non-automated browser. Other origins do not fall back to production. Browsers
without Web Locks skip this optional report; saving and playback still work. Web Locks
serialize queue updates across tabs without holding a lock during network requests.
The local queue keeps at most 1,000 reports, expires at the earlier of the server's
expiry and seven days after save, and retries on page use, focus or reconnect only.
Each request has a five-second deadline; a receipt has a one-minute minimum interval
and at most three attempts in a rolling 24 hours. Reports that cannot be durably queued, including their retry budget, are omitted
when browser storage is full or denied. Pack saving and playback still work.

To exercise the client without a live counter, build with
`NEXT_PUBLIC_DOWNLOAD_ACCOUNTING_EMULATOR=http://127.0.0.1:5051/demo-unipad/us-central1/`.
This override accepts only that demo emulator URL, and only on local HTTP pages.
`e2e/store-download-accounting.spec.ts` normally supplies local receipt responses.
With the companion Firebase functions and database emulators running under
`demo-unipad` (ports 5051 and 9051), run
`ACCOUNTING_EMULATOR_TEST=1 pnpm test:e2e e2e/store-download-accounting.spec.ts` to forward
the same requests to the real local handlers and check their persisted counts.
The test seeds only the demo database, records request bodies and save order, and
requires zero calls to production accounting and legacy counting endpoints.

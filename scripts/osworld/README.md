# OSWorld continuous Computer Use evaluation

Default model: **`xopc-cloud/openai-codex/gpt-6.1-sol`**, using the configured
XOPC Cloud OAuth connection and the same model transport as xopc. Read the
[optimization plan](../../docs/design/computer-use-osworld-continuous-improvement.md).

This first adapter supports the pinned **OSWorld V1 / Verified JSON task format**.
OSWorld 2.1 uses a different task-class/evaluator interface and is a later stage.
The suite contains 24 development tasks and 8 held-out tasks across eight domains.
The task selection is deterministic: SHA256-sort IDs by `xopc-osworld-v1:<id>` in
each domain, choose three development tasks and the next held-out task.
The suite uses the commit for [desktop-env 1.0.3](https://github.com/xlang-ai/OSWorld/releases/tag/desktop-env-v1.0.3). All 32 selected task files match their original digests.
The two smoke tasks are explicitly selected from the development set: rename a
directory and enable Do Not Disturb. Both have local state oracles and exercise
actual input; the first two development entries include an infeasible task and
an external shopping website, so they are unsuitable as the infrastructure smoke.

The Python agent implements `reset` and `predict` for OSWorld. It communicates with
the TypeScript bridge over JSONL. The bridge uses xopc's existing model registry,
credentials, `createComputerModelAdapter` and `predictComputerStep`. The model only
proposes structured actions; fixed local code generates each PyAutoGUI input.
Each primitive action is followed by a fresh observation. Native refs, native
setValue, batches and arbitrary model-authored Python are rejected.
AT-SPI editable bounds ground typing. Overlapping bounds can be resolved when
the point is inside the uniquely verified text focus of the sole active window.
Printable ASCII uses virtual keyboard input. Other text is pasted through the
guest's GTK 3 clipboard or its Tk X11 clipboard when GTK introspection is absent.
In document transfer mode, printable text also uses paste to preserve spelling
and case when the destination would autocorrect typed keystrokes.
Typing into the focused control preserves its selection by skipping a new click.

This measures the shared model adapter and VM execution. It does **not** exercise
the full xopc Agent, Broker, endpoint transport or native driver. Reports explicitly
set `nativeCertified: false`, `safetyMeasured: false`, and leave unknown costs/tokens
as null. Run the existing native evaluation harness separately.

## Offline checks (no inference or desktop input)

```sh
pnpm run computer:osworld:check
```

Prepare an upstream checkout and its own Python dependencies following the
[official instructions](https://github.com/xlang-ai/OSWorld). Pin its commit:

```sh
git clone https://github.com/xlang-ai/OSWorld /path/to/OSWorld
git -C /path/to/OSWorld checkout 9d6f711d234b84cbff1b5199211610baa03b000c
python3 scripts/osworld/run.py --osworld-root /path/to/OSWorld \
  --environment-id ubuntu-image-sha256-and-snapshot-revision \
  --output .cache/osworld-results/baseline --preflight
```

Preflight checks the checkout revision, tracked modifications and all selected
task hashes. It never resolves credentials, contacts a model, starts a VM or
provisions cloud resources. It does not certify the guest image or authentication.
The Docker image is x86; the current macOS ARM64 Docker installation is not a
verified host. Provide a working x86 VM/provider before running live evaluation.

## After XOPC Cloud authorization and VM setup

Use the Python environment in which the upstream dependencies are installed.
The Node bridge needs this repository's `pnpm install` dependencies. An xopc
Cloud GPT-6.1 Sol connection must already be configured. An explicit
`--model openai/gpt-6.1-sol` selects a different run configuration for comparisons.
Cloud frames over 512 KiB are JPEG-encoded within that budget at the original
pixel dimensions. Every step in the combined observation mode requires an accessibility tree.
Pass `--visual-feedback` to include a side-by-side before/after crop in xopc
predictions after a click or shortcut produces a localized visual change. Ordinary
crops expire after four inputs. A copy or cut can capture smaller status changes
and retain that feedback for ten inputs across a window switch. New copy, cut,
or text input discards the prior copy feedback. The crop uses up to 32 KiB within
the same Cloud image budget. Only the current full screenshot supplies action
coordinates. Reports count steps that received a crop as `visualFeedbackSteps`.

Pass `--observation-memory` in an xopc run to try retaining visible task
requirements and observed progress across window changes. The model can attach
one note to a validated action. The bridge drops malformed notes independently
of action validation. The runner retains up to three distinct notes of each kind
in the current episode and clears them on reset. Later predictions
receive the notes as untrusted context and still use the current observation to
ground actions. Reports record `observationNotesCaptured` and
`observationMemorySteps` without recording the note text.
The runner reports accepted primitive actions that needed their proposal
wrapper corrected as `normalizedInputs`. Failed schema checks record only
the allowlisted validation metadata in `modelValidation`.

For the pinned Cloud model, the bridge replays a decision on the same observation
at most once after a recognized temporary network, stream, or HTTP failure. Any
short server-requested delay is part of the existing decision deadline. Model
requests include the extra attempt, and `modelRequestRetries` with
`modelRetryReasons` records it separately from desktop inputs. A failed desktop
dispatch remains an interrupted episode.

Pass `--document-text` to supply bounded foreground document excerpts to xopc
when using combined screenshot and accessibility observations in an attached
disposable guest. The excerpt preserves paragraph text and order, includes
screen coordinates on the vertical axis, and clears between episodes. A later
window can receive the previous excerpt as source evidence for a user-requested
transfer. Use the screenshot and the current accessibility context to ground
the destination. An active Impress presentation can also expose its current
page and Notes view through accessibility. Reports record
`documentObservationSteps` and `documentRecallSteps`.

With `--document-text`, `--presentation-review` retains bounded observations of
visible notes from earlier pages in the same deck. They also remain available
when switching to a destination document. The model can use them to compare the
source against previously observed pages. A recent observation and the current
save UI still govern completion. `presentationReviewSteps` counts predictions
that received earlier-page evidence.

For a presentation task, use `python scripts/osworld/pptx_notes.py ORIGINAL.pptx
REFERENCE.pptx SUBMISSION.pptx [OTHER_SUBMISSION.pptx ...]` to inspect the saved
speaker notes in presentation order. The report distinguishes matching note
text from matching paragraph breaks, lists the initially empty notes filled
correctly, and identifies changes to pre-existing notes. Keep the official
whole-presentation score alongside it.

```sh
# Gated sequence: two smoke successes, then exactly 24 tasks x 3 repetitions.
python scripts/osworld/pipeline.py --osworld-root /path/to/OSWorld \
  --provider docker --environment-id ubuntu-image-sha256-and-snapshot-revision \
  --output .cache/osworld-results/experiment-001

# To inspect only the two smoke tasks without starting the baseline:
python scripts/osworld/run.py --osworld-root /path/to/OSWorld \
  --provider docker --environment-id ubuntu-image-sha256-and-snapshot-revision \
  --output .cache/osworld-results/smoke --repetitions 1 \
  --task-id e0df059f-28a6-4169-924f-b9623e7184cc \
  --task-id f9be0997-4b7c-45c5-b05c-4612b44a6118

# Full development baseline after smoke succeeds; use a new directory for a candidate.
python scripts/osworld/run.py --osworld-root /path/to/OSWorld \
  --provider docker --environment-id ubuntu-image-sha256-and-snapshot-revision \
  --output .cache/osworld-results/baseline --repetitions 3

python3 scripts/osworld/report.py \
  .cache/osworld-results/baseline/report.json \
  .cache/osworld-results/candidate/report.json --check
```

The pipeline recomputes the smoke scores from raw runs. A successful process exit,
a model connectivity check, missing tasks, or unconfirmed cleanup cannot unlock
the baseline. Both task scores must be 1 with no takeover. Baseline completion
means all 72 independent evaluations finished; failed task scores remain in the
report for subsequent optimization.

Use the same explicit HTTP proxy environment as the Gateway when the host needs
one. Node does not automatically inherit macOS system proxy settings. Include
`localhost,127.0.0.1,::1` in `NO_PROXY` so guest control traffic stays local. The
benchmark never changes the system proxy or switches model connections.

`--provider aws` explicitly provisions chargeable cloud infrastructure using the
upstream provider; select it only for an already authorized evaluation environment.
For a cached Docker image disk, pass `--vm-path /path/to/Ubuntu.qcow2`.
For VMware, pass `--provider vmware --vm-path /path/to/Ubuntu.vmx`.
Set `OSWORLD_CLIENT_PASSWORD` if the guest password differs from the upstream default.

Use a new output directory per run. Each task/repetition starts from an upstream
reset, and only the official evaluator supplies `score`. The private report is
checkpointed after every run. Missing runs remain in the planned denominator;
setup, model, dispatch and oracle errors stay separate from completed tasks.
Any input delivery failure interrupts the matrix; there is no automatic input
replay or resume. Guest cleanup runs in `finally`.

Comparisons recompute summaries and reject changes to tasks/hashes, model, image
identity, resolution, budgets, observation mode or provider. `--check` fails on
missing/error runs, any previously successful task becoming unsuccessful, any
partial-score reduction, or any false success claim. A pass certifies only this
paired regression check; it is not a product release certification.

Use `holdout_report.py` to verify the full fixed holdout when each task uses a
separate prepared guest. The manifest records candidate source hashes and one
entry per task with the domain, task ID, image digest, Codex report path, and
report SHA-256. The script reads candidate reports in `<manifest directory>/<key>/report.json`,
checks the upstream tasks and matched asset bytes, and emits per-task scores.
Set `visualFeedbackEnabled` in the manifest when the candidate uses that option.
Use the domain as the key if unique in the suite and the task ID otherwise.
Use `--codex-override KEY=REPORT` when a fresh Codex run replaces an archived
baseline, and `--suite` for a separate suite file. Incomplete or failed tasks
remain visible and leave the matrix mean unset.

```sh
python3 scripts/osworld/holdout_report.py .cache/osworld-matrix/manifest.json \\
  --osworld-root /path/to/OSWorld
```

For native product reports, strict checking is also available:

```sh
pnpm run computer:evaluate:compare baseline.json candidate.json --check
```

`cross-app-suite.json` pins four additional official `multi_apps` tasks with
local file fixtures. They exercise GIMP to Writer, Calc to Writer, Writer to
Impress, and Writer instructions to an archive. Use `--suite
scripts/osworld/cross-app-suite.json --split holdout` on both surfaces. This
suite has a 50-step budget and a separate set of comparisons. Use a fresh guest
for each surface and task when attaching Docker.

`document-transforms-suite.json` pins three additional official tasks for
Writer paragraph formatting, Calc column splitting, and Impress-to-Writer text
transfer. Run each task on a fresh matched guest with the 50-step budget.
Cache the original and reference files before starting both surfaces.
The large presentation can be identified as `application/octet-stream` on
Debian. If its normal setup opener fails, open the staged original with
`libreoffice --impress` in the guest's desktop session before either side takes
its first observation.

Use `--document-text --presentation-text-review` on xopc to test ordered
review of editable slide text in the Normal view. The runner keeps standalone
text boxes with the current slide and records earlier observations by the
status bar's slide number. It retains up to 32 recent slide observations within
its summary budget. Generated slide numbers identified by Impress's Number
placeholder style are filtered from the editable text. Earlier observations
remain available during a temporary accessibility failure. The destination
still needs a current verified input field. This mode and
`--presentation-review` select slide text and speaker notes respectively.

Add `--presentation-text-auto-advance` to continue a model-started PageDown
review without asking the model about each intermediate slide. The runner
checks the active window, slide number and visible text on every step. A
missing observation, unexpected transition, or final slide returns control to
the model. Every dispatched PageDown still counts against the task budget.

`pivot-table-suite.json` pins five official Calc tasks with executable
checks on native pivot definitions and their results. It uses an 80-step
budget on both surfaces. The offline preflight validates the task definitions
and revision. Use a separate fresh Calc guest for each scored run.

For a Calc workbook already scrolled past the first several hundred rows,
build the optional viewport-based accessibility image with
`docker build -t xopc-osworld-arm-calc-atspi-viewport -f scripts/osworld/labs/calc-arm64/Dockerfile.atspi-viewport scripts/osworld/labs/calc-arm64`.
The guest finds visible AT-SPI cells in screen coordinates. Its image digest
must match across the compared runs. Reports from the stock image retain
their original environment and outcome.

With `--document-text --worksheet-navigation --worksheet-name-box`, the
xopc model sees the current Calc sheet label, Name Box and a bounded sample of
visible cells. Previous samples are available only for the same workbook
during that episode. Click coordinates for tabs come from the screenshot.
The runner detects four consecutive transitions between the same two sheets
from the active tab after each input. It asks the model to continue the task
in the current sheet, and replans once if the model proposes the same return
input. Reports count these observations under `worksheetCycleHints`.

The same mode exposes visible Calc pivot fields, the active destination
control, and prior worksheet observations from the workbook that owns the
pivot dialog. Visible grid evidence reports the last observed non-empty row
and the contiguous blank rows seen below it. The workbook, selected sheet,
and layout are verified again on each observation. Reports count observations
with pivot controls under `pivotLayoutSteps`.
The observer also reports the selected aggregation inside Calc's Data Field
dialog and the visible Type choices when its Displayed Value menu is open.
Reports count these observations under `pivotDataFieldSteps` and
`pivotDisplayedValueSteps`. When `--document-text` sees LibreOffice's active
color picker, it identifies the editable Hex field and its visible RGB value.

`office-structure-suite.json` adds three independent OSWorld V1 tasks for
filling a bounded Calc range, converting comma-separated text to a Writer
table, and inserting a table in Impress. Use separate matched guests and the
same cached artifacts on both surfaces. Use `--observation screenshot` on
both surfaces for `39be0d19-634d-4475-8768-09c130f5425d` on the ARM64 Impress
7.4 lab image. The guest's AT-SPI traversal can crash Impress when the inserted
table is on the active slide. Keep the accessibility and screenshot-only runs
in separate reports.

If an application's AT-SPI provider returns a null attribute map, the optional
`Dockerfile.atspi-attributes` guest handles it as an empty map. Identify the
resulting image by its own digest in paired reports.

`presentation-notes-suite.json` pins an independent Impress-to-Writer task
that evaluates the saved DOCX against the official reference. To reproduce
that pair, use `--suite scripts/osworld/presentation-notes-suite.json --split
holdout` with both surfaces and the cross-application guest setup below.
Enable `--document-text --presentation-review` on xopc. Compare the reports
with `report.py XOPC_REPORT CODEX_REPORT --product`.

```sh
docker build --platform linux/arm64 -t xopc-osworld-arm-cross-app-lab scripts/osworld/labs/cross-app-arm64
```

Build `xopc-osworld-arm-vlc-shortcut-lab` first. Initialize standard user folders
and file associations in the guest, and pass `--file-manager-shortcut` for both
surfaces when using the prepared image.

For the archive task, the `Dockerfile.archive-fonts` image matches the reference
PDF's DejaVu font set. Use a separate environment identity for that image and
the same image on both surfaces. The standard cross-app cohort keeps its original
image and official scores.

```sh
docker build --platform linux/arm64 -t xopc-osworld-arm-cross-app-archive-fonts \
  -f scripts/osworld/labs/cross-app-arm64/Dockerfile.archive-fonts scripts/osworld/labs/cross-app-arm64
```

The optional application-menu image enables Openbox's installed application menu
with Super+Space. Set `--application-menu-shortcut` on both attached runs, or
withhold the flag from the control run to test shortcut availability on the same
image. The report records the flag as `applicationMenuShortcut`.

```sh
docker build --platform linux/arm64 -t xopc-osworld-arm-cross-app-menu-lab \
  -f scripts/osworld/labs/cross-app-arm64/Dockerfile.application-menu scripts/osworld/labs/cross-app-arm64
```

## Matched HCU executor experiment

Build the HCU guest and use a fresh auto-remove guest for each arm. The guest
uses 1360×768 so HCU returns native-size screenshots with no accessibility
coordinate scaling. Use a Linux ARM64 `computer-use` executable built from the
pinned [HCU source](https://github.com/microsoft/Hybrid-Computer-Use/tree/3dce91a97018837ea4bf5522924e6851ec2cb4a0).

```sh
docker build --platform linux/arm64 -t xopc-osworld-hcu-lab \
  -f scripts/osworld/labs/cross-app-arm64/Dockerfile.hcu scripts/osworld/labs/cross-app-arm64
jq '.settings.screenSize = [1360,768]' scripts/osworld/presentation-notes-suite.json > /tmp/osworld-hcu-suite.json
```

Use `--suite /tmp/osworld-hcu-suite.json --split holdout`, `--hcu-binary
/path/to/computer-use` and the attached-guest options on all arms. `--hcu-binary`
provides the screenshot in each arm and records the binary digest in the plan.
Enable `--hcu-dispatch` for the xopc candidate. The control retains PyAutoGUI
and Codex uses the browser viewer. Keep the model, suites, assets and all xopc
options identical when comparing the two xopc executors. `executionPath`
identifies the dispatcher. `inputsDispatched` counts completed model inputs
and `hcuPrimitivesCompleted` also counts constituent calls such as focus and
type. Input with an uncertain receipt stops the run. Compare the executor
reports with `report.py PYAUTOGUI_REPORT HCU_REPORT --executor`. This checks
the model identity, observation binary, source hashes, options and cached
fixtures before comparing official scores.

`office-holdout-suite.json` adds four official office tasks independent of the
cross-application and notes suites. It covers Writer subscript formatting,
Calc merged ranges and worksheet duplication, and an Impress slide transition.
Use the HCU guest above, `--split holdout`, `--task-id` and a separate fresh
container per task. Pin the input and reference assets in `--fixture-cache`.
The Writer evaluator can give full credit for a partial subscript edit. Check
all reference positions with `python3 scripts/osworld/docx_subscripts.py
--literal H2O --offset 1 REFERENCE.docx SUBMISSION.docx` after grading.

`desktop-holdout-suite.json` pins three additional official tasks for GIMP,
VS Code and VLC. Use a fresh 1920×1080 compatibility guest for each run and
select each task with `--split holdout --task-id TASK_ID`. Match the
observation protocol between surfaces. The verified GIMP run uses
`--observation screenshot --refresh-unchanged`
because GIMP's accessibility capture can stall. VS Code and VLC use
`--observation screenshot_a11y_tree`.

`impress-holdout-suite.json` adds two official Impress tasks for slide
orientation and exact text colors. Use the same HCU guest and evaluator as the
Office holdout, with a fresh container and verified fixture cache per task.
On Debian compatibility guests, `xdg-open` may classify the orientation deck
as `application/octet-stream`. If setup has uploaded the original file and
`xdg-open` failed, open that staged file with `libreoffice --impress` inside the
guest before the first observation. Apply the same setup to both surfaces.

`office-transfer-suite.json` holds eight official tasks to measure
transfer across Calc, Writer, and Impress. Use the HCU guest above and run the
two surfaces on fresh containers with the same fixture cache. The xopc
comparison enables `--visual-feedback --observation-memory --document-text
--choice-lists --document-format-guidance` across the entire suite. Keep those
options fixed while measuring the initial results. Inspect the saved cell
values, paragraph spacing, text colors, Calc validation rules, displayed
seven-digit IDs, ascending record order, two-decimal display, and heading
alignment alongside the official scores.

After recording the initial score, use `--worksheet-navigation` with
`--document-text` to test Calc navigation. The policy prefers a matching
command on the current selection. For edits that need an explicit range, it
carries observed endpoints across views and selects the range in the Name
Box. It also accounts for the guest clipboard when moving copied cells.
To test a structured observation, also pass `--worksheet-name-box`. This
option exposes the current Name Box address and bounds in the visible Calc
Formula Tool Bar when the box is outside edit focus. The matched control uses
`--worksheet-navigation` alone. The runner counts observation steps that
include the field in `worksheetNameBoxSteps`. Keep these runs separate from
the initial holdout scores.

Use `--worksheet-address-batch` on an attached xopc PyAutoGUI run to test a
single decision that types a cell or range address into the observed Calc
Name Box and presses Return. The next observation checks the selected range
before another action. The step budget and `inputsDispatched` count both
inputs. Compare `modelRequests`, duration and official scores with a fresh
control using the same image, tasks and options with only this flag omitted.
The candidate report records the option in the plan and counts completed
batches in `worksheetAddressBatches`.

Use `--toolbar-controls` for a separate experiment on direct toolbar
commands. It surfaces enabled buttons from the active window when their
labels match the task wording, along with nearby buttons in the same toolbar.
The runner counts observation steps that included these controls in
`toolbarControlSteps`.

To isolate a policy change within xopc, keep the image, model, observation
protocol, fixture hashes and executor fixed. Use
`--compact-scroll-guidance` for wheel delta calibration or
`--foreground-controls` for button labels and click bounds from AT-SPI.
`--choice-lists` exposes named choices from compact lists in the active AT-SPI
window. Fully visible choices have click bounds. Beyond the visible rows, it
reports a direction only where the observed geometry establishes the list's
vertical reading order. The experiment requires xopc and AT-SPI observations.
For larger modal palettes, it only includes visible options whose complete
labels occur in the task instruction.
`--in-place-edit-guidance` tests when a visual edit can finish in the current
view without a separate export. Change one option per experiment. Record the
official score and dispatched inputs for each arm. Finish and evaluation calls
do not count as dispatched inputs.

Use `--suite scripts/osworld/desktop-holdout-suite.json --split development
--task-id 77b8ab4d-994f-43ac-8930-8ca087d7c4b4` to exercise an explicit JPEG
output requirement. Use the same pure screenshot settings as the mirror task.

The `--save-receipt-guidance` experiment carries forward a value observed in a
settings dialog when its Save or Apply button closes the dialog without a
pending confirmation or error. Keep the separate, persisted-state evaluator
enabled when comparing this option with the control.

`--click-transition-evidence` supplies a before/after crop on the next
decision when a single click substantially changes the area around it. Use
the current screenshot for new inputs. The crop records the visual
transition with no completion claim.

`settings-holdout-suite.json` pins the OSWorld task that disables VLC's
Play and exit setting. Its official setup seeds the opposite preference and
its grader reads the persisted config. Use the same VLC compatibility image
and combined screenshot/AT-SPI observations for both surfaces.

## DeskCraft Standard diagnostic comparison

`deskcraft-standard-suite.json` pins two L2 DeskCraft Standard tasks and the
bytes of their inputs, references and per-task evaluators. The runner uses
DeskCraft's own environment and original evaluators for these tasks. Use a
clean checkout at the suite commit and a fresh 1920×1080 LibreOffice guest on
each side. These runs on the local ARM64 compatibility guest have their own
benchmark label and environment identity.

```sh
DESKCRAFT_SAVE_EVALUATOR_ARTIFACTS=1 \
python3 scripts/osworld/run.py --benchmark-root /path/to/DeskCraft \
  --suite scripts/osworld/deskcraft-standard-suite.json --split holdout \
  --task-id 1cd80191-f69d-4d57-9197-e10d0c8fbbce \
  --surface xopc --provider docker --attach-local-docker "$guest_id" \
  --environment-id "$image_identity" --output /path/to/report-directory
```

Set `--surface codex` on a second guest with the same task and environment ID.
Keep DeskCraft's evaluator artifacts next to each trajectory. Reuse the
official manifest's original input and reference files when checking
artifacts independently. Use `--document-text --document-format-guidance` on
xopc to test paragraph selection and formatting verification.

## Product comparison on the same guest protocol

Run the same pinned task on two fresh guests with the same environment identity.
Use `--surface xopc` with the default benchmark model and `--surface codex` for
the Codex run. The Codex runner emits a local browser URL after setup. Open that
URL with Codex computer use, operate the guest shown in the screenshot and click
**Finish and evaluate** when the requested state is visible. The page exposes the
same accessibility summary as xopc. Click coordinates use the underlying frame
size, and each frame revision accepts one action. Select **Drag** for a drag or
hold Alt while using the scroll wheel over the screenshot to scroll the guest.
The runner records the action trajectory and independently executes the pinned
evaluator. The Codex session's model identity and request count are unknown to
the runner.

Use the **Keyboard shortcut** field to send named keys such as `ctrl+a` when
the browser cannot deliver the modifiers to the screenshot control. The same
action validator and VM executor handle both keyboard entry paths.
**Send text to focused field** uses the current observation's unique focused
input target. The relay can also type at the last clicked point when the target
needs a pointer click first. Both paths check the current bounds before dispatch.

`--observation screenshot` runs OSWorld in the visual-only observation mode for
the whole run. It records that mode in the plan so the report cannot pair it
with a combined screenshot and accessibility run. The runner leaves the guest's
accessibility endpoint unused in this mode.

For slow guests, `--observation screenshot --refresh-unchanged` can sample up
to three extra frames after a delivered input when the view has changed very
little. These refreshes send no input and consume no model steps. The report
records the refresh policy and the extra observations. Use the same option on
both surfaces when comparing scores.

Add `--screenshot-readiness` when the guest's terminal endpoint has trouble
while the desktop is usable. The setup controller uses the screenshot endpoint
for its connectivity probe before setup and evaluation. Task commands and
evaluator result reads use their usual endpoints. The report records the probe
mode as part of the comparison plan.

For a prepared compatibility guest, `--attach-local-docker <full-container-id>`
attaches to port 5000 published on `127.0.0.1`. Use a fresh auto-remove container,
and one task with `--repetitions 1`. Pass the base file with `--vm-path` for a
prepared virtual machine. A container that hosts a desktop directly can omit
the VM file and use its own environment identity. The runner owns cleanup after
attachment. Record the image digest and any compatibility changes in
`--environment-id`. Product comparison keeps the task, image, observation
settings and budget matched and reports each surface.

When repeated downloads are unreliable, pass an earlier run's `guest-cache`
to `--fixture-cache`. The runner stages files for the pinned setup and records
their SHA-256 digests in `seededAssets`. Supply trusted reference files in the
same task directories under the destination basenames declared by the pinned
evaluator. The runner can reuse the setup file when the two URLs match.
Output files must come from each fresh guest. The upstream setup and evaluator
still run for every episode.

```sh
python3 scripts/osworld/report.py xopc/report.json codex/report.json --product
```

2026-11-07: authorization was restored and the GPT-6.1 synthetic visual/action
protocol check passed (two requests, no native input). This is not an OSWorld
smoke result. An official Ubuntu guest still needs to be prepared before running
the two-task smoke and 72-run baseline.

## ARM64 Writer diagnostic

The optional Debian/Xvfb environment runs the pinned OSWorld server and Writer
without x86 emulation. It is suitable for comparing the same task and evaluator
under a separate environment identity. Its scores apply to this environment.

```sh
docker build --platform linux/arm64 \
  --build-context "osworld-server=$OSWORLD_ROOT/desktop_env/server" \
  -t xopc-osworld-arm-writer-lab scripts/osworld/labs/writer-arm64
docker run --rm -d --init -p 127.0.0.1::5000 xopc-osworld-arm-writer-lab
```

Pass the returned container ID to `--attach-local-docker` with no VM file, and
use the image digest in `--environment-id`. Use the Writer task
`d53ff5ee-3b1a-431e-b2be-30ed2673079b` from `--split holdout` with
`--repetitions 1 --observation screenshot --refresh-unchanged`. Start a fresh
container for each surface.

The GIMP profile extends that image with GIMP 2.10 from Debian Bookworm.

```sh
docker build --platform linux/arm64 -t xopc-osworld-arm-gimp-lab scripts/osworld/labs/gimp-arm64
docker run --rm -d --init -p 127.0.0.1::5000 xopc-osworld-arm-gimp-lab
```

Use the GIMP task `734d6579-c07d-47a8-9ae2-13339795476b` from
`--split holdout` and record the GIMP image digest in the environment identity.

The Calc profile extends the same Writer image with LibreOffice Calc. Use
`--observation screenshot_a11y_tree` for the holdout spreadsheet task
`4de54231-e4b5-49e3-b2ba-61a0bec721c0` and record the Calc image digest.

```sh
docker build --platform linux/arm64 -t xopc-osworld-arm-calc-lab scripts/osworld/labs/calc-arm64
docker run --rm -d --init -p 127.0.0.1::5000 xopc-osworld-arm-calc-lab
```

The Impress profile uses the same Writer base. For holdout task
`08aced46-45a2-48d7-993b-ed3fb5b32302`, use combined screen and accessibility
observations and record the Impress image digest in the environment identity.

```sh
docker build --platform linux/arm64 -t xopc-osworld-arm-impress-lab scripts/osworld/labs/impress-arm64
docker run --rm -d --init -p 127.0.0.1::5000 xopc-osworld-arm-impress-lab
```

The VLC profile adds VLC and Thunar. For holdout task
`fba2c100-79e8-42df-ae74-b592418d54f4`, initialize standard user folders, use
combined screen and accessibility observations, and record the image digest
and user-folder setup in the environment identity.

```sh
docker build --platform linux/arm64 -t xopc-osworld-arm-vlc-lab scripts/osworld/labs/vlc-arm64
docker run --rm -d --init -p 127.0.0.1::5000 xopc-osworld-arm-vlc-lab
docker exec <container-id> xdg-user-dirs-update
docker exec <container-id> xdg-mime default thunar.desktop inode/directory
```

Pass `-e OSWORLD_VLC_PANEL=1` at container creation to expose the Thunar launch
icon in a desktop panel. Use that option on both surfaces and include it in
the environment identity when comparing reports.

To benchmark the desktop's `Super+E` file-manager shortcut, build the derived
image and pass `--file-manager-shortcut` on both attached guest runs. The runner
records the feature in the comparable plan. The xopc model and the Codex viewer
can both send the same guest shortcut in a single input. Other Super chords and
unattached guests are excluded by the input contract.

```sh
docker build --platform linux/arm64 -t xopc-osworld-arm-vlc-shortcut-lab \
  -f scripts/osworld/labs/vlc-arm64/Dockerfile.file-manager-shortcut scripts/osworld/labs/vlc-arm64
```

The VS Code profile uses the Linux Arm64 package for VS Code 1.87.2, whose
default Tree View Find shortcut matches the task. The
Dockerfile checks the package digest. Electron's namespace sandbox cannot start
under the default Docker profile, so the lab wrapper disables the Electron
sandbox within the disposable guest. Use combined observations for holdout
task `ea98c5d7-3cf9-4f9b-8ad3-366b58e0fcae`.

```sh
mkdir -p .cache/osworld-vscode-package
curl --fail --location --output .cache/osworld-vscode-package/code.deb \
  https://update.code.visualstudio.com/1.87.2/linux-deb-arm64/stable
docker build --platform linux/arm64 \
  --build-context vscode-package=.cache/osworld-vscode-package \
  -t xopc-osworld-arm-vscode-lab scripts/osworld/labs/vscode-arm64
docker run --rm -d --init -p 127.0.0.1::5000 xopc-osworld-arm-vscode-lab
```

[Microsoft's versioned download URLs](https://code.visualstudio.com/docs/supporting/faq#_previous-release-versions) and [the default key binding in 1.87.2](https://github.com/microsoft/vscode/blob/1.87.2/src/vs/workbench/browser/actions/listCommands.ts#L805).

The Chromium profile uses Debian's Linux Arm64 Chromium for holdout task
`7a5a7856-f1b6-42a4-ade9-1ca81ca0f263`. Publish the guest setup port and Chromium
DevTools forwarding port on separate host loopback ports. The launcher uses the
disposable profile path expected by the upstream ARM bookmark getter. The
DevTools connection belongs to the original task setup. Both products operate
the resulting browser through the guest's visible UI.

```sh
docker build --platform linux/arm64 -t xopc-osworld-arm-chromium-lab scripts/osworld/labs/chromium-arm64
docker run --rm -d --init -p 127.0.0.1::5000 -p 127.0.0.1::9222 xopc-osworld-arm-chromium-lab
```

The terminal profile adds GNOME Terminal and Thunar and sets the file manager's
**Open Terminal Here** action for holdout task
`4127319a-8b79-4410-b58a-7a151e15f3d7`. Pass `--terminal-text` on both surfaces
with combined observations and an attached disposable guest. The runner
exposes single-line text entry only in a visible, focused GNOME Terminal node
in an active window. Enter is a separate UI action. The pinned evaluator reads
the active terminal through AT-SPI.

```sh
docker build --platform linux/arm64 -t xopc-osworld-arm-terminal-lab scripts/osworld/labs/terminal-arm64
docker run --rm -d --init -p 127.0.0.1::5000 xopc-osworld-arm-terminal-lab
```

## High-resolution screenshot grounding

```sh
python3 scripts/osworld/grounding_smoke.py --output .cache/screenspot-pro-smoke
```

The smoke uses six images from the pinned ScreenSpot-Pro dataset. It checks the
proposed click against the annotation box in the original image's coordinate grid.
Model input contains only the screenshot and task instruction. The runner measures
single-image grounding and does not dispatch computer input.

Use `--sample-index 1` for the second sample per application. Repeat the option
to expand the run without changing the fixed order within each application.
For example, `--sample-index 2 --sample-index 3 --sample-index 4` fixes 18
additional targets across the same six applications. The default model is the
Cloud GPT-6.1 Sol route. Use `--model` to measure another route in its own report.

Run the same indices with `--surface codex` and a separate output directory to
measure the installed Codex CLI on the same annotated screenshots. This uses
its default model unless `--model` is supplied. The runner attaches only the
screenshot and instruction, uses a read-only ephemeral session, and excludes
any turn that invokes a tool. Match the task IDs and image SHA-256 values before
comparing the report scores.

For source PNGs above the 5 MiB frame limit, the fixture loader can use Pillow
to re-encode the original pixels without resizing. Reports retain the SHA-256
of the source and of the PNG prepared for the selected surface.

Add `--compare-refinement` with Pillow installed to check a second prediction on
a 768×768 crop centered on the first prediction. The report records both scores,
request counts, and provider failures. The refinement maps coordinates back to
the original image before scoring.

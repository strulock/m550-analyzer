# BMW Analyzer — plan

Work plan for `n63read` / BMW Analyzer after 0.3.8. It comes from a full review
of the repo (performance, security and vehicle safety, features, code quality,
tests and docs) on 2026-10-16. Phases are in priority order. The file and
line references in Phases 1-9 are as of 0.3.8 and have moved since; later
items name functions or say when they were written.

## Where things stand

- **Vehicle safety holds** (checked again in the review of 31 Oct). The only
  write to the diagnostic socket is `Hsfz._send`, reached only through
  `Hsfz.request`, which refuses any service outside
  `ALLOWED_SERVICES = {0x19, 0x22, 0x3E}` (`core.py`). Every route (CLI, GUI,
  MCP, share host, diag) ends there, and `test_protocol.py` checks that
  writes, resets, DTC clears and routines are refused. The logger board's
  `hsfz::Client::start()` refuses the same way (`firmware/test/host_test.cpp`).
  Nothing in this plan widens that set.
- **Tests (5 Dec):** the app 647 (31 Oct), the Worker 128 (`cloud/test`, 6
  Nov), the firmware's host tests 34 (logger) and 16 (HSFZ). Coverage was last measured
  at 0.3.8 (85%).
- **Live (5 Dec):** Worker version `dc092633` (deployed 2 Dec) on
  m550.trulock.com; firmware `20261206-0320-531fbea` (#167, the drives
  folder read by name), published and running on the board since 5 Dec,
  9:22 pm CST (flashed by USB at the published version, so it stays on
  the update track).
- **On the car:** only the DME catalog has been checked. The other 11 module
  catalogs, the head-unit GPS layout, and the logging rate with module channels
  added are still unverified (`docs/in-car-checklist.md`).

## Decisions

- **The diagnostics journal stays unredacted.** The VIN, GPS readings and
  network details (MAC addresses, ARP, `ipconfig`) are kept in `diag.report`
  and the MCP `diagnostics_journal` tool by choice (decided 2026-10-16). Don't
  add redaction there.

## Phase 1 — Bugs that lose data or freeze the app

- [x] `_drain` stops for good if any message handler raises: only
      `queue.Empty` is caught, so `self.after(60, self._drain)` is skipped
      (`gui.py:1644-1792`). Reschedule in `finally` and wrap each message in
      its own `try`.
- [x] A disconnect or error while logging leaves `logging_to` and the
      "Stop logging" button stale (`gui.py:1692-1699`, `1785-1789`, and manual
      Disconnect at `1484-1489`). Later fault reads are saved next to the dead
      log. Reset the log state in every disconnect path.
- [x] Closing the window while logging can lose the last second: `_close`
      stops the daemon poller but never joins it (`gui.py:1914-1926`). Join
      with a timeout before `destroy()`.
- [x] Starting a log with an empty watch list writes a 0-byte CSV that replay
      then rejects (`gui.py:152-154`). Refuse to start, or write the header.
- [x] A scan swallows every exception per address (`gui.py:1455`). Catch only
      `HsfzError` and show anything else.
- [x] A late status or error message from a replaced connection dropped the
      new one. Messages now carry the poller that sent them.

## Phase 2 — Hardening

- [x] Limit the HSFZ reply length: the 4-byte length is trusted as-is
      (`core.py:202-205`), so a device on the LAN can make `recv` try to
      allocate up to 4 GB. Refuse `length > 0x10000` with `HsfzError`, and
      read into a `bytearray` instead of `buf += chunk`.
- [x] MCP `read_channels` appends `names` straight to the CLI arguments
      (`mcp.py:205-209`), so a name like `--source` overrides the tester
      address. Put `--` before the names and reject names starting with `-`.
- [x] Guard drive-log CSVs against formula injection: prefix `'` to text cells
      starting with `= + - @`, tab or CR (`gui.py:201-203`, `cli.py:278`).
- [x] Make discovery stricter: require a well-formed `CTRL_IDENT` reply
      (`core.py:681-683`), prefer 169.254.x.x sources, and show the VIN for
      the user to confirm before filling the IP box (`gui.py:1704-1722`).
- [x] Cap the line length `share.Host._client` reads before it checks the
      token (`share.py:95`).
- [x] Remove the longitude hint in the comment at `core.py:630`.

## Phase 3 — Logging speed and long-run performance

- [x] Back off a DME or bank-2 channel that never answers. Today each one
      costs the full 2 s timeout on every cycle (`core.py:1109-1145`), so one
      silent `@0x13` channel drops the whole log under 0.5 Hz. Add a
      per-target `quiet_until`, a `refused` set and a 0.5 s per-read timeout,
      as `_read_record` already does.
- [x] Hold the requested rate: the interval sleep is added after the read
      (`gui.py:162`, `cli.py:286`). Sleep `max(0, interval - elapsed)`.
- [x] Redraw the chart once per `_drain`, not once per queued sample, and
      throttle hover redraws (`gui.py:1650-1652`, `1823-1912`).
- [x] Keep point history only for channels that have a pop-out graph, or use
      `array('d')` ring buffers. Today each watched channel can grow to about
      2.4 MB (`gui.py:26`, `1180`, `1298`, `1822`).
- [x] Skip a pop-out graph redraw when nothing changed, and thin the points to
      about 2 per pixel column (`graph.py:291-364`).
- [x] Work out each watch entry's availability key once, and call `tree.set`
      only when the shown text changed (`gui.py:883-891`, `1046-1055`,
      `1795-1813`). Also stops the 10 s picker rebuild hitch
      (`gui.py:917`, `1074-1075`).
- [x] Use a set for the duplicate check in "Add all", which is O(n²) over
      ~11.8k channels (`gui.py:1175`).
- [x] Load replay logs in a worker thread, or stream the rows; store each row
      as a list. A 1 h, 100-channel log takes about 2 s and 84 MB on the Tk
      thread (`gui.py:1345`, `playback.py:133-155`).
- [x] Cache catalog loads in the MCP server, and stream `read_log` with
      running min/max/mean (`mcp.py:237-238`, `296-325`).

## Phase 4 — Bank 1 vs Bank 2 and robust logging

- [x] Bank comparison view: pair each `NAME` with `NAME@0x13` automatically,
      show them side by side with a delta column, and overlay them on one
      graph (lambda, wastegate, knock, fuel trims).
- [x] Built-in channel sets: misfire hunt, boost/wastegate both banks,
      lambda/trims both banks, thermal, drive log with GPS.
- [x] Auto-reconnect while logging. Done in the same file rather than a
      `_partN` one: the gap is marked in the Event column. A dropped socket
      is now `ConnectionLost`, which the reader passes on instead of turning
      it into blank values.
- [x] Add a wall-clock column to logs, keeping `Time` first for BimmerLink.
      Measure `Time` from log start in the GUI, as the CLI does
      (`gui.py:130`, `156` vs `cli.py:260`).
- [x] Alerts: per-channel min/max with a row highlight, a beep and a log
      marker.
- [x] Derived channels: bank lambda delta, per-cylinder uneven-running
      deviation from the mean, boost actual minus setpoint, GPS speed vs wheel
      speed.

## Phase 5 — Diagnostics depth

- [x] Freeze frames: read `0x19 04/06` (still service 0x19, read-only) and
      decode them. `BMW_freeze_frame_fields.csv` turned out to be mostly
      neighbouring tables picked up by the first extraction, without the
      odometer (`0x1700`); it was rebuilt from `DTCSNAPSHOTIDENTIFIER`, which
      every module file supplied agrees on. Shown under Details in the fault
      window, by `faults --details`, and by the MCP `read_faults` tool.
- [x] Multi-identifier `0x22` reads: built, off by default, and
      self-checking (a reply is used only if every echo lines up; any doubt
      turns batching off for that DME). `n63read speed` measures both ways
      and `n63read log --batch` uses it. Measuring at the car is in Phase 10.
- [x] Decode modules' own snapshot values: each module file's `FUMWELTTEXTE`
      gives them: 26 modules' own fields (`module_catalog.py --freeze`), names
      in English (symbolic ones word by word), value tables kept per module.
- [x] A clearer DoIP path: what a DoIP-only answer usually means, offered
      with a diagnostics report, in the app, `discover` and `diag`.

## Phase 6 — Replay and MCP

- [x] Replay speed control from 1x to 16x and a scrub bar. `speed` exists in
      `playback.py:196-219` but isn't exposed.
- [x] Load a log straight into graphs without real-time replay.
- [x] Open BimmerLink CSVs in replay: any CSV with the time first (seconds
      or hh:mm:ss, comma or semicolon, decimal commas). Not yet tried on a
      real BimmerLink export.
- [x] MCP `read_log` with `start`, `end`, `columns` and `resample`.
- [x] MCP `compare_banks(log)` and `find_events` (threshold crossings, misfire
      counter increments).
- [x] MCP `start_log`, `stop_log` and `sample(names, seconds)` through the
      share host.
- [x] Have MCP tools call core functions that return data instead of scraping
      CLI output (`mcp.py:147-170`): `read_channels` and the new tools do.
      The report tools (`connection_check`, `discover`, `scan_modules`,
      `read_faults`, `read_gps`, `check_modules`) keep the CLI's report on
      purpose: the report is what they return.

## Phase 7 — Code structure, coordinated sessions and tests

- [x] One engine: `engine.Session` (connect, read loop, drive log, jobs,
      reconnect) for the app's poller, `n63read log` and Claude's
      `start_log`/`sample` (replaces the planned `poller.py`).
- [x] Sessions never knock each other off: every holder of the car lends it
      (one-off commands and Claude's tools too), a machine-wide lock stops
      two processes connecting at once, borrowed requests take the
      connection's lock, and a borrower takes the car over when the holder
      stops. `tests/test_coordination.py`.
- [x] Turn `_drain` into a handler table, and move the decisions that don't
      need Tk into plain functions (`core.discovery_outcome`).
- [x] One module scan: `core.scan`, used by the CLI and the app.
- [x] Log the silent failures (Documents and logs folders, stopping a
      process for an update, saving settings and answers) to the journal.
- [x] Replace the fixed sleeps in `test_faults.py` and `test_diag.py` with
      waits on a condition.
- [x] Tests for the `_drain` crash path, close-while-logging, the live
      `op_faults` and `op_update` paths, and `update` download/install.
- [x] `n63read log --samples N`: stop after N samples.

## Phase 8 — Tooling, CI and supply chain

- [x] Single-source the version: `pyproject.toml` reads `__version__`
      (`dynamic = ["version"]`), a test keeps it that way, and CI stops a
      release whose tag doesn't match.
- [x] Narrow `permissions: contents: write` to a separate release job that
      only attaches what the build made; everything else is read-only.
- [x] Pin actions by commit SHA (checkout, setup-python, upload/download
      artifact, softprops/action-gh-release), and pin the pip installs
      (`requirements-ci.txt`) and the choco Inno Setup fallback.
- [x] Add a ruff config (pyflakes, pycodestyle, blind excepts) and a lint job.
- [x] Test the declared floor `requires-python = ">=3.9"`: a Linux job runs
      the tests on 3.9 and 3.12.
- [x] Install with `pip install -e .` in CI (plus the pinned tools), and add
      a Linux job for the non-GUI tests.
- [ ] Sign the installer (Authenticode), or sign `SHA256SUMS.txt` with a key
      kept outside GitHub, and have the updater check it before running the
      download (`update.py`).

> **Blocked:** needs a decision: a code-signing certificate (paid, for
> Authenticode), or a signing key kept off GitHub and its public half built
> into the app.

### Keeping dependencies current (review 2026-12-10, checked 2026-12-11)

- [x] Add `.github/dependabot.yml`, weekly, for `github-actions` and `pip`
      (`requirements-ci.txt`, `requirements-lint.txt`, `pyproject.toml`),
      minor and patch updates grouped per ecosystem, and a 7-day cooldown so
      a bad or hijacked release has time to be pulled. Dependabot moves a SHA
      pin and its `# vX` comment together. The actions it would have started
      with all targeted Node 20 (GitHub ran them on Node 24, with a warning
      on every job); they're now pinned to Node 24 releases.
- [ ] Add `npm` (`cloud/`) to `dependabot.yml` once `cloud/package.json` pins
      `wrangler` (below).
- [x] Turn on Dependabot security updates. Secret scanning and push
      protection were already on.

### Gates on what reaches `main` and the releases

- [x] Ruleset `main`: changes by pull request only, no force pushes or
      deletion, and the checks `lint`, `cloud`, `firmware`, `test-linux (3.9)`,
      `test-linux (3.12)` and `build` (the names GitHub reports; the matrix
      job has no plain `test-linux` check) must pass on a branch that's up
      to date with `main`. Not `release`, which only runs for a tag. Admin
      bypass is "pull requests only", so even an admin's change goes through
      a pull request and its checks. A required check must not get a path
      filter: a check that never runs blocks the merge.
- [x] Ruleset `release tags` on `v*`: only an admin creates them, none moved
      or deleted. A tag publishes a release, and the app's updater downloads
      it, so a tag is a deployment to every installed copy.
- [x] Harden `build.yml`: `persist-credentials: false` on every checkout,
      `timeout-minutes` on every job, and a `concurrency` group per ref that
      cancels a superseded pull request run but never a tag or `main` run.
      `actionlint` and `zizmor` run in the `lint` job. Their first run found
      the tag name expanded straight into a script (now passed through `env`),
      setup-node's cache left on (off: nothing to cache), and two `cmd` steps
      zizmor can't read (now `pwsh`). The release is attached with the
      runner's own `gh` instead of `softprops/action-gh-release`, so no
      third-party action holds the write token.
- [x] Attest the release files (`actions/attest-build-provenance` in
      `release`, with `id-token: write` and `attestations: write` there
      only), so `gh attestation verify` shows that an installer came from
      this repo's workflow at that tag. It doesn't replace signing the
      installer (above), which the updater can check offline.

### Deploying the cloud Worker from CI

Today it's `npx wrangler deploy` from a PC: an unpinned `wrangler`, whatever
the working copy holds, and no check afterwards.

- [ ] Pin `wrangler` as a devDependency in `cloud/package.json` with a
      committed `package-lock.json`, and deploy with `npm ci`, so the tool
      that holds the deploy token is reviewed like any other dependency.
- [ ] Build `wrangler.jsonc` in the job from `wrangler.example.jsonc` and
      repository variables (D1 id, R2 bucket, route). The real file isn't
      committed, and its custom domain would put a personal name in this
      public repo.
- [ ] Add a `deploy-cloud` job to `build.yml` (a separate workflow can't wait
      on `cloud`): `needs: cloud`, and only on a push to `main` whose diff
      against the push's `before` commit touches `cloud/`. A step decides
      that, not a path filter, which works per workflow and not per job. It
      gets its own `concurrency` group that never cancels a deploy in
      progress. It runs in a GitHub `production` environment that only
      `main` may use, so the deploy secrets aren't readable from branches or
      pull requests. Its Cloudflare API token is limited to this account,
      with Workers Scripts edit and D1 read, plus Workers Routes edit on
      the one zone if `wrangler deploy` needs it to apply the route. Nothing
      else: no R2, Access or DNS. Give the token an expiry and renew it on a
      calendar reminder.
- [ ] Before deploying, the job writes to its summary the current Worker
      version (`wrangler deployments list`) and the D1 Time Travel bookmark
      (`wrangler d1 time-travel info n63read`). The Worker changes its own
      tables on startup (`CREATE TABLE` and `ALTER TABLE` in `worker.js`),
      so a bad deploy can change data as well as code. The bookmark is the
      point to restore to. Restoring it is done by hand, never by the job:
      it throws away whatever the board and app uploaded since.
- [ ] After deploying, run two checks. First, a request with no Access token
      must not get data: Access answers with a redirect to its login page,
      and the Worker with a 403 if Access lets it through, so Access and the
      Worker's own check still fail closed. Second, a request with a CI
      service token must get a 200 from a status route that reports the
      version just deployed and that D1 and R2 respond. If either check
      fails, `wrangler rollback` to the version recorded before, and fail
      the job. Rolling back code doesn't undo a table change, so a schema
      change must stay readable by the previous version: add columns, never
      rename or drop them in the same deploy.
- [ ] The status route and the CI token: add a CI role beside `boardRole`
      that may call the status route and nothing else. Today any service
      token that isn't the board's gets the app's access (`handle` in
      `worker.js`; only firmware publishing also needs the token named in
      `FIRMWARE_PUBLISHERS`), so an unrestricted CI token would put the
      drive logs, presets and board commands within reach of a CI secret.
      Name the CI token's client id in a `CI_CLIENTS` variable and check it
      before `boardRole`, so it can never be taken for the board: the first
      service token to check in when no board is known becomes the board's.
      A CI-role token asking for any other route gets a 403, and a test says
      so.

### Logger firmware delivery

The board installs whatever version `/api/logger/firmware` publishes that
isn't its own. The SHA-256 in the manifest catches a damaged download, but
not a build from the wrong source: anyone who can publish can put code on the
car. The board's rollback (`verifyRollbackLater`) only catches a build that
fails to start.

- [ ] Build the board image in CI. The `firmware` job only runs the host
      tests; the image is built with PlatformIO in WSL. Add a
      `firmware-image` job on `main` with PlatformIO and the platform
      pinned, that uploads the `.bin` and attests it
      (`actions/attest-build-provenance`).
- [ ] Publish only from that artifact: `publish_firmware.py` takes a run id,
      downloads the `.bin`, checks it with `gh attestation verify`, signs it
      and publishes it. CI never holds a publisher token or the signing key,
      so taking over CI can't put code on the car.
- [ ] Sign the image with an ed25519 key kept off GitHub, with a backup kept
      offline too. Build the public half into the firmware, and have the
      board refuse an unsigned image, or one whose signature doesn't check,
      before writing it to flash. The signature covers the version as well
      as the image, so a signed build can't be relabelled. This closes the
      hole the SHA-256 leaves even if the Worker or a publisher token is
      taken. It's the same key decision as signing the installer, above.
      Losing the key means updating the board over USB, once, with a new
      key built in.
- [ ] A signed old build can still be published again, and the board installs
      any version not its own. Accept that for now (going back is what the
      next item is for), but log the version on the Board tab when it goes
      down, so a downgrade is never silent.
- [ ] Keep the previous firmware build in the cloud, not just the latest,
      so going back is a publish rather than a rebuild.

## Phase 9 — Docs and naming

- [x] Cut `PROJECT.md` down to a historical brief: what it set out to do,
      the safety rules, the verified decoding cases, the log format rule.
      The layout, build and protocol details it had are in `docs/`.
- [x] Delete the stray untracked `n63read.spec` and `n63read-cli.spec` at the
      repo root.
- [x] One app name: the window, the package description and the docstring
      say "BMW Analyzer", like the installer and the folder.
- [x] Fix the stale `/DAppVersion=0.3.3` example in
      `installer/BMW-Analyzer.iss`, and the `0.3.4` one in the README.

## Phase 10 — In-car verification

> First session 2026-10-18; results in `docs/in-car-checklist.md`.

- [ ] Work through `docs/in-car-checklist.md` and fill in its Results table.
      Done: discover, fault read, GPS, a drive log, DME and ACSM checks.
      Done 2026-10-18: every catalog fits except the fuel pump (silent).
      Left: the BDC's last 57 identifiers and the head unit's busy ones on
      the next release, and the fuel pump.
- [x] Ask again when a module answers busyRepeatRequest (`0x21`), up to
      three times: the head unit said busy to 37 identifiers.
- [x] Fault details lost a fault's second snapshot (the latest time it set)
      when the first held a module's own values of unknown size: the BDC's
      light switch fault hid today's odometer that way. The parser now finds
      the next record by its number, count and first identifier.
- [x] GPS speed is m/s on the car, not km/h: corrected in the catalog and
      `tools/module_catalog.py` (`CAR_CORRECTIONS`), so the GPS speed
      minus vehicle speed channel is right.
- [x] Find why the check stopped partway: a module answered after the
      read had given up, and that late answer was taken for the next
      identifier ("identifier mismatch: asked 0xDA77 got 0xDA5F"), which
      ended the check. A reply must now echo what was asked (identifier for
      0x22, sub-function for 0x19/0x3E) or it is skipped; a garbled reply
      is noted in the check and it carries on. Likely also the old
      `I_EWG_POS@0x13` "wrong identifier".
- [x] Why a drive log stalls for 12-29 s while a check borrows the
      connection: lent requests slotted in between each read of the
      holder's cycle, and a sweep waits 0.5 s at each empty address, so a
      95-value row took up to 28 s. A cycle now holds the connection to its
      end. (A borrowing log during the app's fault read never stalled over
      0.7 s.) Check at the car on the next release.
- [ ] The DSC's fault list differs between reads: 23:15 listed about 35
      more stored codes (coding, brake pedal travel sensor, vacuum sensor)
      than 18:48 and 23:02, interleaved with the rest rather than cut off.
      Read it twice in a row to see whether it's the car or the read.
- [x] The DME keeps no snapshot for `1A400A` (status 0x20, not confirmed),
      but takes over 2 s to say so: fault details now wait up to 6 s.
- [x] Fault dates: the head unit's (and gateway's) snapshots start with their
      control-unit address (`0x1707`, 1 byte), which stopped the board's walk
      before the odometer; sized now, and the cloud walks stored snapshots
      itself so older details get theirs. Most other codes without a date have
      none to give: the DSC kept no snapshot for 44 of its 45, and the xDrive
      stores no odometer. Drive odometers that can't be right (an app log's
      48,554 km six minutes before 111,610) are left out of the dating (the
      longest run that fits, so a misread first, last or between is the one
      dropped), and a fault older than the drives reads "by" the first one,
      not "on" it.
- [x] The logger page lost the dates of every fault past the DSC: the board's
      check-in lists codes only up to about 400 characters, whole modules in
      address order, so once the DSC held ~70 codes everything after it
      (0x2C, 0x40, 0x56, 0x61, 0x63 — most of the dated ones) went unlisted.
      The Worker now fills modules past the last listed one from fault
      history (`from_history`) when the check-in counts more than it lists.
- [x] Deploy #132 and #133 (30 Oct): the Worker (`npx wrangler deploy` in
      `cloud/`) dates the stored head-unit details at once; firmware
      `20261030-1836-a0ef298` (`publish_firmware.py`) covers codes the gateway
      or head unit set from now on. App 0.10.8.
- [x] Reconnect after the PC slept: the car answered HSFZ control `0x0040`
      (incorrect tester address) for minutes. Now reported in plain words
      and handled as a lost connection; reconnecting carries on.
- [x] Keep the PC awake while connected (Windows `SetThreadExecutionState`,
      held by each session's thread). The lid still follows Windows'
      setting; the README says how to change it.
- [x] The app raised TclError drawing a sample as it closed for an update:
      it stops drawing once closing.
- [x] The session summary called a module silent if it was quiet even
      once (the car resetting the connection silences everyone); now only
      modules that never answered.
- [x] `SPEED_DIFFERENCE_PERCENT` 65535 is shown as no value.
- [x] Discover right after the PC wakes or the app updates can find no
      169.254 address yet (the adapter is still coming up): the app and the
      CLI now wait up to 10 s for it before searching.
- [x] Spark burn time and knock levels for cylinders 5-8 come from `0x13`
      as its `CYL1`-`CYL4`: those twins now say which cylinder they are
      ("Bank 2: ... cylinder 5"), and *Misfire hunt* includes all eight.
- [ ] `ILAG2` at `0x12` was refused on 2026-10-18 (it read before). Find
      when it answers, or point bank 2 lambda at `ILAG1@0x13`.
- [x] Log `ILUZ5`-`ILUZ8` at `0x12` and `@0x13` side by side to settle
      which DME reports cylinders 5-8: both give the same values.
- [x] Move each module catalog in `docs/modules.md` from "not yet checked" to
      verified, or record what differs: every catalog fits but the fuel
      pump's (not on this car's bus); three size differences recorded.
- [x] Measure the DME logging rate with module channels added: 1.9 s a row
      for 95 channels, about 20 ms a read.
- [x] Look into the bank-2 gaps: `I_EWG_POS@0x13` now reads bank 2's own
      values. `SOLL_POS_EWG` is refused by this DME; taken out of the
      *Boost and wastegates* set.
- [x] Run `n63read speed` at the car. If the DME takes several identifiers
      per request, consider making batching the default in the app too.
      Measured: 1.2 cycles/s one at a time, 6.2 batched, all 18 answered.
      Now the default in the app, `n63read log` and Claude's tools
      (`--one-at-a-time` to turn it off).
- [x] Check the freeze-frame details against a real fault: odometer and
      vehicle time match the car (2026-10-18).

## Phase 11 — More BMW files

- [x] Re-extract the DME's value tables. `BMW_enum_tables.csv` was made by
      the first extractor, which read each table's position from the
      directory entry before its name, so each table's texts sit under the
      next table's name: "Status terminal 15" and "Condition for detected
      knocks" show gear texts, "COMM status FA CAN" shows engine-stall
      reasons. It can't be shifted back reliably: tables that weren't kept
      sit between the ones that were. The module catalogs use the newer
      extractor and aren't affected. Done from `dme8ff_r.prg` with
      `tools/module_catalog.py --dme`: the 22 value tables the catalog uses.
- [x] Fault texts for 0x56 (FZD, `fzd_g11`), 0x5D (KAFAS, `kafasg11`) and
      0x61 (telematics: `atm02`, `atm`, `tcb4g` merged, ATM2's wording first).
- [x] Fault texts for 0x6D, the driver's seat module (`fas_g11`), and for
      the other G11-family modules a G30 can have (passenger seat, cluster,
      radar, rear steering, park sensors, gear selector...): 10,662 texts.
- [ ] Find out which telematics variant the car has (its 0x61 codes in a
      fault read will say), and drop the other two files' texts if they clash.
- [x] The DME's own snapshot values: 1,538 fields from its `FUMWELTTEXTE`,
      for both DMEs (`dme8ff_l` has the same table).

## Phase 12 — Map

- [x] A Map window: OpenStreetMap tiles (cached in `%APPDATA%\n63read\tiles`,
      a policy-conformant User-Agent, attribution, downloads switchable off),
      the GPS route coloured by any watched channel, a marker that follows
      live logging and replay, click to jump the replay, pan, zoom, fit.
- [x] Offer a channel's alert limits as the colour scale, so a route shows
      where a value left its range: *By alert limits* (green within, blue
      below, red above).

## Phase 13 — Long-term history

- [x] `history.scan()`: every drive log in the logs folder summed up per
      drive (misfires, uneven running, spark burn time and knock level per
      cylinder; knock retard, trims and lambda per bank; temperatures,
      battery, boost, tire pressures, distance, odometer) and every saved
      fault list folded into a per-fault history (first and last seen,
      reads, present / stored / gone now). Incremental via `index.json`.
- [x] The History window (Drives, Trends, Faults), `drives.csv` and
      `faults.csv`, `n63read history`, and Claude's `drive_history` tool.
- [x] Odometer per drive: each log reads the mileage once as it starts
      (the transfer case's bus copy, else the suspension module's EEPROM
      copy) and notes "odometer N km" in its first row's Event; History
      takes it for the drive.

## Phase 14 — Cloud storage and remote access (Cloudflare)

Decided 2026-10-20: the Trulock.com account; everything uploaded (logs with
GPS and VIN, fault lists, summaries) into private storage; remote access
behind Cloudflare Access; uploads automatic whenever the PC is online.

- [x] A Worker in the repo (`cloud/`, no account IDs or keys committed):
      R2 for the raw files, D1 for drive summaries and fault history, an
      upload API for the app, and a remote MCP endpoint (drive_history,
      fault_history, trend, list_files, read_log). Plain JavaScript, no
      packages; tested on Node 24 in CI.
- [x] It checks the Access token itself (audience, issuer, signature,
      expiry) and fails closed without Access configured; the app uploads
      with an Access service token kept DPAPI-encrypted in its settings.
- [x] The app's uploader: new and changed files (by size, time and SHA-256)
      and the History summaries, after a log closes, after a fault list is
      saved and every ten minutes; `n63read sync`.
- [x] Deploy on the Trulock.com account: R2 bucket, D1 database, Worker,
      Access application and service token; `/mcp` in the TrulockMCP
      portal (2026-10-20).
- [x] More MCP tools in the cloud: compare_banks and find_events over a
      stored log, like the local ones.
- [x] Templates sync both ways through the cloud (merge against the last
      synced state; deletions travel; this PC wins a clash); Claude's
      `list_templates`.
- [x] Every fault scan reads each fault's stored details (snapshots and
      counters) and saves them in the fault CSV (`first_km`, `last_km`,
      `occurrences`, `details` JSON); History and the cloud keep the newest,
      and the cloud's `fault_history` returns them for one code.
- [x] Per-sample time series in the cloud: the app turns each drive log
      into one UTC series per channel (series.py; Clock's offset, or this
      PC's zone for older logs) and uploads it once; D1 keeps a row per
      channel per drive; Claude's `list_channels` and `channel_series`
      (bucketed, or per drive) query it.
- [x] Logs' Clock carries its UTC offset (0.6.2).

## Phase 15 — The logger board

The ESP32-S3 board in the car (`firmware/`), the cloud's side of it
(`cloud/`) and the logger page. The logger's own history is in the git log
and `firmware/README.md`; this records the notes reviewed on 2026-10-27
after the first week of drives, and what's left.

### Done (2026-10-28, PRs #87-#106)

- [x] Coolant from the engine's sensor (`ITKUM`, DME 0x4300), not the
      radiator outlet's (`ITKUA`, 52 °C with the oil at 97 °C) (#87).
- [x] Battery from the battery sensor (`IUIBS`) first, the DME's `IUADW`
      as the fallback; both medium (#88).
- [x] The airbag module's `_IMU_WERTE` (0x4101) left out: its answer on this
      car is an event record, not accelerations (#89).
- [x] An identifier a module refuses with 0x31 rests the whole drive and is
      "absent" in the cloud's catalog, off in every channel file (#91).
- [x] Check-ins carry the failed fault codes; the Worker adds their texts
      (#92).
- [x] Check-ins on their own task, every 10 s by the clock; a memory check
      before each TLS session (#93).
- [x] The first check-in sooner (one scan picks the network); check-ins from
      before the clock was known kept and dated later (#94).
- [x] Uploads: the backlog at power-on, a drive's files as it ends, paced
      while logging; no firmware install while files wait (#95).
- [x] One name per drive: the board reconnects when the gateway closes the
      connection, in the same files (#96).
- [x] A module that times out is backed off on its own (2 s, doubling to
      30 s); the rest keep overlapping (#97).
- [x] The full channel check only while the car stands (#98).
- [x] Odometer and tank (whole and halves) snapshots at the start, at Park
      and at engine-off; the selector (P R N D M) in the medium tier and the
      check-ins; what the board's logic reads at least medium in every
      channel file (#99).
- [x] A drive ends parked (P, engine off, 60 s), noted; the board waits
      parked for the next; every way a drive ends documented (#100).
- [x] The rate each tier got, noted each minute and averaged per drive;
      the logger page shows the last drive's beside its estimates (#101).
- [x] MCP tools for the channel catalog: list, set (one or in bulk), save,
      publish, versions and rollback (#102, #106).
- [x] MCP `drive_faults` and `channel_check` (#103).
- [x] `/mcp` answers a refused token with a 401 naming Access's resource
      metadata; Access's keys fetched again on an unknown key id (#104).
- [x] The bank 2 duplicates (`MOTORLEISTUNG_EFFEKTIV`, `ZW_AUSGABE_BANK2`,
      `LUFTMASSENFLUSS_GEF_BANK2` on 0x13) off the fast tier of the Default
      preset (data, through `logger_set_tiers`; version 1 keeps the before).
- [x] Checked, no change needed: TrulockIOT reaches Cloudflare (the board
      uploaded and checked in over it on 27-28 Oct); the seven tiers keyed by
      name (bank 2's carry `@0x13`) were already there; the damage counters
      (ACSM 0x407F, 0x4080) were already "once a drive" in the preset.
- [x] Tests: the cloud tests' fake Worker reads a body before refusing it
      (a WinError 10053 flake on Windows) (#105).

### Still to do

- [ ] **On the car:** the first drives on this firmware should show one file
      per drive (a "reconnected" note where the gateway closes the
      connection), snapshots at Park and engine-off with the odometer
      moving, "end: parked..." when the car is left in P with the ignition
      on, "left alone" notes instead of minutes at a third of the rows when
      the DME times out, the tier-rate notes, and the first check-in within
      seconds on the hotspot. Check memory (`largest_kb` in the check-ins)
      with an upload and a check-in at once.
- [ ] **Power after the engine stops:** the board runs only while it has
      power (ignition here). A supply that holds a minute or two after the
      ignition (or constant power with a sleep) would let the last drive's
      files go up before the car is left (note 1).
- [ ] **MCP sign-in:** reconnect the TrulockMCP connector once and see the
      one-day sign-in renew without a prompt. If it still doesn't, the cause
      is in Access (the application's session duration, the MCP portal's
      OAuth), not the Worker. On 28 Oct, the evening after #104, the
      portal (mcp.trulock.com) still asked to sign in again too often:
      look at the Access application's session duration and the portal's
      token lifetime and refresh.
- [ ] The burst (pedal or boost) needs `BUS_FAHRPEDALWERT` and `IPLAD`
      read often, and the Default preset has neither on fast: add them to
      `BOARD_NEEDS`, or to the preset.
- [ ] The airbag module's 0x4101 layout on this car, if its accelerations
      are wanted (a raw reply, compared with a known bump).
- [ ] Park and engine-off in the same cycle make one snapshot (noted
      "engine off"); fine for the odometer, but the note names only one.
- [ ] The logger page has no versions or rollback yet (the MCP tools do).
- [ ] The stray two-row drives from before #96 (e.g. 2026-10-27_19-49-56,
      20-03-49) are still in R2 and History.
- [x] **Drives logged minutes into nothing (28 Oct).** 2026-10-28_19-51-00
      ran until 20:00 and its file ends at 19:53:08; the check-in at 19:53:18
      found the card with no space and no files (it came and went after).
      A card error leaves FatFS's open file failing every write after it,
      and the old `flush()` counted what `fwrite` buffered, so the `.done`
      said 787,590 bytes where the card had 405,571 (11-47-20: 1,030,910 and
      655,776): nothing shrank, and power cuts weren't it (a reset mid-drive
      on the bench lost nothing). Each flush is now checked on the card and a
      failed one reopens the file and writes again (#114); the check-ins
      count them (`card_errors`). On the bench, with a check-in's card work
      and constant reads on the other core, a flush failed about every 4
      minutes at 20 MHz and at 10 MHz alike; every file's hash matched its
      `.done` after.
- [x] The list of 29 Oct (#116): the check-ins report uploads tried and
      failed, the last failure and the oldest waiting file's age; the
      check-in built in a kept buffer and its fault codes sent only when
      they change; the transmission's input and output speeds (EGS 0xDA2A)
      medium, with the converter's slip (`TC_SLIP`) and the gear ratio
      (`GEAR_RATIO`) worked out in the cloud; app logs named once
      (`appKey`), the `logs/` copies removed.
- [x] Module 0x40 "answering in 550 ms" (29 Oct): every module's
      `answer_ms` is the cycle's time as the cycles see it (0x40's 81 ms when
      the reads took 75, 213 when they took 211), so 0x40 wasn't the slow one
      and asking it less wouldn't raise the rows. The rows fell from about 11
      a second to 4.5 a minute into each drive of 28 Oct, on 0.10.0: the DMEs'
      batches shrinking after timeouts, which #110 (0.10.1) stops. Check the
      next drive's stats notes on 0.10.3 or later.
- [x] The board's settings out of the firmware (#119): Wi-Fi, the setup
      access point, the Worker, the Access token and the time zone in its
      flash (`lib/logger/settings.h`), set once over USB
      (`firmware/tools/provision.py`) or from the access point's page, and
      changed from the logger page's Board settings through the check-ins (a
      new token tried before it's kept). Published builds never include
      `logger_secrets.h`, so a release builds without it and the image in R2
      holds no secrets.
- [x] The review of 29 Oct, items 1-5 (#123): firmware can't be published
      with the board's own token (the one that checks in) nor written to its
      R2 keys, and publish_firmware.py uses the app's token; an upload the
      Worker refuses or fails on skips that file instead of stopping the
      queue, spaced out after three failures; a drive file's retry writes
      from the checked end and cuts off a torn tail; a Wi-Fi change to the
      network the board is on is tried before it's kept; a check-in's answer
      settles only the change it saw. Also: a malformed `S` line is no
      longer echoed whole.
- [x] From that review (and the evening of 29 Oct): `logger_publish` with
      no name is refused (it cleared the active preset); a `logger_set_tiers`
      range or module that isn't hex is refused (it selected every channel);
      the TLS room check and handshake are one step under a lock, so the
      check-in and upload tasks can't both start one on room for one; a
      trial firmware's 5 minutes count only with Wi-Fi or the car's link up;
      the snapshot stops waiting once the car's connection closes. Check-ins
      kept offline carry the fault codes only when they change (every one
      did), and say why Wi-Fi wouldn't join (`wifi_note`).
- [x] Bench checks of 30 Oct: the Wi-Fi note against the live Worker (a
      missing network, a wrong password, kept check-ins sent on return);
      provision.py now sends a line at a time (the whole file at once was
      lost); AUTH_EXPIRE reads "wrong password?"; saves of the app's JSON
      and CSV files are tried again while Windows holds the file (a flaky
      test, and the same could fail a sync); the logger page shows the
      Wi-Fi note.
- [x] The page's "Never changed" and "Only goes up" filters for the MCP too:
      `logger_channels` and `logger_set_tiers` take `values` ("same",
      "rises"), so a chat can list them or move them all to a slower tier.
- [x] **Repo sync, 31 Oct.** Main pulled 12 commits merged on GitHub (#132-
      #136: the Health tab and `health.js`, fault details, the logger page);
      34 stale remote branches pruned and 7 merged local branches deleted
      (`logger-async`, `-empty-upload`, `-followups`, `-ota`, `-ota-fixes`,
      `-recover-overlap`, `-tiers`).
- [x] **Repo review, 31 Oct.** Three reviews side by side (the app, the
      Worker, the firmware), the main findings checked in the code. Clean:
      vehicle safety on every path (app, share host, board); every Worker
      route behind Access, failing closed; SQL parameterized; the pages
      escape what they show (the board's `wifi_note`, fault texts, settings
      errors). The findings, most serious first, with what became of them
      below and in the open items after.
- [x] **Fixed from that review (#137), deployed and published 31 Oct:**
      - The board's token was "whichever service token checked in last", so
        one taken from the board could check in, take a new token meant for
        the board and publish firmware with it, and it could otherwise do
        anything but three things (overwrite `config/logger-catalog.json`
        and the fault texts, call MCP, read every drive). Now pinned (the
        first to check in; a new one from the page only once the board
        checks in with it saying it has the change, the old one then
        refused everywhere, `board_tokens`) and limited to checking in,
        `PUT /api/files/logger/<name>` and its channels, check list and
        firmware. Firmware comes only from a person's login or a token in
        `FIRMWARE_PUBLISHERS` (the app's, `0c419ed5….access`, set in the
        local `wrangler.jsonc`); the Health actions only from a person's
        login (the app's token got through). Still: a token change reaches
        the board over the old token, so revoke a leaked one in Access too.
      - "Never changed" and "Only goes up" (page and MCP) picked the
        odometer, the misfire counters and counters stuck at 0, so the
        README's own example (all never-changing channels to monthly)
        would have cost the tanks, fault dates and Health their data. They
        now leave out what those read (`valueKept`: `PER_DRIVE`,
        `BOARD_NEEDS`, health.js `NEEDED`, the odometers). "Only goes up"
        needs three drives and no fall point to point (1, 5, 2, 5 passed,
        and two battery readings that happened to rise); "never changed"
        two drives. `channel_values` is built again when the rule changes
        (`values_rule`).
      - Firmware: a drive file the card wouldn't open at the start logged
        into nothing, the check-ins saying "logging"; now tried again at
        each flush and counted in `card_errors`. A card that didn't mount at
        power-on is tried again every 10 s while looking for the car.
      - Firmware updates: a build was kept on reaching the car, so one whose
        check-ins broke could never be updated again; now only a check-in
        keeps it, its trial counts only time on Wi-Fi, it isn't installed
        while parked in the car, and going back because the power went is
        tried again up to 3 times (`otatry`) rather than refused for good.
        A logging loop stuck 2 minutes restarts the board ("logging loop
        stuck"; a build on trial goes back).
      - **Results:** Worker `ef1e4768`, deployed after checking D1
        `board_identity` held the board's token (`6abc3244…`). Live: the
        app's token passes the publisher check and is refused on Health
        rebuild and check-ins; the board's token gets its channels and
        firmware manifest and is refused on `/api/logger`, `/api/files` and
        publishing. `channel_values` rebuilt in 4.3 s: 9,379 channels, 190
        only going up (193 before). The car's cycles that afternoon (old
        firmware): seven power-ons 18:31-18:57 UTC all checked in and 26
        files went up, so the board's routes work under the new rules. One
        upload (`13-46-04.faults.csv`) failed twice with "TLS: SSL - Memory
        allocation failed" before going up on a retry. Firmware
        `20261031-1900-9b969d7` published with the app's token.
- [x] **On the car, the new firmware:** see it download, install and be
      kept on its first check-in (`ota` in the check-ins); a drive's files
      as before; nothing in `card_errors` from the retry; a power-off before
      a check-in gives "trying it again", not a refusal. On the board and
      working by the evening of 31 Oct, so the firmware below was merged
      (#142) and the Worker deployed again (`03e2b215`). App 0.10.9.
- [x] **On the car, `20261101-0553-31194c6` (#142):** published 1 Nov;
      downloaded, installed and kept (check-ins from 1 Nov, 12:53 pm), then
      `20261101-2250-ffacb51` (#146) the same way at 4:58 pm. Publishing first got a 403:
      the deploy `03e2b215` went out without `FIRMWARE_PUBLISHERS` (from a
      `wrangler.jsonc` without it), so the Worker was deployed again with it
      (`1b07e51c`). After a deploy, `wrangler versions view` should list it.
- [x] `drive_health` replies were cut at 60,000 characters (`MAX_TEXT`),
      about 3.4 KB a drive, so past about 17 warm drives (14 on 31 Oct) the
      reply would have been broken JSON with the newest drives lost (they
      were listed oldest first). Now newest first, the last `limit` (10 by
      default, up to 50), the oldest shown dropped until the reply fits, with
      `total`, `shown` and how to reach older ones (`to`).
- [x] **What each upload and poll reads (31 Oct).** By 31 Oct `series` held
      245,747 pieces, 110 MB of JSON, and each upload parsed every stored
      piece of its channels again (`refreshValues`), then read every Health
      summary and rewrote every score (`rescore`, one statement a drive, past
      D1's limit in time, the error swallowed). Now each piece keeps its
      first and last value and whether it falls (`series` v0, v1, falls,
      filled at upload; older pieces read their JSON until `POST
      /api/logger/values/backfill` fills them), and a drive's change
      rescores from that drive on, the 50 before it seeding the baselines at
      their stored levels, in one statement (the same scores as a full
      rescore in the tests; `rebuild` still does all). The logger page's
      poll: an index on `heartbeats (boot, received)` for the power-on's
      fault codes and Wi-Fi note (it scanned every check-in), and the
      odometers behind the fault dates kept until the drives change.
- [x] Deployed 31 Oct (Worker `327f9690`) and backfilled: 245,747 pieces
      in 62 requests (34 s), none left without v0, v1 and falls. After it:
      the logger page's status about 1 s, values 0.4 s, Health 0.2 s; 202
      channels only going up, every one in 3 drives or more with no fall
      (190 that morning; today's drives gave more of them a third).
- [ ] **Open from the review of 31 Oct: the Worker.**
      - Other tools' replies over `MAX_TEXT` are still cut mid-JSON
        (`rpc`); a valid "cut" reply, or limits like `drive_health`'s.
      - `list_files` sorts only R2's first 1,000 keys, so the newest
        `logger/` files drop out first; use D1 `uploads`.
      - `channel_series` with no start or end reads every chunk of the
        channel; cap it or require a range.
      - Health's date filters work in UTC days (evening drives in Chicago
        fall on the next day); misfire increments go to whichever cell the
        slow counter read landed in.
      - No cross-site check on the POST routes (suspected: it matters only
        if the Access cookie isn't SameSite); `/api/files` replies have no
        `X-Content-Type-Options: nosniff`.
      - Tests: the fake D1's `batch` isn't transactional; nothing on MCP
        truncation.
- [x] **The firmware, from the review of 31 Oct (#142, published 1 Nov as
      `20261101-0553-31194c6` after `20261031-1900-9b969d7` proved itself).**
      - An upload deleted the file before its `.done`, so a power cut
        between left a `.done` that failed as missing for good; now the
        `.done` goes first. A `.done` torn as it was written failed as bad
        for good and its file was never sent; now the file is hashed again
        (`closeLeftover`, as a power cut's leftovers are) and sent next
        round, and a `.done` with no file is removed.
      - `channels.csv` went in by remove then rename, so a power cut between
        left no file while `cltag` named the preset, and every check got a
        304 (the built-in table, without a word). A board with no
        `channels.csv` at power-on now forgets `cltag` and downloads it
        again. (`check.csv` already heals: the board fetches it again when
        it's missing.)
      - A check-in reply can't set `host` (refused whole, "the Worker's host
        changes over USB or the setup page only"): it was saved untried.
      - Held check-ins (clock unknown, up to 90) live in PSRAM, not the
        internal RAM a TLS handshake needs (the "Memory allocation failed"
        of 31 Oct).
      - `platformio.ini` names pioarduino `55.03.312-1` (what `stable` gave
        this PC), not `stable`.
- [ ] **Open from the review of 31 Oct: the firmware.**
      - The watchdog covers the logging loop only, not the check-in or
        upload tasks.
      - Tests: `DriveFile`, `recoverDrives`, the upload's delete order and
        the update trial's wiring live in `main.cpp` with no host tests; a
        small file interface in `lib/logger` would let them in.
- [x] **The app, from the review of 31 Oct.** One unanswered batch turned a
      DME's batched reads off for the session (about 6 cycles a second to
      1.2); now only a refusal or a reply that doesn't line up does, and a
      timeout, an HSFZ refusal or bank 2's connection going rests it 30 s
      (`BATCH_REST`). A cloud secret saved on another PC or Windows user
      made `unprotect` raise (Settings wouldn't open, sync stopped); now
      it's "" and the status says to enter it again. An error sync didn't
      expect ended its thread at "syncing..."; now it's said and recorded,
      and the thread goes on. A log CSV that can't be read (`csv.Error`) is
      noted and the rest still go up. History's scan shows any error
      instead of staying at "reading the logs folder...".
- [x] **More of the app, from the review of 31 Oct.** A module read the
      gateway turned away (an HSFZ refusal, 0x0045 "not ready" just after
      ignition-on) got out of `read()` and ended a watch or made a log
      reconnect; now that module rests as a silent one does. Every save used
      `path + ".tmp"`, so two History scans at once (sync, the window, MCP,
      the CLI) shared it; now `core.atomic_write` gives each writer its own
      (mkstemp: this user's only on Linux, `tester.json` too) and removes it
      if the write fails. While logging, only a connection error (OSError,
      HsfzError) reconnects; anything else is a fault in the cycle, said and
      the log stopped, not reconnected for every 2 s for good.
- [ ] **Open from the review of 31 Oct: the app.**
      - Smaller: Start logging after the connection dropped in the save
        dialog; the share host's lend thread dies on an empty payload; the
        MCP server stops on `params` that isn't an object; queued map tiles
        still tried one by one offline; `cloud.protect` falls back to plain
        text silently.
      - Tests: a forbidden service sent through the share host's lend path.
- [ ] Still open from the review of 29 Oct: an Ed25519 signature on the firmware
      image, checked by the board; provision.py and C escapes;
      `logs/logger/` names; the Wi-Fi terminal without a password.
- [ ] On 29 Oct the board lost power three times while driving (power-on
      resets at 37 and 50 km/h, 8:41-8:49 pm): the USB cable or the car's
      port, if it wasn't unplugged by hand.
- [ ] Try a change from the Board tab's Settings (a person's login
      only): a new Access token (make it, wait for "taken", then revoke
      the old).
- [ ] **Wi-Fi, up to six networks in order (4 Nov):** the board runs the
      build with them (its check-ins carry `wifi_slots`, two so far, 5 Nov).
      Scan from the Board tab's Wi-Fi card, add the office and the wine cellar, and put
      home and the office above the hotspot. Then see it move off the
      hotspot within about 2 minutes of pulling in at home, and the waiting
      files go up on home Wi-Fi.
- [x] **On the car, `20261105-0157-2efecb6` (#152, 4 Nov):** published
      7:58 pm CST. The first download, on the iPhone hotspot during a drive
      (8:05 pm), failed with 68 KB free and the largest block 30 KB; the
      check-ins said only "failed" (the reason went to the serial console),
      and the hotspot dropped before the next try 10 minutes on. The next
      drive (8:18 pm) downloaded it in about 10 s; it installed at the
      9:48 pm power-on and was kept on its first check-in (TrulockIOT). The
      Board tab's Restart and Update, asked while it was logging, ran only
      after. Now `ota` says why a download failed (#153): memory for TLS
      (free and largest block), the TLS or HTTP error, how far it got, the
      card or the hash. Published as `20261105-0408-48b755d`. App 0.10.10.
- [ ] **Outside temperature, battery and fan per drive (4 Nov):**
      `ambient_c`, `battery_ah`, `battery_mohm`, `fan_*` in the logger's
      drive rows (stored drives done again with `POST
      /api/logger/resummarize`). After a week or two of cooler mornings:
      cylinder 5's misfires against `ambient_c` (the outside air, or just
      cold starts?); `battery_mohm` climbing or `battery_ah` falling; the fan
      at a high asked-for speed with `coolant_max` still climbing. A resting
      voltage isn't in the logs (they begin with the engine running and end
      as it stops); it would need the board to read the battery while it
      waits for the car.
- [x] **Health: the weather and the battery before the start (4 Nov, #155).**
      Intake air alerted on cool nights (3 Nov: −4.3 to −5.1 at 20-22 °C
      outside, +3.1 on a warm one): it's now scored as its rise over the
      outside air. An "Outside air (average)" row in Temperatures, one value
      a drive, coloured by its score against the last 10 drives but never a
      drive's level. "Battery before start" (`BATT_REST`, V) in Electrical:
      the logs begin with the engine running, except when the ignition was
      on first, which the board writes as its own short log (2 Nov: 11.86,
      11.92, 11.90 V); the drive after it takes that value (within 5
      minutes). Most drives won't have it (the board comes up after the
      start). Deployed 4 Nov (`b3e9c873`); `POST /api/logger/resummarize`
      ran over the 75 logger drives with the app's token: four caught it
      (2 Nov 11.92, 11.86, 11.88 V; 4 Nov 8:13 pm 11.54 V after 4 minutes
      with the ignition on), so two scored drives (2 Nov, 4:46 and 6:20 pm)
      carry it and it stays grey until a third. The Health tab's Rebuild
      (summaries v2) takes a person's login (the app's token gets a 403), so
      it's run from the page.
      Still open: a true resting voltage needs the board awake before the
      ignition (it's powered with it), or the DME's stored start dips
      (`BZEDIAG_MOTORSTART_SPANNUNGSEINBRUCH`, 0x40C4, layout unknown; not
      in the channel check's catalog).
- [x] **Display units (5 Nov, #157):** imperial (the default: °F, mph,
      miles, psi, gallons, MPG) or metric (the car's own), picked on the
      Board tab and kept in D1 (`prefs`); one choice for every logger page
      and visitor. Display only: the logs, summaries, health scores and MCP
      tools keep the car's units. Intake air over the outside air converts
      as a difference (×1.8, no +32). Deployed 5 Nov (`e05930a9`).
- [ ] Watch `card_errors` in the car's check-ins: many more than the bench's
      one in 4 minutes would point at the card or its power (a new card, or
      the supply) rather than the firmware.
- [ ] Card errors on two cards in the car (31 Oct, 1 Nov: one or two a
      minute while logging, none idle; up to 1.1 MB of a drive's file lost
      when FatFS mounted the card afresh): the card at 10 MHz, its sector
      reads and writes tried again below FatFS, `disk_*` in the check-ins,
      `reset_where` after a watchdog. On the next drives: does
      `card_errors` stay at 0, and what do `disk_last` and the drive's
      "disk:" notes say (an answer the card didn't give: the signal; a long
      wait: a busy card)? After a watchdog, `reset_where`. Still failing at
      10 MHz: try 4 MHz, then the card's supply (a capacitor at the slot).
- [x] 38 of the app's logs from 14-20 Oct are in R2 twice: under `logs/`
      (an upload on 21 Oct, 02:38 UTC) and at the top, where the app's
      sync puts them (16:35 the same day), byte for byte the same size. MCP
      `channel_series` and anything else that walks every file counts each
      of those drives twice. Delete the `logs/` copies (and their rows in
      D1), and have the Worker skip a file whose name it already has
      without the prefix.
- [x] Drive health (Health tab, `/logger/health`; MCP `drive_health`): each
      drive's channels with the engine fully warm (ITKUM >= 95 °C, oil >= 90
      °C), overrun fuel cut left out, summarized per RPM x load cell and
      scored (robust z) against the same channel's last 10 healthy drives;
      a heatmap, and per channel its trend with the normal band, the other
      bank beside it, the drive's cells and its raw log. On the 14 warm
      drives so far: lambda read as air in fuel cut until that was left out;
      after, the flags are spark burn time (cylinder 3 at idle 1.87 ms
      against 1.62 on 30 Oct) and intake air (a hot-soaked afternoon).
- [ ] Health: decide which drives make the first healthy baseline (all
      warm drives so far, unless some are left out by hand), and whether the
      bins (RPM 400-900-1,500-2,000-2,500-3,000-4,000-8,000; load 0-20-35-
      50-70-100 %) suit the drives logged; misfire rates need longer drives
      (1,000 revolutions a cell) before they score. Then more channels.
- [x] **Uploads that failed part way, and the Health tab's review (29 Nov):**
      the Worker's logs (7 days kept) had 15 D1 failures, in bursts as the
      board uploaded, and each left a drive half in: 23 Nov 08:06, 25 Nov
      19:14 and 28 Nov 17:48 with series but no drive row (not in History,
      the tanks or Health), 27 Nov 19:10 with only its fast file's row. The
      Worker answered 200 `processed: false`, so the board never sent them
      again, and resummarize only went over drives with a row. Now a D1
      failure answers 503 (the board tries the file again), resummarize
      gives a drive with series its row, `POST /api/logger/reingest` takes
      a file in R2 in again, and the logs say the error's message (only the
      stack's "at" lines reached them). A header-only log (25 Nov 21:54, a
      reset at the crank) isn't an error. Health: a misfire counter's bad
      read (14 Nov 13:43: 0, 106.4, 0 on cylinders 1-4 at once, scored 47)
      isn't counted, a rate's band stops at 0, gearbox oil is scored over
      the outside air, a drive needs 3 minutes warm (from 1), "battery
      before start" only from an ignition-on log that went nowhere; the
      page keeps its scroll, filters by the local date, and survives a
      rebuild that drops the open drive. Merged and deployed 30 Nov (#160);
      the four drives reingested the same day (25 Nov 21:54's sweep is only
      a header, so it had nothing to store). Left: the Health tab's Rebuild
      (summaries v3), with a person's login.
- [x] **The 106.4 misfires were the card's stale bytes (30 Nov):** not a
      decode. In `2026-11-14_13-43-36.csv`, after the 594.777 s row, 561
      bytes of an older buffer (a line's tail, the 592.717 row again, a
      592.857 row spliced onto a newer one's end, 76 of 97 fields) stand
      where the rows of about 594.89 and 595.02 should be, from 52 bytes
      into a sector to the next one. The drive's notes have `disk: write 1
      at 531482: ok on try 2` at 597 s: the rewrite of that partly filled
      sector, which the card said took and didn't keep. Now a retried
      write is read back and written again until it matches (else it
      fails and the file reopens and rewrites); the app's and the Worker's
      readers skip a row earlier than one already read. Merged 30 Nov
      (#161); `2026-11-14_13-43-36.csv` reingested (its cylinders now read
      0); firmware `20261130-1330-84e035e` on the board from 30 Nov 13:00. It
      caught one that evening: `disk: write 1 at 1109558: read back right
      after writing again 1` (19:54 drive, 182.6 s), the same card saying
      it took a write it didn't keep. No row in the day's files goes back.
- [x] **D1 "overloaded" on every sweep upload (30 Nov):** with 600k pieces
      stored (1.1 GB), a sweep file's upload read every stored piece of its
      5,600 channels twice (the unit lookup, 525k rows, and the
      channel_values refresh) and wrote 7 MB back to back; D1 refused
      everything for about 10 s, the board's check-ins and the Board tab
      ("internal error") too, and the 503 had the board send the file again
      into the same. Units now come from `channel_units`, an upload marks
      its channels (`values_dirty`) and each check-in or values read brings
      150 up to date, and a sweep's inserts pause 250 ms apart. Deployed
      1 Dec (#162). To do: check the first drive after it uploads its sweep
      in one try, with no overload in the Worker's logs.
- [x] **The card in the car is failing (30 Nov, replaced 5 Dec):** the two
      evening drives had a write the card said it took but didn't keep, two
      failed writes (the file opened again) and a read that took 4 tries
      (944 ms). On the bench on 5 Dec the old 16 GB card failed its first
      mount at most boots ("Card Failed! cmd: 0x00", in on the 10 s retry)
      and had 35 failed and 22 retried sector reads in 4 hours, though a PC
      read all its files cleanly. Replaced with an 8 GB card (7,347 MB
      free), taken without a restart.
- [x] **A watchdog restart every minute for two days (4-5 Dec, #167):** from
      boot 632 (4 Dec) to 739 the task watchdog restarted the board about
      once a minute, `reset_where` always "beat: check-in made; disk: read 1
      at 39xx", a band of sectors that was the drives folder. `pending()`
      walked it with `openNextFile()`, which opens each entry by path, and
      FatFS looks each name up from the folder's start: a pass over the
      folder per file. With 330 files waiting (165 drives, sweeps and fault
      files and their `.done`s from 3-4 Dec) a check-in did about 10,000
      sector reads on core 0 without a rest. It restarted before the
      uploads could shrink the folder, so it never came out of it. Now one
      `readdir` pass by name (`driveNames`, a tick's rest every 32 entries)
      and `pendingNames` / `leftoverNames` in `lib/logger/upload.h` (host
      test `drive_folder_names`). On the bench with the old card all 165
      files went up (153 in one boot of 4 h 12 min without a restart). A
      `.done` file means waiting to go up, not sent: a sent file loses
      both.
- [ ] **A crash in the upload's DNS lookup (5 Dec):** "assert failed:
      udp_new_ip_type ... Required to lock TCPIP core", from `tlsConnect`
      (`tls.connect` → `NetworkManager::hostByName` → lwIP's DNS → `udp_new`)
      in the upload task. Inside the Arduino core (3.3.12) and lwIP, not the
      logger's code. Seen 26 Nov (boot 557) and three times on 5 Dec (boots
      720, 742, 744), twice in the first minutes of uploading the backlog.
      Look for the core's fix, or resolve the Worker's host where the TCP/IP
      core lock is held.
- [ ] **A watchdog in an upload on a slow card (5 Dec):** boot 745, 84 s up,
      "upload: send 2026-12-03_19-17-55.sweep.csv", no disk read in
      progress, on the old card. The SD driver's waits (`sdWait`,
      `sdReadBytes`) spin for up to 500 ms a try without yielding, so a run
      of failing reads can starve core 0 between `PacedFile`'s 64 KB rests.
      Seen once; watch `reset_where` on the new card.
- [ ] **An update's download during a drive can't get TLS memory (30 Nov):**
      "download of 20261130-1330-84e035e failed: can't connect; TLS: SSL -
      Memory allocation failed" while logging; it came at the next look
      once parked. Harmless as is (it tries every 10 minutes), but a
      download could wait for the drive to end instead of failing in it.
- [x] **Tire pressure flags (29 Nov, done 1 Dec):** `tires.js`, the Health
      tab's Tires card, `GET /api/health/tires`, MCP `tire_status`. Each
      day's first drive's first reading per sensor, brought to 20 °C, against
      what the car wants for that wheel (its SOLLDRUCK: 2.6 bar front, 2.9
      rear; 38/42 psi where it hasn't said). Low: 3 psi or more under.
      Losing: falling 0.05 bar a week faster than the other three since
      last pumped up. On the 37 days stored (1 Dec): all four within 0.05
      bar of what the car wants, none losing faster, so nothing flagged.
      The RDC's "last" reading at a drive's start can be the previous
      drive's warm one; its own temperature brings it to 20 °C all the same.
- [x] **Battery at every board boot (29 Nov, done 1 Dec):** the board reads
      the battery with the engine speed as it finds the car and, engine off,
      notes "battery before start 12.41 V" in the drive's first row and sends
      `battery_rest_v` in the check-ins, kept in RTC memory through a crank
      reset (until the engine runs). Health's "Battery before start" falls
      back to the note (`notedRest`). Not before the link to the car: the
      board has no battery input of its own. Published 1 Dec: no note in
      34 drives. The board powers up with the car and the engine runs by
      its first read, 13 to 23 s after boot.
- [x] **The battery from the DME, and read first (3 Dec):** the DME's
      battery records as a catalog (`DME_BATTERY`: start voltage dips,
      charge, quiescent current, ageing, the battery sensor), read once a
      drive; Health's "Battery dip at engine start" and "Battery charge".
      The board asks the battery and engine speed first once the car
      answers and notes when ("car answered ... s after boot"). To do:
      check the DME answers them (not in October's channel check).
- [x] **The Board tab (1 Nov):** a tab beside Health with the board's
      firmware (running, published, where an update is; publish a build from
      the page, its version read from the image) and its card (free space,
      errors, files waiting), and commands sent in the check-ins' replies:
      list a folder (a file browser), delete a file or folder, format the
      card, upload now, update now, restart; `board_command` and
      `board_commands` in MCP. Deletes, formats and restarts wait for the
      board to be between drives; a command is kept done in the flash before
      its work, so none runs twice. The Worker now refuses an image that
      doesn't hold its version (the board would take it again and again).
      The card in the car showed 807 MB free and 7 errors on 1 Nov: an old
      phone's card, still full of its data.
- [ ] **On the car, the Board tab:** list `/`, and see what fills the card;
      delete the old phone's folders (or format it, once nothing waits to
      upload) and watch `card_errors`; Update now with nothing new
      published says so; a format between drives, the channel file back
      within a minute.

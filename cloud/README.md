# n63read cloud

A Cloudflare Worker that keeps a copy of the car's logs and history and
serves it to Claude from anywhere:

- **R2** holds every drive log and fault list the app uploads.
- **D1** holds the drive and fault summaries (the app's History).
- **`/mcp`** is a remote MCP server with read-only tools over that copy:
  `drive_history`, `fault_history` (with each fault's stored details on
  request), `trend`, `list_files`, `read_log`, `compare_banks` and
  `find_events` (over one stored log), `list_channels`, `channel_series`,
  `list_templates`, `logger_status`, `tank_history`, `drive_faults` (one
  logger drive's fault reads with their texts), `channel_check` (the full
  channel check, and what each module answers), `tire_status` (the tire
  pressure flags, below) and `drive_health` (the
  drives' health scores, newest first: the last `limit`, 10 by default and
  up to 50, as many as fit in a reply, with `total`; or one drive and
  channel's RPM x load cells). `board_command` sends the logger board a
  command (list, delete or format its card, upload now, update now,
  restart, scan for Wi-Fi; delete and format only with `confirm`) and `board_commands`
  reads how they went. The
  `logger_*` tools read
  and change the logger's channel presets: `logger_channels` (each channel's
  tier, filtered by module, identifier range, name, tier, or `values`:
  "same", never changed across the stored drives, or "rises", only goes up),
  `logger_set_tiers` (one channel or a whole module, range or `values` set
  at a time, e.g. every never-changing channel to monthly; a dry run says
  what would change; `values` never picks what the board, the tanks, fault
  dates or Health read, `logger.js` `valueKept`), `logger_presets` (the presets, the active
  one and its channel file; a preset's versions), `logger_save_preset`,
  `logger_publish` (make one active: the board takes it within 10 minutes)
  and `logger_rollback`. Every change to a preset, from these or the page,
  keeps what it replaced as a version (the last 50). Nothing writes to the
  car.
- **Templates:** the app's saved channel sets, merged both ways on every sync.
- **Time series:** every value of every drive log with its UTC time, one row
  per channel per drive in D1 (`series`), so `list_channels` and
  `channel_series` can follow a channel across every drive, averaged into
  time buckets when long, or as per-drive min, mean and max. Two series are
  worked out where a log has the transmission's own speeds (EGS 0xDA2A):
  `TC_SLIP`, the torque converter's slip (engine speed less input speed,
  rpm), and `GEAR_RATIO` (input over output speed).
- **One name per log:** an installation whose logs sit in a `logs` folder
  sends `logs/<name>` for what the others send as `<name>`; the Worker drops
  the `logs/` from uploads, series and drive history (`appKey`), so a drive
  two installations have is stored and counted once.
- **The logger board** (`firmware/`) uploads its drive logs under `logger/`,
  two files a drive: `<start>.csv` (the fast and medium channels, every
  cycle) and `<start>.sweep.csv` (the slow channels, one row a pass).
  The Worker works out their time series and drive summary itself
  (`src/drive.js`, a port of the app's `series.py` and `history.summarize`),
  both files counting as one drive under the first's name, so they show in
  `drive_history`, `trend` and the series tools without the PC. The app's
  history sync replaces only its own drives, and each PC's sync only its own
  drives and faults (the app sends its PC's name).
  A drive whose log has no clock at all (the board had neither the internet
  nor the car's clock) is dated by its upload less its length, in the car's
  time zone (`TIME_ZONE`, default `America/Chicago`) like the logs' own
  clocks, and marked `start_approx`. A logger drive's row also has the tank
  level and the odometer at its start and end (`tank_start_l`, `tank_end_l`,
  `odometer_start_km`, `odometer_end_km`; each tank half too,
  `tank_left_start`...; the board reads them together at the start, at Park
  and at engine-off), and the rate each channel tier got (`rate_fast`,
  `rate_medium`: reads a second per identifier; `slow_pass_s`; from the
  board's "tier rates" notes), the outside temperature as it began
  (`ambient_c`: the DME's `TEMP_UMG`, else the climate control's or the
  head unit's, the median of its first 2 minutes), the battery sensor's
  capacity and internal resistance (`battery_ah`, `battery_mohm`; a tiring
  battery holds less and its resistance climbs), the battery before the
  engine started (`battery_rest_v`, V: the IBS's `IUIBS` while the DME read
  0 rpm, before its first turn, in a log that began with the ignition on
  and the engine still, which the board writes as its own short file just
  before the drive; else the board's note "battery before start 12.41 V",
  read as it found the car with the engine off and kept through a reset by
  the crank, `drive.js` `notedRest`), and the radiator fan
  (`fan_pct_mean` and `fan_pct_max`, the speed the DME asks for;
  `fan_rpm_max` and `fan_amps_max` from the fan), for trends the warm-only
  Health scores leave out. `POST /api/logger/resummarize` works stored
  drives' rows out again from their files. From the tank fields `src/tanks.js` works
  out each tank of fuel: a new one wherever the level rises 8 litres or more
  between drives (a fill-up), with its miles, gallons and mpg.
  Its fault reads during a drive (`<start>.faults.csv`) go into fault
  history under source `logger`, merged as the app's own reads are: first
  and last seen, reads listing it, present, stored or gone. The board sends
  codes only; the texts come from n63read's table, which the app uploads once
  to `ref/BMW_fault_code_texts.csv` (again when it changes). Each failed
  code's details, read while the car is in P (`<stamp>.details.csv`: the
  odometer the module stored when it first and last set, how often it
  occurred, both replies in hex), go into `fault_details`
  (`faultdetails.js`); with the app's own `first_km`/`last_km` they give
  each fault on the page and in `fault_history` its `first_km`, `last_km`,
  `occurrences`, and `first_date`/`last_date` (`{after, by}`): the drive
  in which the car's odometer passed that reading, or the drives either side
  (`after` null: before the first drive). Where a row has no odometer the
  Worker walks the stored snapshot reply itself (`snapshotKm`, the board's
  walk), so details saved by older firmware still get one. Drive odometers
  that don't fit are left out of the dating (`plausibleOdometers`: the
  longest run in which none goes backwards or further than 250 km/h allows,
  so one misread anywhere can't move every date). A fault with no date has
  no odometer to give: on this car the DSC keeps no snapshot for nearly all
  its codes, a code never confirmed (status `0x20`) has none, and the xDrive
  stores power state but no odometer.
- **Drive health** (`health.js`, the logger page's Health tab at
  `/logger/health`, `healthpage.js`): each drive boiled down per channel
  and compared with that channel's own recent drives, so drift stands out.
  Only samples with the engine fully warm count (coolant `ITKUM` at least
  95 °C and, where it was read, oil `TEMP_OEL`, else `ITOEL`, at least
  90 °C; the setpoint `S_TEMP_KUEHLMITTEL` is never used), and not overrun
  fuel cut (either bank's lambda at 1.5 or more). Each goes into an RPM x
  load cell (RPM 400, 900, 1,500, 2,000, 2,500, 3,000, 4,000, 8,000; load 0,
  20, 35, 50, 70, 100, 400 %). Load is the SAE J1979 calculated load, what
  `ILMAR` reports, worked out from the throttle air flow
  (`MASSENSTROM_DK_BANK1`, both banks) and RPM, because `ILMAR` is read
  only every half minute or so; `ILMAR` where there's no air flow. Per
  channel and cell (`health_summaries`): count, mean, median, p95, min,
  max; the misfire counters as increases and revolutions, compared as a rate
  per 1,000 revolutions (a read that isn't a whole number, or a jump of 20
  or more that the next read undoes, is a bad read and isn't counted; their
  normal band stops at 0). The baseline per channel and cell is the median and
  MAD of the last 10 healthy drives' values (healthy: not left out by hand
  in `health_excluded`, and that channel not alerting in them); each cell
  gets a robust z-score (the spread at least a per-channel floor, so a
  channel that never moves doesn't alert on a hair), and the channel's score
  is the cells' sample-weighted mean (`health_scores`): watch from 2,
  alert from 3, per group in `GROUPS`. A cell needs 10 samples (a counter
  1,000 revolutions) and 3 baseline drives, and a drive 3 minutes of warm
  running. Channels and groups (fueling, ignition and knock, temperatures
  and oil, boost, misfires, electrical) are `CHANNELS` in `health.js`.
  Intake air (`RTANS`) and gearbox oil are scored as their rise over the outside air (the
  nearest `TEMP_UMG`, else the climate control's or the head unit's; no
  outside reading, no score), so a cool night doesn't alert. Two rows are
  one value a drive (`kind: "drive"`): `AMBIENT`, the outside air's average
  over the whole drive, scored against the last 10 drives for its colour but
  context only (never in a drive's level or worst channel; gearbox oil and
  the after-cat models are context too, scored by cell but following the
  driving and the weather more than the car's health), and
  `BATT_REST`, the battery before the start (the drive row's
  `battery_rest_v`, else the ignition-on log just before it, one that went
  nowhere, that caught it and ended within 5 minutes of the drive's start),
  and two from the DME's battery records (read once a drive, below):
  `BATT_START_DIP`, the voltage dip of its last engine start, and
  `BATT_SOC`, the battery's state of charge.
  Worked out as each drive's series arrive (a failure there never fails the
  upload): that drive's summary, then the scores from it on, the 50 drives
  before it seeding the baselines at their stored levels;
  `POST /api/health/rebuild` does every stored drive again.
- **Board** (`boardcmd.js`, the logger page's Board tab at `/logger/board`,
  `boardpage.js`): the board's firmware (running, published, where an
  update is, and what it started after: the reset, and where its tasks
  were when a watchdog or crash caused it, `reset_where`; a build can be
  published from the page, its version read from the image), its card
  (free space, errors, the card's sector retries `disk_*`, files waiting,
  a folder's files), its Wi-Fi networks (up to six, in the order it tries
  them: added from a scan the board makes or by name, moved up or down,
  removed; a password never shown back), its other settings (Access
  token, access point, time zone), the units every logger page shows
  (imperial, the default: °F, mph, miles, psi, gallons, MPG; or metric, the
  car's own; `units.js`, display only and never sent to the board) and
  commands for it: list a folder, delete a file or folder,
  format the card (refused while files wait to upload unless told to
  discard them), upload now, update now (look for firmware at once and
  install it as soon as the board isn't logging), restart, scan for Wi-Fi
  networks (the networks come to `POST /api/logger/wifi-scan`). A command waits
  in `board_commands` until the board's next check-in; every reply carries
  the oldest one it hasn't done (`cmd_id`, `cmd`, `cmd_arg` in hex), and
  the board says the last one it finished and how (`cmd_done`, `cmd_ok`,
  `cmd_result`) and why the next waits (`cmd_next`, `cmd_next_why`). It
  keeps the last one done in its flash, so none runs twice, and deletes,
  formats and restarts only between drives. A command can be taken back
  until the board starts it. Only a person's login sends one.
- **Cloudflare Access** guards the whole hostname, and the Worker checks the
  Access token itself on every request, so it fails closed if Access is
  missing or misconfigured. The app signs in with an Access service token;
  you and MCP portals sign in with your Access login. A token the Worker
  refuses on `/mcp` gets a 401 naming Access's resource metadata
  (`WWW-Authenticate: Bearer ... resource_metadata=...`), so an MCP client
  signs in again or refreshes; elsewhere a 403. A token signed with a key the
  Worker hasn't cached fetches Access's keys again (at most every 5 minutes),
  and expiry allows a minute's clock difference.
- **The logger board's token** (`boardsettings.js` `boardRole`) is pinned:
  the first service token to check in when none is known becomes the board's
  (D1 `board_identity`), and only the board checks in. It may do the board's
  work and nothing else: check in, `PUT /api/files/logger/<name>`, and `GET`
  its channels, check list and firmware; anything else is a 403, so a token
  taken from the board can't read the drives, change presets, overwrite the
  app's files or publish firmware. A new token from the page becomes the
  board's only when the board checks in with it and says it has the change;
  the old one is then refused everywhere (`board_tokens`). Revoke a leaked
  token in Access too: the change that replaces it reaches the board over
  that token, so whoever holds it sees the new one.
- **Firmware** is published by a person's login, or by a service token named
  in `FIRMWARE_PUBLISHERS` (the app's, which `publish_firmware.py` uses).

Plain JavaScript, no packages: `src/worker.js`, `src/drive.js` and the modules beside them. Tests run
on Node 24: `node --test "cloud/test/*.test.mjs"` (from the repo root).
`cloud/test/parity` holds two logs and what the Python code makes of them;
both test suites check against it, so the port can't drift. After changing
a summary or the series on purpose: `python tests/test_cloud_parity.py`.

## What it holds

Everything the app logs: drive logs with GPS positions, fault lists with the
VIN where a module reports it, and the summaries. The bucket and database are
private to your account; only requests that pass Access reach them.

## Deploy

You need Node.js and a Cloudflare account with a Zero Trust organization.
Run these in `cloud/`; nothing here is created until you run it.

1. **Storage.**

   ```sh
   npx wrangler login
   npx wrangler r2 bucket create n63read-logs
   npx wrangler d1 create n63read
   ```

   Copy `wrangler.example.jsonc` to `wrangler.jsonc` (git ignores it) and
   put the D1 database ID in it. The tables are made on first use.

2. **Worker.**

   ```sh
   npx wrangler deploy
   ```

   It answers at `https://n63read-cloud.<your-subdomain>.workers.dev`, but
   refuses everything until Access is set up.

3. **Access.** In the Cloudflare dashboard, *Zero Trust > Access >
   Applications > Add an application > Self-hosted*:
   - Domain: the Worker's hostname (or a custom domain routed to it).
   - Policy 1, *Allow*: your email (or your identity provider group).
   - Policy 2, *Service Auth*: a service token made for the app
     (*Access > Service credentials > Service tokens > Create*). Copy its
     client ID and secret; the secret is shown once.
   - *Advanced settings*: turn on **Managed OAuth**, so MCP clients and portals
     can sign in through Access without a browser cookie.
   - Copy the application's *Application Audience (AUD) tag*.

   Then give the Worker the audience and your team domain:

   ```sh
   npx wrangler secret put ACCESS_AUD           # the AUD tag
   npx wrangler secret put ACCESS_TEAM_DOMAIN   # https://<team>.cloudflareaccess.com
   ```

   For the logger board's firmware, name the app's service token as one that
   may publish it (`vars` in `wrangler.jsonc`, comma-separated client IDs):
   `"FIRMWARE_PUBLISHERS": "<app client ID>.access"`. The board needs a
   service token of its own, never the app's.

4. **The app.** *Settings > Cloud*: the Worker URL, the service token's
   client ID and secret, *Save*, then *Sync now*. Or from the CLI:

   ```sh
   n63read sync --url https://n63read-cloud.<sub>.workers.dev --client-id <ID> --client-secret <SECRET>
   ```

   The secret is kept encrypted for your Windows user. With *Upload logs
   automatically* on, the app uploads after each log and fault read and every
   ten minutes, so anything logged offline goes up once the PC is online.

5. **Claude.** Add `https://<worker host>/mcp` to your MCP server portal
   (*Zero Trust > Access controls > MCP Portals > MCP servers*, OAuth
   credentials *Automatic*), or to any
   MCP client that can log in through Access. The tools then read the cloud
   copy, with or without the laptop.

### Deploying from CI

Once it's set up, a push to `main` that changes `cloud/` deploys it: the
`deploy-cloud` job in `.github/workflows/build.yml`, after the `cloud` tests
pass. It installs the `wrangler` pinned in `package-lock.json` and builds its
configuration from secrets (`deploy-config.mjs`; keep it in step with
`wrangler.example.jsonc`). It records the running version and the D1 Time
Travel bookmark in the run's summary, deploys, and then checks:

- a request with no login gets no data (Access's login redirect, or a 403);
- the deploy check's token gets a 200 from `GET /api/status`, from the
  version just deployed, with D1 and R2 answering.

If either check fails it rolls back to the version recorded first. Restoring
D1 to the bookmark is never automatic, because it throws away whatever was
uploaded since: `npx wrangler d1 time-travel restore n63read --bookmark=<it>`.

Setup, once:

1. A Cloudflare API token (*My Profile > API Tokens > Create Custom Token*)
   for this account only: *Workers Scripts: Edit*, *D1: Read* and *Account
   Settings: Read*, plus *Zone: Workers Routes: Edit* on the Worker's zone.
   Give it an expiry date.
2. A service token for the deploy check (*Access > Service credentials >
   Service tokens*), added to the application's *Service Auth* policy. The
   Worker lets it ask `GET /api/status` and nothing else (`CI_CLIENTS`). It
   is checked before the board's token, so it can never become the board's.
3. A GitHub environment `production` (*Settings > Environments*), with
   deployments limited to the `main` branch, holding these secrets.
   Secrets, not variables, so GitHub masks them in the public logs:
   `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `D1_DATABASE_ID`,
   `WORKER_HOSTNAME` (the custom domain), `FIRMWARE_PUBLISHERS` (as in
   `wrangler.jsonc`), `CI_CLIENTS` (the deploy check token's client ID,
   ending `.access`), `CI_ACCESS_CLIENT_ID` and `CI_ACCESS_CLIENT_SECRET`.

A schema change must stay readable by the version before it: add tables and
columns, never rename or drop them in the same deploy, so a rollback still
works.

## API

All requests need an Access token (a login, or the service token headers
`CF-Access-Client-Id` and `CF-Access-Client-Secret`).

| Request | Does |
|---|---|
| `PUT /api/files/<path>` | store a log (CSV body); replies with its size and SHA-256. Under `logger/`, a drive log also gets its series and drive row, and the reply says so: `processed`, `channels`, `approx_time` (no Clock), `drive` (start, minutes, km), or `processed: false` and a `reason`. If D1 fails for a moment while it's taken in, a 503 (the file is stored; the board sends it again). A sweep file's series go in a few hundred KB a statement, 250 ms apart; their units come from `channel_units` (each channel's unit as the app sent it), and their newest values are brought up to date later (`GET /api/logger/values`), so the upload reads nothing across the other drives. A `logger/…faults.csv` goes into fault history instead: `fault_reads` applied, `modules`, `present`, `stored`; a `logger/…details.csv` into fault details: `details`, `with_km` |
| `GET /api/files` | list stored files: key, size, SHA-256, upload time |
| `GET /api/files/<path>` | the file back |
| `PUT /api/history` | replace one installation's summaries: `{"source": "<PC name>", "drives": [...], "faults": [...]}`. Only that source's drives and faults are replaced; other PCs', the board's (`logger/`) and those from apps that send no source (kept as `legacy`) stay. History lists a log once and each fault as the installation that saw it last has it |
| `PUT /api/series/<path>` | replace one drive's values: `{"start", "approx", "chunks": [{"name", "unit", "t0", "t1", "n", "min", "max", "mean", "data"}]}` |
| `GET /api/series` | channels; `?channel=X` its series (`start`, `end`, `points`), `&by_drive=1` per-drive stats |
| `GET /api/templates` | the templates, deleted ones marked |
| `PUT /api/templates` | apply changes: `{"changes": [{"name": ..., "channels": [...] or null}]}` |
| `POST /api/logger/heartbeat` | the logger board's check-in (its token only; `cmd_done`, `cmd_ok`, `cmd_result`, `cmd_next`, `cmd_next_why`: its commands, above), at power-on (`"event": "boot"`) and every 10 s while it has Wi-Fi: a JSON object (`boot`, `reset`, `state`: waiting for link, searching, logging or parked; `speed_kmh`, `rpm`, `gear`, `battery_v`, `coolant_c`, `oil_c`, `lat`, `lon`, `faults`, `fault_codes` (when they change), `pending`, `oldest_pending_min`, `up_tries`, `up_failed`, `up_error`, `card_errors`, ...) of at most 4 KB, kept 30 days. Replies `sweep`: the full channel sweep the board should run (its id), or null; a settings change; and the next command (`cmd_id`, `cmd`, `cmd_arg`) |
| `POST /api/logger/heartbeats` | check-ins the board kept while it had no Wi-Fi: `{"beats": [...]}`, at most 200 and 64 KB. Each is filed under its own `clock`; one without a clock, older than 30 days or already stored is skipped. Replies `stored`, `skipped` |
| `GET`, `PUT`, `DELETE /api/logger/settings` | the logger board's settings (boardsettings.js): GET what its last check-in says it has (networks, `wifi_slots` in the order it tries them, the start of its token's id, `settings_version`), the change waiting (its keys, and the networks' names and order it sets) or how the last went; PUT `{key: value}` (`wifi_ssid`, `wifi_pass`, `wifi2_ssid` ... `wifi6_ssid`, `wifi6_pass`, `wifi_order` like `3,1,2`, `ap_pass`, `access_id` with `access_secret`, `tz`; "" clears; past the first two networks, or the first cleared, only for a board whose check-ins carry `wifi_slots`) for its next check-in, a person's Access login only; DELETE takes it back. The check-in's reply carries it (`settings_version`, `set_<key>` in hex) until the board says it has it (`settings_version`) or refused it (`settings_failed`, `settings_error`); then the values are dropped. None is ever returned |
| `GET /api/logger` | whether the board is on (a check-in in the last 30 s), its last check-in (with `fault_list`: its `fault_codes`, or its power-on's newest, with each code's module and text, and where known `first_km`, `last_km`, `occurrences`, `first_date`, `last_date`), each power-on in the last `?hours=` (default 24): first and last check-in, why it booted, top speed, hottest coolant and oil, check-ins kept offline, and `wifi_note`, the board's last word on why Wi-Fi wouldn't join (the logger page shows the last check-in's); and `last_drive`: the last logger drive's rate per tier |
| `GET /api/logger/tanks` | `{"tanks": [...]}`, oldest first: each tank's first and last drive, drives, litres added, level at its start and now, km and miles, litres and gallons (`fuel_from`: the fuel flow, else the level's fall), mpg and l/100 km; the last is `open`, the first may be `partial` |
| `PUT /api/logger/firmware?version=V` | publish the logger's firmware for updates over the air (`firmware/tools/publish_firmware.py`, or the Board tab): an ESP32 app image of at most 6 MB holding `V` (the version built into it: the board installs any version not its own, so one built as another would be installed again and again), `V` not "dev"; a person's login or a token in `FIRMWARE_PUBLISHERS` only. One build is kept; replies with its manifest |
| `GET /logger/board` | the Board tab: the board's firmware and card, a folder browser on the card, its Wi-Fi and settings, the display units, and its commands |
| `GET`, `PUT /api/logger/display` | the units the logger pages show (units.js): `{units}`, `imperial` (the default) or `metric`; PUT `{units}`, a person's Access login only. One choice for every page and visitor, filled into each page as it's served; the logs, scores and MCP tools keep the car's units |
| `GET`, `POST`, `DELETE /api/logger/commands` | the board's commands (`boardcmd.js`): GET `{"kinds", "commands"}`, newest first (`?limit=`, default 20, up to 50; each with `state`: waiting, sent, done, failed or cancelled; `result`; a list's `listing`); POST `{"kind", "path"}` (`list`, `delete`), `{"kind": "format", "discard"}`, or `upload`, `update`, `restart`, a person's login only (the same one still waiting is returned); DELETE `?id=` takes one back |
| `POST /api/logger/card` | a folder's listing from the board (its token only): `{"id", "path", "count", "entries": [[name, bytes, is folder]], "card": {"type", "size_mb", "used_mb"}}`, at most 200 entries, kept with its list command |
| `POST /api/logger/wifi-scan` | a Wi-Fi scan from the board (its token only): `{"id", "networks": [[ssid, dBm, channel, open]]}`, at most 40, kept with its scan command (`scan` in `GET /api/logger/commands`) |
| `GET /api/logger/firmware` | the manifest: `{"version", "sha256", "size", "uploaded"}` (404 when nothing is published); also in `GET /api/logger` as `firmware` |
| `GET /api/logger/firmware.bin` | the published image |
| `POST /api/logger/sweep` | ask for a full channel sweep on the next drive (`sweep.js`): the board asks every catalog identifier once, as the app's Check car now does. Replies `{"pending": {"id", "requested", ...}, "created"}`; one already waiting is kept |
| `GET /api/logger/sweep` | `{"pending", "last"}`: the one waiting or under way (`seen`, `next`, `of`: how far the board got; `silent`: modules it skipped; `counts`), and the last one done (`done`, `counts`, `newly_ok`); also in `GET /api/logger` as `sweep` |
| `DELETE /api/logger/sweep` | cancel the waiting one: `{"cancelled": id or null}` |
| `GET /api/logger/check-list` | the board's sweep list: `module,did,size,exact`, each catalog identifier once with the reply size its layout needs |
| `POST /api/logger/resummarize` | work the logger's drive rows out again from their stored files (after the summary learns something), five a request: `{"done": [{"file", "start"}], "next"}`; send `?after=<next>` until `next` is null. Drives with series but no row (an upload that failed part way) get theirs |
| `POST /api/logger/reingest?key=logger/<file>.csv` | take a logger drive log (or `.faults.csv`) already in R2 in again, as if just uploaded: its series, the drive's row and its health. 404 if it isn't in R2 |
| `GET /logger` | the logger page: the car from the board's last check-in (state, speed, coolant and oil, warning above 115 and 140 °C, its position on a map; refreshed every 10 s), each tank since its fill-up, the full channel sweep (ask for one, with a warning; how far it got; which modules didn't answer; the last one), and every channel the board can decode, what the car answers, a tier for each, presets, each channel's newest stored value (flagged when it looks wrong: `values.js` `oddValue`, a raw value at its type's limit such as 0xFFFF, or one no car could have for its unit such as -273 °C), and the rates the selection should get (`estimate.js`: a model of the board's scheduler fitted to a real drive, using the batch sizes and answer times from its last check-in) |
| `PUT /api/logger/catalog` | the app's channel catalog (`n63read loggerchannels.catalog_payload`): `{"columns", "rows", "answers", "modules", "defaults"}`. Answers merge with the stored ones (an identifier that answered "ok" stays "ok"); the first one makes the preset "Default" (`defaults`, everything else slow) and makes it active |
| `GET /api/logger/catalog` | the stored catalog |
| `GET /api/logger/presets` | `{"active", "presets": [{"name", "rest", "tiers", "updated"}], "file": {"preset", "etag", "counts"}}`. `tiers` is `{channel: tier}` (fast, medium, slow, drive, daily, weekly, monthly, off); `rest` ("slow" or "off") is the tier of every channel not named that the car answers, except that the tire blocks (`DSC_RDC_MESSDATENBLOCK_1`-`4`), tank level and odometer (`logger.js` `PER_DRIVE`) are read at least once a drive unless named off |
| `PUT /api/logger/presets` | `{"changes": [{"name", "rest", "tiers"} or {"name", "deleted": true}], "active": name}`, both optional; the active preset can't be deleted. Each preset changed or deleted keeps what it was as a version (MCP `logger_presets`, `logger_rollback`) |
| `GET /api/logger/channels` | the board's `channels.csv` from the active preset, with an `ETag` (`If-None-Match` gets a 304) and `X-Preset`. Whatever the preset says: an identifier its module said it hasn't (refused with 0x31 in a check or a drive: `absent` in the catalog's answers) or one that misdecodes on this car (`logger.js` `UNDECODABLE`: the airbag module's `_IMU_WERTE`) is off, and what the board's own logic reads (`BOARD_NEEDS`: the selector, engine speed, speed, `ITKUM`, `IUIBS`) is at least medium, and the DME's battery records (`DME_BZEDIAG_*`, n63read's `DME_BATTERY` catalog: each start's voltage dip, the charge and its history, the current drawn parked, the ageing) at least once a drive, answered yet or not (`BOARD_NEEDS_RE`) |
| `GET /api/logger/values` | each channel's newest stored value: `{"columns": ["t", "value", "n", "lo", "hi", "drives", "rises"], "values": {channel: [...]}}`, when (UTC seconds), the value, its count, min and max over every stored drive, how many drives, and `rises` (1: in three drives or more, it went up and never down, point to point within a drive or from one drive to the next: an odometer, a counter). The logger page filters on it ("Only goes up") and on min = max in two drives or more ("Never changed"), leaving out what the board, the tanks, fault dates and Health read (`logger.js` `valueKept`: `PER_DRIVE`, `BOARD_NEEDS`, health.js `NEEDED`, the odometers). Rows are worked out again when the rule changes (`values_rule`). Kept in `channel_values`, a drive's channels marked when its series are stored (`values_dirty`) and brought up to date 150 at a time on each board check-in and each read of this (bringing them all up to date in the upload read half a million rows for a sweep file and D1 refused everything for seconds), from each piece's first and last value and whether it falls (`series` v0, v1, falls), not its JSON |
| `POST /api/logger/values/backfill` | fill in v0, v1 and falls for pieces stored before them, 4,000 a request: `{"done", "next"}`; send `?after=<next>` until `next` is null (meanwhile those pieces are read from their JSON) |
| `GET /logger/health` | the Health tab: a heatmap of every drive's health scores (channels by group down the side, drives along the bottom; filters by group, dates and flagged channels), and for a channel and drive its value across drives with the normal band and the other bank's (or matching cylinder's) beside it, the drive's RPM x load cells against the baseline, and the drive's raw values at its longest time in a cell; a drive can be left out of the baselines |
| `GET /api/health` | the scores: `groups` (with `watch` and `alert`), `channels`, `drives` (oldest first: `start`, `warm_min`, `overall`, `level` 0-2, `excluded`), `scores` (`{channel: [[score, cells, value, low, high] or null per drive]}`) and `settings`; `?from=`, `?to=` (dates) narrow the drives |
| `GET /api/health/tires` | the tire pressure flags (`tires.js`; the Health tab's Tires card, MCP `tire_status`): each day's first logger drive is the cold reading, each sensor's first pressure (`DSC_RDC_MESSDATENBLOCK_1-4.LETZTER_REIFENDRUCKWERT`) brought to 20 °C with the temperature beside it, against the pressure the car wants for that wheel (`SOLLDRUCK`; 2.62/2.9 bar, 38/42 psi, where it hasn't said; the wheel from `RAD_POSITION_NR`, 0 front left to 3 rear right). `low`: the latest 0.207 bar (3 psi) or more under; `losing`: since it was last pumped up (a rise of 0.1 bar), over the last 42 days with 4 days' readings over 7 days at least, falling 0.05 bar a week faster than the other three's median (which fall together with the weather). Read from the stored series, so every drive already uploaded counts |
| `GET /api/health/cell?drive=&channel=` | one drive and channel: each RPM x load cell's seconds, revolutions, longest visits (UTC), value, baseline median, spread, z and samples (and the cell's mean, median, p95, min and max) |
| `POST /api/health/exclude` | `{"drive", "excluded"}`: leave a drive out of the baselines (or let it back in) and score every drive again; a person's login only |
| `POST /api/health/rebuild` | summarize stored drives again from their series, three a request, then score them all: `{"done", "next"}`; send `?after=<next>` until `next` is null; a person's login only |
| `POST /mcp` | MCP (JSON-RPC 2.0, streamable HTTP with JSON replies) |
| `GET /api/status` | who you're signed in as, the Worker `version` serving it, and whether `d1` (its tables made or brought up to date) and `r2` answer; a 503 if either doesn't. The only route the deploy check's token (`CI_CLIENTS`) may ask |

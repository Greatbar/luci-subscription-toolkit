# LuCI Subscription Toolkit — v0.8.5

An independent LuCI extension for subscription management and VLESS measurements.
Checks installed Podkop/sing-box capabilities; unknown versions do not block operations. This is not an official Podkop product and is
not affiliated with its maintainers. [Русский](README.ru.md).

[Install the APK](#install) · [Changelog](CHANGELOG.md) · [Policy, deadlines and history in v0.2.0](docs/V0.2.0.md)

## Features

- Preferred server and reserve priorities keyed by stable IDs. Fast recovery checks saved reserves before refreshing the subscription.
- Minute monitoring with optional 15-second checks, latency switching and guarded failback.
- Bounded hourly HTTPS sample/switch history with 24h, 7d and 30d SVG charts.
- Preserve independent native Podkop Proxy, VPN, Exclusion and Block sections and their DNS/routes.
- Serialized scheduled fetch/due with bounded priority waits; clock-jump-safe minute health.

- Fetch a validated subscription candidate without switching MAIN; apply separately.
- Stable node IDs, selected-node persistence, candidate validation and rollback.
- Preserve user domains and independent settings during apply and rollback.
- Finite cron jobs for fetch, health and deferred apply. No permanent controller.
  Automation starts disabled; normal apply defaults to manual confirmation.
- Batch HTTPS latency, bounded throughput and strict Telegram Web checks using
  one temporary sing-box process. Up to eight light probes run concurrently;
  throughput probes run sequentially without fixed pauses between servers.
  Measurements do not switch MAIN. Full 4 MiB downloads below 0.5 seconds remain
  numeric and are marked as short samples.
- Private subscription URL and state. Public RPC excludes URLs, server addresses,
  UUIDs and keys. The saved URL is visible to users who can edit Toolkit settings.
  The URL is stored outside the shared LuCI UCI queue.

## After updating

If a previous version staged a subscription update under the old identity rules, click **Проверить подписку** again. The current configuration stays active until the new list is applied.

Reload open LuCI tabs after installing the package. A tab still running 0.6.0-r1 can show a single extended measurement as one of three samples. If a previous manual switch failed, check the preferred server and select the intended server again if necessary. Older isolated results lack the resolver settings and are marked stale until the next test. Changing the Bootstrap DNS address or port also requires fresh measurements.

Each subscription source may return up to 2 MiB. A larger HTTP 200 response cancels the prepared update and stops further attempts for that source. The active configuration stays in place.

## Compatibility

On an AX6S running OpenWrt 25.12.6, Podkop 0.7.24 and sing-box 1.14.6,
we tested a subscription update with duplicate display names and the upgrade
to `0.8.5-r2`. We observed automatic failover on this router. Rollback was
tested only in the lab.

An earlier overnight update on an AX6S running OpenWrt 25.12.5, Podkop 0.7.22
and sing-box 1.14.2 updated five profiles and retained the active choices and
independent routing. Podkop 0.7.14 / sing-box 1.12.17 was tested only in Docker.
Successful control probes do not certify individual applications or other builds.

Unknown OpenWrt, Podkop and sing-box versions produce a diagnostic warning, not
a global prohibition. Package dependencies do not pin Podkop/sing-box versions.
LuCI reports prerequisites separately for fetch, monitoring, Selector, switching,
apply, rollback, recovery and measurements. These are preliminary checks, not
certification of an arbitrary device or build.

HTTPS downloads are parsed and saved privately as `/etc/podkop-tools/download.json`
even if native staging is unavailable. Staging failures have their own diagnostic;
a previous pending candidate is removed rather than reused as fresh data.
Apply/rollback retain native staging, `sing-box check`, route/ownership/conflict
validation and checksummed backups. Only implementation/version allowlisting is
removed. Switching to an accepted recovery server does not need the generator;
changing its endpoint uses the full apply transaction.

The internal generator contract was compared for Podkop 0.7.14 and 0.7.22. See
[the operation matrix and test limits](docs/COMPATIBILITY.md). Docker userspace
checks do not certify OpenWrt 25.12.2 on ARM hardware. The addon does not replace
sing-box, upgrade dependencies or firmware. Particular profiles may need optional
build capabilities such as uTLS/Reality.

Toolkit reads Xray JSON objects or arrays and plain or Base64-encoded VLESS
link lists. It accepts both legacy `settings.vnext` and flat VLESS settings.
Compatible profiles use TCP (including RAW), gRPC or supported WebSocket options
with TLS or Reality. Provider inbounds, DNS and routing are never imported.
Strict Hysteria 2 JSON profiles require a native generator and sing-box built
with `with_quic`. Staging verifies the exact generated output. XHTTP and VLESS
encryption stay outside MAIN. See the [offline profile lab](docs/COMPATIBILITY.md).
Toolkit does not install Xray-core. New profiles with FinalMask are skipped.
For an existing, uniquely named profile in the same subscription, a single TCP
fragment rule in a TCP or gRPC `vnext` profile retains the previous connection
without fragmentation. The report counts these connections. Check their reachability
before applying changes.

Use plain display names. Toolkit skips VLESS entries whose name contains a
connection URL or a UUID. Older names with those values are hidden in the
server list, history and uptime reports. The private configuration stays intact.

## Managed and independent sections

Toolkit manages MAIN's subscription profiles. Podkop's other sections retain
their own configuration, including a previously linked `antigravity` section.

User domains, ports and independent resolver settings are retained from current
UCI, including edits made after apply when rolling back. Native baseline/candidate
generation compares independent routes/DNS/local rulesets before live writes.
Duplicate tags, changed independent profiles or changed targets of direct member
references block mutation; references to the stable MAIN group are supported.
Specialized personal routing/resolvers remain normal Podkop configuration.

## Build from public sources

Requirements: Linux x86_64, Python ≥3.12, Node.js ≥20 and fakeroot; Python <3.14
also needs `zstd`. Downloads are hash-pinned in `tools/sources.lock.json`.
APK building does not require Docker, a router, a private subscription or FlowPilot.

```sh
python3 tools/prepare.py
python3 -B tools/prepublish.py
python3 tests/reproducibility.py
```

Outputs in `dist/`: `luci-app-subscription-toolkit-0.8.5-r2.apk`,
`luci-subscription-toolkit-0.8.5-r2-source.tar.gz` and `SHA256SUMS`.
The builder normalizes timestamps/permissions and verifies root ownership. The
APK is unsigned. For an OpenWrt SDK build, place this directory in
`package/luci-app-subscription-toolkit`, then run
`make package/luci-app-subscription-toolkit/compile V=s`.

## Install

The release APK targets OpenWrt with the `apk` package manager. Check that LuCI,
Podkop, sing-box and the other [dependencies](Makefile) are available. Back up
your configuration first. The old `luci-app-podkop-tools` package and this
package cannot coexist because they share internal files.

Download `luci-app-subscription-toolkit-0.8.5-r2.apk` and `SHA256SUMS`
from **Releases → v0.8.5 → Assets** on GitHub. Copy the APK to `/tmp` on
the router. Connect to the router over SSH and run

```sh
sha256sum /tmp/luci-app-subscription-toolkit-0.8.5-r2.apk
```

Compare the result with the APK entry in `SHA256SUMS`. Stop if they differ.
The APK is unsigned, so installation from a trusted source requires
`--allow-untrusted`.

```sh
apk add --allow-untrusted /tmp/luci-app-subscription-toolkit-0.8.5-r2.apk
```

Refresh LuCI with Ctrl+F5. Open **Services → Subscription Toolkit: подписка и
скорость → Настройки**. On a new installation, save your subscription URL,
then click **Проверить подписку** on the **Серверы** tab. Review the list
before applying it. Automation starts disabled and application is manual by
default. The interface is in Russian.

## Active-node uptime

Open **Аптайм серверов** on the Servers page. The report defaults to the
current calendar month in the browser's time zone and supports a date range
within the last 180 days. A reserve appears only for intervals when it was
selected for MAIN. The current preferred node is always shown.

Availability is estimated from control probes while a node is selected.
The percentage excludes time with no probe result. The report separately
shows time when observations could not establish which node was in use.
This includes gaps before collection began and long gaps between observations.

New observations are buffered in RAM. With monitoring enabled, the existing
six-hour maintenance job saves compressed history and totals for completed
UTC days on the router, capped at 2 MiB in total. Older data can expire before 180 days when space is needed, and a
reboot can discard observations made since the last snapshot.

## Configure a subscription

After checking a subscription, open **Подходит … из …** in the summary to see
per-source format, compatible connections and rejection counts. Identical
connections count once in source order. A JSON profile may contain several
outbounds. Direct, blocking and DNS outbounds are ignored. If a feed contains
no compatible connection, Toolkit blocks staging and keeps the existing list.

**Какие записи пропущены?** groups skipped records by protocol and reason.
Records are numbered from one, ignoring comments and blank lines in link lists.
In JSON the number after the dot is the outbound position. Details cover up
to 256 skipped connections per source. Totals include all records. The next
download, changing sources or rebooting clears the report from RAM.

Each source can contain up to 256 input entries. The combined list can contain
up to 128 distinct compatible servers. If either limit is exceeded, Toolkit
stops the refresh, reports the limit, invalidates the pending version and keeps the active list.

The Servers page refreshes public status without importing or applying changes.
During a check or an apply, the subscription card shows the current step,
elapsed time and an activity bar. Reopening the page restores the current step.
Manual checks can wait up to 90 seconds for another task. The initiating tab
waits for its own completion receipt and reports duplicate requests separately.
RPC clients using `fetch` with a `token` must generate a fresh 64-character
lowercase hexadecimal value for each request and pass it to `status`.
Reusing a token can return an earlier receipt. Tokenless requests remain supported.
On a working reserve the background refresh gets up to 45 seconds for downloading
and staging both configurations. If staging times out, retry with **Проверить подписку**.
The check panel and the Check button on each server card run the selected
diagnostics. Switch between cards and a compact table. Filter by subscription,
name, alias, availability, country marker or favorites. The country marker comes
from the flag or code in the server name. Pinning the active row affects display only.
Favorites, aliases and group exclusions are local to the browser profile and
keyed by server ID. Tabs share updates while local storage is available.
Reselect the source if its members change. Individual checks and automatic routing remain independent.

Use the checkboxes to compare two servers. **Переключиться** switches traffic and makes the server preferred.
**Сделать предпочтительным** marks the server shown as active as preferred.
If automatic selection has switched servers in the meantime, traffic returns to the selected server.
Explicit selections survive filtering.
Review hidden and excluded rows and the traffic limit before starting. The top-three
action selects up to three profiles with the lowest fresh isolated HTTPS latency
and prepares a speed test. Start it explicitly. Retry sends only failed probe kinds
to the affected servers. A speed retry skipped during cooldown remains available for manual retry.
Server cards show latency and speed, sharing a timestamp when the last successes coincide.
Open the server dialog, table or comparison for Telegram Web or the configured service
through that server. The separate Telegram card above the list tests access from the router.
An HTTP 403 under speed means the download endpoint refused the request. The server may still be reachable.
In a combined multi-server batch,
two transport failures before any HTTP response on different URLs skip that
server's speed download. This leaves its cooldown and last reading intact.
A separate speed test or single-server check still attempts the download.

Free workers can start more light probes while
slower requests are running. Before refilling the queue the router rechecks
available memory and pending control or priority work. It allows up to eight workers at 64 MiB or more, four at
40–64 MiB and two at 32–40 MiB. Below 32 MiB it rejects new batches and processes
an existing light queue one request at a time. Speed probes remain sequential.
A long queue of slow servers may reach the 210-second dispatch deadline.
Stop cancels further dispatch and waits for
active probes to clean up. A speed check starts with the current per-server traffic cap.
Different servers run without a fixed pause; repeated speed probes of the same stable ID
within 60 seconds are skipped with an explicit cooldown result. A busy backend
rejects the batch rather than silently losing it. Latency, speed and Telegram Web
availability remain independent; stale measurements are marked. Technical data
is in the server dialog. Pending candidates are excluded from this panel.

1. Enter an HTTPS subscription URL in settings. An empty replacement field keeps
   the existing URL. Redirects and URL userinfo are rejected; TLS is verified.
2. Fetch the subscription. This validates a candidate without applying MAIN.
3. In manual mode, confirm the exact candidate shown in LuCI. LuCI refreshes it before asking for
   confirmation when it is more than five minutes old. The router checks the
   approved snapshot and chosen profile before applying. The scheduled window
   and the original `task apply` command download the source again.
4. Enable automation explicitly. Defaults: fetch every 6 hours, health every
   minute, candidate TTL 12 hours, window deferral 6 hours and maximum change
   series delay 24 hours. Choose scheduled application to update without a prompt.
   The scheduler checks every five minutes during the configured hour in router
   time, with at least 24 hours between full applications. When automation is
   enabled, writing the schedule starts cron if enabled at boot but idle.

An apply requiring reload can interrupt connections. Removing the selected node
requires a verified fallback. If all candidates fail, MAIN remains unchanged;
there is no automatic DIRECT fallback for PROXY. Recovery defaults to three
consecutive failed HTTPS probes covering at least two minutes, followed by a
confirmation probe. A gap over 90 seconds breaks the failure streak. After
confirmation, the router refreshes the subscription and checks a changed profile
for the current ID first. It then tries the preferred server and configured
reserves in order. Automatic latency ranking applies to the remaining candidates.
Recovery verifies each candidate before switching.

### Fast recovery and outage history

Enable automation, recovery and **Быстрое восстановление** (`fast_recovery`,
off by default). Cron checks the active route at seconds 15, 30 and 45
in addition to the normal minute check. This costs three more HTTPS requests
per minute. The regular failure thresholds are retained for use when disabled.

Fast recovery requires three consecutive failures over roughly 30 seconds
followed by an independent test of the active profile in a temporary sing-box
instance. A success or an inconclusive observation breaks the streak. The
router checks up to two eligible saved reserves before fetching the subscription.
A verified saved reserve only requires a Selector switch. If neither works,
normal recovery continues. The 30–60 second target assumes an available
worker and a working reserve. Lock contention, internet outages or a required
profile update can take longer.

**История → Обрывы** shows the last 16 confirmed outages since boot, with
first failure, confirmation, recovery or switch times. At confirmation the
router checks WAN and makes one extra GET to the health URL without an
explicit proxy. System routing rules still apply. The DNS result comes from
that request and stays unknown for numeric addresses or inconclusive results.
The observations help compare the router and VPN paths. They cannot establish
a provider outage. The log omits addresses and response bodies. Reading it
does not launch new probes.

### Recommendations and scheduled selection

In the summary, **Проверить** tests latency and the configured HTTPS service
on the active server. The ≈ symbol marks a short speed sample. The HTTPS delay
comes from a control probe within the last ten minutes. When absent, a fresh
server measurement is labelled **Задержка**. Open **Замеры** for
batch options and channel diagnostics. A server card runs the selected tests.

**Почему выбран?** shows the last confirmed choice and its time when known.
An external change is dated when observed. After a confirmed daily switch,
the summary compares estimated transfer time for 1 MiB using the two finalists'
repeat measurements, including latency. Opening the report also requests
the active server's seven-day HTTPS success rate, sample count and coverage.
The summary keeps the result for up to five minutes. Scheduled selection reads
candidate history independently of the report.

**Сравнить результаты** compares the winner, runner-up and active server when
measurements are available. **Итоги автовыбора** under **Почему выбран?** shows the last daily survey,
including finalist measurements, thresholds, confirmation and decision.
The report is marked stale after a day or when settings or profiles change.
Starting a new survey replaces it. A reboot or measurement reset clears it
without restoring the daily allowance.

Run a complete latency test on all servers to see a recommendation. When speed
is selected, the ranking estimates the time to transfer 1 MiB including latency.
A selected service check must pass. Excluded and incomplete results are skipped.
**Сравнить результаты** groups skipped servers by reason, counting each once.
The leader shows separate sample counts for latency and speed. The ≈ symbol
marks a short download used in the estimate.
The ranking uses the upper quartile of latency and lower quartile of throughput
from up to five recent comparable readings. A single sample cannot show variation.
Recommendations expire within 15 minutes. Only an explicit click on the switch
button changes the active server from this result.

The dashboard's automatic server selection is optional. It compares recent
HTTPS latency on the same endpoint and can use a saved speed measurement as a
tiebreaker. Enable **Учитывать скорость при автовыборе** in Settings to use
fresh latency and throughput to estimate the transfer time for 1 MiB. The
default mode checks the active server and one eligible candidate at a time. Every
30 minutes at most, the pair of speed checks uses up to 4 MiB per server.
If a candidate fails the HTTPS control check, the router checks another
candidate on the next eligible tick while keeping the download allowance.
For a daily survey, also enable **Проверять все разрешённые серверы**.
The router checks all eligible profiles in small groups. It uses the results
to find the highest ranked candidate that clears the improvement thresholds
on both the aggregate and the latest measurements. The report shows how many
higher ranked candidates missed a threshold. Only this finalist and the active
server are retested. A failed confirmation keeps the current server active.
An excluded active profile suspends the survey. Downloads are limited to 1, 2 or
4 MiB each, subject to the lower common download cap. With 26 eligible servers
at 4 MiB per download, the daily maximum is 112 MiB excluding protocol overhead.
An interrupted survey cannot restart after a reboot on the same day. If the
configured window closes before confirmation, the current server stays active.

Automatic checks use applied settings. The dashboard shows why a speed
comparison could not run. Both measurements must succeed and the candidate
must meet the configured improvement thresholds. Switching can change the
public IP address and country.
Select an hour under **Окно планового автовыбора** to allow one planned
switch attempt per router-local calendar day. The default is **В любое время**.
Emergency recovery and deferred subscription updates have separate policies.

Two optional rules use existing HTTPS control probes for planned selection.
Both are off by default and require no extra downloads.

- **Учитывать стабильность** requires at least 20 probes across three or
  more hourly buckets in the last 168 hours. With eight or more probes across
  three hours in the last 24 hours, the daily and weekly failure rates carry
  equal weight. The penalty is capped at 50%. Missing probes
  are ignored and servers with too little history receive no penalty. Both raw
  and adjusted measurements must clear the configured improvement thresholds.
- **Карантин нестабильных серверов** excludes a server from planned selection
  for six hours after its third consecutive failed control probe within six hours.
  Repeated episodes within a day of release extend the next quarantine to
  12 hours and then 24 hours. The tier resets after one quiet day. Servers in
  quarantine appear last in each group in subscription order and can be hidden. The active server remains the baseline.
  Monitoring and the full daily survey continue. Rebooting or changing Toolkit
  settings or the applied profiles clears the in-memory quarantine.

When fast recovery, stability weighting or quarantine is enabled, a confirmed
outage delays scheduled selection and failback to the same server ID for an
hour. A profile refresh preserves this delay. A reboot clears it. Any longer
active quarantine takes precedence. Emergency recovery still tries these
reserves after the other eligible servers, retaining the configured order
within each group. Manual choices and recommendations remain available.

### Checking a decision

Open **Почему выбран? → Решения за 7 дней** for the last scheduled decision
per day and the change in median HTTPS latency after 15 minutes. Each side
needs at least three recent control probes. The optional return policy
(`verify_switch_enabled`, off by default) requires three degraded probes and
two successful head-to-head confirmations inside the original scheduled hour.
It reuses the finalists' speeds when applicable. It never schedules a second
download or a second return. Manual selection, a hold, a configuration change,
a confirmed outage or a restart cancels the observation.

After a full manual run, **Сравнить результаты → Повторить топ-2** runs the
currently checked tests for both finalists. The table uses only those new
results.

Tap a server card or table row, or focus the server name and press Enter or
Space. Scrolling, favorites, checkboxes and action buttons leave the dialog
closed. In the dialog, use the button next to a result to repeat one measurement.
Click the pencil next to the server name.
Use the checkmark or Enter to save, or the cross or Esc to cancel. Save an
empty name to restore the subscription name. The checkbox at the bottom
excludes this server from group tests. Both preferences are local to this browser.
Click or tap outside the dialog to close it and discard any unsaved name.

In the server dialog, **Проверить сайт** sends one HTTPS HEAD through that
server. It cannot fall back to a direct connection. Both actions preserve the
active selector. The top-level site cards still check the router's own path.

### Telegram notifications

Off by default. Over SSH, create `/etc/podkop-tools/telegram.json` as root
with mode 0600 inside the private directory (0700). Set the JSON string field
`token` and numeric `chat_id`. Keep credentials out of shell arguments and
backups private. Enable **Уведомления в Telegram** in settings. Only fixed
messages for outages, switches and subscription failures leave the router.
Events from one job are combined, with a 15-minute cooldown per event and no
retries on delivery failure.

From a root shell, pass the exact `pending_version` from `task status` as the
argument to `task apply-verified`. The command fetches and checks the approved
revision again and probes every profile before applying it.

The URL lives in `/etc/config/podkop_tools_subscription` (0600); settings in
`/etc/config/podkop_tools`; accepted state, pending candidates and rollback data
in `/etc/podkop-tools` (0700/0600). These files and backups contain secrets and
must not be attached to issues.

## Temporary hold, history and maintenance

Hold the current server for 1, 3 or 12 hours to pause planned changes and failback.
Confirmed outages can still trigger recovery. Cancel the hold manually or let it
expire. Switching servers or rebooting also ends the hold. History shows pending
changes, up to 32 recent transitions and up to eight subscription updates.
Toolkit matches connection parameters first. A changed connection keeps its ID by
name only when that name is unique in both lists for the source and protocol.
Unmatched namesakes appear as removals and additions with independent history.
An unresolved manual exclusion blocks the update until reviewed. If the preferred
server disappears, the verified active server becomes the preference after apply.
The confirmation dialog shows changes
for the exact version submitted for manual activation.

Open maintenance for a one-time process memory sample, daily and monthly
diagnostic traffic in UTC and a preview of the local JSON export. Counters track
measured HTTP payloads, excluding subscription downloads, headers and ICMP.
Totals may lag an active test. Counters and the event log are held in RAM.
A backward clock change across a UTC day or month marks affected counters as partial.
Resetting measurements clears shared results and provisional speed wins after confirmation while
preserving cooldowns, settings, counters and availability history. Orphaned
cancel markers are removed under the next exclusive task lock.

## Updates and diagnosis

On **Серверы**, click a site card for a single check or **Проверить все** to check
YouTube, Telegram Web, X, ChatGPT, Google, Instagram and Discord in sequence.
Opening the dashboard sends no probes. The controls require write permission.
**Фильтры и вид** opens the server filters, view options and sorting. Metric sorting combines sources and orders visible values, including expired measurements, with missing values last. Pinning and quarantine ordering apply only in subscription order.

Both actions resolve IPv4 using local DNS and send up to three HTTPS HEAD
requests per site within a shared 4.5-second budget, without following redirects.
A timeout or connection failure before an HTTP response allows a retry, using
a second validated address of the same type if available. TLS errors and HTTP
refusals stop the check. Cards show median time to first byte in milliseconds
excluding DNS. Each run takes fresh samples, so values can vary.
**Подробности проверки сайтов** shows sample counts, range, DNS result, HTTP
status and errors. Results stay in the page for
up to five minutes and clear on an active server change. Checks leave server
selection untouched. Browser DNS, a separate VPN, login and media playback can
all affect access from a particular device.

The addon does not run `apk update/upgrade`, pin official packages or patch their
files. After updating Podkop/sing-box, recheck the operations you use; unknown
versions are reported as warnings. Update the addon with a verified APK using the same `apk add --allow-untrusted /tmp/<APK>`
command after checking compatibility. Reinstalling this package preserves private state.

Run on the router:

```sh
/usr/libexec/podkop-tools/task status
/usr/libexec/podkop-tools/generate --check
sing-box version
logread -e podkop-tools
```

Report versions, the public error code and a sanitized status. Node labels may
still identify your provider; review them before posting. For `state_conflict`
or `recovery_conflict`, do not delete state or perform a blind rollback.
Concurrent external MAIN edits during apply are unsupported. Editors bypassing
UCI flock are not serialized by its native lock.

## Measurement limits

Single and batch latency checks time an isolated HTTPS GET and require HTTP 204.
The periodic Clash check is separate. Latency expires after 15 minutes, throughput
and service checks after 30 minutes. Profile and test setting changes also invalidate
the corresponding samples. For 2–5 recent comparable successes the dashboard
shows the median and range beside the latest result. A failure ends that metric's series.

A download defaults to 4 MiB and 6 seconds per server, capped at 16 MiB and 15 seconds.
Rates exclude time to first byte. Samples require at least 256 KiB and 0.5 seconds,
except that a complete download of the configured byte cap can finish earlier.
The default paired mode uses recent manual measurements to prioritize promising
candidates, alternating with the regular queue. A candidate must win again under
the same conditions at the next eligible comparison within 48 hours. The 30-minute
interval still permits at most two pairs during a one-hour daily window.

The paired mode also rechecks the estimated 1 MiB transfer time with up
to three recent successful manual speeds for the candidate, using the current
latency. If two samples from the last 30 minutes fail to clear the configured
improvement threshold against the active server, the provisional win is
discarded. This check uses no additional traffic. Short probes can still miss
slowdowns between measurements.

### Manual link comparison

Open **Диагностика канала** and confirm the traffic budget. By default the router runs three
direct downloads followed by three over the active profile using the same source.
Each uses the lower of the configured limits and 4 MiB or 6 seconds. Allow up to
24 MiB of download payload plus overhead. Only successful samples contribute to
the median and range. The result depends on the router, path, source and concurrent
traffic. The client Wi-Fi link is outside this measurement.

For a series, the aggregate rate divides total successful payload bits by the sum
of body transfer times, excluding time to first byte. LuCI flags incomplete series
and a maximum at least twice the minimum. The ratio is a hint about the range
of observed speeds. A timed-out HTTP 200 download contributes if at least
256 KiB were received over at least 0.5 seconds of body transfer within the
byte cap. LuCI shows how many such downloads contributed. Samples shorter than
0.5 seconds can be sensitive to object size. If the URL supports `{bytes}`, you
can opt in to a single longer download per route. It uses three times the usual
object cap, capped at 8 MiB per route (16 MiB total), with the same per-request
time limit. A single sample cannot show variation and may still
be short. Automatic selection and server card measurements are unchanged.

**Измерить скорость без прокси** is available for a scalable `{bytes}` URL with a configured
limit of at least 4 MiB. It requires separate confirmation for up to 32 MiB
plus overhead. If the 4 MiB body takes under 0.5 seconds after the first byte, the router
opens a new connection for up to 28 MiB more. Otherwise it stops. Each request
uses the configured time limit capped at 6 seconds. The panel shows individual
transfer rates and the aggregate based on body times. This test uses the direct
outbound of a temporary sing-box instance, skips the active proxy, ICMP and
upload, and observes the one-minute comparison cooldown. Automatic selection
does not use this result.

The router sends five ICMP requests to the configured IPv4 (default `1.1.1.1`).
Jitter is the average absolute difference between consecutive reply times.
Up to one reply during each direct download contributes to loaded latency.
Short transfers or ICMP filtering can leave this measurement unavailable.

Optional uploads require a trusted HTTPS receiver without redirects and separate
consent for each run. Each path sends a 1 MiB random `application/octet-stream`
POST and expects a 2xx response of up to 64 KiB. Throughput includes time waiting
for the acknowledgement. Automatic checks never perform this POST.

The router requires at least 32 MiB available RAM and one-minute load average
at most 4. Cancellation stops new requests. A waiting scheduled update can
interrupt the job at a chunk boundary. A pending control observation can run
between groups of tests. Switching remains the responsibility of a scheduled pass.

HTTP204 proves only control-endpoint reachability. Telegram Web checks do not
prove MTProto, messaging or calls; UDP/Discord Voice are not tested.
Public DNS/health/speed/service defaults are listed in the configuration; their
availability through your provider is not guaranteed. Offline lab scenarios use
controlled synthetic endpoints.

## Tests

```sh
python3 tools/prepare.py --lab
npm ci --ignore-scripts
python3 tests/run.py all
```

Docker, host OpenSSL and enough resources for a second sing-box are required.
The lab uses a dedicated internal Docker network, container-only NET_ADMIN/NET_RAW
and controlled HTTPS/DNS/VLESS fixtures inside the namespace. Python and the
browser use public digest-pinned images. No host ports are exposed, and workstation
VPN/proxy/firewall settings are not changed. Existing test resources are never
adopted; owned containers and the network are removed in `finally`. The Python
driver uses the Docker socket to manage lab resources; use a trusted checkout.
Individual suites: `unit`, `integration`,
`recovery`, `rotation`, `ownership`, `readiness`, `browser`.
Docker uses the host kernel: this verifies userspace, not hardware forwarding,
Wi-Fi or router reboot. Legacy-schema migration uses synthetic state and does
not certify upgrades from historical r2/r3 binaries.

## Remove

Run `apk del luci-app-subscription-toolkit` on the router. Owned cron/boot jobs
are disabled; Podkop and MAIN remain intact. Settings and `/etc/podkop-tools`
are deliberately preserved. After uninstalling, if no longer needed, separately
remove `/etc/config/podkop_tools`, `/etc/config/podkop_tools_subscription` and
`/etc/podkop-tools`. This irreversibly deletes the subscription, state and recovery
snapshots. Do not clear these files during an unfinished transaction.

## Publication audit

Audits exported files and all Git objects without printing matched values.
Exceptions are limited to an exact file, category and reviewed value SHA256.

```sh
python3 tools/prepare.py --audit
python3 tests/test_audit.py
python3 -B tools/prepublish.py
```

## License

Original work: [GPL-2.0-only](LICENSE). See
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) for provenance and dependency notices.
Podkop is mentioned descriptively for compatibility; no trademark rights are granted.

The required publication gate is `python3 -B tools/prepublish.py`; see
[security policy](docs/SECURITY.md). Install the local push guard in each clone
with `git config core.hooksPath .githooks`. The guard also requires candidate
bytes to equal HEAD; committing remains a separately authorized action.

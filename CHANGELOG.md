# Changelog

## 0.8.5 — 2026-12-31

Package `0.8.5-r2` includes the changes since v0.8.3. Reload open LuCI tabs after upgrading. If a subscription update was staged with the old identity rules, check the subscription again before applying it.

- Sort cards and table rows by displayed latency (lowest first) or speed (highest first) across subscriptions, including expired measurements. Keep pinning and quarantine ordering in subscription order.
- Preserve exact connections and stage new identities for rotated namesakes. Respect automatic exclusions and recover the previous preference on rollback.
- Show the scheduled window and warn when the preferred server will disappear. Distinguish probe totals from server counts.
- Start an enabled but inactive cron service after installing the schedule. Record preparation failures in the scheduler log.
- Add optional 15-second active route checks and verify saved reserves before refreshing the subscription in fast recovery mode.
- Hold off automatic return to a recently failed server for an hour when fast recovery, stability or quarantine is enabled. Keep it available for emergencies.
- Show the latest 16 confirmed outages and their WAN, DNS, router HTTPS and VPN observations in History.
- Honor preferred and explicitly ordered reserve servers before automatic latency ranking during recovery.
- Use the same bounded median of HTTPS response times for single and group site checks. Show sample counts, timeouts and HTTP refusals.
- Tap a card or table row to open the server dialog. Keep scrolling, marking and switching independent of opening the dialog.

## 0.8.3 — 2026-12-26

This release includes the changes since 0.6.3. Refresh open LuCI tabs after upgrading.

- Inspect per-source import counts and reasons for skipped profiles. Read flat Xray VLESS settings, single Xray objects and RAW transport. Existing eligible VLESS connections with one TCP fragment rule retain their previous behavior with a warning.
- Skip VLESS entries with a URI or UUID in the display name. Hide such labels from existing status, history and uptime reports.
- Check DNS and HTTPS for seven sites from the router. Run a separate check through one chosen server without switching the active connection.
- Compare the two finalists again on demand. See the winning measurements, skipped candidates and a seven-day history of scheduled decisions.
- Optionally weigh recent and weekly reliability and quarantine unstable servers for 6, 12 or 24 hours. Manual selection and emergency recovery remain available.
- Compare control latency after 15 minutes. A guarded return within the chosen hour and rate-limited Telegram alerts are separate opt-in features.
- Open details from cards and table rows. Retest individual measurements, edit a local name with the pencil and dismiss the dialog by clicking outside. Refreshes preserve name drafts. Discard an unsaved draft by closing the dialog.
- Keep quarantine records across upgrades when permissions and settings are unchanged. Test a subset of Hysteria 2 profiles with native QUIC support and use the offline lab to evaluate profiles that require another engine.

## 0.6.3 — 2026-12-26

- Recommend a server after a complete latency test. Include speed and service results when selected. Keep switching manual from this view.
- Check unmeasured profiles before confirming the latency winner. Reduce the influence of unusually optimistic samples.
- Add an optional daily speed survey with 1, 2 or 4 MiB per download, automatic exclusions and a separate confirmation of both finalists.
- Preserve the existing schedule, pause, recovery policy and paired speed mode. Reload LuCI tabs after upgrading.

## 0.6.2 — 2026-12-26

- Compact the server summary and measurement controls. Group filters and display options on small screens.
- Restore keyboard focus after a server test, including when the router is still finishing the job.
- Group settings by task, offer hourly schedule choices and retain values when controls are hidden.
- Clear obsolete subscription diagnostics when sources change and hide results for a different HTTPS service.
- Keep manual updates independent of scheduled deferrals. Report high-latency switching only when the rule is active.

## 0.6.1 — 2026-12-15

- Show the current subscription step and elapsed time, including queued checks and preparation timeouts.
- Compare recent speed measurements by median and range. Skip repeated transport failures in batch tests.
- Require a second win before switching by speed and account for recent manual measurements.
- Continue to the next reserve if a local probe fails to start. Switch only after a successful check. Reload LuCI tabs after installing the update.

## 0.6.0-r4 (Experimental)

- Reserve enough time to probe a fallback after slow cleanup and stop unresponsive staging commands.
- Track queued checks by token and keep subscription status current while a picker has focus.
- Clear stale speed skips after new measurements in another tab.
- Defer speed-based switching when two recent manual transfers contradict the automatic result.

## 0.6.0-r3 (Experimental)

- Give reserve refreshes time for both Podkop generation passes and report staging timeouts separately.
- Show the current subscription step and elapsed time during checks and applies.
- Display the median and range of recent comparable results. Skip batch speed downloads after two transport failures.
- Prioritize promising candidates in speed-aware selection and require a second win before switching.

## 0.6.0-r2 (Experimental)

- Verify filtered source membership before measuring, retain skipped speed retries and synchronize browser marks across tabs.
- Bind manual confirmation to the displayed changes and show ambiguous profile matches separately without activating them.
- Clear provisional speed wins on reset, end stale holds after external switches and record the live selection on rollback.
- Mark incomplete traffic periods after clock corrections and keep the search input when visible rows stay unchanged.

## 0.6.0-r1 (Experimental)

- Add selected checks, failed-only retries, a shortlist for speed testing and browser-local favorites, aliases and group exclusions.
- Add a compact table, active row pinning, two-server comparison, search, filters and last-success timestamps.
- Add temporary holds with emergency recovery, recent transitions, subscription previews and change history.
- Add on-demand memory readings, UTC traffic counters, local diagnostic export, confirmed reset and orphan cancellation cleanup.

## 0.5.0-r7 — 2026-12-12 (Experimental)

- Refill available latency and service workers while slower requests finish. Recheck memory and pending control work before each refill. Keep speed probes sequential.

## 0.5.0-r6 — 2026-12-12 (Experimental)

- Add an optional direct-only speed test with explicit consent for 4 MiB and, after a fast first transfer, up to 28 MiB more. Show each transfer separately.
- Check listener conflicts in a single pass before starting a group of isolated probes.
- Poll compact latency progress earlier on the first update.

## 0.5.0-r5 — 2026-12-12 (Experimental)

- Limit concurrent latency and service probes by available memory and queue size. Keep speed requests sequential.
- Clear old probe errors when a retry succeeds in a cancelled or timed-out batch.
- Preserve exact half-second body transfers at the sample threshold and reject invalid curl metrics.
- Flag incomplete download series and rates differing by a factor of two or more. Show the number of usable time-limited transfers.

## 0.5.0-r4 — 2026-12-12 (Experimental)

- Save the preferred server only after the selector confirms the change. A rejected request no longer triggers a later failback or restores an excluded server on restart.
- Stop on HTTP 200 responses over 2 MiB, revoke pending confirmation and show the size limit in LuCI.
- Refresh isolated measurements and short-sample confirmation after a Bootstrap DNS address or port change. Keep independent Clash latency observations.

## 0.5.0-r3 — 2026-12-12 (Experimental)

- Report oversized subscriptions and avoid downloading them repeatedly through fallback routes.
- Require the full configured latency improvement. Retain the cooldown and switch count after interrupted selection.
- Update job progress without rebuilding all server cards on each poll.
- Read both BusyBox and iputils ping summaries, excluding duplicate replies.
- Limit the local Selector request during status polling to two seconds. Keep control and switch deadlines unchanged.
- Track inode changes when refreshing cached dependency checks.

## 0.5.0-r2 — 2026-12-12 (Experimental)

- Add an optional single longer download per route with an 8 MiB ceiling within the existing byte budget.
- Report aggregate throughput alongside the median and indicate short series.
- Use the same response draining pipeline for both download paths.

## 0.5.0-r1 — 2026-12-12 (Experimental)

- Recheck MAIN during recovery, keep failback independent of the planned selection
  window, and reject oversized recovery candidates before staging.
- Add an opt-in direct and active-profile comparison with median download rates,
  optional HTTPS upload, ICMP loss, jitter and latency under load.
- Separate manual HTTPS GET latency from scheduled control checks. Expire stale
  metrics and distinguish transport failures, HTTP errors and skipped probes.
- Keep cancellation available after a lost RPC reply. Reduce polling work and
  batch writes, bound receipts and yield to scheduled updates.
- Require confirmation for short automatic speed comparisons. Preserve restored
  history when the clock is behind on boot. Index profiles during reconciliation.

## 0.4.0-r2 — 2026-12-08 (Experimental)

- Add an optional router-local hour for planned automatic server selection.
  Limit planned switching to one attempt per local calendar day in that hour.
- Preserve the daily limit when the response to a switch is interrupted.
  Emergency recovery and scheduled subscription updates keep their existing
  policies.

## 0.4.0-r1 — 2026-12-08 (Experimental)

- Add optional speed-aware automatic selection. Compare fresh HTTPS latency and
  throughput by estimating the time to transfer 1 MiB.
- Limit the speed comparison to the active server and one eligible candidate,
  with up to 4 MiB per server and one pair per 30 minutes. Use applied settings
  and show why an automatic speed comparison was skipped or failed.
- Support multiple subscriptions, group servers by source and sort their cards
  by latency or speed. Batch tests can target a subscription.
- Keep excluded servers available for manual selection and measurements, and
  support compatible VLESS WebSocket profiles.

## 0.3.3-r1 — 2026-11-29 (Experimental)

- Keep the server and period selectors open during background refresh. Align
  server cards and controls on narrow screens.
- Show the saved subscription URL to users with write access to the Toolkit.
- Accept TLS subscriptions with no explicit SNI and preserve existing MAIN state
  and server identities during an upgrade.
- Add an optional dashboard switch for automatic server selection by latency.
  Emergency recovery and deferred subscription updates have their own settings.
- Add an operator command that verifies each profile before applying an approved
  subscription revision.

## 0.3.2-r1 — 2026-11-29 (Experimental)

- Report uptime over active MAIN intervals, with UTC daily rollups, explicit
  gaps and a bounded compressed history.
- Simplify subscription and server diagnostics. Separate confirmed outages
  from failed HTTPS samples.
- Start speed checks with the latest per-server traffic limit and without a
  second prompt. Keep the backend limit and per-server cooldown.

## 0.3.1-r1 — 2026-11-20 (Experimental)

- Replace the server table with responsive cards for latency, service status,
  throughput and per-server actions.
- Add a latency-only batch action that displays results as each server finishes.
- Group subscription, routing and compatibility diagnostics into cards. Show
  subscription preparation failures above the collapsed diagnostics.
- Render subscription names and diagnostic values as plain text in LuCI.

## 0.3.0-r1 — 2026-10-29 (Experimental)

- First public v0.3 candidate; runtime implementation matches the tested
  integration commit `ecbfcc4`. Package revision and publication documentation
  advance from the privately tested 0.3.0-r0 to 0.3.0-r1.
- AX6S hardware evidence: OpenWrt 25.12.5, Podkop 0.7.22 and sing-box 1.14.2;
  overnight auto-apply updated five of nine profiles while retaining MAIN/AG
  stable IDs and independent routing. Recorded 1192/1196 successful control
  probes during 23:00–08:59 MSK; all 598 MAIN probes succeeded.
- Podkop 0.7.14 / sing-box 1.12.17 remains Docker-tested only. Emergency
  recovery/rollback has not been exercised on physical hardware. Control
  endpoint results do not certify application access or arbitrary builds.
- Personal routing integrations and router configuration are not shipped.


- Integrate explicitly owned AG Selector with stable independent choices, native
  dashboard selection, apply/recovery synchronization and durable rollback retry.
- Preserve arbitrary independent native sections without a name/type allowlist;
  validate native baseline/candidate projections, tags, routes and member references.
- Preserve current independent UCI edits on rollback; never adopt a same-name
  unmarked AG section. Personal service routing remains native user configuration.
- Adopt validated manual MAIN selections before health; declare fallback helpers
  before use. Retry deferred apply every five minutes inside its configured hour.

- Replace implementation hash and exact-version allowlisting with independent
  operation prerequisites; unknown versions are diagnostic warnings.
- Preserve successful private downloads when Selector/native staging is unavailable;
  report staging failures separately and invalidate older pending candidates.
- Preflight the internal Podkop generator without executing its CLI. Share the
  native generation contract across 0.7.14 and 0.7.22 without version branches.
- Retain transaction/backup hashes, staged sing-box validation and ownership checks;
  validate the old generated configuration before a rollback writes live UCI.
- Display versions and per-operation diagnostics in LuCI; APK dependencies remain
  unversioned for Podkop/sing-box.

## 0.2.0-r2 — 2026-10-18

- Synchronize the public sources with the deployed v0.2 implementation, retaining
  the stock public compatibility profile and excluding local device adaptations.
- Replace the unavailable `abs()` call in health clock-drift detection with signed
  comparisons; reset stale observations after forward/backward clock jumps.
- Serialize scheduled fetch/check and due through bounded priority reservations;
  coalesce duplicate jobs and retain private bounded execution receipts in tmpfs.
- Allow one optional `antigravity` Proxy section alongside MAIN and Exclusions.
  Bind its profile to a subscription stable ID, refresh it during native apply
  and recovery, and restore it during rollback while preserving independent routes.
- Keep MAIN preference, selector and failover independent of the additional route.
  Missing bound IDs, profile drift and unknown Proxy/VPN/Block sections fail closed.
- Preserve the existing one-MAIN installation, defaults, automation schedules and
  public stock-init checks. Add focused optional-route and clock-jump regressions.

## 0.2.0-r1

- Experimental preferred/reserve recovery, bounded minute health monitoring,
  failback controls, hourly statistics and native Exclusion preservation.

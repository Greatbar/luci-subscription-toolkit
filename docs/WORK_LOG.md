# Local verification of 0.8.5-r2, 2026-12-31

The browser suite checked global latency and throughput order in both
cards and tables. Visible expired values participate in sorting. Hidden
values and missing results come last. Changing the sort kept the active
selection and the running configuration intact. Two clean builds produced
the same APK as the upgrade tested on an AX6S.

# Local verification of 0.8.5-r1, 2026-12-31

The synthetic 19-to-13 subscription reproduced the preparation failure
with several profiles sharing a label. The corrected planner retained the
exact active connection, assigned four new identities and retired ten old
ones. An explicit exclusion on a displaced namesake blocks the update.
Pending snapshots using the previous identity rules require a fresh fetch.

On the isolated OpenWrt fixture, reordering a fresh download preserved
the candidate identities. An unreachable replacement left the running
selector and configuration unchanged. Once a reserve passed verification,
the scheduled job applied the fresh list. Rollback restored the original
selection and preference with and without a pre-existing journal. The
ownership suite also covered a native switch before the first journal
entry and an exclusion saved while the new list was being checked.

The scheduler suite covered startup of enabled but inactive cron and
the distinction between download and preparation in each receipt.
The browser suite exercised the subscription notices and measurement
counts across desktop and mobile layouts. The APK matched two separate
builds with different checkout timestamps. The local prepublication check
covered the candidate and the history of the main branch.

# Local verification of 0.8.4-r1, 2026-12-29

The ordinary two-minute confirmation window and subscription refresh both
delayed the first saved-reserve check. Fast recovery is opt-in. The extra
cron ticks check the active route only. They share a failure streak with
the normal tick and keep the regular sample windows intact. Two accepted
reserves can be checked before the usual subscription path.

The regression for an automatic return to a recently failed server failed
before the change. Planned selection, failback and verification now respect
the one-hour delay. Tests cover a profile refresh, an expired delay and
the last available reserve. Review also identified stale work after an
external selection, a disabled mode and an intervening batch checkpoint.
Each has a regression check. The diagnostic display keeps 16 events in
RAM, independently of the one-hour delay.

`python3 -B tests/run.py recovery` passed 62 recovery checks on the isolated
OpenWrt 25.12.5 fixture. For three identical runs the VLESS listener was
stopped at the start of the measurement. The test invoked the cron commands
at 10, 25 and 40 seconds without advancing the clock. It verified a failed
request and then an HTTP 204 through the mixed listener. The elapsed times
were 50.219, 42.711 and 43.103 seconds. Mean 45.344, median 43.103, minimum
42.711 and maximum 50.219 seconds. No subscription fetch, MAIN change or
sing-box restart occurred during these failovers. This measures a working
saved reserve under fixture load. It does not measure real cron jitter or
the live router. The fixture has a numeric control address and no separate
WAN interface. DNS and WAN failures were exercised with controlled responses.

`python3 -B tests/run.py browser` passed on the same backend and the final
LuCI modules. The real settings form retained both threshold values when
fast recovery was toggled. The mobile history fixture displayed the expanded
outage and its duration at 390 px. Other checks covered scrolling, touch,
keyboard focus, 11 profiles and no unexpected change of MAIN, PID or Selector.
Turning off fast recovery restores the saved thresholds. The previous package
and its checksum are retained locally for rollback.

## Upgrade verification

The approved 0.8.4-r1 upgrade preserved the running sing-box process, MAIN,
subscription configuration, existing automation and active quarantine records.
The installed files matched all 28 non-configuration entries in the manifest.
Both updated LuCI modules also matched over HTTP. Six consecutive scheduled
jobs started at 15-second intervals. Two latency batches finished, and all
seven site checks returned HTTP 200 on all three attempts. No outage was
induced on the live device. Recovery timing above comes from the lab.

On OpenWrt 25.12.5, `uci -P` left a private change staged even after a commit
command. The isolated fixture reproduced this. With a private change directory,
use `uci -t` for the targeted commit and verify the applied flag separately.
Check the other options and quarantine deadlines before and after the change.

# Local verification of 0.8.3-r3, 2026-12-29

The previous recovery search could check a latency leader ahead of an explicit
reserve. The regression failed against bb83a10. Emergency selection and fallback
during apply now respect configured priorities. Failure thresholds are unchanged.

The two site controls already shared one RPC. Each invocation used a single
HEAD response. In the isolated OpenWrt RPC fixture, moving a 1600 ms outlier
between the first two positions of a three-response series with two 120 ms
responses changed the old reading from 1600 to 120 ms. Both new readings were
120 ms. The fixture also covered a transient timeout, persistent loss and a
403 response. This exercise cannot attribute a real outage to a provider.

`python3 -B tests/run.py browser` passed on the isolated OpenWrt lab, including
43 backend contract checks, 322 diagnostic checks, scrolling over a card and
checkbox, touch activation, keyboard focus and the compact table. Two earlier
runs timed out in the scheduler fixture. Its 13 tests passed separately and
in the complete rerun with the original timeouts. Review added checks for a
slow final sample and an HTTP refusal after a timeout.

No live deployment. A future device check should compare both site controls
on the same route and confirm scrolling on a physical phone.

# Publication preparation log

The operator authorized extraction of r6, GPL-2.0-only licensing of original work,
public branding as LuCI Subscription Toolkit, and one initial local commit.
No router operations, source repository writes, publication, or subagents.

Decisions:
- Keep existing internal UCI/RPC/state paths for r6 compatibility; rename public
  package metadata and displayed product name only. Block co-installation.
- Replace private provider evidence with synthetic fixtures.
- Replace historical private APK upgrade tests with synthetic schema migration
  tests. These do not certify actual r2/r3 binary upgrades.
- Export addon ownership regressions without exporting FlowPilot support tooling.
- Perform author self-review because the operator prohibited subagents.

Progress:
- Source allowlist copied to independent staging directory.
- Original LuCI harness passes before and after public branding change.
- Public source archive checksums obtained; preparing autonomous test userspace.

Publication blockers resolved during preparation:
- Native APK builds depended on checkout mtimes: the regression failed with two
  different hashes, then passed after timestamp/permission normalization.
- The historical sing-box init fingerprint was local, not official: the public
  profile now pins the official init, preserving all ten Podkop fingerprints.
- Private stage2/r2/r3 APK paths and /work/node_modules were removed.
- Docker cp cannot write into the procd/tmpfs view: fixture files now use stdin.
- Synthetic stock packages need root ownership and correct file ownership;
  the sing-box init belongs to sing-box, not Podkop.
- Host-gateway synthetic endpoints were unreachable: fixtures now run inside
  the OpenWrt network namespace using a digest-pinned Python driver.
- Old timer tests changed signed r6 state without resealing it: only test clock
  adjustments now use the native state checksum; corruption tests remain intact.
- Old interrupted-marker tests expected blind restore: r6 correctly refuses
  unproven provenance. The public regression checks that refusal.

All adjustments above affect publication packaging/documentation/test fixtures.
No backend/model/routing algorithm changes were made.

Final test-driver corrections:
- Readiness replaces files atomically, preserving the running binary's inode.
- Browser runs in a digest-pinned official Playwright image in the namespace,
  avoiding unsupported host OS browser downloads and internal-network port mapping.
- Stock OpenWrt has passwd, not chpasswd; password setup and uhttpd restart are
  separate checked operations. The password is synthetic and lab-only.
- Standalone browser/readiness suites initialize a synthetic MAIN baseline.

Verified suites: model 69, service 15, provider/native check, LuCI harness,
integration 53, recovery 48, ownership 25, rotation 10, readiness and real browser.
Author self-review checked unchanged runtime/defaults, resource isolation,
metadata/payload ownership, licensing notices, public inputs and scoped exceptions.

Clean-clone finding: global core.autocrlf converted checkout files to CRLF,
changing APK contents and breaking shell scripts. Repository-local .gitattributes
now enforces LF for public text sources; the global Git setting is unchanged.
The unpublished initial commit is amended, retaining one root commit only.

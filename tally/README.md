# Tally

Zero-token scheduled host liveness probing and multi-machine configuration reconciliation for Cindy. One designated patrol host checks same-account computers, selected SSH hosts, cross-device subscriptions, provider groups, and local custom routes against an accepted baseline, opening a single triage or sync task only when new issues appear.

## Getting started

1. Open plugin settings after installation:
   - **Patrol host**: Click **Patrol on this computer**. Only one computer per account runs scheduled checks.
   - **Host scope**: Track computers that were online at baseline (ignoring stale offline hosts) or select specific computers. Optionally select configured SSH hosts to probe.
   - **Reconciliation checks**: Toggle cross-device subscription checks, cross-device provider group comparison, and local smart-route baseline checks.
   - **Triage / sync model**: Pick a fixed model or smart route. Leave empty to stay fully zero-token with in-app status and badges only.
   - **Notification instructions** (optional): Describe how the triage task should notify you (for example via `bark-push`).
2. The first check only records your baseline and never floods past drift.
3. Open the **Tally** panel anytime to view the host matrix, current drift items, accept a new baseline, or run an immediate check.

## Chat tools

- `tally_status` (read-only): Inspect patrol host, host matrix, SSH status, drift summary, and baseline timestamp.
- `tally_check` (read-only): Run an immediate zero-token probe and reconciliation pass.
- `tally_reconcile`: Preview (`dryRun: true`) or dispatch a triage/sync task for current findings.
- `tally_baseline`: Record the current verified multi-machine state as the new baseline.

## Updates via GitHub Releases

Tally declares `githubRelease: "qsoyq/cindy-tally-plugin"`. After importing the `.cindy` package once in Cindy Desktop 0.1.174+, you can check for and install newer releases directly from plugin settings.

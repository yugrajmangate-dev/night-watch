# Notes

## The step ledger runs on Omega durable runs

- Each try at a `{repo, stage}` step is one durable run in Omega's `FileDurableRunStore`
  (`state/<date>/durable-runs.json`). Omega's `DurableRunController` and `DurableRunWorker` submit, claim,
  heartbeat, recover and finish it. `src/step-store.ts` only reads that file and shows it as steps.
- `DurableRunController` runs whatever its `OmegaRuntime` runs. `StepRuntime` in `src/step-worker.ts` is a
  small subclass whose `run` executes the step's handler. The model work is inside the step.
- Resume after a kill: the dead run stays `running` until its heartbeat is 15 s old, then the worker puts it
  back in the queue and runs it again. So a restart right after a kill waits up to 15 s before it continues.
  The wait stops two live processes from running the same step.
- A resumed step starts from its beginning, so steps must be safe to repeat. All three are.
- Omega encrypts the ledger. The key is in `.omega/` (git-ignored) unless `OMEGA_HOME` or `OMEGA_STORE_KEY`
  is set. Deleting `.omega/` makes existing ledgers unreadable. `runs/<date>/log.jsonl` stays plain text.
- Omega replaces the file atomically but does not fsync it. A killed process loses nothing. A real power cut
  could lose the last write; the old hand-written ledger did fsync. Show the video test with `kill -9`, or
  accept that one step may run again after a power cut.

## The crew

- `src/crew.ts` defines one Omega crew (`defineCrew`) per repo: Scout, Fixer, Reporter. Its app hands every
  crew task to the durable step worker, so a finished task returns at once after a restart. The model work
  happens inside the step, where each agent runs with its own tools.
- A failed step ends that repo's crew. The other repos carry on, and the morning report is still written.

## Fixer

- Takes patch and minor bumps of direct dependencies (in 0.x only patches), dead links and README drift.
- Code makes every edit. The agent picks the order and may propose a new link or script name; a link must be
  on the same site and answer, a script must exist and have a close name.
- Tests must pass before the first fix, otherwise nothing is tried. Fixes stack as commits on the local
  branch `night-watch/<date>`; one that fails is undone. The patches apply in order with `git am`.
- `ALLOW_PUSH` must be exactly `true` to push. Then only `night-watch/<date>` is pushed, never over an
  existing branch, and `gh` opens a draft PR. This path is tested with stand-ins, not yet on GitHub.

## Reporter

- All figures and tables in `morning-report.md` and `.html` come from the ledger and the log, in code.
  The agent only writes the short note per repo; a note with a number that is not in the facts is dropped.
- Known gap: the npm checks only look at a `package.json` in the top folder. apptrack keeps its packages in
  `client/` and `server/`, so its tests and dependencies are not checked. The report says so.

## Scout

- An Omega agent with six tools: `sync_repo`, `npm_outdated`, `npm_audit`, `run_tests`,
  `check_readme_links`, `check_docs_drift`. None takes arguments, so the model cannot choose a path, a URL
  or a command.
- Code finds the issues; the agent sets severity and reason. There is one finding per issue: invented ids are
  dropped, checks the agent skipped are run anyway, and the agent cannot lower the severity of failing tests
  or vulnerabilities. `ratedBy` says whether the agent or the built-in rules rated a finding.
- If the model fails or the budget is spent, the rules rate the findings and `agentError` holds the cause.
- Commands run without a shell and with a short list of environment variables, so a watched repo's tests and
  install scripts never see `GEMINI_API_KEY` in their environment. They still run as your user, so watch only
  repos you trust.
- Only 404, 410 and unknown hosts count as dead links. Refusals and timeouts are counted as unclear.
- `NIGHT_MAX_MODEL_CALLS` counts every request, retries included, in `state/<date>/model-calls.json`, so a
  restart does not reset it. HTTP 429 and 503 are retried up to 5 times with exponential backoff.
- One run outside the night's ledger: `npm run scout -- apptrack`. It shares the night's model budget.

## Lesson: overnight runs on a MacBook (2026-12-24)
`caffeinate -i -s` does not stop sleep when the lid is closed on battery (`-s` only applies on AC). The Dec 22 run lost 3 hours this way. For an unattended run: AC power, lid open, then confirm afterwards with `pmset -g log | grep -i clamshell` and the heartbeat gaps in log.jsonl.

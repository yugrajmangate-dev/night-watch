# Night Watch

A small crew of agents that looks after your repos overnight and leaves an honest morning report.

Morning reports from real runs: <https://night-watch-reports.vercel.app>

Small repos go stale quietly: dependencies fall behind, a test starts failing, README links die, the docs
stop matching the code. Night Watch checks every repo in `watch.json` again and again through the night,
fixes the small safe things on a throwaway branch, keeps a fix only when the repo's own tests pass, and in
the morning tells you what it checked, what it fixed, what needs you, and what went wrong.

## What it does

Every pass, for each repo, an [Omega](https://www.npmjs.com/package/@future-agi/omega-core) crew of three
agents runs one stage after the other:

1. **Scout** pulls the latest commit into `workspace/<repo>` and calls fixed, read-only checks as tools:
   `npm outdated`, `npm audit`, the repo's own `npm test`, a README link check, and a docs-drift check
   (scripts and env vars the README names vs `package.json` and `.env.example`). The npm checks run in
   every folder with a `package.json`, up to two levels below the root (`node_modules` and hidden folders
   are skipped), and each folder is reported on its own, e.g. `Tests (client)` and `Tests (server)`.
   The model rates the findings; failing tests and vulnerabilities can be raised, never talked down.
2. **Fixer** takes only safe findings: patch or minor dependency bumps, and README fixes with a clear
   answer. Each change is made on a `night-watch/<date>` branch, tested in its own package folder, and
   kept as a patch in `runs/<date>/patches/<repo>/` only if `npm test` passes.
3. **Reporter** writes a short note per repo and brings the morning report up to date.

The night loop starts a pass every `PASS_EVERY_MIN` minutes until `NIGHT_END`, using Omega's interval
schedule (`omegaDurableTaskScheduleDueState`) to decide when the next pass is due. Each pass has its own
step ledger, so pass 2 checks everything again instead of skipping what pass 1 did. There is one morning
report per night; it covers all passes and says what changed between the first and the last one (new
commits, new or gone findings, tests that started or stopped failing).

## Run it

Needs Node 22.18 or newer, git, and npm.

```sh
npm ci
cp .env.example .env      # then set GEMINI_API_KEY
npm test
npm run night             # passes until NIGHT_END, then the final report
```

`npm start` does the same as `npm run night`. To look at a single repo once, outside the night:
`npm run scout -- <repo>`.

Settings, all in `.env`:

| Variable | Default | Meaning |
|---|---|---|
| `GEMINI_API_KEY` | (none) | Key for the model; without it the checks still run and fixed rules rate the findings |
| `OMEGA_MODEL` | `google:gemini-3.5-flash-lite` | Model route for Omega |
| `NIGHT_MAX_MODEL_CALLS` | 200 | Model calls per night, retries included; after that the rules take over |
| `NIGHT_END` | `06:00` | Local time the night ends; no new pass starts at or after it |
| `PASS_EVERY_MIN` | 30 | Minutes from the start of one pass to the start of the next |
| `ALLOW_PUSH` | `false` | Only `true` lets the Fixer push its branch and open a draft PR |
| `NIGHT_DATE` | today | Fixed name for the night's folders, e.g. for a test night |
| `WATCH_FILE` | `watch.json` | The repos to watch |
| `OMEGA_HOME` | `.omega` | Folder for the key that encrypts the step ledger |

What a night leaves behind:

- `runs/<date>/morning-report.md` and `.html`: the report, rewritten after every pass.
- `runs/<date>/log.jsonl`: one timestamped line per event (`start`, `pass_start`, `step_start`,
  `step_finish`, `step_error`, `pass_finish`, `pass_wait`, `night_end`, ...) and a `heartbeat` line every
  minute, also while waiting for the next pass, so a 6-hour unattended run can be shown line by line.
- `runs/<date>/findings/<repo>.json` and `runs/<date>/patches/<repo>/*.patch`: the latest pass's findings
  and verified fixes. Apply them with `git am`.
- `state/<date>/night.json` (the night and its passes), `state/<date>/pass-<n>/durable-runs.json` (one step
  ledger per pass, pass id `<date>#<n>`), and `state/<date>/model-calls.json` (the night's model budget).

A quick test night, two passes in a few minutes:

```sh
NIGHT_DATE=test NIGHT_END=$(date -v+3M +%H:%M) PASS_EVERY_MIN=1 npm run night   # macOS date
```

## The pull-the-plug test

Every step `{repo, stage}` of a pass is an Omega durable run in that pass's ledger on disk. Kill the process
at any moment and start it again: it reopens the same night and the same pass, skips the steps that were
done, takes over the step that was running once its heartbeat has gone stale, and then carries on with the
next passes until `NIGHT_END`. A pass that was cut short is always finished, even after the end.

Try it:

```sh
npm run night &
sleep 90; kill -9 $!          # pull the plug mid-pass
npm run night                 # resumes the same pass
grep -E '"(start|pass_start|step_skip)"' runs/$(date +%F)/log.jsonl
```

The log shows a second `start`, a `pass_start` with `"resumed":true` for the same pass number, and the
morning report lists the restart under "What went wrong in the night". `npm test` proves the same thing:
`test/runner.test.ts` kills a pass with SIGKILL mid-step, and `test/night-loop.test.ts` kills the second
pass of a night, restarts it, and checks that pass 2 resumes with its finished steps kept and that pass 3
then checks every repo again.

## Safety rules

- **Read-only by default.** Checks only read. Fixes are made on a throwaway `night-watch/<date>` branch in
  `workspace/`, never on your clone, and are kept only when `npm test` passes in that package folder.
- **Never pushes** unless `ALLOW_PUSH=true`. Even then it only pushes its own `night-watch/*` branch, opens
  a draft PR, and never overwrites a branch that is already on GitHub.
- **Only safe fixes.** Patch and minor bumps of stable versions (patch only for `0.x`), README links with
  a checked replacement, README drift. Majors, vulnerabilities that need a breaking update, and anything
  unclear are left for a person, with the reason.
- **Allow-listed repos and commands.** Only repos in `watch.json`; commands run with fixed arguments and no
  shell, so nothing from a repo or a model is ever executed as a command. Repo text is passed to the
  models as data, with instructions not to follow it.
- **Secrets stay in `.env`.** Commands in watched repos get a minimal environment without API keys. The step
  ledger is encrypted with a key in `.omega/`. `.env`, `.omega/`, `state/` and `workspace/` are git-ignored.
- **Bounded cost.** Model calls are capped per night (`NIGHT_MAX_MODEL_CALLS`) and retried with backoff on
  429 and 503. When the budget is spent, the checks and fixes keep running and fixed rules rate findings.
- **Honest report.** Checks that could not run are shown as not checked, never as clean, and every crash,
  failed step, model failure, and undone fix is listed.

## License

MIT

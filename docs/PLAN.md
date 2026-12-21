# Night Watch: a small agent crew that looks after your repos overnight

## The chore
Small repos go stale quietly: dependencies fall behind, a test starts failing, README links die, docs stop
matching the code. Nobody checks until it hurts. Night Watch checks every night and leaves a short,
honest morning report with ready-to-apply fixes.

## Crew (Omega)
1. **Scout**: for each repo in `watch.json`, pull the latest main into `workspace/`, then run fixed,
   read-only checks as tools: `npm outdated --json`, `npm audit --json`, the test command, a README link
   check and a "docs drift" check (scripts and env vars named in README vs package.json / .env.example).
   Output: findings JSON per repo.
2. **Fixer**: takes only safe findings (patch/minor dependency bumps, dead links with a clear replacement,
   README drift). Makes the change on a throwaway branch in `workspace/`, reruns the tests, and keeps the
   patch only if tests still pass. Writes the patch to `runs/<date>/patches/`. Never pushes by default
   (`ALLOW_PUSH=false`); with it on, opens a draft PR on a `night-watch/*` branch.
3. **Reporter**: writes `runs/<date>/morning-report.md` (+ a one-page HTML): what was checked, what was
   fixed and verified, what needs a human, and what went wrong during the night.

## Durability (pull-the-plug)
- Every unit of work is a step `{repo, stage}`; progress is checkpointed to disk after each step with
  Omega's durable run store (cookbook 39). On restart the worker skips finished steps and resumes.
- `runs/<date>/log.jsonl`: one timestamped line per step start/finish/error, plus a heartbeat.
- A scheduler loop (cookbook 41) starts a new pass every 30 minutes; the night is >= 6 hours.

## Safety
- Read-only by default; fixes only on throwaway branches; tests must pass to keep a patch.
- Allow-list of repos and commands; no shell from model output; secrets only from `.env`.
- Model calls are budgeted per night (max calls, backoff on 429) so a free Gemini key survives.

## Repos watched (the user's own)
apptrack, attest, and one more public repo of the user's.

## Deliverables
Public repo (MIT), SonarQube Cloud gate green on main, runs/ log of a 6+ hour night, 3-min video with the
pull-the-plug test, morning report, feedback form.

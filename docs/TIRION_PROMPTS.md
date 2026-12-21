# Prompts to paste into Tirion, in order

Open Terminal, `cd ~/Desktop/hackathons/11-nightshift`, run `tirion`, choose **Build** mode.
Paste one prompt, let it finish, check the result, then paste the next. Run `/cost` at the end of each
and keep the line for the README.

## 1. Skeleton and durable worker
Read docs/PLAN.md. Build the skeleton of Night Watch in TypeScript on Node 22+ (ESM, run with `node` directly,
no build step). Use only the npm packages @future-agi/omega-core, @future-agi/omega-sdk and
@future-agi/omega-memory, which are already installed; never install anything from the @omega scope.
Follow the Omega crash-safe workflow pattern (cookbook 39 in github.com/future-agi/omega): every unit of work
is a step {repo, stage}, progress is saved to disk after each step, and a restarted process skips finished
steps. Write one timestamped JSON line per step start, finish and error to runs/<date>/log.jsonl, plus a
heartbeat every minute. Read the repo list from watch.json. Put secrets only in .env and add .env.example.
Plan first, then build. Add tests with node:test for the step store and the resume logic.

## 2. Scout agent and its tools
Add the Scout agent. Its tools are fixed TypeScript functions, never a shell built from model output:
git pull into workspace/<repo>, `npm outdated --json`, `npm audit --json`, the repo's test command,
a README link checker (HEAD request, 10 s timeout), and a docs-drift check that compares scripts and env vars
named in the README with package.json and .env.example. The agent turns the raw results into findings JSON
with severity and a short reason. Use the model from OMEGA_MODEL (default google:gemini-2.5-flash).
Cap model calls per night and back off on HTTP 429. Add tests for each tool with fixtures.

## 3. Fixer and Reporter agents
Add the Fixer agent: it takes only safe findings (patch or minor dependency bumps, dead links, README drift),
makes the change on a throwaway branch in workspace/, reruns the tests and keeps the patch only if they pass,
writing it to runs/<date>/patches/. Never push unless ALLOW_PUSH=true; then open a draft PR on a
night-watch/* branch. Add the Reporter agent: write runs/<date>/morning-report.md and a one-page HTML version
with what was checked, what was fixed and verified, what needs a human, and what went wrong in the night.
Keep it short and honest. Connect the three agents as an Omega crew.

## 4. Scheduler and quality
Add the night loop (cookbook 41 pattern): a pass every 30 minutes until a configured end time, and a
`npm run night` script. Make sure `npm test` passes and fix anything SonarQube Cloud would flag:
no duplicated code blocks, no unused imports, cognitive complexity under 15 per function, no hard-coded
secrets. Update the README: what it does, how to run it, the pull-the-plug test, and the safety rules.

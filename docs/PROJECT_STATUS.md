# Project status

## 2026-12-21
- Registered for Night Shift (solo); Omega starred on GitHub.
- Project folder created; Omega packages installed from npm (@future-agi/omega-core 1.9.0, sdk, memory); Gemini supported.
- Plan in docs/PLAN.md; Tirion prompts in docs/TIRION_PROMPTS.md.
- Skeleton built, then the step ledger moved onto Omega durable runs (docs/NOTES.md). The SIGKILL resume test passes.
- Scout agent built with its six tools and tests.
- Fixer and Reporter built; the three agents run as an Omega crew over the durable step worker.
- Docs-drift false positive fixed (a file name was taken for an env var).
- Real passes on apptrack and attest with live Gemini: 4 dependency patches for attest, tests passing, nothing pushed.
- Known gap: apptrack's packages are in `client/` and `server/`, which the npm checks do not look at yet.

## 2026-12-22
- Step 4 done: night loop (`npm run night`, pass every PASS_EVERY_MIN until NIGHT_END, Omega interval schedule), one ledger per pass (pass id `<date>#<n>`), restart resumes the cut pass; npm checks per package folder (depth 2); one morning report per night with an "Across the night" section; heartbeat every minute; GitHub Actions test workflow; README; duplicated RunOutput builder and `message()` helpers merged. 75/75 tests, SIGKILL tests for one pass and for pass 2 of a night.

## Next
1. Done (Dec 22): npm checks look in subfolders.
2. Public GitHub repo (MIT) + SonarQube Cloud import (user signs in with GitHub).
3. Dec 22 ~10 PM: start the night run (6+ h). Dec 23 7 PM: pull-the-plug test, video, submit.

## 2026-12-21 night (handover)
- Built with Tirion (Claude plan via Tirion's claude_code provider; Gemini free key too limited for coding): steps 1-3 done and pushed; 62/62 tests; real pass on apptrack + attest produced runs/2026-12-21/morning-report.{md,html}.
- Step 4 (night loop, per-pass ledger, subfolder npm checks, CI workflow, Sonar clean-up) FAILED to start: Claude plan quota exhausted, resets ~00:10 Dec 22. Resume: `tirion --resume sess_d6ca373cb7dc38c0 --build-base-model claude-opus-5-5 --allow-network`.
- SonarQube Cloud: GitHub OAuth screen open, waiting for the user's OK.
- Then: start the 6h night run (Dec 22 night at the latest), Dec 23 7 PM pull-the-plug test + video + submit.

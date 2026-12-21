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

## Next
1. Let the npm checks look in subfolders, so apptrack is really checked. Then prompt 4 on Dec 22 evening.
2. Public GitHub repo (MIT) + SonarQube Cloud import (user signs in with GitHub).
3. Dec 22 ~10 PM: start the night run (6+ h). Dec 23 7 PM: pull-the-plug test, video, submit.

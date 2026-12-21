# Morning report, 2026-12-21

- **Checked:** 2 repos, 7 of 10 checks ran. Tests pass in: attest.
- **Fixed:** 4 changes, each kept only after npm test passed; nothing was pushed. Together they clear 7 vulnerable packages.
- **Needs you:** 2 items, first: 8 vulnerable packages in attest. 1 thing went wrong or was missed, listed below.

## What was checked

### apptrack

pulled main at 44ef1f8. No problems in what could be checked, but 3 checks did not run.

| Check | Result | Fixed | Needs you |
| --- | --- | --- | --- |
| Tests | Not checked: no package.json | – | – |
| Vulnerabilities | Not checked: no package.json | – | – |
| Dependencies | Not checked: no package.json | – | – |
| README links | no public links in the README | – | – |
| README vs code | 0 scripts and 0 env vars compared, 0 mismatches | – | – |

### attest

pulled main at eeb68fe. @atlaskit/adf-schema has high vulnerabilities. Address vulnerable packages first.

| Check | Result | Fixed | Needs you |
| --- | --- | --- | --- |
| Tests | npm test passed | – | – |
| Vulnerabilities | 15 vulnerable packages | 7 | 8 |
| Dependencies | 6 outdated packages | 4 | 2 |
| README links | no public links in the README | – | – |
| README vs code | 3 scripts and 0 env vars compared, 0 mismatches | – | – |

Apply the fixes, in your clone: `git am <night-watch>/runs/2026-12-21/patches/attest/*.patch`

## Fixed and verified

| Repo | Change | Patch |
| --- | --- | --- |
| attest | @types/react 18.3.32 → 18.3.33 | patches/attest/01-outdated-types-react.patch |
| attest | @forge/api 8.5.1 → 8.6.1 | patches/attest/02-outdated-forge-api.patch |
| attest | @forge/bridge 7.4.0 → 7.5.1 | patches/attest/03-outdated-forge-bridge.patch |
| attest | @forge/react 12.6.0 → 12.6.2 | patches/attest/04-outdated-forge-react.patch |

Each change was made on a throwaway branch and kept only after npm test passed. Tests do not prove that README wording is right.

## Needs a human

| Severity | Repo | What | Why it is yours |
| --- | --- | --- | --- |
| high | attest | 8 vulnerable packages: @atlaskit/adf-schema, @atlaskit/adf-schema-generator, @atlaskit/adf-utils, @atlaskit/editor-prosemirror and 4 more | 1 may go away with npm audit fix, which Night Watch does not run; 7 need a breaking update. |
| medium | attest | 2 bigger updates: react, typescript | Major or 0.x updates can break things; read the changelogs first. |

## What went wrong in the night

- apptrack: blind spot, not checked: Dependencies, Vulnerabilities, Tests (no package.json in the repo's top folder; Night Watch does not look in subfolders yet).

Night Watch, 21:07 to 21:12, 32 model calls. Full log: `log.jsonl`, raw findings: `findings/`.

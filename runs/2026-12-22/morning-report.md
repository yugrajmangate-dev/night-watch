# Morning report, 2026-12-22

- **Checked:** 2 repos, 7 of 10 checks ran. Tests pass in: none.
- **Fixed:** nothing; nothing was pushed.
- **Needs you:** 6 items, first: 2 vulnerable packages in apptrack. 5 things went wrong or was missed, listed below.

## Across the night

- 9 passes from 15:44 to 00:47; 9 finished.
- apptrack, pass 1 to pass 9: 2 new findings: server: npm test did not finish in 600 s, client: @vitejs/plugin-react 6.3.1 can go to 6.4.0; tests went from "client: no test script in package.json; server: npm test passed" to "client: no test script in package.json; server: npm test did not finish in 600 s".
- attest, pass 1 to pass 9: 24 findings gone: @atlaskit/adf-schema has a known high vulnerability, @atlaskit/adf-schema-generator has a known high vulnerabili…, @atlaskit/adf-utils has a known high vulnerability and 21 more; tests went from "npm test passed" to "npm ci failed: .4.2 npm warn node_modules/@atlaskit/modal-dialog npm warn npm warn Conflicting peer dependency: react@16.14.0 npm warn node_modules/react npm warn peer react@"^16.3.0" from react-scrolllock@5.0.1 npm warn node_modules/@atlaskit/modal-dialog/node_modules/react-scrolllock npm warn react-scrolllock@"^5.0.1" from @atlaskit/modal-dialog@17.4.2 npm warn node_modules/@atlaskit/modal-dialog"; verified fixes went from 4 to 0.

## What was checked

### apptrack

pulled main at 44ef1f8. Server tests timed out and server mongodb has a critical vulnerability. Fix server tests in package.json first.

| Check | Result | Fixed | Needs you |
| --- | --- | --- | --- |
| Tests (client) | no test script in package.json | 0 | 1 |
| Tests (server) | npm test did not finish in 600 s | 0 | 1 |
| Vulnerabilities (client) | 0 vulnerable packages | – | – |
| Vulnerabilities (server) | 2 vulnerable packages | 0 | 2 |
| Dependencies (client) | 2 outdated packages | 0 | 2 |
| Dependencies (server) | 1 outdated packages | 0 | 1 |
| README links | no public links in the README | – | – |
| README vs code | 0 scripts and 0 env vars compared, 0 mismatches | – | – |

### attest

pulled main at eeb68fe. No problems in what could be checked, but 3 checks did not run.

| Check | Result | Fixed | Needs you |
| --- | --- | --- | --- |
| Tests | Could not run: npm ci failed: .4.2 npm warn node_modules/@atlaskit/modal-dialog npm warn npm warn Conflicting peer depe… | – | – |
| Vulnerabilities | Could not run: npm audit gave no JSON: | – | – |
| Dependencies | Could not run: npm ci failed: .4.2 npm warn node_modules/@atlaskit/modal-dialog npm warn npm warn Conflicting peer depe… | – | – |
| README links | no public links in the README | – | – |
| README vs code | 3 scripts and 0 env vars compared, 0 mismatches | – | – |

## Fixed and verified

Nothing was fixed tonight.

## Needs a human

| Severity | Repo | What | Why it is yours |
| --- | --- | --- | --- |
| critical | apptrack | 2 vulnerable packages: server/mongodb, server/mongoose | 2 need a breaking update. |
| high | apptrack | server: npm test did not finish in 600 s | Server tests timed out and failed to complete, breaking the main branch build. |
| medium | apptrack | client: No test script | Client package.json lacks a test script, preventing automated verification of changes. |
| medium | apptrack | 1 bigger update: server/mongoose | Major or 0.x updates can break things; read the changelogs first. |
| low | apptrack | client: @vitejs/plugin-react 6.3.1 can go to 6.4.0 | Not tried: no passing tests in client to verify a fix with (no test script in package.json) |
| low | apptrack | client: vite 8.4.4 can go to 8.4.5 | Not tried: no passing tests in client to verify a fix with (no test script in package.json) |

## What went wrong in the night

- apptrack: no fix was tried: no passing tests in client to verify a fix with (no test script in package.json).
- attest: the Dependencies check could not run (npm ci failed: .4.2 npm warn node_modules/@atlaskit/modal-dialog npm warn npm warn Conflicting peer dependency: react@16.14.0 npm warn node_modules/react npm warn peer react@"^16.3.0" from react-scro…).
- attest: the Vulnerabilities check could not run (npm audit gave no JSON:).
- attest: the Tests check could not run (npm ci failed: .4.2 npm warn node_modules/@atlaskit/modal-dialog npm warn npm warn Conflicting peer dependency: react@16.14.0 npm warn node_modules/react npm warn peer react@"^16.3.0" from react-scro…).
- The model was busy or rate-limited; 2 calls had to be sent again.

Night Watch, 15:44 to 00:47, 93 model calls. Full log: `log.jsonl`, raw findings: `findings/`.

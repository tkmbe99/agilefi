# AgileFi Business compatibility

The reference build is v0.2.0 at `519a02e9c8b2964418befaccd5512334241b81ae`. Versions below describe one working system. Other configurations remain unverified.

## Reference environment

The supplied workstation inventory reports openSUSE Leap 15.6 on x86_64, Git 2.51.0, Node.js 22.22.0, npm 10.9.4, just 1.59.0, Aiken v1.1.24+bacbeb3 targeting Plutus v3, Docker 28.5.1-ce (f8215cc26), Compose 2.22.0 and OpenJDK 21.0.10+7-suse-1500-x8664. The release guide records Yaci DevKit 0.12.0. The inventory does not independently identify its installed version.

## Reproduce the baseline

Use a clean checkout with registry access, a running Docker daemon accessible by the test user, Compose and Java available. Reserve local devnet ports 8080 and 10000. See the [devnet guide](devnet/README.md) for startup and troubleshooting.

```bash
set -e
git clone https://github.com/tkmbe99/agilefi.git
cd agilefi
git checkout --detach 519a02e9c8b2964418befaccd5512334241b81ae
docker info
docker compose version
npm install -g @bloxbean/yaci-devkit@0.12.0
(cd off-chain && npm ci)
(cd frontend && npm ci)
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

The flag makes a missing devnet a test failure. Check for 62 Aiken, 66 MeshJS and 5 frontend passes in the reference run. These tests do not require a funded public wallet. The optional offline archive checker in the documentation update uses Python 3.12.16 with the standard library and runs separately.

## Interactive environment

Use port 5173 for the local frontend. The Preprod UI uses Koios and a CIP-30 wallet. Docker and Yaci are only needed for local integration tests. The supplied screenshots show Chrome with Lace and Eternl, and Firefox with Lace across demonstration builds. Exact browser and extension builds were not captured here. Firefox with Eternl remains unverified in this review.

A reload can clear the connection. Reconnect and verify the displayed account, network and role. Testnet identification alone cannot distinguish Preview from Preprod. If wallet UTxOs cannot be verified, check synchronization and the selected network before retrying the connection. Check transaction history before initiating any new operation. Preserve both reference deployments. An example instance ID does not establish availability.

## Locked dependencies

[on-chain/aiken.lock](on-chain/aiken.lock) accompanies the Aiken manifest. It pins aiken-lang/stdlib v4.0.0 and input-output-hk/contracts-library-aiken v0.1.0. Review Settings compatibility with the MeshJS contracts library together when upgrading. Use npm ci to preserve transitive resolutions.

### off-chain

[off-chain/package-lock.json](off-chain/package-lock.json)

| Direct package | Scope | Requested | Locked |
|---|---|---|---|
| @contracts-library/meshjs | dependencies | 0.2.0 | 0.2.0 |
| @meshsdk/core | dependencies | 2.0.1 | 2.0.1 |
| dotenv | dependencies | ^16.4.0 | 16.6.1 |
| @types/node | devDependencies | ^22.0.0 | 22.20.8 |
| tsx | devDependencies | ^4.0.0 | 4.23.15 |
| typescript | devDependencies | ^5.0.0 | 5.9.3 |
| vitest | devDependencies | ^2.0.0 | 2.1.9 |

### frontend

[frontend/package-lock.json](frontend/package-lock.json)

| Direct package | Scope | Requested | Locked |
|---|---|---|---|
| @meshsdk/core | dependencies | 2.0.1 | 2.0.1 |
| react | dependencies | ^19.3.1 | 19.3.1 |
| react-dom | dependencies | ^19.3.1 | 19.3.1 |
| @eslint/js | devDependencies | ^10.0.1 | 10.0.1 |
| @types/node | devDependencies | ^26.6.6 | 26.6.12 |
| @types/react | devDependencies | ^19.3.0 | 19.3.3 |
| @types/react-dom | devDependencies | ^19.3.0 | 19.3.0 |
| @vitejs/plugin-react | devDependencies | ^6.3.0 | 6.3.1 |
| eslint | devDependencies | ^10.15.0 | 10.16.0 |
| eslint-plugin-react-hooks | devDependencies | ^7.1.1 | 7.1.1 |
| eslint-plugin-react-refresh | devDependencies | ^0.5.8 | 0.5.8 |
| globals | devDependencies | ^17.14.0 | 17.15.0 |
| typescript | devDependencies | ~6.0.3 | 6.0.3 |
| typescript-eslint | devDependencies | ^8.73.0 | 8.75.0 |
| vite | devDependencies | ^8.4.0 | 8.4.2 |

## Security validation milestone — 13 December 2026 (v0.2.2 candidate)

AGILEFI003: nine distinct security cases (SEC-01–SEC-09), 9/9 PASS in Local Evaluator and 9/9 PASS in Yaci Devnet (18 executions; zero FAIL or INCONCLUSIVE). Negative attempts stopped at compiled validator evaluation; positive controls were simulated locally and confirmed in Yaci. Captured financial state and collateral were reconciled. SEC-02–SEC-09 Preprod execution and direct node rejection remain unverified. No production audit or Mainnet readiness claim.

Previous regression: 133/133; offline evidence verifier: 6/6; security suite: nine distinct cases, 19 successful executions across three environments. These are separate suites, not a new combined regression run.

Reported independent evidence review: 233/233 Local Evaluator and 266/266 Yaci SHA-256 entries (499 total); 18 security source files matched the reviewed snapshot. The shared preprod/evidence-files.mjs hash matched between batches but its content was not independently checked against the source snapshot.

AGILEFI001 remains closed; AGILEFI002 remains active and must not be used for security tests. Its consolidated package contains original records and screenshots plus a retrospective report, not a new ledger observation. Evidence paths: agilefi-tests/preprod/AGILEFI001.zip; agilefi-tests/frontend/preprod/AGILEFI002.zip; agilefi-tests/security/local-evaluator/AGILEFI003.zip; agilefi-tests/security/devnet/AGILEFI003.zip.

## SEC-R09 — Devnet environment restoration (open)

After the managed Yaci security run, INDEXER_URL, INDEXER_PORT and YACI_ADMIN_URL remained configured in the root .env although the devnet had stopped. The subsequent regression reported 64/66 off-chain passes; both Yaci integration cases failed during addressTopup with MeshJS ReferenceError: XMLHttpRequest is not defined. The underlying HTTP error was masked. The suspected cause is residual endpoint configuration; source-level confirmation is pending; restoring the original .env allowed the full regression to pass.

Before a managed run, preserve any custom .env configuration. After the devnet stops, restore the original configuration. If the original file matches Git HEAD and contains no personal changes, run `cd ~/agilefi && git restore -- .env`. Otherwise restore the saved original file. Verify the endpoints before running the regression.

Deferred until after v0.2.2, conditional on a successful full regression. Recommended fix: preserve and restore the original environment during managed teardown, including errors and controlled interruptions. This test-infrastructure finding does not by itself invalidate the completed SEC-01–SEC-09 results. No production code or archived evidence was changed.


### SEC-01 — Preprod validation

AGILEFI004 — SEC-01 Preprod (13 December 2026): PASS. Settings reserve 2 tADA; initial treasury 100 tADA; Finance budget 30 tADA. The 31 tADA attempt failed compiled script evaluation without signing or submission; the 30 tADA positive control confirmed. Three valid transactions confirmed; final treasury 70 tADA, spent 30 tADA, remaining budget zero. Fees 1.304219 tADA; zero unexplained lovelace; collateral preserved. Account remains active. Evidence: agilefi-tests/security/preprod/AGILEFI004.zip. 40/40 SHA-256 entries verified; 21/21 source hashes matched as reported by the implementation review. Gitleaks reported six public ownerKeyHash false positives. Total: 19 security executions across three environments, 539 security checksum entries, 19 confirmed Preprod transactions across three instances. SEC-02–SEC-09 Preprod and direct node rejection remain unverified. Final shared-source Yaci regression is pending release approval.

[AGILEFI004 evidence archive](agilefi-tests/security/preprod/AGILEFI004.zip)

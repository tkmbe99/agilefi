# DEVELOPER_EXPERIENCE

## 2026-12-10 — bootstrap baseline

- cardano-init scaffold first commit preserved; independent reference tree identical.
- Koios adapter and optional Mesh version tooling installed by bootstrap; no AgileFi-specific code yet.
- Build and devnet tests passed (56 distinct tests); integration took approximately 374 seconds.
- Vite frontend built and launched; Chrome and Firefox no console errors reported.
- No new Mesh SDK bug established in this session.

## 2026-12-10 — upstream API review

- The public scaffold pins contracts-library-aiken v0.1.0 and @contracts-library/meshjs 0.2.0. Tagged Aiken Settings code accepts a caller-supplied datum predicate at mint, propose and apply. The MeshJS 0.2.0 tag provides Settings transaction composition parts. The installed package, compiled ABI and Mesh SDK integration still need verification against the current source archive.
- No tool defect or workaround was established during this review. Versions and bootstrap test results are unchanged.


## 2026-12-10 — Mesh and Yaci integration

- Parallel Yaci faucet funding consumed the same UTxO (All inputs are spent / HTTP 500 Topup failed). Serial Vitest worker execution avoided the conflict.
- Yaci asset objects include additional metadata; compare unit and quantity rather than complete objects. Neither issue was a confirmed AgileFi validator defect.

## 2026-12-11 — Preprod framework and evidence

- Historical read-only Koios verification retrieves transaction info, CBOR, fees, input/reference/collateral UTxOs, outputs and mint/burn. Anonymous calls omit empty Authorization headers. Evidence currently uses Koios Preprod.
- Structured deployment child records builder evidence without depending solely on stdout. Persist pending submissions before broadcast; recover the existing ID rather than resubmit.
- Financial reconciliation uses exact lovelace and asset quantities, four wallets plus both script states, and real fees. Conditional collateral return is not credited to valid transactions. Dry-run projections and observed state are separate.
- Controlled SIGINT/SIGTERM fixture tests verify partial ZIP, INTERRUPTED status, valid checksums, no abandoned child, preserved pending operation and explicit recovery without retransmission.
- PP-12 reconciliation checks Propose and Apply independently and globally. Negative tests require a verified script rejection and unchanged UTxOs; infrastructure errors are not PASS.
- Definitive run: 15/15, 1,207/1,207 checks, fees 4.270175 tADA and zero unexplained lovelace; evidence archived at commit 111ce3a. Review IV closed. Frontend is next.

## 2026-12-12 — frontend and release

Reference release: v0.2.0 (519a02e); documentation and offline evidence verification update: 211e554, 12 December 2026. The latter is a subsequent local commit, not a new release.

Final regression: 133/133 distinct tests (62 Aiken, 66 MeshJS including Yaci, 5 frontend). Six additional offline evidence-verifier tests passed separately. AGILEFI001: 15/15 lifecycle cases, 10 confirmed transactions, five local evaluation rejections, closed. AGILEFI002: six confirmed transactions, active demonstration; preserve unchanged. No new node-level adversarial submissions. Preprod only; no certified audit or Mainnet readiness claim.

Wallet network and identity drift required fresh CIP-30 checks and Preprod UTxO corroboration. Finite ledger validity and explicit unknown-submission handling prevent unsafe retries. Clean-clone testing confirmed the documented workflow. See COMPATIBILITY.md and SECURITY.md.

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

[AGILEFI004 evidence archive](../agilefi-tests/security/preprod/AGILEFI004.zip)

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

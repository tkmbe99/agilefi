# AgileFi frontend — Preprod demo

## Start

From the repository root, after installing the normal Cardano development prerequisites:

```bash
AGILEFI_INSTANCE_ID=AGILEFI002 just dev-frontend
```

Open http://127.0.0.1:5173 in a browser with Lace or Eternl. The command builds the off-chain package, installs frontend dependencies if missing, starts Vite and the local Node/MeshJS API. No separate API process is needed. The app is local-only (loopback; same-origin POST JSON). Do not expose it on the LAN or Internet; this development API is not a production multi-user service.

Copy `.env.example` to `.env.local` if configuration changes are needed. The API uses Koios Preprod; Preview and Mainnet are intentionally blocked. Leave INDEXER_URL empty. Optional KOIOS_API_TOKEN or KOIOS_ENV_FILE are loaded by the backend only. The existing default private Koios secret file is supported. Do not put credentials in VITE_ variables, tracked files or screenshots.

## Demo workflow

1. Select Preprod in Lace (DEV-A), connect it, and refresh. CIP-30 network ID 0 indicates a testnet; the API checks selected UTxOs against Koios Preprod before signing.
2. Create Settings with DEV-B Finance address, DEV-D Supplier address, and cumulative budget (e.g. 30 tADA). Build/evaluate, review transaction outputs and fee, then explicitly sign & submit in the wallet.
3. Check confirmation before opening Account (e.g. 100 tADA). The browser never sends a mnemonic or private key. A public claimed address is used for preflight only; wallet-provided witnesses authenticate the required signing key before submission. On-chain validation is authoritative.
4. In Eternl (DEV-B), connect Finance, refresh, choose the allowed supplier and pay within budget. Owner can authorize payment or deposit. Errors are shown without an automatic retry.
5. For policy changes, connect Owner, supply the complete new policy; an empty Finance field revokes Finance. Propose and Apply are distinct; wait until the pending policy becomes eligible. Active permissions remain unchanged until confirmed Apply.
6. Optionally close Settings and recover Account; each requires explicit closure acknowledgement, build review and wallet signature. Do not close an instance intended for the live demo.

An uncertain submission blocks further operations. Click **Check confirmation**; this checks the original transaction ID only and never broadcasts again. If the indexer is unavailable or cannot confirm normal outputs, wait and retry the read-only check. Do not delete the pending file or create a replacement deployment while the result is unknown.

AGILEFI001 is immutable historical evidence. The application reads its committed operational records but cannot use it as an active instance. New instance IDs must not collide with existing deployments/records.

## Persistence and Explorer

- Local public deployment parameters: `frontend/.runtime/<instance>/deployment.json` (compatible with the existing CLI record format).
- Local unresolved submission: `frontend/.runtime/<instance>/pending.json`. Retain across restart; back up runtime with the records. Neither includes signing secrets.
- Unsigned previews use the existing independent dry-run sequence under `dry-runs/`; they are not ledger events. Submit records: `agilefi-records/preprod/<instance>/transactions/`, using the existing archive's numbering and status transitions. Pending/timeout are local records; confirmed records require indexed validity, fee and expected output verification. Historical records are read-only. The Verify button checks known confirmed IDs via Koios again, not arbitrary IDs.
- Explorer is record-based, not a complete external transaction index. Operations performed by other tools without records are not discovered automatically. The standard Preprod test evidence remains separate.
- No changes to Aiken validators, MeshJS builders, dependency pins or the existing Preprod test framework.

## Verification

```bash
cd ~/agilefi
just test-frontend
```

Runs TypeScript/Vite build, ESLint and Node integration tests against synthetic wallets and the Mesh local evaluator; no network submits. The fixture covers full Settings/Account lifecycle, authorization preflight, signing, archive records and restart recovery. Actual Lace/Eternl and real Preprod demonstration require manual verification.

## Review V targeted corrections

Refresh, build, preflight, and submission reacquire wallet identity and verify the
wallet UTxOs against Koios Preprod. CIP-30 network ID 0 alone does not distinguish
Preview from Preprod. An empty, inconsistent, unsupported or unverified wallet is
blocked; reconnect a funded Preprod wallet. Role presentation is prospective
before Settings launch and deployment/policy-based afterwards. Wallet witnesses
remain authoritative for signing; preflight is not a cryptographic login.

Every frontend-built transaction has a finite ledger upper validity slot (up to
180 seconds from the observed chain tip, preserving the existing proposal
window). Apply also retains its required lower bound. The UI preview expires
after at most 120 seconds or at the ledger deadline, whichever is earlier. The API
rechecks identity, role, inputs, reference inputs, collateral and time before
signing and submission. An uncertain submission remains recoverable without retry.

Reload restores the last screen and fetches the public instance and archive; it
does not restore a signing session. After submission, check confirmation and
reconnect before another operation. Historical Explorer distinguishes archived
confirmation from live verification, shows record counts and available amounts,
and displays recorded rejection notes. No operation is sent by restoring a screen.

Run `just test-frontend` before manual testing. UI-13, UI-14B, UI-15 and UI-16
require actual wallet/connector re-verification in the browser. A connector
returning stale network/UTxO data even after re-enabling cannot be independently
trusted solely from CIP-30; the ledger evidence check does not identify the
wallet application's selected UI network if the connector misreports it.

## Security validation milestone — 13 December 2026 (v0.2.2 candidate)

AGILEFI003: nine distinct security cases (SEC-01–SEC-09), 9/9 PASS in Local Evaluator and 9/9 PASS in Yaci Devnet (18 executions; zero FAIL or INCONCLUSIVE). Negative attempts stopped at compiled validator evaluation; positive controls were simulated locally and confirmed in Yaci. Captured financial state and collateral were reconciled. SEC Preprod execution and direct node rejection remain unverified. No production audit or Mainnet readiness claim.

Previous regression: 133/133; offline evidence verifier: 6/6; security suite: nine distinct cases, 18 successful executions. These are separate suites, not a new combined regression run.

Reported independent evidence review: 233/233 Local Evaluator and 266/266 Yaci SHA-256 entries (499 total); 18 security source files matched the reviewed snapshot. The shared preprod/evidence-files.mjs hash matched between batches but its content was not independently checked against the source snapshot.

AGILEFI001 remains closed; AGILEFI002 remains active and must not be used for security tests. Its consolidated package contains original records and screenshots plus a retrospective report, not a new ledger observation. Evidence paths: agilefi-tests/preprod/AGILEFI001.zip; agilefi-tests/frontend/preprod/AGILEFI002.zip; agilefi-tests/security/local-evaluator/AGILEFI003.zip; agilefi-tests/security/devnet/AGILEFI003.zip.

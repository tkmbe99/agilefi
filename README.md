# AgileFi Business Accounts

AgileFi is a non-custodial programmable business-account protocol on Cardano. Its MVP separates treasury ownership from delegated Finance payments. Aiken validates supplier allowlists, cumulative spending limits and account identity; MeshJS builds transactions. The Owner can recover funds even after Settings is closed. Built for the Always True DevX Hackathon using cardano-init and IOG Contracts Library.

## Status — v0.1.0

Backend and definitive Preprod lifecycle complete. The initial CIP-30 frontend and local MeshJS API are implemented; live wallet/Preprod demo verification is pending. AGILEFI001 is closed historical evidence, not an active demonstration deployment.

## Architecture

- Settings: one-shot NFT, current and pending policy, Owner-only changes; Finance revocation takes effect on Apply. Reuses Contracts Library mint/spend handlers and MeshJS helpers.
- Account: independent one-shot Account NFT, holds ADA and native assets, cumulative Finance counter, Owner-only deposits and recovery; both payment roles use the supplier allowlist.
- Off-chain: MeshJS builders, public deployment records, recovery and Koios provider. Yaci DevKit provides local integration tests.
- Specifications: [Settings](spec/agilefi_settings.md), [Account](spec/agilefi_account.md).
- Frontend: React dashboard, CIP-30 wallet connection, operation previews, role-aware controls, policy views and record-based Explorer; live verification pending.

## Build and test

From the repository root:

```bash
just build
CARDANO_INIT_REQUIRE_DEVNET=1 just test
```

62 Aiken checks and 66 distinct off-chain tests including Yaci passed at execution commit `69a24ce`. Without Yaci, two integration tests are skipped. The manual Preprod suite is separate and never submits transactions through just test.

## Network and provider

The default shared root configuration is Preprod via Koios (`CARDANO_NETWORK=preprod`, `CARDANO_PROVIDER=koios`). A local Yaci `INDEXER_URL` takes precedence; leave it empty for Preprod. Koios token `KOIOS_API_TOKEN` is optional where anonymous access is supported. Demeter is an alternative provider, not a requirement. Keep API tokens and signing phrases outside tracked configuration. Never use Mainnet for these tests.

### AgileFi Settings and Account

The off-chain package exports `AgileFiSettings` and `AgileFiAccount`.
Both take the network, provider and payer wallet used by the existing Mesh
bindings. Build the on-chain component first to bundle the AgileFi scripts.

- `AgileFiSettings.launch` returns the Settings instance and an unsigned transaction.
  The instance can fetch, propose, apply and close its Settings UTxO.
- `AgileFiAccount.open` takes a launched Settings deployment and an initial
  asset value. The returned instance can fetch, deposit, pay and close. For a
  Finance payment, construct the instance with the same deployment and the
  Finance payer wallet. ADA amounts and token quantities use `bigint`.
- Use `await built.sign()` and `await built.submit()`, then wait for the
  transaction to be indexed before constructing the next transaction. Retain
  each instance's `deployment` object to re-derive its address and NFT.
  The Owner's change address is fixed as the recovery address at account opening.

Deposits require the Owner's signature. The MeshJS opening builder requires
the Account Owner to match the Settings Owner. The Account validator binds
the Settings asset and authenticates its reference input with its own policy
reader. The equality between the Owners is an off-chain rule. The Settings
validator uses the Contracts Library mint and spend handlers, and its
transactions reuse the Contracts Library MeshJS helpers.

The Node entry point exports `saveAgileFiDeployment(path, input, deployment, ids)`
and `loadAgileFiDeployment(path, input)`. Pass the confirmed creation
transaction IDs as `ids.settings` and `ids.account`. The file contains public
parameters, the network, script identities and transaction IDs. On load,
supply the intended network, provider and wallet again. The loader verifies
the network and re-derives both script identities before returning the instances.

The default Settings apply delay is zero milliseconds. A pending proposal
leaves the current policy in effect until Apply is confirmed. For a larger
proposal datum, `settings.propose(policy, ttlMs, topUp)` accepts extra lovelace
from the payer to satisfy min-ADA.

The off-chain test suite builds and evaluates the full AgileFi lifecycle with
Mesh's local Plutus evaluator. With `INDEXER_URL` and `YACI_ADMIN_URL` from the
devnet, the same lifecycle also runs with signed submissions to Yaci, including
closing Settings and recovering the old account before opening a new one.

```bash
just -f on-chain/Justfile build
just -f off-chain/Justfile test
CARDANO_INIT_REQUIRE_DEVNET=1 just test-integration
```

## Definitive Preprod evidence

Execution commit: `69a24ce`. Evidence archive commit: `111ce3a`. Network: Preprod, provider: Koios; instance AGILEFI001 (closed).

### Settings (historical, closed)

- Script address: `addr_test1wz8sw09u2c3tcl4aez8jzjlnk8lq5krv6lurzz08cxryk2cpp8u82`
- Policy ID: `8f073cbc5622bc7ebdc88f214bf3b1fe0a586cd7f83109e7c1864b2b`
- NFT unit: `8f073cbc5622bc7ebdc88f214bf3b1fe0a586cd7f83109e7c1864b2b73657474696e6773`
- Creation transaction: `c193eedeb868162c2b233ef1e85238e03bf2a015ac230a8aa92d432ce982ac0e`

### Account (historical, closed)

- Script address: `addr_test1wzwe58j0dy9t6kqpwjt63x99wzm3j3gtlj9tw5al7q22twqcf98xz`
- Policy ID: `9d9a1e4f690abd58017497a898a570b719450bfc8ab753bff014a5b8`
- NFT unit: `9d9a1e4f690abd58017497a898a570b719450bfc8ab753bff014a5b86163636f756e74`
- Creation transaction: `cdd846b307e68ff2af8a3086f46817de1c1a7397d071b5c67079201535ed1715`

All 15 Preprod cases passed, with 1,207/1,207 verification checks, 332/332 global and 289/289 individual checksums, 10 confirmed transactions, five expected local script evaluation rejections, and one read-only verification. Fees totaled 4.270175 tADA; unexplained difference zero lovelace. Settings and Account closed successfully; 45 tADA recovered from Account.

- [Original evidence ZIP](agilefi-tests/preprod/AGILEFI001.zip)
- [Operational JSON records](agilefi-records/preprod/AGILEFI001/transactions/)
- [Preprod guide and individual commands](off-chain/tests/preprod/README.md)

For a new authorized test instance only, after configuring funded Preprod wallets privately:

```bash
cd off-chain
npm run build
source tools/read_datas < ~/AGIL_Datas
AGILEFI_INSTANCE_ID=AGILEFI002 node tests/preprod/run-all.mjs --output-dir /tmp/AGILEFI002
# For an explicitly authorized full closing lifecycle, add --submit --allow-close.
```

Dry-run is the default and cannot simulate an entire dependent lifecycle without changing on-chain state. The runner stops advancing after the first simulated state-changing case. Never reuse AGILEFI001 or overwrite its evidence. A separate active demo deployment will have its own identities.

## Limitations

Owner equality is checked off-chain, not enforced as an Account on-chain invariant. The unique supplier output restriction remains. Operational audit records, a record-based Explorer and initial user-friendly preflight validation are implemented; live wallet and Preprod demo verification remain pending. The exact min-ADA boundary was evaluated but not submitted. Additional adversarial security tests TF-19–TF-23 are deferred. Historical ledger verification currently uses Koios Preprod.

Expected negative cases are rejected before submission by script evaluation and are not invalid transactions included in the blockchain. Independent Review IV checked the sources and archived evidence; tests were not independently rerun and archived evidence was not independently fetched again from the live network. This is not a certified security audit or Mainnet approval.

## Frontend demo

Start from the repository root:

```bash
AGILEFI_INSTANCE_ID=AGILEFI002 just dev-frontend
```

Open http://127.0.0.1:5173 with Lace or Eternl on Preprod. The local backend retains the existing MeshJS builders, uses Koios and accepts only public wallet address/UTxOs and transaction witnesses. No mnemonic or provider secret enters the browser. See [frontend setup, operation guide and tests](frontend/README.md) and [environment example](frontend/.env.example). AGILEFI001 remains closed and read-only; the demo uses a distinct instance. New transactions require a deliberate build, review, and wallet signature. Recovery checks an uncertain transaction without broadcasting again.

## Development and attribution

See [pre-existing tooling](PREEXISTING_TOOLING.md). Final team information, public delivery review and pitch remain to be completed.

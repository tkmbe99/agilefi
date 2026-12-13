# AgileFi Preprod test cases

Run these scripts manually with Node 22 or later. The regular `just test` and
`npm test` commands do not run this suite. Use funded Preprod wallets and Koios.
Build the off-chain code before running the tests.

```bash
cd ~/agilefi/off-chain
npm run build
source tools/read_datas < ~/AGIL_Datas
```

Keep `~/AGIL_Datas` outside the repository. Its four values are, in order, the
DEV-A Owner, DEV-B Finance, and DEV-C Unauthorized recovery phrases, followed
by the DEV-D Supplier address. Blank lines and lines starting with `#` are
ignored. The loader derives and exports the three signing addresses, exports
the supplied address for DEV-D, and selects Preprod and Koios.

### Environment variables

| Variable | Purpose | Required for | Sensitive |
| --- | --- | --- | --- |
| `AGILEFI_OWNER_ADDRESS` | DEV-A Owner payment address | Owner signing, full suite, wallet snapshot | No |
| `AGILEFI_FINANCE_ADDRESS` | DEV-B Finance payment address | Finance signing, initial policy, full suite, wallet snapshot | No |
| `AGILEFI_SUPPLIER_ADDRESS` | DEV-D Supplier payment address | Initial policy, payment tests, full suite, wallet snapshot | No |
| `AGILEFI_UNAUTHORIZED_ADDRESS` | DEV-C Unauthorized payment address | Later lifecycle cases, full suite, wallet snapshot | No |
| `AGILEFI_MNEMONIC_OWNER` | DEV-A signing phrase | Owner operations and deployment CLI | Yes |
| `AGILEFI_MNEMONIC_FINANCE` | DEV-B signing phrase | Finance operations and positive controls | Yes |
| `AGILEFI_MNEMONIC_UNAUTHORIZED` | DEV-C signing phrase | Unauthorized payment test | Yes |
| `AGILEFI_INSTANCE_ID` | Selects the deployment and evidence files | Optional, defaults to `AGILEFI001` | No |
| `AGILEFI_OFF_CHAIN_DIR` | Overrides the off-chain directory used by `read_datas` | Optional | No |
| `CARDANO_NETWORK`, `CARDANO_PROVIDER` | Shared network and provider selectors | Set to `preprod` and `koios` for these tests | No |
| `INDEXER_URL`, `YACI_ADMIN_URL` | Shared local-devnet endpoints | Local devnet only. Keep `INDEXER_URL` empty for Preprod. | No |
| `KOIOS_API_TOKEN`, `KOIOS_ENV_FILE` | Optional Koios token and token-file override | As required by the provider | Token and file contents |
| `DEMETER_API_KEY` | Shared Demeter API key | Demeter only | Yes |

AgileFi signing checks the derived address against the configured role address.
The GiftCard CLI continues to use its own `MNEMONIC` setting.

For read-only wallet evidence, build the off-chain code, configure the four public
addresses and provider, and run the snapshot tool from the repository root:

```bash
node off-chain/tools/wallet-snapshot.mjs
```

The tool requires no mnemonic. It measures the configured addresses only, with
complete UTxO references, exact values, native assets and timestamps. Its exit
code is nonzero if any address query fails. The tool prints the absolute path of
the JSON file. The default path is `/tmp/agilefi-wallets-YYYYMMDD-HHMMSS-mmmZ.json`,
using the UTC `startedAt` from the snapshot. Files have mode `0644` and existing
paths are rejected.

Use `--output-dir` to collect multiple timestamped snapshots in one directory.
Use `--output` for the exact filenames expected by a test case. The options
are mutually exclusive and accept absolute paths or paths relative to the current
working directory. The tool creates missing parent directories.

```bash
node off-chain/tools/wallet-snapshot.mjs --output-dir /tmp/AGILEFI001/wallet
node off-chain/tools/wallet-snapshot.mjs --output "$case_dir/before/wallets.json"
node off-chain/tools/wallet-snapshot.mjs --output "$case_dir/after/wallets.json"
```

`AGILEFI_INSTANCE_ID` defaults to `AGILEFI001`. Its local CLI files are
`settings-preprod.json` and `deployment-preprod.json` in `off-chain/`.
Additional IDs such as `AGILEFI002` use ID-qualified filenames.
Test amounts are fixed
to the small Preprod scenario. All amounts below are in tADA.

| ID | Script | Expected result |
| --- | --- | --- |
| PP-01 | `pp-01-create-settings.mjs` | Create Settings with DEV-B as Finance, DEV-D as sole supplier, and a budget of 30. |
| PP-02 | `pp-02-open-account.mjs` | Open Account with 100 and zero Finance spending. |
| PP-03 | `pp-03-verify-deployment.mjs` | Reconstruct both contracts from JSON and check the creation NFTs and live outputs. |
| PP-04 | `pp-04-finance-payment.mjs` | Pay DEV-D 10. Balance 90, Finance spent 10. |
| PP-05 | `pp-05-budget-rejection.mjs` | Reject a 50 payment. Balance 90, Finance spent 10. |
| PP-06 | `pp-06-finance-payment.mjs` | Pay DEV-D another 15. Balance 75, Finance spent 25. |
| PP-07 | `pp-07-cumulative-limit.mjs` | Reject a 6 payment when 5 remains in the Finance budget. |
| PP-08 | `pp-08-owner-payment.mjs` | Owner pays DEV-D 50. Balance 25, Finance spent 25. |
| PP-09 | `pp-09-unauthorized-payment.mjs` | Reject the DEV-C payment. |
| PP-10 | `pp-10-owner-deposit.mjs` | Owner deposits 20. Balance 45, Finance spent 25. |
| PP-11 | `pp-11-unauthorized-settings.mjs` | Reject the Finance Settings proposal. |
| PP-12 | `pp-12-revoke-finance.mjs` | Propose revocation, then apply it and verify the resulting policy. |
| PP-13 | `pp-13-revoked-finance-payment.mjs` | Reject the DEV-B payment after revocation. |
| PP-14 | `pp-14-close-settings.mjs` | Close Settings and burn its NFT. |
| PP-15 | `pp-15-close-account.mjs` | Close Account and recover funds and native assets to DEV-A after Settings closes. |

Run any case with `node tests/preprod/<script>`. Creation uses the existing
deployment CLI. Successful submissions wait for confirmation and verify the
resulting state before returning. A negative case passes only when the
spending script rejects the attempt and the on-chain state is unchanged.
Its positive control must build successfully. The negative case evaluates
locally in either mode and never broadcasts a rejected transaction.

```bash
node tests/preprod/pp-08-owner-payment.mjs
node tests/preprod/pp-08-owner-payment.mjs --submit
node tests/preprod/pp-09-unauthorized-payment.mjs --submit
node tests/preprod/pp-12-revoke-finance.mjs --submit
node tests/preprod/pp-14-close-settings.mjs --submit --allow-close
node tests/preprod/pp-15-close-account.mjs --submit --allow-close
```

PP-12 stores Propose and Apply independently. Add `propose` or `apply` before
the flags to operate on only one stage. A default dry-run builds Propose.
Apply requires a confirmed proposal and waits for its scheduled chain time.

## Run a range

```bash
# Simulate the next transaction for the current instance.
node tests/preprod/run-all.mjs --from PP-08 --to PP-08

# Continue the current instance through the last non-closing case.
node tests/preprod/run-all.mjs --from PP-08 --to PP-13 --submit

# Run all cases for the definitive instance after archiving the preliminary run.
AGILEFI_INSTANCE_ID=AGILEFI001 node tests/preprod/run-all.mjs --submit --allow-close
```

PP-14 closes Settings. PP-15 closes Account and recovers its funds. Both
require explicit `--allow-close` for a submit. Submit mode stops at the first
unexpected result. In default mode, the runner stops advancing after the
first simulated state-changing case and reports later selected cases as
SKIPPED. A successful simulation leaves the live state unchanged.

## Evidence output

All individual cases and `run-all.mjs` accept `--output-dir DIRECTORY`.
Configure the four public wallet addresses before running a case.
Install the `zip` command to create archives. Individual cases with
`--no-zip` do not require it. An explicit path is resolved from the shell's current directory.
With no path, the tool creates a unique, UTC-stamped temporary directory.

```bash
# Capture one case. Add --submit when you are ready to broadcast.
node tests/preprod/pp-10-owner-deposit.mjs --output-dir /tmp/AGILEFI001/PP-10

# Run the definitive instance after the preliminary archive has been backed up.
AGILEFI_INSTANCE_ID=AGILEFI001 node tests/preprod/run-all.mjs --output-dir /tmp/AGILEFI001 --submit --allow-close
```

The output directory must be empty or new and outside the permanent archive.
Do not reuse the same directory after a failure or recovery. Run recovery
against the original operation record and pass a new evidence directory. The
runner creates one subdirectory per executed case and stops on failure. Keep
dry-run and submit evidence in distinct directories.

Each case saves wallet snapshots, Account and Settings state, its expected
results, changed operational JSON, any linked dry-run, positive controls,
indexed blockchain confirmation evidence when applicable, and redacted stdout
and stderr. PP-12 captures an intermediate snapshot between Propose and Apply
when executing both in one invocation. The manifest identifies every capture by
phase and relative path. Positive controls and rejected evaluations are built
locally without signing or submission. The CLI does not re-run a previous
dry-run solely to populate the evidence folder.

Each execution writes `summary.json`, `summary.txt` and `SHA256SUMS` and
prints the absolute evidence directory. An individual case creates a sibling
ZIP by default. Add `--no-zip` to keep the case evidence as files only.
The runner passes `--no-zip` to each case and creates one sibling ZIP of the
entire run, including partial evidence on failure. Case folders also include
`evidence-manifest.json`, `result.json` and `report.txt`. A full-range runner
copies the operational JSON tree to
`agilefi-records/preprod/<instance>/` within the evidence directory, including
hidden migration backups. Operational records stay in their original location.
Known configured secrets are removed from logs. Operational files that contain
credential fields or match configured secrets are excluded and fail the
evidence capture. No environment files are copied.

Failures and controlled interruptions retain partial evidence. An interruption
stops the runner before the next case. An operation already in progress can
still finish. Use the confirmed or pending records to determine the chain state
before resuming. Hard termination or power loss can prevent ZIP finalization.

### Financial and source verification

The evidence keeps the independent case definition and its effective dry-run,
submit or recovery expectations in `expected.json`. Reports record each check
with its expected value, observed value and verdict. The framework reconciles
decimal lovelace, exact wallet and script UTxO sets, transfers, fees and NFTs.
Dry-runs, read-only cases and expected rejections require identical before and
after state. The builder projection is saved separately for a successful
dry-run. Recovery reconciles the indexed transaction without assuming the
initial snapshot predates inclusion.

For confirmed transactions, the framework validates the indexed transaction
CBOR against its ID and block and resolves spent, reference and collateral
inputs. A collateral return in the body is a conditional output and is not
credited to the valid transaction. A failed or missing chain lookup is
incomplete evidence, not a successful reconciliation.

`run-info.json` and `environment.json` record the Git revision and working tree,
tool versions and public configuration. A lifecycle run copies the first and
last available successful captures to `initial/` and `final/` and records
their source case. A partial run or unavailable required evidence does not
produce a successful lifecycle result. The runner distinguishes PASS, FAIL,
INCOMPLETE and INTERRUPTED. Deployment uses a structured child channel for
builder evidence. On interruption it suppresses new submissions where possible
and preserves a pending deployment for recovery if submission may have started.

Run the offline framework checks:

```bash
npm test -- tests/preprod/reconciliation.test.mjs
```

### Review PP-01 before submitting the lifecycle

Use the individual case for the preliminary dry-run. Omit `--submit` and
`--no-zip` so the case stays local and generates a reviewable ZIP.

```bash
node tests/preprod/pp-01-create-settings.mjs --output-dir /tmp/AGILEFI001/PP-01-dry
(cd /tmp/AGILEFI001/PP-01-dry && sha256sum -c SHA256SUMS)
unzip -t /tmp/AGILEFI001/PP-01-dry.zip
```

Review its manifest, snapshots, changed records and logs. Preserve the
preliminary ZIP and the corresponding operational records separately before
starting the definitive lifecycle. Wait for review approval and use a new,
empty evidence directory for the full run.

## Evidence and recovery

Preserve the closed preliminary `AGILEFI001` in the private repository before the
definitive run. Copy the complete instance directory, including hidden migration
backups, and both local deployment JSON files. Verify byte equality between the
sources and the private copy, then commit and push the backup to the private
origin before moving the old records out of the active paths. Keep all original
filenames and record contents. The public `agilefi-records/` directory remains
available for separately reviewed definitive evidence.


Transaction evidence is under
`agilefi-records/preprod/<instance>/transactions/` or
`agilefi-records/preprod/<instance>/dry-runs/`, according to the chosen mode.
Each directory has its own sequence. JSON holds the optional `testId`, the
status history, and a matching `relatedDryRunId` when the archive can identify
one. Records use mode `0644`. On-chain read-only PP-03 does not create an
operation record.

On timeout, use the original record and check the reported transaction ID
before proceeding. For PP-01 and PP-02, run the same script with `--recover`
to verify and finalize the CLI's existing pending deployment JSON. For other
submitting scripts, pass `--recover <record.json>`. For PP-12, specify the
affected stage explicitly before `--recover`. Recovery only checks and updates
existing evidence. After confirmation, resume at the next outstanding case.


### Final review verification

Dry-run projections use only captured inputs and builder outputs, with exact
lovelace and asset reconciliation. The hypothetical result and its checks are
written in `projected-state.json`. Observed before/after captures remain
separate. PP-12 checks proposal policy and fee before allowing Apply, and
reconciles Apply separately as well as the entire case.

Local subprocess tests send real SIGINT and SIGTERM to an isolated fixture.
The deployment child cannot submit to any network. The tests verify the
partial ZIP and checksums, preservation of an unresolved transaction, exit
of the child process, refusal to retry, and explicit recovery of the same ID.
Run with `npm test -- tests/preprod/interruption.test.mjs`. Optionally set
`AGILEFI_INTERRUPT_EVIDENCE_DIR` to an absolute new directory to retain the
synthetic evidence for independent review.

Historical ledger verification is read-only: Koios provides transaction info,
CBOR and referenced outputs. Anonymous requests omit Authorization instead of
sending an empty Bearer header.

## Security validation milestone — 13 December 2026 (v0.2.2 candidate)

AGILEFI003: nine distinct security cases (SEC-01–SEC-09), 9/9 PASS in Local Evaluator and 9/9 PASS in Yaci Devnet (18 executions; zero FAIL or INCONCLUSIVE). Negative attempts stopped at compiled validator evaluation; positive controls were simulated locally and confirmed in Yaci. Captured financial state and collateral were reconciled. SEC Preprod execution and direct node rejection remain unverified. No production audit or Mainnet readiness claim.

Previous regression: 133/133; offline evidence verifier: 6/6; security suite: nine distinct cases, 18 successful executions. These are separate suites, not a new combined regression run.

Reported independent evidence review: 233/233 Local Evaluator and 266/266 Yaci SHA-256 entries (499 total); 18 security source files matched the reviewed snapshot. The shared preprod/evidence-files.mjs hash matched between batches but its content was not independently checked against the source snapshot.

AGILEFI001 remains closed; AGILEFI002 remains active and must not be used for security tests. Its consolidated package contains original records and screenshots plus a retrospective report, not a new ledger observation. Evidence paths: agilefi-tests/preprod/AGILEFI001.zip; agilefi-tests/frontend/preprod/AGILEFI002.zip; agilefi-tests/security/local-evaluator/AGILEFI003.zip; agilefi-tests/security/devnet/AGILEFI003.zip.

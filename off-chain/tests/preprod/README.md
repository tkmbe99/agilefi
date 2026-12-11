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
ignored. The loader exports `MNEMONIC_OWNER`, `MNEMONIC_FINANCE`,
`MNEMONIC_UNAUTHORIZED`, the role addresses, and the Owner alias `MNEMONIC`
used by the deployment CLI. It selects Preprod and Koios.

`AGILEFI_INSTANCE_ID` defaults to `AGILEFI001`. That instance uses the existing
`settings-preprod.json` and `deployment-preprod.json` in `off-chain/`.
For a new instance, use an unused ID such as `AGILEFI002`. Its local CLI files
are `AGILEFI002-settings-preprod.json` and `AGILEFI002-deployment-preprod.json`.
Existing deployment archive filenames are unchanged. Test amounts are fixed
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

# Run all cases on a fresh instance, including both closures.
AGILEFI_INSTANCE_ID=AGILEFI002 node tests/preprod/run-all.mjs --submit --allow-close
```

PP-14 closes Settings. PP-15 closes Account and recovers its funds. Both
require explicit `--allow-close` for a submit. Submit mode stops at the first
unexpected result. In default mode, the runner stops advancing after the
first simulated state-changing case and reports later selected cases as
SKIPPED. A successful simulation leaves the live state unchanged.

## Evidence and recovery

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

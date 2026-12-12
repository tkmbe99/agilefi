# AgileFi Business security and evidence

## Scope and trust

This review covers the v0.2.0 testnet MVP. Independent audit, production readiness and post-quantum security remain unverified. Assume a client can misreport a role or construct an inconsistent request, a wallet can switch accounts, and an indexer can lag. Review the actual outputs, network, fee and signing request in a trusted wallet. A compromised Owner key can authorize sensitive policy changes and recovery. Protect signing devices and keep secrets outside the repository.

Cardano validates transaction witnesses and script conditions. The UI displays a provisional role. The API checks Preprod UTxOs through Koios because a testnet network ID alone is ambiguous. Provider responses and local history support reconciliation. They cannot establish complete chain history. Retain deployment parameters, original records and independent confirmation references.

## Financial rules

- [Account](on-chain/validators/agilefi_account.ak) tracks a unique Account NFT and cumulative Finance spend. The opening builder checks that Account and Settings have the same Owner. The Account validator does not independently establish that equality. Verify the pairing when opening an account.
- Payments use live Settings. Owner and Finance both need a positive payment to an authorized full supplier address with a unique matching output. Check the continuing Account value, NFT, retained assets and datum. Owner payments leave Finance spend unchanged.
- Finance needs the active key and enough cumulative budget. The new total must include the full payment. Deposits and replacement Finance keys preserve historical spend. A lower limit can leave no available budget.
- The Owner controls Settings. A proposal leaves the existing policy active until application. Check revocation against the applied policy. Finance cannot administer Settings or close the Account.
- Owner recovery can proceed after Settings closure. Account closure requires NFT burn and recovery to the designated address of at least the Account ADA and all other native assets. Budget authority does not grant recovery authority.

## Evidence by invariant

The release reports 62 Aiken, 66 MeshJS including Yaci, and 5 frontend tests. The Preprod demonstrations report 15 lifecycle cases and 16 confirmed operations across two instances. The following review reuses existing evidence. No additional node submissions were made.

| Case | Invariant | Strongest evidence reviewed for this mapping |
|---|---|---|
| SEC-01 | Finance amount within budget | PP-05 rejected during evaluation, 50 tADA attempt and 10 tADA control |
| SEC-02 | Cumulative limit | PP-07 rejected during evaluation, 6 tADA attempt and 2 tADA control |
| SEC-03 | Authorized payment signer | PP-09 unauthorized payment rejected during evaluation |
| SEC-04 | Owner controls policy | PP-11 Finance proposal rejected during evaluation |
| SEC-05 | Applied revocation stops Finance | PP-13 revoked payment rejected during evaluation |
| SEC-06 | Owner alone closes | Aiken finance_cannot_close covers Finance only |
| SEC-07 | Supplier on allowlist | Aiken rejects_wrong_supplier_for_either_role |
| SEC-08 | Accurate accumulated spend | Aiken finance_payment_cannot_understate_spend |
| SEC-09 | Fixed recovery destination | Aiken close_requires_recovery_address |

Run `python3 tools/check_security_evidence.py` from this checkout. The [archive](agilefi-tests/preprod/AGILEFI001.zip) matched its pinned SHA-256, all 332 global manifest entries and all 15 case manifests. Five evaluation records matched their expected stage and passed their archived checks. Each had a successful unsigned control. Full before and after contract snapshots matched. All four configured addresses retained identical balances, assets and UTxOs in each pair. These comparisons cover only the captured addresses and times. No submitted transaction, ledger phase or collateral event exists for these five attempts. Hashes establish consistency with the pinned copy. They cannot authenticate an original observation.

## Acceptance criteria for future evidence

For each case preserve the invariant, expected reason, isolated deployment identity, network, timestamped initial and final state, wallet balances, UTxOs, control and exact response. Retain transaction ID and serialized bytes where available in restricted evidence. Record the submission method and distinguish local evaluation, provider refusal and attributable node response. Assign Phase 1 or Phase 2 only with supporting evidence. A generic exception, unrelated construction error or untraceable response leaves the targeted node claim INCONCLUSIVE for that run.

Reconcile all inputs, outputs, fees, asset changes, collateral inputs and collateral return against observed ledger state. Record PASS only for an attributable rejection of the intended condition with a working control and successful reconciliation. Record FAIL for a confirmed violation. Stop on unexpected changes or uncertain status, check read-only history and never automatically resubmit. Archive raw records with a manifest and SHA-256 checksums. Exclude secrets and unreviewed transaction data from publication.

## Reporting and roadmap

Use private vulnerability reporting on the repository if enabled. Otherwise request a private contact from the maintainer without posting sensitive details. Include the affected commit, environment, expected behavior, observed impact and sanitized evidence. Never send seed phrases or signing keys.

Priorities include independent validator review, stronger opening-time ownership checks and attributable node evidence in isolated test deployments. CryptoBridge is proposed cryptographic agility and secure migration infrastructure, including potential post-quantum migration strategies. CryptoShield and CryptoCircuit remain roadmap extensions.

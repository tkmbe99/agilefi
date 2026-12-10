# AgileFi Account

An account is a single script UTxO holding the `account` NFT, the treasury
value and an inline `AccountDatum { finance_spent }` measured in lovelace.
The same parameterized script hash identifies the payment credential and the
NFT policy. Its parameters, in order, are the one-shot seed output reference,
Owner verification key hash, fixed Owner-controlled recovery address and
Settings policy ID. The Settings asset name is `settings`. Instantiate Settings
first. The account script address has no stake credential.

Output indices are zero-based. The compiled blueprint defines the constructor
encodings and parameter types.

- **OpenAccount** consumes the seed, requires the Owner's signature and reads
  the authenticated Settings reference. It mints exactly one `account` token
  into the indexed account output with zero Finance expenditure.
- **Deposit** is Owner-authorized and reads live Settings. The sole continuation
  keeps the NFT and expenditure, increases at least one asset quantity and
  preserves all existing value. ADA and native assets can be deposited.
- **PayAsOwner** and **PayAsFinance** read the current policy from the unique
  reference input holding the Settings NFT at its script credential. The
  pending candidate has no effect. Both roles must sign with their respective
  keys and pay the specified full allowlisted address. The indexed supplier
  output is a single ADA-only payment to that address. The account debit equals
  the supplier payment and every account native asset is preserved. Finance
  spend increases by the debit and must stay within the live limit. Owner
  payments preserve Finance expenditure and do not use the Finance limit.
- **CloseAccount** requires the Owner and the exact NFT burn. The indexed
  output at the fixed recovery address receives all account ADA and all other
  account assets. Extra ADA is allowed there. There is no account continuation.
  Settings is not needed for CloseAccount. **BurnAccount** also requires the
  Owner and the genuine Account NFT input at the account script.
- On every account spend, the account is the only consumed script input.
  Live transitions require one continuing account-script output and zero
  minting under the account policy. External key inputs fund fees and any
  recovery top-up. The ledger enforces minimum ADA.

Keep the Account NFT and Settings NFT identities distinct. Changes to the
Settings budget, Finance key or allowlist never reset accumulated spending.

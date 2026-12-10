# AgileFi Settings

The Owner launches, proposes, applies and closes the Settings UTxO. A Finance
key may be configured or revoked. The policy also holds a non-negative
cumulative budget in lovelace and an allowlist of complete Cardano addresses.

The validator parameters are the seed output reference, Owner verification key
hash and non-negative apply delay in milliseconds. The script hash is both the
payment credential and the minting policy ID. The asset name is `settings`,
matching the Contracts Library MeshJS transaction parts.

The outer datum and spend/mint redeemers follow Contracts Library v0.1.0.
The policy value uses constructor 0 with the fields Finance key option,
supplier list and budget limit, in that order. A configured Finance key
must be 28 bytes. An empty allowlist disables all supplier payments.
The allowlist must contain unique complete addresses.

- Launch consumes the seed and creates a Settings output with one Settings NFT,
  a valid current policy and no proposal.
- Propose is Owner-authorized, retains the current policy and records a valid
  candidate and its earliest application time.
- Apply is Owner-authorized, enforces timing and makes the proposal current.
- Close is Owner-authorized and burns the Settings NFT. The Account recovery
  operation remains independent of Settings.

Account code will read the live Settings UTxO by its full asset ID via a
reference input. The Account tracks cumulative Finance spending separately.

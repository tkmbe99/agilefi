use agilefi_policy
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{VerificationKey}
use cardano/assets.{PolicyId}
use cardano/transaction.{OutputReference, Transaction}
use contracts_library/settings/reference
use contracts_library/settings/types.{
  MintRedeemer, SettingsDatum, SpendRedeemer,
}

validator agilefi_settings(
  seed: OutputReference,
  owner: VerificationKeyHash,
  apply_delay: Int,
) {
  spend(
    datum: Option<SettingsDatum>,
    redeemer: SpendRedeemer,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    reference.reference_spend(
      VerificationKey(owner),
      VerificationKey(owner),
      apply_delay,
      datum,
      redeemer,
      own_ref,
      tx,
      agilefi_policy.valid,
    )
  }

  mint(redeemer: MintRedeemer, own_policy: PolicyId, tx: Transaction) {
    apply_delay >= 0 && reference.reference_mint(
      seed,
      VerificationKey(owner),
      "settings",
      redeemer,
      own_policy,
      tx,
      agilefi_policy.valid,
    )
  }

  else(_) {
    fail
  }
}

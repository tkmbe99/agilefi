use agilefi_policy.{Policy}
use aiken/crypto.{VerificationKeyHash}
use aiken/interval
use cardano/address.{VerificationKey}
use cardano/assets.{PolicyId}
use cardano/transaction.{
  InlineDatum, Input, Output, OutputReference, Transaction, placeholder,
}
use contracts_library/settings/reference
use contracts_library/settings/types.{
  Apply, Burn, Close, Mint, MintRedeemer, Propose, SettingsDatum, SpendRedeemer,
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

const owner = #"01010101010101010101010101010101010101010101010101010101"

const finance = #"02020202020202020202020202020202020202020202020202020202"

const policy_id = #"03030303030303030303030303030303030303030303030303030303"

const seed =
  OutputReference {
    transaction_id: #"0404040404040404040404040404040404040404040404040404040404040404",
    output_index: 0,
  }

const settings_ref =
  OutputReference {
    transaction_id: #"0505050505050505050505050505050505050505050505050505050505050505",
    output_index: 0,
  }

const delay = 100

const proposal_time = 1000

const apply_time = 1100

const token = "settings"

fn active() -> SettingsDatum {
  SettingsDatum {
    current: Policy {
      finance: Some(finance),
      suppliers: [],
      budget_limit: 10_000_000,
    },
    next: None,
    next_apply: None,
  }
}

fn revoked() -> SettingsDatum {
  SettingsDatum {
    current: Policy { finance: None, suppliers: [], budget_limit: 0 },
    next: None,
    next_apply: None,
  }
}

fn proposed(time: Int) -> SettingsDatum {
  SettingsDatum {
    ..active(),
    next: Some(revoked().current),
    next_apply: Some(time),
  }
}

fn settings_output(datum: SettingsDatum) -> Output {
  Output {
    address: address.from_script(policy_id),
    value: assets.add(assets.from_lovelace(3_000_000), policy_id, token, 1),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn launch_tx() -> Transaction {
  let output = settings_output(active())
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: seed,
        output: Output {
          ..output,
          address: address.from_verification_key(owner),
          value: assets.from_lovelace(5_000_000),
        },
      },
    ],
    outputs: [output],
    mint: assets.from_asset(policy_id, token, 1),
    extra_signatories: [owner],
  }
}

fn spend_tx(current: SettingsDatum, next: SettingsDatum) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input { output_reference: settings_ref, output: settings_output(current) },
    ],
    outputs: [settings_output(next)],
    extra_signatories: [owner],
  }
}

test owner_launches_settings() {
  agilefi_settings.mint(
    seed,
    owner,
    delay,
    Mint { out_ix: 0 },
    policy_id,
    launch_tx(),
  )
}

test launch_requires_seed() fail {
  let tx = Transaction { ..launch_tx(), inputs: [] }
  agilefi_settings.mint(seed, owner, delay, Mint { out_ix: 0 }, policy_id, tx)
}

test launch_requires_owner() {
  let tx = Transaction { ..launch_tx(), extra_signatories: [finance] }
  !agilefi_settings.mint(seed, owner, delay, Mint { out_ix: 0 }, policy_id, tx)
}

test owner_proposes_revocation() {
  let tx = Transaction {
    ..spend_tx(active(), proposed(apply_time)),
    validity_range: interval.before(proposal_time),
  }
  agilefi_settings.spend(
    seed,
    owner,
    delay,
    Some(active()),
    Propose { out_ix: 0 },
    settings_ref,
    tx,
  )
}

test proposal_cannot_shorten_delay() {
  let tx = Transaction {
    ..spend_tx(active(), proposed(apply_time - 1)),
    validity_range: interval.before(proposal_time),
  }
  !agilefi_settings.spend(
    seed,
    owner,
    delay,
    Some(active()),
    Propose { out_ix: 0 },
    settings_ref,
    tx,
  )
}

test owner_applies_revocation_at_boundary() {
  let pending = proposed(apply_time)
  let tx = Transaction {
    ..spend_tx(pending, revoked()),
    validity_range: interval.after(apply_time),
  }
  agilefi_settings.spend(
    seed,
    owner,
    delay,
    Some(pending),
    Apply { out_ix: 0 },
    settings_ref,
    tx,
  )
}

test finance_cannot_apply_revocation() {
  let pending = proposed(apply_time)
  let tx = Transaction {
    ..spend_tx(pending, revoked()),
    validity_range: interval.after(apply_time),
    extra_signatories: [finance],
  }
  !agilefi_settings.spend(
    seed,
    owner,
    delay,
    Some(pending),
    Apply { out_ix: 0 },
    settings_ref,
    tx,
  )
}

test owner_cannot_apply_revocation_early() {
  let pending = proposed(apply_time)
  let tx = Transaction {
    ..spend_tx(pending, revoked()),
    validity_range: interval.after(apply_time - 1),
  }
  !agilefi_settings.spend(
    seed,
    owner,
    delay,
    Some(pending),
    Apply { out_ix: 0 },
    settings_ref,
    tx,
  )
}

test owner_closes_and_burns_settings() {
  let tx = Transaction {
    ..spend_tx(active(), active()),
    outputs: [],
    mint: assets.from_asset(policy_id, token, -1),
  }
  agilefi_settings.spend(
    seed,
    owner,
    delay,
    Some(active()),
    Close,
    settings_ref,
    tx,
  ) && agilefi_settings.mint(seed, owner, delay, Burn, policy_id, tx)
}

test finance_cannot_close_settings() {
  let tx = Transaction {
    ..spend_tx(active(), active()),
    outputs: [],
    mint: assets.from_asset(policy_id, token, -1),
    extra_signatories: [finance],
  }
  !agilefi_settings.spend(
    seed,
    owner,
    delay,
    Some(active()),
    Close,
    settings_ref,
    tx,
  )
}

test finance_cannot_propose_revocation() {
  let tx = Transaction {
    ..spend_tx(active(), proposed(apply_time)),
    validity_range: interval.before(proposal_time),
    extra_signatories: [finance],
  }
  !agilefi_settings.spend(
    seed,
    owner,
    delay,
    Some(active()),
    Propose { out_ix: 0 },
    settings_ref,
    tx,
  )
}

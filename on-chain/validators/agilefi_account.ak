use agilefi_policy.{Policy}
use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use cardano/address.{Address, Script, VerificationKey}
use cardano/assets.{Assets, PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction, find_input,
  placeholder,
}
use contracts_library/settings/types.{SettingsDatum}

pub type AccountDatum {
  finance_spent: Int,
}

pub type AccountMint {
  OpenAccount { account_ix: Int }
  BurnAccount
}

pub type AccountSpend {
  Deposit { account_ix: Int }
  PayAsFinance { account_ix: Int, supplier_ix: Int }
  PayAsOwner { account_ix: Int, supplier_ix: Int }
  CloseAccount { recovery_ix: Int }
}

const account_token = "account"

const settings_token = "settings"

fn live_policy(tx: Transaction, settings_policy: PolicyId) -> Policy {
  expect  
      [
        Input {
          output: Output {
            address: settings_address,
            datum: InlineDatum(raw),
            ..
          },
          ..
        },
      ]
    = list.filter(
    tx.reference_inputs,
    fn(input) {
      assets.quantity_of(input.output.value, settings_policy, settings_token) == 1
    },
  )
  expect settings_address.payment_credential == Script(settings_policy)
  expect settings: SettingsDatum = raw
  expect agilefi_policy.valid(settings.current)
  expect policy: Policy = settings.current
  policy
}

fn exact_account_mint(tx: Transaction, policy: PolicyId, amount: Int) -> Bool {
  assets.restricted_to(tx.mint, [policy]) == assets.from_asset(
    policy,
    account_token,
    amount,
  )
}

fn unique_account_output(
  tx: Transaction,
  policy: PolicyId,
  index: Int,
) -> Output {
  expect Some(output) = list.at(tx.outputs, index)
  expect output.address == address.from_script(policy)
  expect
    list.count(
      tx.outputs,
      fn(out) { out.address.payment_credential == Script(policy) },
    ) == 1
  expect assets.quantity_of(output.value, policy, account_token) == 1
  output
}

fn datum_is(output: Output, spent: Int) -> Bool {
  output.datum == InlineDatum(AccountDatum { finance_spent: spent })
}

fn preserves_assets(before: Assets, after: Assets) -> Bool {
  list.all(
    assets.flatten(before),
    fn(asset) {
      let (policy, name, quantity) = asset
      assets.quantity_of(after, policy, name) >= quantity
    },
  )
}

fn valid_payment(
  tx: Transaction,
  policy: Policy,
  account_policy: PolicyId,
  account_ix: Int,
  supplier_ix: Int,
  before: Assets,
  spent: Int,
  delegated: Bool,
) -> Bool {
  let continuation = unique_account_output(tx, account_policy, account_ix)
  expect Some(payment) = list.at(tx.outputs, supplier_ix)
  let amount = assets.lovelace_of(payment.value)
  let new_spent = if delegated {
    spent + amount
  } else {
    spent
  }
  and {
    amount > 0,
    account_ix != supplier_ix,
    list.has(policy.suppliers, payment.address),
    list.count(tx.outputs, fn(output) { output.address == payment.address }) == 1,
    payment.value == assets.from_lovelace(amount),
    continuation.value == assets.difference(
      before,
      assets.from_lovelace(amount),
    ),
    datum_is(continuation, new_spent),
    !delegated || new_spent <= policy.budget_limit,
  }
}

validator agilefi_account(
  seed: OutputReference,
  owner: VerificationKeyHash,
  recovery: Address,
  settings_policy: PolicyId,
) {
  mint(redeemer: AccountMint, own_policy: PolicyId, tx: Transaction) {
    let signed = list.has(tx.extra_signatories, owner)
    when redeemer is {
      OpenAccount { account_ix } -> {
        let output = unique_account_output(tx, own_policy, account_ix)
        let policy = live_policy(tx, settings_policy)
        and {
          signed,
          recovery.payment_credential == VerificationKey(owner),
          settings_policy != own_policy,
          // Reading this validated field forces authentication of Settings.
          policy.budget_limit >= 0,
          exact_account_mint(tx, own_policy, 1),
          list.any(tx.inputs, fn(input) { input.output_reference == seed }),
          datum_is(output, 0),
        }
      }
      BurnAccount -> and {
          signed,
          exact_account_mint(tx, own_policy, -1),
          // Spending this NFT-holding script input also runs spend below.
          list.any(
            tx.inputs,
            fn(input) {
              input.output.address == address.from_script(own_policy) && assets.quantity_of(
                input.output.value,
                own_policy,
                account_token,
              ) == 1
            },
          ),
        }
    }
  }

  spend(
    datum: Option<AccountDatum>,
    redeemer: AccountSpend,
    own_ref: OutputReference,
    tx: Transaction,
  ) {
    expect Some(input) = find_input(tx.inputs, own_ref)
    expect Script(own_policy) = input.output.address.payment_credential
    let before = input.output.value
    expect input.output.address == address.from_script(own_policy)
    expect assets.quantity_of(before, own_policy, account_token) == 1
    expect Some(AccountDatum { finance_spent: spent }) = datum
    expect spent >= 0
    expect
      list.all(
        tx.inputs,
        fn(other) {
          other.output_reference == own_ref || when
            other.output.address.payment_credential
          is {
            VerificationKey(_) -> True
            Script(_) -> False
          }
        },
      )

    let owner_signed = list.has(tx.extra_signatories, owner)
    when redeemer is {
      CloseAccount { recovery_ix } -> {
        expect Some(output) = list.at(tx.outputs, recovery_ix)
        let recoverable = assets.add(before, own_policy, account_token, -1)
        and {
          owner_signed,
          exact_account_mint(tx, own_policy, -1),
          output.address == recovery,
          assets.lovelace_of(output.value) >= assets.lovelace_of(recoverable),
          assets.without_lovelace(output.value) == assets.without_lovelace(
            recoverable,
          ),
          !list.any(
            tx.outputs,
            fn(out) { out.address.payment_credential == Script(own_policy) },
          ),
        }
      }
      Deposit { account_ix } -> {
        let continuation = unique_account_output(tx, own_policy, account_ix)
        let policy = live_policy(tx, settings_policy)
        and {
          owner_signed,
          policy.budget_limit >= 0,
          exact_account_mint(tx, own_policy, 0),
          datum_is(continuation, spent),
          continuation.value != before,
          preserves_assets(before, continuation.value),
        }
      }
      PayAsOwner { account_ix, supplier_ix } -> and {
          owner_signed,
          exact_account_mint(tx, own_policy, 0),
          valid_payment(
            tx,
            live_policy(tx, settings_policy),
            own_policy,
            account_ix,
            supplier_ix,
            before,
            spent,
            False,
          ),
        }
      PayAsFinance { account_ix, supplier_ix } -> {
        let policy = live_policy(tx, settings_policy)
        expect Some(finance) = policy.finance
        and {
          list.has(tx.extra_signatories, finance),
          exact_account_mint(tx, own_policy, 0),
          valid_payment(
            tx,
            policy,
            own_policy,
            account_ix,
            supplier_ix,
            before,
            spent,
            True,
          ),
        }
      }
    }
  }

  else(_) {
    fail
  }
}

const test_owner = #"01010101010101010101010101010101010101010101010101010101"

const test_finance = #"02020202020202020202020202020202020202020202020202020202"

const test_account = #"03030303030303030303030303030303030303030303030303030303"

const test_settings =
  #"04040404040404040404040404040404040404040404040404040404"

const test_native = #"05050505050505050505050505050505050505050505050505050505"

const test_supplier =
  #"06060606060606060606060606060606060606060606060606060606"

const test_txid =
  #"1111111111111111111111111111111111111111111111111111111111111111"

fn ref(index: Int) -> OutputReference {
  OutputReference { transaction_id: test_txid, output_index: index }
}

fn key_output(key: VerificationKeyHash, value: Assets) -> Output {
  Output {
    address: address.from_verification_key(key),
    value,
    datum: NoDatum,
    reference_script: None,
  }
}

fn account_output(balance: Int, spent: Int) -> Output {
  Output {
    address: address.from_script(test_account),
    value: assets.from_lovelace(balance)
      |> assets.add(test_account, account_token, 1)
      |> assets.add(test_native, "asset", 2),
    datum: InlineDatum(AccountDatum { finance_spent: spent }),
    reference_script: None,
  }
}

fn account_input(spent: Int) -> Input {
  Input { output_reference: ref(0), output: account_output(100_000_000, spent) }
}

fn settings_input(finance: Option<VerificationKeyHash>, limit: Int) -> Input {
  let current = Policy {
    finance,
    suppliers: [address.from_verification_key(test_supplier)],
    budget_limit: limit,
  }
  Input {
    output_reference: ref(1),
    output: Output {
      address: address.from_script(test_settings),
      value: assets.from_lovelace(3_000_000)
        |> assets.add(test_settings, settings_token, 1),
      datum: InlineDatum(
        SettingsDatum { current, next: None, next_apply: None },
      ),
      reference_script: None,
    },
  }
}

fn open_tx() -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [
      Input {
        output_reference: ref(2),
        output: key_output(test_owner, assets.from_lovelace(200_000_000)),
      },
    ],
    reference_inputs: [settings_input(Some(test_finance), 40_000_000)],
    outputs: [account_output(100_000_000, 0)],
    mint: assets.from_asset(test_account, account_token, 1),
    extra_signatories: [test_owner],
  }
}

fn check_mint(action: AccountMint, tx: Transaction) -> Bool {
  agilefi_account.mint(
    ref(2),
    test_owner,
    address.from_verification_key(test_owner),
    test_settings,
    action,
    test_account,
    tx,
  )
}

fn check_spend(spent: Int, action: AccountSpend, tx: Transaction) -> Bool {
  agilefi_account.spend(
    ref(2),
    test_owner,
    address.from_verification_key(test_owner),
    test_settings,
    Some(AccountDatum { finance_spent: spent }),
    action,
    ref(0),
    tx,
  )
}

fn payment_tx(
  spent: Int,
  new_spent: Int,
  signer: VerificationKeyHash,
) -> Transaction {
  Transaction {
    ..placeholder,
    inputs: [account_input(spent)],
    reference_inputs: [settings_input(Some(test_finance), 40_000_000)],
    outputs: [
      account_output(80_000_000, new_spent),
      key_output(test_supplier, assets.from_lovelace(20_000_000)),
    ],
    extra_signatories: [signer],
  }
}

fn finance_payment(spent: Int, tx: Transaction) -> Bool {
  check_spend(spent, PayAsFinance { account_ix: 0, supplier_ix: 1 }, tx)
}

fn close_tx() -> Transaction {
  let recovered = assets.add(
    account_input(20_000_000).output.value,
    test_account,
    account_token,
    -1,
  )
  Transaction {
    ..placeholder,
    inputs: [account_input(20_000_000)],
    outputs: [
      key_output(
        test_owner,
        assets.merge(recovered, assets.from_lovelace(2_000_000)),
      ),
    ],
    mint: assets.from_asset(test_account, account_token, -1),
    extra_signatories: [test_owner],
  }
}

test opens_with_live_settings_and_zero_spend() {
  check_mint(OpenAccount { account_ix: 0 }, open_tx())
}

test rejects_open_without_seed() {
  !check_mint(
    OpenAccount { account_ix: 0 },
    Transaction { ..open_tx(), inputs: [] },
  )
}

test rejects_unsigned_open() {
  !check_mint(
    OpenAccount { account_ix: 0 },
    Transaction { ..open_tx(), extra_signatories: [test_finance] },
  )
}

test rejects_nonzero_initial_spend() {
  !check_mint(
    OpenAccount { account_ix: 0 },
    Transaction { ..open_tx(), outputs: [account_output(100_000_000, 1)] },
  )
}

test rejects_extra_minted_asset() {
  let tx = open_tx()
  !check_mint(
    OpenAccount { account_ix: 0 },
    Transaction { ..tx, mint: assets.add(tx.mint, test_account, "extra", 1) },
  )
}

test deposits_native_assets_without_resetting_budget() {
  let before = account_output(100_000_000, 20_000_000)
  let after = Output {
    ..before,
    value: assets.add(before.value, test_native, "asset", 1),
  }
  let tx = Transaction {
    ..payment_tx(20_000_000, 20_000_000, test_owner),
    outputs: [after],
  }
  check_spend(20_000_000, Deposit { account_ix: 0 }, tx)
}

test finance_pays_at_cumulative_budget_boundary() {
  finance_payment(20_000_000, payment_tx(20_000_000, 40_000_000, test_finance))
}

test finance_cannot_exceed_cumulative_budget() {
  !finance_payment(20_000_001, payment_tx(20_000_001, 40_000_001, test_finance))
}

test owner_payment_preserves_finance_budget() {
  check_spend(
    35_000_000,
    PayAsOwner { account_ix: 0, supplier_ix: 1 },
    payment_tx(35_000_000, 35_000_000, test_owner),
  )
}

test rejects_revoked_finance() fail {
  let tx = payment_tx(0, 20_000_000, test_finance)
  finance_payment(
    0,
    Transaction { ..tx, reference_inputs: [settings_input(None, 40_000_000)] },
  )
}

test rejects_payment_without_settings() fail {
  finance_payment(
    0,
    Transaction {
      ..payment_tx(0, 20_000_000, test_finance),
      reference_inputs: [],
    },
  )
}

test rejects_payment_with_wrong_settings_asset() fail {
  let input = settings_input(Some(test_finance), 40_000_000)
  let foreign = Input {
    ..input,
    output: Output {
      ..input.output,
      value: assets.from_asset(test_native, settings_token, 1),
    },
  }
  finance_payment(
    0,
    Transaction {
      ..payment_tx(0, 20_000_000, test_finance),
      reference_inputs: [foreign],
    },
  )
}

test rejects_wrong_supplier_for_either_role() {
  let wrong = key_output(test_finance, assets.from_lovelace(20_000_000))
  let finance_tx = Transaction {
    ..payment_tx(0, 20_000_000, test_finance),
    outputs: [account_output(80_000_000, 20_000_000), wrong],
  }
  let owner_tx = Transaction {
    ..payment_tx(0, 0, test_owner),
    outputs: [account_output(80_000_000, 0), wrong],
  }
  !finance_payment(0, finance_tx) && !check_spend(
    0,
    PayAsOwner { account_ix: 0, supplier_ix: 1 },
    owner_tx,
  )
}

test rejects_extra_account_debit() {
  let tx = payment_tx(0, 20_000_000, test_finance)
  !finance_payment(
    0,
    Transaction {
      ..tx,
      outputs: [
        account_output(79_999_999, 20_000_000),
        key_output(test_supplier, assets.from_lovelace(20_000_000)),
      ],
    },
  )
}

test rejects_payment_that_drains_native_assets() {
  let continuation = account_output(80_000_000, 20_000_000)
  let reduced = Output {
    ..continuation,
    value: assets.add(continuation.value, test_native, "asset", -1),
  }
  !finance_payment(
    0,
    Transaction {
      ..payment_tx(0, 20_000_000, test_finance),
      outputs: [
        reduced,
        key_output(test_supplier, assets.from_lovelace(20_000_000)),
      ],
    },
  )
}

test rejects_two_consumed_script_inputs() fail {
  let tx = payment_tx(0, 20_000_000, test_finance)
  let other = settings_input(Some(test_finance), 40_000_000)
  finance_payment(0, Transaction { ..tx, inputs: [account_input(0), other] })
}

test owner_close_recovers_native_assets_and_allows_ada_topup_without_settings() {
  let tx = close_tx()
  check_spend(20_000_000, CloseAccount { recovery_ix: 0 }, tx) && check_mint(
    BurnAccount,
    tx,
  )
}

test rejects_standalone_burn() {
  !check_mint(BurnAccount, Transaction { ..close_tx(), inputs: [] })
}

test finance_cannot_close() {
  let tx = Transaction { ..close_tx(), extra_signatories: [test_finance] }
  !check_spend(20_000_000, CloseAccount { recovery_ix: 0 }, tx) && !check_mint(
    BurnAccount,
    tx,
  )
}

test rejects_close_without_full_recovery() {
  let tx = Transaction {
    ..close_tx(),
    outputs: [key_output(test_owner, assets.from_lovelace(102_000_000))],
  }
  !check_spend(20_000_000, CloseAccount { recovery_ix: 0 }, tx)
}

test finance_payment_requires_finance_signature() {
  !finance_payment(0, payment_tx(0, 20_000_000, test_owner))
}

test finance_cannot_pay_as_owner() {
  !check_spend(
    0,
    PayAsOwner { account_ix: 0, supplier_ix: 1 },
    payment_tx(0, 0, test_finance),
  )
}

test finance_payment_cannot_understate_spend() {
  !finance_payment(5_000_000, payment_tx(5_000_000, 24_999_999, test_finance))
}

fn deposit_tx(out: Output) -> Transaction {
  Transaction {
    ..payment_tx(20_000_000, 20_000_000, test_owner),
    outputs: [out],
  }
}

test deposit_cannot_reduce_lovelace() {
  !check_spend(
    20_000_000,
    Deposit { account_ix: 0 },
    deposit_tx(account_output(99_999_999, 20_000_000)),
  )
}

test deposit_cannot_remove_native_assets() {
  let out = account_output(110_000_000, 20_000_000)
  !check_spend(
    20_000_000,
    Deposit { account_ix: 0 },
    deposit_tx(
      Output { ..out, value: assets.add(out.value, test_native, "asset", -1) },
    ),
  )
}

test deposit_cannot_reset_spend() {
  !check_spend(
    20_000_000,
    Deposit { account_ix: 0 },
    deposit_tx(account_output(110_000_000, 0)),
  )
}

test rejects_settings_nft_at_wrong_address() fail {
  let settings = settings_input(Some(test_finance), 40_000_000)
  let wrong = Input {
    ..settings,
    output: Output {
      ..settings.output,
      address: address.from_verification_key(test_owner),
    },
  }
  finance_payment(
    0,
    Transaction {
      ..payment_tx(0, 20_000_000, test_finance),
      reference_inputs: [wrong],
    },
  )
}

test rejects_malformed_settings_policy() fail {
  let settings = settings_input(Some(test_finance), 40_000_000)
  let wrong = Input {
    ..settings,
    output: Output {
      ..settings.output,
      datum: InlineDatum(
        SettingsDatum { current: 0, next: None, next_apply: None },
      ),
    },
  }
  finance_payment(
    0,
    Transaction {
      ..payment_tx(0, 20_000_000, test_finance),
      reference_inputs: [wrong],
    },
  )
}

test continuation_requires_account_nft() fail {
  let out = account_output(110_000_000, 20_000_000)
  check_spend(
    20_000_000,
    Deposit { account_ix: 0 },
    deposit_tx(
      Output {
        ..out,
        value: assets.add(out.value, test_account, account_token, -1),
      },
    ),
  )
}

test continuation_requires_account_address() fail {
  let out = account_output(110_000_000, 20_000_000)
  check_spend(
    20_000_000,
    Deposit { account_ix: 0 },
    deposit_tx(Output { ..out, address: address.from_script(test_native) }),
  )
}

test rejects_duplicate_continuation() fail {
  let out = account_output(110_000_000, 20_000_000)
  let duplicate = key_output(test_owner, assets.from_lovelace(3_000_000))
  check_spend(
    20_000_000,
    Deposit { account_ix: 0 },
    Transaction {
      ..deposit_tx(out),
      outputs: [out, Output { ..duplicate, address: out.address }],
    },
  )
}

test close_requires_recovery_address() {
  let tx = close_tx()
  expect [out] = tx.outputs
  !check_spend(
    20_000_000,
    CloseAccount { recovery_ix: 0 },
    Transaction {
      ..tx,
      outputs: [
        Output { ..out, address: address.from_verification_key(test_finance) },
      ],
    },
  )
}

test close_requires_nft_burn() {
  !check_spend(
    20_000_000,
    CloseAccount { recovery_ix: 0 },
    Transaction { ..close_tx(), mint: placeholder.mint },
  )
}

test close_cannot_recover_less_ada_even_with_all_native_assets() {
  let tx = close_tx()
  expect [out] = tx.outputs
  !check_spend(
    20_000_000,
    CloseAccount { recovery_ix: 0 },
    Transaction {
      ..tx,
      outputs: [
        Output {
          ..out,
          value: assets.difference(out.value, assets.from_lovelace(2_000_001)),
        },
      ],
    },
  )
}

test rejects_supplier_with_same_payment_key_but_different_stake_key() {
  let tx = payment_tx(0, 20_000_000, test_finance)
  let supplier = key_output(test_supplier, assets.from_lovelace(20_000_000))
  let different_address = address.with_delegation_key(
    supplier.address,
    test_finance,
  )
  !finance_payment(
    0,
    Transaction {
      ..tx,
      outputs: [
        account_output(80_000_000, 20_000_000),
        Output { ..supplier, address: different_address },
      ],
    },
  )
}

test two_distinct_accounts_cannot_use_the_same_payment() fail {
  let first = account_input(0)
  let second = Input {
    output_reference: ref(3),
    output: Output {
      ..first.output,
      address: address.from_script(test_native),
      value: assets.add(
        assets.add(first.output.value, test_account, account_token, -1),
        test_native,
        account_token,
        1,
      ),
    },
  }
  finance_payment(
    0,
    Transaction {
      ..payment_tx(0, 20_000_000, test_finance),
      inputs: [first, second],
    },
  )
}

test lower_budget_still_counts_historical_spend() {
  !finance_payment(
    30_000_000,
    Transaction {
      ..payment_tx(30_000_000, 50_000_000, test_finance),
      reference_inputs: [settings_input(Some(test_finance), 45_000_000)],
    },
  )
}

test replacement_finance_key_inherits_historical_spend() {
  let tx = Transaction {
    ..payment_tx(20_000_000, 40_000_000, test_owner),
    reference_inputs: [settings_input(Some(test_owner), 40_000_000)],
  }
  finance_payment(20_000_000, tx) && !finance_payment(
    20_000_000,
    Transaction {
      ..tx,
      outputs: [
        account_output(80_000_000, 20_000_000),
        key_output(test_supplier, assets.from_lovelace(20_000_000)),
      ],
    },
  )
}

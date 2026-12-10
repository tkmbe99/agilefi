use agilefi_policy.{Policy, valid}
use cardano/address

const finance_key = #"01010101010101010101010101010101010101010101010101010101"

test accepts_configured_finance() {
  valid(
    Policy {
      finance: Some(finance_key),
      suppliers: [address.from_verification_key(finance_key)],
      budget_limit: 300_000_000,
    },
  )
}

test accepts_revoked_finance() {
  valid(Policy { finance: None, suppliers: [], budget_limit: 0 })
}

test rejects_invalid_finance_key() {
  !valid(Policy { finance: Some(#"00"), suppliers: [], budget_limit: 0 })
}

test rejects_negative_budget() {
  !valid(Policy { finance: None, suppliers: [], budget_limit: -1 })
}

test rejects_duplicate_suppliers() {
  let supplier = address.from_verification_key(finance_key)
  !valid(
    Policy {
      finance: Some(finance_key),
      suppliers: [supplier, supplier],
      budget_limit: 300_000_000,
    },
  )
}

test rejects_malformed_policy() {
  !valid(0)
}

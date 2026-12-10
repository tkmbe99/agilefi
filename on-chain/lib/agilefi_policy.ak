use aiken/collection/list
use aiken/crypto.{VerificationKeyHash}
use aiken/primitive/bytearray
use cardano/address.{Address}

pub type Policy {
  finance: Option<VerificationKeyHash>,
  suppliers: List<Address>,
  budget_limit: Int,
}

pub fn valid(data: Data) -> Bool {
  if data is Policy {
    let Policy { finance, suppliers, budget_limit } = data
    and {
      budget_limit >= 0,
      when finance is {
        Some(key) -> bytearray.length(key) == 28
        None -> True
      },
      list.length(suppliers) == list.length(list.unique(suppliers)),
    }
  } else {
    False
  }
}

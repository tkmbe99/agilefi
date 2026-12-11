import { isDeepStrictEqual } from "node:util";

const wallets = ["owner", "finance", "supplier", "unauthorized"];
const entities = [...wallets, "account", "settings"];
const zero = Object.fromEntries(entities.map((role) => [role, "0"]));
const ordered = (value) => Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
const asText = (value) => typeof value === "bigint" ? value.toString() : value;

export function effectiveExpected(definition, testId, args) {
  const mode = args.includes("--recover") ? "recovery" : args.includes("--submit") ? "submit" : "dry-run";
  const stage = testId === "PP-12" && ["propose", "apply"].includes(args[0]) ? args[0] : null;
  const unchanged = Boolean(definition.rejectionStage) || !definition.confirmedTransactions || mode === "dry-run";
  return {
    mode, stage, definition,
    effective: {
      outcome: definition.rejectionStage ? "REJECTED" : !definition.confirmedTransactions ? "VERIFIED" :
        mode === "dry-run" ? "DRY_RUN_SUCCESS" : "CONFIRMED",
      unchanged,
      confirmedTransactions: unchanged ? 0 : stage ? 1 : definition.confirmedTransactions,
      financial: unchanged ? { deltaLovelace: zero, feePayer: null, nftMint: {} } : definition.financial,
      projectedFinancial: mode === "dry-run" && definition.confirmedTransactions && !definition.rejectionStage
        ? definition.financial : null,
    },
  };
}

function totals(utxos) {
  const sums = {};
  for (const { value } of Object.values(utxos)) {
    for (const [unit, amount] of Object.entries(value)) sums[unit] = (sums[unit] ?? 0n) + BigInt(amount);
  }
  return sums;
}

function delta(before, after) {
  const a = totals(before), b = totals(after);
  return ordered(Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])]
    .map((unit) => [unit, (b[unit] ?? 0n) - (a[unit] ?? 0n)])
    .filter(([, amount]) => amount !== 0n).map(([unit, amount]) => [unit, String(amount)])));
}

function stateUtxos(snapshot, role) {
  if (wallets.includes(role)) {
    const wallet = snapshot.wallets.find((item) => item.role === role && item.status === "OK");
    if (!wallet) throw new Error(`Missing ${role} snapshot`);
    return Object.fromEntries(Object.entries(wallet.utxos).map(([key, value]) => [key, { address: wallet.address, value }]));
  }
  const ref = snapshot.state[role]?.utxo;
  return ref ? {
    [`${ref.input.txHash}#${ref.input.outputIndex}`]: {
      address: ref.address, value: Object.fromEntries(ref.amount.map(({ unit, quantity }) => [unit, quantity])),
    },
  } : {};
}

export function reconcile(expected, before, after, confirmed) {
  const checks = [];
  const check = (name, wanted, actual) => checks.push({
    name, expected: asText(wanted), observed: asText(actual), pass: isDeepStrictEqual(wanted, actual),
  });
  const { effective, mode } = expected;
  for (const point of [before, after]) {
    for (const role of wallets) {
      const wallet = point.wallets.find((row) => row.role === role);
      if (!wallet || wallet.status !== "OK") throw new Error(`Missing ${point.phase} ${role} wallet evidence`);
      const sum = totals(stateUtxos(point, role));
      check(`${point.phase}.${role}.balance`, wallet.balanceLovelace, String(sum.lovelace ?? 0n));
      check(`${point.phase}.${role}.utxoCount`, wallet.utxoCount, Object.keys(wallet.utxos).length);
      const { lovelace: ignored, ...native } = sum;
      check(`${point.phase}.${role}.nativeAssets`, ordered(wallet.nativeAssets),
        ordered(Object.fromEntries(Object.entries(native).map(([unit, amount]) => [unit, String(amount)]))));
    }
  }
  const account = after.state.account;
  if (effective.unchanged) {
    check("contract state unchanged", before.state, after.state);
  }
  if (!effective.unchanged || effective.outcome === "VERIFIED" || effective.outcome === "REJECTED") {
    check("Account balance", expected.definition.balanceLovelace, account?.balanceLovelace ?? null);
    check("Finance spent", expected.definition.financeSpentLovelace, account?.financeSpentLovelace ?? null);
    check("Settings present", expected.definition.settingsPresent, Boolean(after.state.settings));
  }
  const addresses = new Map();
  const nfts = {};
  for (const role of wallets) addresses.set(after.wallets.find((item) => item.role === role).address, role);
  for (const role of ["account", "settings"]) {
    const contract = after.state.identities?.[role] ?? before.state.identities?.[role];
    if (contract) {
      addresses.set(contract.address, role);
      nfts[role] = contract.unit;
    }
  }
  const projected = Object.fromEntries(entities.map((role) => [role, { ...stateUtxos(before, role) }]));
  const ledgerDeltas = Object.fromEntries(entities.map((role) => [role, {}]));
  const recoverySpent = new Map();
  const recoveryOutputs = new Map();
  const fee = confirmed.reduce((total, tx) => total + BigInt(tx.fee), 0n);
  const ledgerMint = {};
  for (const tx of confirmed) {
    check(`${tx.id}.valid`, true, tx.valid);
    check(`${tx.id}.other value effects`, false, tx.otherValueEffects);
    check(`${tx.id}.collateral consumed`, "0", tx.collateralConsumedLovelace);
    const ins = Object.fromEntries(tx.resolvedInputs.map((item) => [item.ref, item]));
    const outs = Object.fromEntries(tx.outputs.map((item) => [item.ref, item]));
    const transactionDelta = delta(ins, outs);
    const expectedTxDelta = ordered({ ...tx.mint, ...(BigInt(tx.fee) ? { lovelace: String(-BigInt(tx.fee)) } : {}) });
    check(`${tx.id}.ledger conservation`, expectedTxDelta, transactionDelta);
    for (const [direction, rows] of [[-1n, tx.resolvedInputs], [1n, tx.outputs]]) {
      for (const row of rows) {
        const role = addresses.get(row.address);
        check(`${tx.id}.${row.ref}.known address`, true, Boolean(role));
        if (!role) continue;
        for (const [unit, amount] of Object.entries(row.value)) {
          ledgerDeltas[role][unit] = (ledgerDeltas[role][unit] ?? 0n) + direction * BigInt(amount);
        }
        if (direction < 0n) {
          if (mode !== "recovery") check(`${row.ref}.input snapshot`, row.value, projected[role][row.ref]?.value ?? null);
          delete projected[role][row.ref];
          recoverySpent.set(row.ref, role);
          recoveryOutputs.delete(row.ref);
        } else {
          projected[role][row.ref] = { address: row.address, value: row.value };
          recoveryOutputs.set(row.ref, { role, value: row.value });
        }
      }
    }
    for (const [unit, amount] of Object.entries(tx.mint)) {
      ledgerMint[unit] = (ledgerMint[unit] ?? 0n) + BigInt(amount);
    }
  }
  if (mode === "recovery" && !effective.unchanged) {
    for (const [key, role] of recoverySpent) check(`${key}.consumed`, false, Boolean(stateUtxos(after, role)[key]));
    for (const [key, { role, value }] of recoveryOutputs) {
      check(`${key}.confirmed output`, value, stateUtxos(after, role)[key]?.value ?? null);
    }
  }
  const expectedMint = {};
  for (const [role, amount] of Object.entries(effective.financial.nftMint)) {
    check(`${role} NFT identity present`, true, Boolean(nfts[role]));
    if (nfts[role]) expectedMint[nfts[role]] = String(amount);
  }
  check("mint/burn", ordered(expectedMint), ordered(Object.fromEntries(Object.entries(ledgerMint)
    .filter(([, amount]) => amount).map(([unit, amount]) => [unit, String(amount)]))));
  let allLovelace = 0n;
  for (const role of entities) {
    const from = stateUtxos(before, role), to = stateUtxos(after, role);
    const changes = delta(from, to);
    const expectedAda = BigInt(effective.financial.deltaLovelace[role]) - (effective.financial.feePayer === role ? fee : 0n);
    const measured = mode === "recovery" && !effective.unchanged ? ledgerDeltas[role].lovelace ?? 0n : BigInt(changes.lovelace ?? 0);
    allLovelace += measured;
    check(`${role}.lovelace delta`, String(expectedAda), String(measured));
    if (mode !== "recovery" || effective.unchanged) {
      check(`${role}.UTxO set`, projected[role], to);
      const wantedNative = delta(from, projected[role]);
      delete wantedNative.lovelace;
      delete changes.lovelace;
      check(`${role}.native asset delta`, wantedNative, changes);
    }
    if (mode !== "recovery" || effective.unchanged) {
      const expectedNative = {};
      if (!effective.unchanged) {
        const mintAmount = effective.financial.nftMint[role];
        if (mintAmount && nfts[role]) expectedNative[nfts[role]] = String(mintAmount);
        for (const contract of ["account", "settings"]) {
          if (effective.financial.nftMint[contract] !== -1) continue;
          const contractFunds = totals(stateUtxos(before, contract));
          for (const [unit, amount] of Object.entries(contractFunds)) {
            if (unit === "lovelace" || unit === nfts[contract]) continue;
            if (role === "owner") expectedNative[unit] = String(BigInt(expectedNative[unit] ?? 0) + amount);
            if (role === contract) expectedNative[unit] = String(-amount);
          }
        }
      }
      check(`${role}.independent native asset expectation`, ordered(expectedNative), ordered(changes));
    }
    if (nfts[role]) {
      const nftQuantity = totals(to)[nfts[role]] ?? 0n;
      check(`${role}.NFT quantity`, Object.keys(to).length ? "1" : "0", String(nftQuantity));
    }
  }
  check("global lovelace conservation", String(-fee), String(allLovelace));
  return checks;
}

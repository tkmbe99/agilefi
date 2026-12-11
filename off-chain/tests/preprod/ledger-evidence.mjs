import { cst } from "@meshsdk/core";

const decimal = (value) => BigInt(value).toString();
const ref = ({ txId, index }) => `${txId}#${index}`;
const assets = (entries = []) => Object.fromEntries([...entries].map(([unit, quantity]) => [unit, decimal(quantity)]));
const value = ({ coins, assets: tokens }) => ({ lovelace: decimal(coins), ...assets(tokens) });

export function decodeTransaction(cbor, id) {
  const tx = cst.deserializeTx(cbor);
  if (tx.getId() !== id) throw new Error("CBOR transaction ID mismatch");
  const { body, isValid } = tx.toCore();
  const output = ({ address, value: funds, datumHash }, serialized) => ({
    address, value: value(funds), datumCbor: serialized?.datum()?.asInlineData()?.toCbor() ?? null,
    datumHash: datumHash ?? null,
  });
  const serializedBody = tx.body();
  return {
    id, valid: isValid === true, fee: decimal(body.fee),
    inputs: body.inputs.map(ref),
    referenceInputs: (body.referenceInputs ?? []).map(ref),
    collateralInputs: (body.collaterals ?? []).map(ref),
    totalCollateral: body.totalCollateral === undefined ? null : decimal(body.totalCollateral),
    collateralReturn: body.collateralReturn ? output(body.collateralReturn, serializedBody.collateralReturn()) : null,
    outputs: body.outputs.map((item, index) => ({ ref: `${id}#${index}`, ...output(item, serializedBody.outputs()[index]) })),
    mint: assets(body.mint),
    otherValueEffects: Boolean(body.withdrawals?.length || body.certificates?.length || body.donation || body.proposalProcedures?.length),
  };
}

export function builtEvidence(built, id = built.txHash) {
  const tx = decodeTransaction(built.tx ?? built.cbor, id);
  const toRef = (value) => {
    const [txHash, index] = value.split("#");
    return { txHash, outputIndex: Number(index) };
  };
  return { id, feeLovelace: tx.fee, consumedUtxos: tx.inputs.map(toRef),
    referenceUtxos: tx.referenceInputs.map(toRef), collateralUtxos: tx.collateralInputs.map(toRef),
    projectedState: { outputs: tx.outputs, mint: tx.mint, collateralReturn: tx.collateralReturn, valid: tx.valid, otherValueEffects: tx.otherValueEffects } };
}

async function transactionCbor(id, block) {
  const { getKoiosApiToken } = await import("../../dist/koios-auth.js");
  const token = getKoiosApiToken();
  const response = await fetch("https://preprod.koios.rest/api/v1/tx_cbor", {
    method: "POST",
    headers: {
      "Content-Type": "application/json", Accept: "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ _tx_hashes: [id] }),
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) throw new Error(`Koios transaction lookup failed (HTTP ${response.status})`);
  const rows = await response.json();
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : null;
  if (row?.tx_hash !== id || row.block_hash !== block || !/^(?:[0-9a-f]{2})+$/i.test(row.cbor ?? "")) {
    throw new Error("Missing or inconsistent indexed transaction CBOR");
  }
  return { cbor: row.cbor, blockTime: row.tx_timestamp ?? row.block_time ?? null };
}

export async function confirmedTransaction(provider, id, lookup = transactionCbor) {
  const info = await provider.fetchTxInfo(id);
  if (info.hash !== id || !info.block || info.validContract === false) {
    throw new Error("Missing successful indexed confirmation");
  }
  const { cbor, blockTime } = await lookup(id, info.block);
  const tx = decodeTransaction(cbor, id);
  if (!tx.valid || tx.fee !== decimal(info.fees)) throw new Error("Confirmed validity or fee mismatch");
  const refs = new Set([...tx.inputs, ...tx.referenceInputs, ...tx.collateralInputs]);
  const sources = new Map();
  for (const hash of new Set([...refs].map((key) => key.split("#")[0]))) {
    const utxos = await provider.fetchUTxOs(hash);
    for (const { input, output } of utxos) {
      const key = `${input.txHash}#${input.outputIndex}`;
      if (!refs.has(key)) continue;
      sources.set(key, {
        ref: key, address: output.address,
        value: assets(output.amount.map(({ unit, quantity }) => [unit, quantity])),
        datum: output.plutusData ?? null,
      });
    }
  }
  if ([...refs].some((key) => !sources.has(key))) throw new Error("Missing referenced ledger output");
  return {
    ...tx, confirmedCbor: cbor, block: info.block, blockHeight: info.blockHeight ?? null, blockTime: blockTime ?? info.blockTime ?? null,
    slot: info.slot, confirmedFeeLovelace: tx.fee, collateralConsumedLovelace: "0", collateralReturnedOnChain: null,
    resolvedInputs: tx.inputs.map((key) => sources.get(key)),
    resolvedReferenceInputs: tx.referenceInputs.map((key) => sources.get(key)),
    resolvedCollateralInputs: tx.collateralInputs.map((key) => sources.get(key)),
  };
}

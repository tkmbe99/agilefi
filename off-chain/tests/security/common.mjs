import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "dotenv";
import { deserializeAddress, TxBuildError } from "@meshsdk/core";

export const root = fileURLToPath(new URL("../../../", import.meta.url));
export const instanceId = "AGILEFI003";
export const definitions = JSON.parse(readFileSync(new URL("./expected-results.json", import.meta.url), "utf8"));
export const normalized = (x) => JSON.parse(JSON.stringify(x, (_, v) => typeof v === "bigint" ? v.toString() : v));
export const pause = (ms) => new Promise(resolve => setTimeout(resolve, ms));

export function assertUnusedLocalId() {
  // Never load a previous deployment. The ID labels the suite; each run has
  // fresh seed UTxOs/NFTs and a unique evidence directory.
  for (const directory of ["off-chain", "agilefi-records/preprod", "agilefi-records/devnet",
    "agilefi-tests/preprod", "agilefi-tests/devnet", "frontend/.runtime"]) {
    const path = join(root, directory);
    if (existsSync(path)) assert.ok(!readdirSync(path).some(n => n.toUpperCase().includes(instanceId)),
      "AGILEFI003 already exists in a deployment or historical evidence location");
  }
}

function loopback(value) {
  const url = new URL(value);
  assert.ok(url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
    && !url.username && !url.password && !url.search && !url.hash, "Only credential-free local Devnet endpoints are permitted");
  // Normalize localhost to numeric loopback (no external DNS).
  if (url.hostname === "localhost") url.hostname = "127.0.0.1";
  return url.toString();
}

export function localConfig() {
  const envPath = join(root, ".env");
  const values = existsSync(envPath) ? parse(readFileSync(envPath)) : {};
  const indexer = process.env.INDEXER_URL ?? values.INDEXER_URL;
  const admin = process.env.YACI_ADMIN_URL ?? values.YACI_ADMIN_URL ?? "http://localhost:10000";
  assert.ok(indexer?.trim(), "INDEXER_URL missing; start Yaci Devnet");
  return { indexer: loopback(indexer), admin: loopback(admin) };
}

export async function waitFor(predicate, label, timeoutMs = 90_000) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (await predicate()) return;
    await pause(1000);
  } while (Date.now() < deadline);
  throw new Error(label + " timed out");
}

export const canonicalUtxos = (utxos) => utxos.map(u => ({
  input: { txHash: u.input.txHash, outputIndex: u.input.outputIndex },
  output: {
    address: u.output.address,
    amount: u.output.amount.map(a => ({ unit: a.unit, quantity: String(a.quantity) }))
      .sort((a,b) => a.unit.localeCompare(b.unit)),
    plutusData: u.output.plutusData ?? null,
    dataHash: u.output.dataHash ?? null,
    scriptRef: u.output.scriptRef ?? null,
    scriptHash: u.output.scriptHash ?? null,
  },
})).sort((a,b) => a.input.txHash.localeCompare(b.input.txHash) || a.input.outputIndex - b.input.outputIndex);

export function balances(utxos) {
  const sums = {};
  for (const u of utxos) for (const a of u.output.amount) {
    sums[a.unit] = (sums[a.unit] ?? 0n) + BigInt(a.quantity);
  }
  return normalized(sums);
}

export async function snapshot(harness, deployment, { closed = false } = {}) {
  const { provider, actors } = harness;
  const [settings, account] = await Promise.all([deployment.settings.fetch(), closed ? null : deployment.account.fetch()]);
  const wallets = {};
  for (const [role, actor] of Object.entries(actors)) {
    const utxos = canonicalUtxos(await provider.fetchAddressUTxOs(actor.address));
    wallets[role] = { address: actor.address, balances: balances(utxos), utxos };
  }
  if (closed) {
    const remaining = await provider.fetchAddressUTxOs(deployment.account.ref.address);
    assert.equal(remaining.length, 0, "Unexpected remaining Account script UTxO");
  }
  return normalized({
    account: account ? { nft: deployment.account.ref.unit, utxo: canonicalUtxos([account.utxo])[0],
      funds: account.funds, financeSpent: account.financeSpent } : null,
    settings: { nft: deployment.settings.ref.unit, utxo: canonicalUtxos([settings.utxo])[0], datum: settings.datum },
    wallets,
  });
}

export function assertBaseline(state, harness, policyData, definition) {
  assert.equal(state.account.funds.lovelace, definition.initialTreasuryLovelace);
  assert.equal(state.account.financeSpent, definition.initialFinanceSpentLovelace);
  assert.equal(state.account.funds[state.account.nft], "1");
  assert.equal(balances([state.settings.utxo])[state.settings.nft], "1");
  assert.ok(!state.settings.datum.next);
  assert.deepEqual(state.settings.datum.current, normalized(policyData), "Active Settings policy must match");
  assert.ok(deserializeAddress(harness.actors.finance.address).pubKeyHash);
}

export function classifyRejection(error, expectedScriptHash) {
  if (!error) return { stage: null, outcome: "ACCEPTED", causeVerified: false };
  if (TxBuildError.is(error, "EVALUATION_FAILED")) {
    const failures = error.details?.failures ?? [];
    // A build-stage script failure may establish the relevant spending script,
    // but a generic failed evaluation cannot establish a specific invariant.
    const safe = failures.map(f => ({
      part: f.part,
      index: typeof f.index === "number" ? f.index : null,
      // Only called inside the isolated credential-free evaluator.
      message: typeof f.message === "string" ? f.message.slice(0, 2000) : null,
    }));
    return { stage: "script evaluation", outcome: "REJECTED",
      code: error.code, failures: safe, causeVerified: false,
      spendingFailure: failures.length === 1 && failures[0].part === "spend" &&
        typeof expectedScriptHash === "string" && /^[0-9a-f]{56}$/.test(expectedScriptHash) &&
        safe[0].message?.includes("Error evaluated") === true &&
        safe[0].message?.match(/(?:^|\n)script: ([0-9a-f]{56})(?:\n|$)/)?.[1] === expectedScriptHash,
      expectedScriptHash,
      matchingFailure: failures.length > 0 && safe.every(f => ["spend","mint"].includes(f.part) &&
        f.message?.includes("Error evaluated") && f.message?.match(/(?:^|\n)script: ([0-9a-f]{56})(?:\n|$)/)?.[1] === expectedScriptHash) };
  }
  if (error?.message === "Invalid payment amount") return { stage: "application validation",
    outcome: "REJECTED", causeVerified: false, code: "INVALID_PAYMENT_AMOUNT" };
  return { stage: null, outcome: "ERROR", causeVerified: false,
    code: TxBuildError.is(error) ? error.code : null };
}

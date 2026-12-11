import assert from "node:assert/strict";
import { resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { deserializeAddress, serializeData, TxBuildError } from "@meshsdk/core";
import { encodeAgileFiPolicy } from "../../dist/agilefi.js";
import { createWalletFromEnv, loadAgileFiDeployment, loadEnv, waitForTx } from "../../dist/node.js";
import { createTransactionRecord, readTransactionRecord, updateTransactionRecord } from "../../tools/transaction-archive.mjs";

import { deploymentPath, findResults, instanceId, invocationDirectory, network, recordsRoot, unresolvedSubmit } from "./paths.mjs";
const budget = 30_000_000n;
const roles = {
  owner: { wallet: "DEV-A", role: "Owner", mnemonic: "MNEMONIC_OWNER" },
  finance: { wallet: "DEV-B", role: "Finance", mnemonic: "MNEMONIC_FINANCE" },
  unauthorized: { wallet: "DEV-C", role: "Unauthorized", mnemonic: "MNEMONIC_UNAUTHORIZED" },
};

function requirePrevious([testId, status, operation]) {
  const matches = findResults(testId, status, operation);
  assert.ok(matches.length > 0, `Complete ${testId} first`);
  return matches[0];
}

function policyData(financeKeyHash, supplier) {
  return encodeAgileFiPolicy({ financeKeyHash, suppliers: [supplier], budgetLovelace: budget });
}

function policyCbor(data) {
  return data === null ? null : serializeData(data, "Mesh");
}

function snapshot(settings, account) {
  return {
    settingsUtxo: settings?.utxo.input ?? null,
    accountUtxo: account?.utxo.input ?? null,
    settingsReserveLovelace: settings?.utxo.output.amount.find((asset) => asset.unit === "lovelace")?.quantity ?? null,
    currentPolicy: settings ? policyCbor(settings.datum.current) : null,
    pendingPolicy: settings ? policyCbor(settings.datum.next) : null,
    applyAfter: settings?.datum.nextApply ?? null,
    accountBalanceLovelace: account?.funds.lovelace ?? null,
    financeSpentLovelace: account?.financeSpent ?? null,
    financeRemainingLovelace: account ? budget - account.financeSpent : null,
  };
}

async function absent(contract, provider) {
  const rows = await provider.fetchAddressUTxOs(contract.ref.address, contract.ref.unit);
  return !rows.some(({ output }) =>
    output.address === contract.ref.address &&
    output.amount.some(({ unit, quantity }) => unit === contract.ref.unit && BigInt(quantity) > 0n),
  );
}

async function context(actorName) {
  const config = loadEnv();
  if (!config.ok) throw new Error("Load read_datas first");
  assert.equal(config.env.network, network, "Expected Preprod");
  assert.equal(config.env.provider.kind, "koios", "Expected Koios");
  const supplier = process.env.SUPPLIER_ADDRESS;
  const finance = process.env.FINANCE_ADDRESS;
  const unauthorized = process.env.UNAUTHORIZED_ADDRESS;
  assert.ok(supplier && finance && unauthorized, "Load all role addresses with read_datas");
  const financeKey = deserializeAddress(finance).pubKeyHash;
  const unauthorizedKey = deserializeAddress(unauthorized).pubKeyHash;
  assert.ok(financeKey && unauthorizedKey);
  const make = async (role) => {
    const mnemonic = process.env[roles[role].mnemonic]?.trim();
    assert.ok(mnemonic, `Missing ${roles[role].mnemonic}`);
    const { wallet, provider } = await createWalletFromEnv({ ...config.env, mnemonic: mnemonic.split(/\s+/) });
    const input = { network, wallet, provider };
    const { account, settings } = loadAgileFiDeployment(deploymentPath, input);
    const signer = await wallet.getChangeAddress();
    const signerKey = deserializeAddress(signer).pubKeyHash;
    const expectedKey = role === "owner" ? account.deployment.ownerKeyHash
      : role === "finance" ? financeKey : unauthorizedKey;
    assert.equal(signerKey, expectedKey, `Unexpected ${role} signing key`);
    assert.equal(settings.deployment.ownerKeyHash, account.deployment.ownerKeyHash, "Owner mismatch");
    return { ...input, account, settings, signer, signerKey };
  };
  return { ...await make(actorName), make, supplier, financeKey };
}

async function beforeState(id, spec, ctx, previous) {
  const { settings, account, provider, financeKey, supplier } = ctx;
  const liveAccount = await account.fetch();
  assert.equal(liveAccount.funds.lovelace, spec.balance, "Unexpected Account balance");
  assert.equal(liveAccount.financeSpent, 25_000_000n, "Unexpected Finance spending");
  if (previous.stateAfter?.accountUtxo) {
    assert.deepEqual(liveAccount.utxo.input, previous.stateAfter.accountUtxo, "Account changed since previous test");
  }
  if (spec.settingsClosed) {
    assert.ok(await absent(settings, provider), "Close Settings first");
    return { liveAccount, liveSettings: null };
  }
  const liveSettings = await settings.fetch();
  if (previous.stateAfter?.settingsUtxo) {
    assert.deepEqual(liveSettings.utxo.input, previous.stateAfter.settingsUtxo, "Settings changed since previous test");
  }
  assert.equal(policyCbor(liveSettings.datum.current), policyCbor(policyData(spec.revoked ? null : financeKey, supplier)),
    "Unexpected active Settings policy");
  const expectedPending = id === "PP-12-apply" ? policyCbor(policyData(null, supplier)) : null;
  assert.equal(policyCbor(liveSettings.datum.next), expectedPending, "Unexpected pending Settings policy");
  if (id === "PP-12-apply") {
    assert.equal(liveSettings.utxo.input.txHash, previous.transaction.id, "Expected the confirmed revocation proposal");
    assert.ok(Number.isSafeInteger(liveSettings.datum.nextApply), "Missing proposal apply time");
  }
  return { liveAccount, liveSettings };
}

async function runNegative(spec, ctx, before) {
  // Build a positive control on the same state before evaluating the rejected action.
  await spec.control(ctx);
  let failure;
  try {
    await spec.build(ctx, before);
  } catch (error) {
    failure = error;
  }
  const after = snapshot(...await Promise.all([ctx.settings.fetch(), ctx.account.fetch()]));
  const unchanged = isDeepStrictEqual(after, snapshot(before.liveSettings, before.liveAccount));
  const rejected = TxBuildError.is(failure, "EVALUATION_FAILED") &&
    failure.details?.failures?.some(({ part }) => part === "spend");
  return { after, unchanged, rejected };
}

function findOutput(outputs, address, amount) {
  return outputs.find(({ output }) => output.address === address &&
    output.amount.some(({ unit, quantity }) => unit === "lovelace" && BigInt(quantity) === amount));
}

async function verifySubmitted(id, spec, ctx, txId, before) {
  const { account, settings, supplier, provider, financeKey } = ctx;
  const waitAddress = id === "PP-08" || id === "PP-10" ? account.ref.address
    : id.startsWith("PP-12") ? settings.ref.address : account.deployment.recoveryAddress;
  await waitForTx(provider, txId, waitAddress);
  const outputs = await provider.fetchUTxOs(txId);
  const accountClosed = id === "PP-15";
  const settingsClosed = id === "PP-14" || accountClosed;
  const [liveSettings, liveAccount] = await Promise.all([
    settingsClosed ? null : settings.fetch(),
    accountClosed ? null : account.fetch(),
  ]);
  const after = snapshot(liveSettings, liveAccount);
  const createdUtxos = outputs.map(({ input }) => input);

  if (accountClosed) {
    assert.ok(await absent(account, provider) && await absent(settings, provider), "Expected closed Account and Settings");
    const recovery = findOutput(outputs, account.deployment.recoveryAddress, BigInt(before.accountBalanceLovelace));
    assert.ok(recovery, "Missing recovery payment to DEV-A");
    const recoveredAssets = recovery.output.amount.filter(({ unit }) => unit !== "lovelace");
    const beforeAssets = Object.entries(before.accountFunds ?? {})
      .filter(([unit]) => unit !== "lovelace" && unit !== account.ref.unit);
    assert.equal(recoveredAssets.length, beforeAssets.length, "Recovery asset count");
    for (const [unit, quantity] of beforeAssets) {
      assert.ok(recoveredAssets.some((asset) => asset.unit === unit && BigInt(asset.quantity) === BigInt(quantity)), "Missing recovery asset");
    }
    assert.ok(outputs.every(({ output }) => !output.amount.some(({ unit }) => unit === account.ref.unit)), "Account NFT still present in outputs");
  } else {
    assert.equal(after.financeSpentLovelace, 25_000_000n, "Finance consumption must stay unchanged");
    if (id === "PP-08" || id === "PP-10") {
      assert.equal(after.accountUtxo.txHash, txId, "Expected Account continuation");
      assert.equal(after.accountBalanceLovelace, id === "PP-08" ? 25_000_000n : 45_000_000n);
      assert.deepEqual(after.settingsUtxo, before.settingsUtxo, "Settings must remain unchanged");
      const nonAda = (funds) => Object.fromEntries(
        Object.entries(funds).filter(([unit]) => unit !== "lovelace")
          .map(([unit, amount]) => [unit, String(amount)]),
      );
      assert.deepEqual(nonAda(liveAccount.funds), nonAda(before.accountFunds), "Account native assets must remain unchanged");
      if (id === "PP-08") assert.ok(findOutput(outputs, supplier, spec.amount), "Missing 50 tADA output to DEV-D");
    } else {
      assert.deepEqual(after.accountUtxo, before.accountUtxo, "Account must remain unchanged");
      assert.equal(after.accountBalanceLovelace, 45_000_000n);
    }
    if (id.startsWith("PP-12")) {
      assert.equal(after.settingsUtxo.txHash, txId, "Expected Settings continuation");
      const applied = id === "PP-12-apply";
      assert.equal(after.currentPolicy, policyCbor(policyData(applied ? null : financeKey, supplier)));
      assert.equal(after.pendingPolicy, applied ? null : policyCbor(policyData(null, supplier)));
      if (applied) assert.equal(after.applyAfter, null, "Apply must clear the scheduled time");
      else assert.ok(Number.isSafeInteger(after.applyAfter), "Missing apply time on confirmed proposal");
      assert.equal(after.settingsReserveLovelace, before.settingsReserveLovelace, "Settings reserve");
    }
    if (id === "PP-14") {
      assert.ok(await absent(settings, provider), "Settings UTxO is still present");
      assert.ok(outputs.every(({ output }) => !output.amount.some(({ unit }) => unit === settings.ref.unit)), "Settings NFT still present in outputs");
      assert.ok(outputs.some(({ output }) => output.address === account.deployment.recoveryAddress), "Expected output to DEV-A");
    }
  }
  return { stateAfter: after, transaction: { createdUtxos } };
}

export async function runCase(id, spec, args = process.argv.slice(2)) {
  const closing = id === "PP-14" || id === "PP-15";
  const usage = `Usage: ${id} [--submit${closing ? " --allow-close" : ""}${spec.negative ? "" : " | --recover <record.json>"}]`;
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return;
  }
  const submit = args[0] === "--submit" && (closing
    ? args.length === 2 && args[1] === "--allow-close"
    : args.length === 1);
  const recovering = args.length === 2 && args[0] === "--recover";
  assert.ok(args.length === 0 || submit || (recovering && !spec.negative), usage);
  if (closing && !recovering) console.log(`${id} — Closing this contract is irreversible for this instance. PP-15 recovers Account funds.`);
  const recoveryPath = recovering ? resolve(invocationDirectory, args[1]) : undefined;
  const testId = id.slice(0, 5);
  const actorName = spec.actor ?? "owner";

  if (recovering) {
    const record = readTransactionRecord(recoveryPath);
    assert.equal(record.testId, testId);
    assert.equal(record.operation, spec.operation);
    assert.equal(record.instanceId, instanceId);
    assert.equal(record.network, network);
    assert.ok(record.mode === "submit" && ["PENDING", "SUBMITTED", "TIMEOUT"].includes(record.status));
    assert.match(record.transaction?.id ?? "", /^[a-f0-9]{64}$/);
    const ctx = await context(actorName);
    assert.equal(record.transaction.accountNft, ctx.account.ref.unit);
    assert.equal(record.transaction.settingsNft, ctx.settings.ref.unit);
    if (id === "PP-15") assert.deepEqual(record.transaction.referenceUtxos, [], "PP-15 must have no reference inputs");
    const evidence = await verifySubmitted(id, spec, ctx, record.transaction.id, record.stateBefore);
    updateTransactionRecord(recoveryPath, "CONFIRMED", { ...evidence, stage: "recovery" });
    console.log(`${id} CONFIRMED — recovered ${recoveryPath}`);
    return;
  }

  if (submit && !spec.negative) {
    assert.equal(findResults(testId, "CONFIRMED", spec.operation).length, 0, `${id} was already confirmed`);
    assert.ok(!unresolvedSubmit(testId, spec.operation), `${id} has an unresolved submission. Use --recover.`);
  }
  const previous = requirePrevious(spec.previous);
  const path = createTransactionRecord({
    recordsRoot, network, instanceId, testId, operation: spec.operation, slug: spec.slug,
    actor: { role: roles[actorName].role, wallet: roles[actorName].wallet },
    provider: "koios", mode: submit ? "submit" : "dry-run",
  });
  console.log(`${id} record: ${path}`);
  let stage = "configuration";
  try {
    const ctx = await context(actorName);
    stage = "baseline";
    const before = await beforeState(id, spec, ctx, previous);
    const stateBefore = {
      ...snapshot(before.liveSettings, before.liveAccount),
      accountFunds: before.liveAccount.funds,
    };
    updateTransactionRecord(path, "PENDING", {
      stage, stateBefore,
      transaction: {
        accountNft: ctx.account.ref.unit, settingsNft: ctx.settings.ref.unit,
        amountLovelace: spec.amount, actorAddress: ctx.signer,
        supplierAddress: spec.operation.startsWith("Pay") ? ctx.supplier : undefined,
      },
    });
    stage = "build";
    if (spec.negative) {
      const { after, unchanged, rejected } = await runNegative(spec, ctx, before);
      updateTransactionRecord(path, "PENDING", { stage: "post-state", stateAfter: after });
      assert.ok(unchanged, "On-chain state changed during local evaluation");
      assert.ok(rejected, "A spending-script rejection was not verified");
      updateTransactionRecord(path, "REJECTED", {
        stage: "script-evaluation", note: "The positive control built successfully. The test action failed spending-script evaluation. No transaction was signed or submitted.",
      });
      console.log(`${id} PASSED — rejected in local script evaluation. On-chain state unchanged.`);
      return;
    }

    const built = await spec.build(ctx, before);
    const outRef = ({ txHash, outputIndex }) => ({ txHash, outputIndex });
    const transaction = {
      id: built.txHash, feeLovelace: built.fee,
      consumedUtxos: built.inputs.map(outRef),
      referenceUtxos: built.referenceInputs.map(outRef),
    };
    if (id === "PP-15") assert.deepEqual(transaction.referenceUtxos, [], "PP-15 must have no reference inputs");
    if (!submit) {
      updateTransactionRecord(path, "DRY_RUN_SUCCESS", { transaction, stage });
      console.log(`${id} DRY RUN — built TxID ${built.txHash}. No transaction submitted.`);
      return;
    }
    stage = "sign";
    await built.sign();
    updateTransactionRecord(path, "PENDING", { transaction, stage: "before-submit" });
    stage = "submit";
    console.log(`${id} SUBMITTING — TxID ${built.txHash}`);
    await built.submit();
    updateTransactionRecord(path, "SUBMITTED", { stage });
    stage = "confirmation";
    const evidence = await verifySubmitted(id, spec, ctx, built.txHash, stateBefore);
    updateTransactionRecord(path, "CONFIRMED", { ...evidence, stage: "verification" });
    console.log(`${id} CONFIRMED — TxID ${built.txHash}`);
  } catch (error) {
    const timeout = stage === "confirmation" && error instanceof Error && error.message.endsWith("was not confirmed in time");
    const status = stage === "submit" ? "PENDING" : timeout ? "TIMEOUT"
      : stage === "confirmation" ? "SUBMITTED" : "ERROR";
    updateTransactionRecord(path, status, {
      stage, note: stage === "submit" || stage === "confirmation"
        ? "Submission or verification needs follow-up. Recover using this record and transaction ID."
        : "The test did not complete. No transaction was submitted.",
    });
    throw error;
  }
}

export function reportFailure(error) {
  const message = TxBuildError.is(error) ? error.code
    : error?.code === "ERR_ASSERTION" ? error.message
    : "Check the operation record and local configuration";
  console.error(`TEST NOT VERIFIED — ${message}.`);
  process.exitCode = 1;
}

import { builtEvidence } from "./ledger-evidence.mjs";
import { assertCaseRunning, withCaseEvidence } from "./evidence-case.mjs";
import { resolve } from "node:path";
import { deploymentPath, instanceId, recordsRoot, findResults, unresolvedSubmit, invocationDirectory } from "./paths.mjs";
import assert from "node:assert/strict";
import {
  createTransactionRecord, readTransactionRecord, updateTransactionRecord,
} from "../../tools/transaction-archive.mjs";
import { deserializeAddress, serializeData } from "@meshsdk/core";
import { encodeAgileFiPolicy } from "../../dist/agilefi.js";
import {
  agileFiAddress, createAgileFiWallet, loadAgileFiDeployment, loadAgileFiEnv, waitForTx,
} from "../../dist/node.js";

const usage = "Usage: node tests/preprod/pp-06-finance-payment.mjs [--submit | --recover <record.json>]";
const payment = 15_000_000n;

function financialState(state) {
  return {
    accountBalanceLovelace: state.funds.lovelace,
    financeLimitLovelace: 30_000_000n,
    financeSpentLovelace: state.financeSpent,
    financeRemainingLovelace: 30_000_000n - state.financeSpent,
    accountUtxo: state.utxo.input,
  };
}

async function verifyPayment(provider, account, id, supplier) {
  const [outputs, after] = await Promise.all([
    provider.fetchUTxOs(id), account.fetch(),
  ]);
  const recipient = outputs.find(({ output }) =>
    output.address === supplier &&
    output.amount.some(({ unit, quantity }) =>
      unit === "lovelace" && BigInt(quantity) === payment,
    ),
  );
  assert.ok(recipient, "Expected 15 tADA output to DEV-D");
  assert.equal(after.utxo.input.txHash, id, "Account continuation TxID");
  assert.equal(after.funds.lovelace, 75_000_000n, "Account balance after PP-06");
  assert.equal(after.financeSpent, 25_000_000n, "Finance spending after PP-06");
  return {
    transaction: { createdUtxos: outputs.map(({ input }) => input), supplierUtxo: recipient.input },
    stateAfter: financialState(after),
  };
}

async function main(args) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return;
  }
  const submit = args.length === 1 && args[0] === "--submit";
  const recovering = args.length === 2 && args[0] === "--recover";
  assert.ok(args.length === 0 || submit || recovering, usage);
  if (recovering) {
    const path = resolve(invocationDirectory, args[1]);
    const record = readTransactionRecord(path);
    assert.equal(record.testId, "PP-06", "Expected a PP-06 record");
    assert.equal(record.network, "preprod");
    assert.equal(record.instanceId, instanceId);
    assert.ok(["PENDING", "SUBMITTED", "TIMEOUT"].includes(record.status), "Record is not awaiting confirmation");
    assert.match(record.transaction?.id ?? "", /^[a-f0-9]{64}$/);
    const config = loadAgileFiEnv("finance");
    if (!config.ok) throw new Error(`Missing configuration: ${config.missing.join(", ")}`);
    assert.equal(config.env.network, "preprod");
    assert.equal(config.env.provider.kind, "koios");
    const { wallet, provider } = await createAgileFiWallet("finance", config.env);
    const { account } = loadAgileFiDeployment(deploymentPath, { wallet, provider, network: "preprod" });
    assert.equal(account.ref.unit, record.transaction.accountNft);
    await waitForTx(provider, record.transaction.id, account.ref.address);
    const evidence = await verifyPayment(provider, account, record.transaction.id, record.transaction.supplierAddress);
    updateTransactionRecord(path, "CONFIRMED", { ...evidence, stage: "recovery" });
    console.log(`PP-06 CONFIRMED — recovered ${path}`);
    return;
  }

  if (submit) {
    assert.equal(findResults("PP-06", "CONFIRMED").length, 0, "PP-06 was already confirmed");
    assert.ok(!unresolvedSubmit("PP-06", "PayAsFinance"), "PP-06 has an unresolved submission. Use --recover.");
  }
  const path = createTransactionRecord({
    recordsRoot, network: "preprod", instanceId,
    operation: "PayAsFinance", slug: "finance-payment", actor: { role: "Finance", wallet: "DEV-B" },
    provider: "koios", mode: submit ? "submit" : "dry-run", testId: "PP-06",
  });
  console.log(`PP-06 record: ${path}`);
  let stage = "configuration";
  let result;
  try {
    const config = loadAgileFiEnv("finance");
    if (!config.ok) throw new Error(`Missing configuration: ${config.missing.join(", ")}`);
    assert.equal(config.env.network, "preprod", "PP-06 requires Preprod");
    assert.equal(config.env.provider.kind, "koios", "PP-06 requires Koios");

    const finance = agileFiAddress("finance", config.env.network);
    const supplier = agileFiAddress("supplier", config.env.network);
    const financeKeyHash = deserializeAddress(finance).pubKeyHash;
    assert.ok(financeKeyHash, "DEV-B must have a payment key address");

    const { wallet, provider } = await createAgileFiWallet("finance", config.env);
    const signer = await wallet.getChangeAddress();
    assert.equal(deserializeAddress(signer).pubKeyHash, financeKeyHash, "The signer must be DEV-B");

    const { account, settings } = loadAgileFiDeployment(deploymentPath, {
      wallet, provider, network: "preprod",
    });
    const [previous] = findResults("PP-04", "CONFIRMED");
    assert.ok(previous, "Complete PP-04 first");
    assert.equal(previous.testId, "PP-04");
    assert.equal(previous.status, "CONFIRMED");
    assert.equal(account.ref.unit, previous.transaction.accountNft);
    const [{ datum }, before] = await Promise.all([settings.fetch(), account.fetch()]);
    assert.equal(before.utxo.input.txHash, previous.transaction.id, "Expected the Account continuation from PP-04");
    updateTransactionRecord(path, "PENDING", {
      stateBefore: financialState(before),
      transaction: { accountNft: account.ref.unit, settingsNft: settings.ref.unit, supplierAddress: supplier, amountLovelace: payment },
      stage: "state-read",
    });
    stage = "precondition";
    const expectedPolicy = encodeAgileFiPolicy({
      financeKeyHash, suppliers: [supplier], budgetLovelace: 30_000_000n,
    });
    assert.equal(
      serializeData(datum.current, "Mesh"),
      serializeData(expectedPolicy, "Mesh"),
      "PP-06 requires the original Finance policy and DEV-D as the sole supplier",
    );
    assert.equal(before.funds.lovelace, 90_000_000n, "PP-06 initial Account balance");
    assert.equal(before.financeSpent, 10_000_000n, "PP-06 initial Finance spending");

    stage = "build";
    const built = await account.pay("finance", supplier, payment);
    const transaction = builtEvidence(built);
    if (!submit) {
      result = "DRY_RUN_SUCCESS";
      updateTransactionRecord(path, result, { transaction, stage });
      console.log(`PP-06 DRY RUN — built TxID ${built.txHash}. No transaction submitted.`);
      return;
    }

    stage = "sign";
    assertCaseRunning();
    await built.sign();
    assertCaseRunning();
    updateTransactionRecord(path, "PENDING", { transaction, stage: "before-submit" });
    stage = "submit";
    console.log(`PP-06 SUBMITTING — TxID ${built.txHash}`);
    await built.submit();
    updateTransactionRecord(path, "SUBMITTED", { stage });
    stage = "confirmation";
    await waitForTx(provider, built.txHash, account.ref.address);
    stage = "verification";
    const evidence = await verifyPayment(provider, account, built.txHash, supplier);
    updateTransactionRecord(path, "CONFIRMED", { ...evidence, stage });
    result = "CONFIRMED";
    console.log("PP-06 CONFIRMED — DEV-D received 15 tADA. Account: 75 tADA. Finance: 25 of 30 tADA spent.");
  } catch (error) {
    if (!result) {
      const status = stage === "precondition" ? "REJECTED"
        : stage === "submit" ? "PENDING"
        : stage === "confirmation" ? "TIMEOUT"
        : stage === "verification" ? "SUBMITTED" : "ERROR";
      updateTransactionRecord(path, status, {
        stage,
        note: stage === "submit" ? "Submission outcome is unknown. Recover by transaction ID."
          : stage === "verification" ? "Expected post-state could not be verified."
          : undefined,
      });
    }
    throw error;
  }
}

await withCaseEvidence("PP-06", (args) => main(args).catch((error) => {
  console.error(error instanceof Error ? error.message : "PP-06 failed");
  process.exitCode = 1;
}));

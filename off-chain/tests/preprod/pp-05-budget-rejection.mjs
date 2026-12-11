import { withCaseEvidence, positiveControl } from "./evidence-case.mjs";
import { deploymentPath, instanceId, recordsRoot, findResults } from "./paths.mjs";
import assert from "node:assert/strict";
import { deserializeAddress, serializeData, TxBuildError } from "@meshsdk/core";
import { encodeAgileFiPolicy } from "../../dist/agilefi.js";
import { agileFiAddress, createAgileFiWallet, loadAgileFiDeployment, loadAgileFiEnv } from "../../dist/node.js";
import {
  createTransactionRecord, updateTransactionRecord,
} from "../../tools/transaction-archive.mjs";

const budget = 30_000_000n;
const attempt = 50_000_000n;

function stateOf(settings, account) {
  return {
    settingsUtxo: settings.utxo.input,
    accountUtxo: account.utxo.input,
    accountBalanceLovelace: account.funds.lovelace,
    financeSpentLovelace: account.financeSpent,
    financeRemainingLovelace: budget - account.financeSpent,
  };
}

async function main(submit) {
  const [previous] = findResults("PP-04", "CONFIRMED");
  assert.ok(previous, "Complete PP-04 first");
  assert.equal(previous.testId, "PP-04");
  assert.equal(previous.status, "CONFIRMED");

  const path = createTransactionRecord({
    recordsRoot, network: "preprod", instanceId, operation: "PayAsFinance",
    slug: "finance-payment", actor: { role: "Finance", wallet: "DEV-B" },
    provider: "koios", mode: submit ? "submit" : "dry-run", testId: "PP-05",
    transaction: { amountLovelace: attempt },
  });
  console.log(`PP-05 record: ${path}`);
  let stage = "configuration";
  try {
    const config = loadAgileFiEnv("finance");
    if (!config.ok) throw new Error(`Missing configuration: ${config.missing.join(", ")}`);
    assert.equal(config.env.network, "preprod", "PP-05 requires Preprod");
    assert.equal(config.env.provider.kind, "koios", "PP-05 requires Koios");
    const finance = agileFiAddress("finance", config.env.network);
    const supplier = agileFiAddress("supplier", config.env.network);
    const financeKeyHash = deserializeAddress(finance).pubKeyHash;
    assert.ok(financeKeyHash, "Missing Finance payment key");
    const { wallet, provider } = await createAgileFiWallet("finance", config.env);
    assert.equal(deserializeAddress(await wallet.getChangeAddress()).pubKeyHash, financeKeyHash, "Expected DEV-B");
    const { account, settings } = loadAgileFiDeployment(deploymentPath, {
      wallet, provider, network: "preprod",
    });
    assert.equal(account.ref.unit, previous.transaction.accountNft, "Expected the Account NFT from PP-04");
    stage = "baseline";
    const [settingsBefore, accountBefore] = await Promise.all([settings.fetch(), account.fetch()]);
    const before = stateOf(settingsBefore, accountBefore);
    const expected = encodeAgileFiPolicy({ financeKeyHash, suppliers: [supplier], budgetLovelace: budget });
    assert.equal(serializeData(settingsBefore.datum.current, "Mesh"), serializeData(expected, "Mesh"));
    assert.equal(before.accountUtxo.txHash, previous.transaction.id, "Expected the Account output of PP-04");
    assert.equal(before.accountBalanceLovelace, 90_000_000n, "Expected 90 tADA");
    assert.equal(before.financeSpentLovelace, 10_000_000n, "Expected 10 tADA spent");
    updateTransactionRecord(path, "PENDING", {
      stage, stateBefore: before,
      transaction: { supplierAddress: supplier, settingsNft: settings.ref.unit, accountNft: account.ref.unit },
    });

    // The control uses the same signer, supplier and contract state with an allowed amount.
    stage = "control-build";
    await positiveControl({ actor: "finance", operation: "PayAsFinance", amountLovelace: "10000000" },
      () => account.pay("finance", supplier, 10_000_000n));

    stage = "budget-test-build";
    let failure;
    try {
      await account.pay("finance", supplier, attempt);
    } catch (error) {
      failure = error;
    }
    const rejectedByScript = TxBuildError.is(failure, "EVALUATION_FAILED") &&
      failure.details.failures.some(({ part }) => part === "spend");

    stage = "post-state";
    const [settingsAfter, accountAfter] = await Promise.all([settings.fetch(), account.fetch()]);
    const after = stateOf(settingsAfter, accountAfter);
    updateTransactionRecord(path, "PENDING", { stage, stateAfter: after });
    assert.deepEqual(after, before, "On-chain state changed during PP-05");
    if (!rejectedByScript) {
      stage = "budget-test-build";
      throw new Error(failure
        ? "The build failed without a confirmed spending-script rejection."
        : "The over-budget build unexpectedly succeeded.");
    }

    updateTransactionRecord(path, "REJECTED", {
      stage: "script-evaluation", note: "The 50 tADA attempt failed spending-script evaluation. The 10 tADA control built successfully. Neither transaction was signed or submitted.",
    });
    console.log("PP-05 PASSED — 50 tADA rejected in local script evaluation. Account: 90 tADA. Finance spent: 10 tADA.");
  } catch (error) {
    updateTransactionRecord(path, "ERROR", { stage, note: "PP-05 could not verify budget rejection. No transaction was submitted." });
    throw error;
  }
}

await withCaseEvidence("PP-05", async (args) => {
  const submit = args.length === 1 && args[0] === "--submit";
  if (args.length === 1 && args[0] === "--help") {
    console.log("Usage: node tests/preprod/pp-05-budget-rejection.mjs [--submit]");
  } else if (args.length && !submit) {
    console.error("Usage: node tests/preprod/pp-05-budget-rejection.mjs");
    process.exitCode = 2;
  } else {
    await main(submit).catch((error) => {
      // Provider errors can contain credentials. Report only controlled text or SDK error codes.
      const message = TxBuildError.is(error) ? error.code
        : error?.code === "ERR_ASSERTION" ? "Unexpected precondition or on-chain state"
        : "Review the stage in the operation record and check the local configuration";
      console.error(`PP-05 NOT VERIFIED — ${message}.`);
      process.exitCode = 1;
    });
  }
});

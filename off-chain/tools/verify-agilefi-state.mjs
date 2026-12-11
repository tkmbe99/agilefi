import assert from "node:assert/strict";
import { deserializeAddress, serializeData } from "@meshsdk/core";
import { encodeAgileFiPolicy } from "../dist/agilefi.js";
import { agileFiAddress, loadAgileFiEnv, createAgileFiWallet, loadAgileFiDeployment } from "../dist/node.js";

const usage = "Usage: node tools/verify-agilefi-state.mjs [balance-lovelace finance-spent-lovelace]";

function ada(lovelace) {
  const sign = lovelace < 0n ? "-" : "";
  const amount = lovelace < 0n ? -lovelace : lovelace;
  const fraction = String(amount % 1_000_000n).padStart(6, "0").replace(/0+$/, "");
  return `${sign}${amount / 1_000_000n}${fraction ? `.${fraction}` : ""} tADA`;
}

async function main(args) {
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return;
  }
  assert.ok(args.length === 0 || (args.length === 2 && args.every((value) => /^\d+$/.test(value))), usage);
  const config = loadAgileFiEnv();
  if (!config.ok) throw new Error(`Missing configuration: ${config.missing.join(", ")}`);
  assert.equal(config.env.network, "preprod");
  assert.equal(config.env.provider.kind, "koios");

  const finance = agileFiAddress("finance", config.env.network);
  const supplier = agileFiAddress("supplier", config.env.network);
  const financeKeyHash = deserializeAddress(finance).pubKeyHash;
  assert.ok(financeKeyHash, "DEV-B must have a payment key address");
  const budget = 30_000_000n;

  const { wallet, provider } = await createAgileFiWallet("owner", config.env);
  const ownerAddress = await wallet.getChangeAddress();
  const ownerKeyHash = deserializeAddress(ownerAddress).pubKeyHash;
  const { settings, account } = loadAgileFiDeployment("deployment-preprod.json", {
    wallet, provider, network: "preprod",
  });
  const [liveSettings, liveAccount] = await Promise.all([settings.fetch(), account.fetch()]);
  assert.equal(settings.deployment.ownerKeyHash, ownerKeyHash, "Settings Owner");
  assert.equal(account.deployment.ownerKeyHash, ownerKeyHash, "Account Owner");
  assert.equal(account.deployment.recoveryAddress, ownerAddress, "Recovery address");

  const expected = encodeAgileFiPolicy({ financeKeyHash, suppliers: [supplier], budgetLovelace: budget });
  const actual = liveSettings.datum.current;
  assert.equal(actual.alternative, expected.alternative, "Policy constructor");
  assert.equal(actual.fields.length, 3, "Policy fields");
  for (const [index, label] of ["Finance DEV-B", "Supplier DEV-D", "Budget"].entries()) {
    assert.equal(serializeData(actual.fields[index], "Mesh"), serializeData(expected.fields[index], "Mesh"), label);
  }

  const balance = liveAccount.funds.lovelace;
  const spent = liveAccount.financeSpent;
  assert.equal(typeof balance, "bigint", "Account balance");
  if (args.length === 2) {
    assert.equal(balance, BigInt(args[0]), "Expected Account balance");
    assert.equal(spent, BigInt(args[1]), "Expected Finance spending");
  }

  console.log("OK — DEV-A is the Owner and recovery recipient.");
  console.log("OK — DEV-B is Finance and DEV-D is the only authorized Supplier.");
  console.log(`Budget: ${ada(budget)} | Spent: ${ada(spent)} | Remaining: ${ada(budget - spent)}`);
  console.log(`Account balance: ${ada(balance)}`);
  console.log(liveSettings.datum.next === null
    ? "No pending proposal."
    : `Pending proposal. Can apply from ${new Date(liveSettings.datum.nextApply).toISOString()}.`);
  if (args.length === 2) console.log("OK — Balance and Finance spending match expectations.");
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});

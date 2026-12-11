import { existsSync, linkSync, unlinkSync } from "node:fs";
import { deserializeAddress, type BuiltTx } from "@meshsdk/core";

import { AgileFiAccount, AgileFiSettings } from "./agilefi.js";
import {
  loadAgileFiDeployment, loadAgileFiSettingsDeployment,
  saveAgileFiDeployment, saveAgileFiSettingsDeployment,
} from "./agilefi-deployment.js";
import { createAgileFiWallet, loadAgileFiEnv, waitForTx } from "./node.js";
import type { SettingsInput } from "./settings.js";

const usage = `Usage:
  settings <settings.json> <finance-address> <budget-lovelace> <supplier-address> [...] [--dry-run]
  account <settings.json> <deployment.json> <initial-lovelace> [--dry-run]
  verify <deployment.json>
  resume-settings <settings.json>
  resume-account <deployment.json>

Requires CARDANO_NETWORK=preprod, CARDANO_PROVIDER=koios and the AGILEFI_MNEMONIC_OWNER and AGILEFI_OWNER_ADDRESS.
Creation commands submit to Preprod. Resume commands verify an existing pending
record and finalize it after confirmation without submitting any transaction.`;

function lovelace(raw: string) {
  if (!/^\d+$/.test(raw)) throw new Error("Expected a nonnegative integer in lovelace");
  return BigInt(raw);
}

async function verifyCreation(input: SettingsInput, ref: { address: string; unit: string }, id: string) {
  const outputs = await input.provider.fetchUTxOs(id);
  const output = outputs.find(({ output }) => output.address === ref.address &&
    output.amount.some((asset) => asset.unit === ref.unit && asset.quantity === "1"));
  if (!output) throw new Error(`Creation transaction ${id} lacks the expected script output and NFT`);
}

function pendingPath(path: string) {
  return `${path}.pending`;
}

function promote(path: string) {
  linkSync(pendingPath(path), path);
  unlinkSync(pendingPath(path));
}

function requireNew(path: string) {
  if (existsSync(path) || existsSync(pendingPath(path))) {
    throw new Error(`Record already exists for ${path}. Use verify or resume as appropriate.`);
  }
}

async function main(args: string[]) {
  const dryRun = args.at(-1) === "--dry-run";
  const [command, path, ...values] = dryRun ? args.slice(0, -1) : args;
  if (dryRun && command !== "settings" && command !== "account") throw new Error(usage);
  if (command === "--help" || !command) {
    console.log(usage);
    return;
  }
  const arityOk = command === "settings" ? values.length >= 3
    : command === "account" ? values.length === 2
    : ["verify", "resume-settings", "resume-account"].includes(command) && values.length === 0;
  if (!path || !arityOk) throw new Error(usage);

  const config = loadAgileFiEnv();
  if (!config.ok) throw new Error(`Missing configuration: ${config.missing.join(", ")}`);
  if (config.env.network !== "preprod" || config.env.provider.kind !== "koios") {
    throw new Error("This command requires Preprod via Koios and no local INDEXER_URL");
  }
  const { wallet, provider } = await createAgileFiWallet("owner", config.env);
  const input = { wallet, provider, network: "preprod" } as const;
  let interrupted = false;
  const assertNotInterrupted = () => {
    if (interrupted) throw new Error("Interrupted before submission");
  };
  if (process.send) {
    const stop = () => { interrupted = true; };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    process.on("message", (message) => {
      if (message === "interrupt") stop();
    });
  }
  const builtEvidence = (built: BuiltTx, kind: "account" | "settings", ref: { address: string; unit: string }) =>
    process.send?.({ kind: "built", contract: kind, id: built.txHash, cbor: built.tx, ref });
  const requireConfirmed = async (built: BuiltTx, address: string) => {
    assertNotInterrupted();
    await built.sign();
    assertNotInterrupted();
    console.log(`Submitting ${built.txHash}`);
    await built.submit();
    process.send?.({ kind: "submitted", id: built.txHash });
    await waitForTx(provider, built.txHash, address);
  };

  if (command === "settings") {
    requireNew(path);
    const [finance, budget, ...suppliers] = values;
    const financeKeyHash = deserializeAddress(finance).pubKeyHash;
    if (!financeKeyHash) throw new Error("Finance must have a payment key address");
    const { built, settings } = await AgileFiSettings.launch(input, {
      financeKeyHash, budgetLovelace: lovelace(budget), suppliers,
    });
    builtEvidence(built, "settings", settings.ref);
    if (dryRun) {
      console.log("DRY RUN — built TxID " + built.txHash + ". No transaction submitted.");
      return;
    }
    saveAgileFiSettingsDeployment(pendingPath(path), input, settings.deployment, built.txHash);
    await requireConfirmed(built, settings.ref.address);
    await verifyCreation(input, settings.ref, built.txHash);
    promote(path);
    console.log(JSON.stringify(loadAgileFiSettingsDeployment(path, input).record, null, 2));
    return;
  }

  if (command === "account") {
    const [destination, initial] = values;
    requireNew(destination);
    const { settings, record } = loadAgileFiSettingsDeployment(path, input);
    await verifyCreation(input, settings.ref, record.settings.creationTxId);
    const { built, account } = await AgileFiAccount.open(input, settings.deployment, {
      lovelace: lovelace(initial),
    });
    builtEvidence(built, "account", account.ref);
    if (dryRun) {
      console.log("DRY RUN — built TxID " + built.txHash + ". No transaction submitted.");
      return;
    }
    saveAgileFiDeployment(pendingPath(destination), input, account.deployment, {
      settings: record.settings.creationTxId, account: built.txHash,
    });
    await requireConfirmed(built, account.ref.address);
    await verifyCreation(input, account.ref, built.txHash);
    promote(destination);
    console.log(JSON.stringify(loadAgileFiDeployment(destination, input).record, null, 2));
    return;
  }

  if (command === "resume-settings") {
    const { settings, record } = loadAgileFiSettingsDeployment(existsSync(path) ? path : pendingPath(path), input);
    await verifyCreation(input, settings.ref, record.settings.creationTxId);
    await settings.fetch();
    if (!existsSync(path)) promote(path);
    console.log(JSON.stringify(record, null, 2));
    return;
  }

  const { settings, account, record } = loadAgileFiDeployment(
    command === "resume-account" && !existsSync(path) ? pendingPath(path) : path, input,
  );
  await verifyCreation(input, settings.ref, record.settings.creationTxId);
  await verifyCreation(input, account.ref, record.account.creationTxId);
  await settings.fetch();
  await account.fetch();
  if (command === "resume-account" && !existsSync(path)) promote(path);
  console.log(JSON.stringify(record, null, 2));
}

main(process.argv.slice(2)).catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}).finally(() => {
  if (process.connected) process.disconnect?.();
});

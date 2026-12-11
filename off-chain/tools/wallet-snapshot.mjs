import { mkdir, open } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { agileFiAddresses, createProvider, loadChainEnv } from "../dist/node.js";

const roles = { owner: "DEV-A", finance: "DEV-B", supplier: "DEV-D", unauthorized: "DEV-C" };
const envFiles = ["../../.env", "../.env.local", "../.env"].map((file) =>
  fileURLToPath(new URL(file, import.meta.url)));

const decimal = (value) => typeof value === "string" && /^(0|[1-9][0-9]*)$/.test(value);
const sorted = (entries) => Object.fromEntries([...entries].sort(([a], [b]) => a.localeCompare(b)));

/** Normalize the complete UTxO set at one address. All quantities use decimal strings. */
export function walletValue(address, rows) {
  const utxos = new Map();
  const totals = new Map();
  for (const { input, output } of rows) {
    const { txHash, outputIndex } = input;
    if (output.address !== address || !/^[a-f0-9]{64}$/.test(txHash) ||
        !Number.isSafeInteger(outputIndex) || outputIndex < 0) {
      throw new Error("Invalid UTxO returned for the configured address");
    }
    const ref = `${txHash}#${outputIndex}`;
    if (utxos.has(ref)) throw new Error("Provider returned a duplicate UTxO");
    const assets = new Map();
    for (const { unit, quantity } of output.amount) {
      if (!unit || !decimal(quantity) || assets.has(unit)) throw new Error("Invalid UTxO asset value");
      assets.set(unit, quantity);
      totals.set(unit, (totals.get(unit) ?? 0n) + BigInt(quantity));
    }
    if (!assets.has("lovelace")) throw new Error("UTxO value is missing lovelace");
    utxos.set(ref, sorted(assets));
  }
  const balanceLovelace = String(totals.get("lovelace") ?? 0n);
  totals.delete("lovelace");
  return {
    balanceLovelace,
    nativeAssets: sorted([...totals].map(([unit, amount]) => [unit, String(amount)])),
    utxoCount: utxos.size,
    utxos: sorted(utxos),
  };
}

export async function walletSnapshot(config, provider, addresses) {
  const startedAt = new Date().toISOString();
  const wallets = await Promise.all(Object.entries(roles).map(async ([role, walletId]) => {
    const address = addresses[role];
    const walletStartedAt = new Date().toISOString();
    let value;
    let error;
    try {
      const rows = await provider.fetchAddressUTxOs(address);
      try {
        value = walletValue(address, rows);
      } catch (failure) {
        error = { code: "INVALID_UTXO_SET", message: failure.message };
      }
    } catch {
      error = { code: "PROVIDER_QUERY_FAILED", message: "Unable to query address UTxOs" };
    }
    return {
      role, walletId, address, startedAt: walletStartedAt, endedAt: new Date().toISOString(),
      ...(error ? { status: "ERROR", error } : { status: "OK", ...value }),
    };
  }));
  return {
    scope: "configured-address-utxos",
    network: config.network,
    provider: config.provider.kind,
    startedAt,
    endedAt: new Date().toISOString(),
    wallets,
  };
}

/** Save the snapshot once and return its absolute path. */
export async function writeWalletSnapshot(record, output, outputDir = "/tmp") {
  const stamp = record.startedAt.replaceAll("-", "").replaceAll(":", "").replace("T", "-").replace(".", "-");
  const path = output === undefined
    ? resolve(outputDir, `agilefi-wallets-${stamp}.json`)
    : resolve(output);
  const json = JSON.stringify(record, null, 2) + "\n";
  await mkdir(dirname(path), { recursive: true });
  let file;
  try {
    file = await open(path, "wx", 0o644);
  } catch (error) {
    if (error.code === "EEXIST") throw new Error(`Snapshot already exists: ${path}`, { cause: error });
    throw error;
  }
  try {
    await file.chmod(0o644);
    await file.writeFile(json, "utf8");
  } finally {
    await file.close();
  }
  return path;
}

async function main(args) {
  const { values } = parseArgs({ args, options: {
    output: { type: "string" },
    "output-dir": { type: "string" },
    help: { type: "boolean" },
  } });
  if (values.help) {
    console.log(`Usage: node off-chain/tools/wallet-snapshot.mjs [--output-dir DIRECTORY | --output FILE]

Default: write a timestamped snapshot in /tmp.
--output-dir DIRECTORY  Write a timestamped snapshot in DIRECTORY.
--output FILE           Write to the exact FILE path.`);
    return;
  }
  const outputDir = values["output-dir"];
  if (values.output !== undefined && outputDir !== undefined) {
    throw new Error("--output and --output-dir are mutually exclusive");
  }
  if (values.output === "") throw new Error("--output requires a file path");
  if (outputDir === "") throw new Error("--output-dir requires a directory path");
  const config = loadChainEnv(envFiles);
  if (!config.ok) throw new Error(`Missing configuration: ${config.missing.join(", ")}`);
  const addresses = agileFiAddresses(config.env.network);
  const record = await walletSnapshot(config.env, createProvider(config.env.provider), addresses);
  console.log(await writeWalletSnapshot(record, values.output, outputDir));
  if (record.wallets.some(({ status }) => status === "ERROR")) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

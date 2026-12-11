import { readdirSync } from "node:fs";
import { join } from "node:path";
import { config as loadDotenv } from "dotenv";
import { fileURLToPath } from "node:url";
import { readTransactionRecord } from "../../tools/transaction-archive.mjs";

export const offChain = fileURLToPath(new URL("../../", import.meta.url));
export const network = "preprod";
for (const path of ["../.env", ".env.local", ".env"]) {
  loadDotenv({ path: join(offChain, path), override: false });
}
export const instanceId = process.env.AGILEFI_INSTANCE_ID ?? "AGILEFI001";
if (!/^AGILEFI\d+$/.test(instanceId)) throw new Error("Invalid AGILEFI_INSTANCE_ID");
export const recordsRoot = fileURLToPath(new URL("../../../agilefi-records/", import.meta.url));
export const instanceDirectory = join(recordsRoot, network, instanceId);
export const settingsPath = join(offChain, instanceId === "AGILEFI001" ? "settings-preprod.json" : `${instanceId}-settings-preprod.json`);
export const deploymentPath = join(offChain, instanceId === "AGILEFI001" ? "deployment-preprod.json" : `${instanceId}-deployment-preprod.json`);

// The existing CLI loads its dotenv files relative to the off-chain directory.
export const invocationDirectory = process.cwd();
process.chdir(offChain);

function recordsIn(folder) {
  const directory = join(instanceDirectory, folder);
  let names;
  try {
    names = readdirSync(directory);
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
  return names.filter((name) => name.endsWith(".json"))
    .map((name) => readTransactionRecord(join(directory, name)))
    .filter((record) => record.instanceId === instanceId && record.network === network)
    .sort((a, b) => b.sequence - a.sequence);
}

export function findResults(testId, status, operation) {
  const attempts = recordsIn("transactions");
  const records = status === "CONFIRMED" ? attempts : [...attempts, ...recordsIn("dry-runs")];
  return records.filter((record) => record.testId === testId && record.status === status &&
    (!operation || record.operation === operation));
}

export function pendingSubmit(testId, operation) {
  const matches = recordsIn("transactions").filter((record) =>
    record.testId === testId && record.operation === operation &&
    ["PENDING", "SUBMITTED", "TIMEOUT"].includes(record.status));
  if (matches.length > 1) throw new Error(`Multiple unresolved submissions for ${testId}`);
  return matches[0];
}

export const unresolvedSubmit = pendingSubmit;

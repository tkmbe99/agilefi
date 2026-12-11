import { agileFiAddress, loadChainEnv } from "../../dist/node.js";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { deploymentPath, findResults, instanceDirectory, instanceId, network, offChain, pendingSubmit, recordsRoot, settingsPath } from "./paths.mjs";

import { createTransactionRecord, updateTransactionRecord } from "../../tools/transaction-archive.mjs";

export function runDeployment(testId, args = process.argv.slice(2)) {
  const creation = testId !== "PP-03";
  const usage = `Usage: ${testId}${creation ? " [--submit | --recover]" : ""}`;
  if (args.length === 1 && args[0] === "--help") {
    console.log(usage);
    return;
  }
  const submit = creation && args.length === 1 && args[0] === "--submit";
  const recover = creation && args.length === 1 && args[0] === "--recover";
  if (args.length && !submit && !recover) {
    console.error(usage);
    process.exitCode = 1;
    return;
  }

  if (testId === "PP-01" && !recover && findResults("PP-15", "CONFIRMED", "CloseAccount").length) {
    console.error(`Instance ${instanceId} is closed. Preserve the existing records in the private repository before starting a fresh lifecycle.`);
    process.exitCode = 1;
    return;
  }

  let command;
  if (testId === "PP-01") {
    if (recover) {
      command = ["resume-settings", settingsPath];
    } else {
      const config = loadChainEnv();
      if (!config.ok) throw new Error(`Missing configuration: ${config.missing.join(", ")}`);
      const finance = agileFiAddress("finance", config.env.network);
      const supplier = agileFiAddress("supplier", config.env.network);
      command = ["settings", settingsPath, finance, "30000000", supplier];
    }
  } else if (testId === "PP-02") {
    command = recover ? ["resume-account", deploymentPath]
      : ["account", settingsPath, deploymentPath, "100000000"];
  } else {
    command = ["verify", deploymentPath];
  }

  const isSettings = testId === "PP-01";
  const operation = isSettings ? "SettingsLaunch" : "OpenAccount";
  const destination = isSettings ? settingsPath : deploymentPath;
  const pendingPath = destination + ".pending";
  let evidencePath;
  if (creation) {
    const previous = pendingSubmit(testId, operation);
    if (recover) {
      if (previous) evidencePath = join(instanceDirectory, "transactions", previous.recordId + ".json");
    } else {
      if (existsSync(destination) || existsSync(pendingPath) ||
          (submit && (previous || findResults(testId, "CONFIRMED", operation).length))) {
        console.error("Deployment or outstanding submission already exists. Use verification or recovery.");
        process.exitCode = 1;
        return;
      }
      evidencePath = createTransactionRecord({
        recordsRoot, network, instanceId, testId, operation,
        slug: isSettings ? "create-settings" : "open-account",
        actor: { role: "Owner", wallet: "DEV-A" },
        provider: "koios", mode: submit ? "submit" : "dry-run",
      });
      console.log(testId + " record: " + evidencePath);
      if (!submit) command.push("--dry-run");
    }
  }
  // Prevent duplicate submissions even when a confirmation timed out.
  const child = spawnSync(process.execPath, [join(offChain, "dist/agilefi-preprod.js"), ...command], {
    cwd: offChain,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (child.stdout) process.stdout.write(child.stdout);
  if (child.stderr) process.stderr.write(child.stderr);
  if (child.error) console.error(child.error.message);
  const success = child.status === 0 && !child.error;
  if (evidencePath) {
    if (recover && !success) {
      console.error("Recovery did not confirm the transaction. The existing record is still available.");
    } else if (!submit && !recover) {
      const id = /DRY RUN — built TxID ([0-9a-f]{64})/.exec(child.stdout ?? "")?.[1];
      updateTransactionRecord(evidencePath, success && id ? "DRY_RUN_SUCCESS" : "ERROR", {
        stage: "build", transaction: id ? { id } : undefined,
      });
      if (!id) {
        process.exitCode = 1;
        return;
      }
    } else {
      const evidence = success ? destination : pendingPath;
      const payload = existsSync(evidence) ? JSON.parse(readFileSync(evidence, "utf8")) : null;
      const id = payload?.[isSettings ? "settings" : "account"]?.creationTxId;
      const retryable = id || child.error || child.signal;
      const timedOut = child.stderr?.includes("was not confirmed in time");
      const status = success ? "CONFIRMED" : timedOut ? "TIMEOUT" : retryable ? "PENDING" : "ERROR";
      updateTransactionRecord(evidencePath, status, {
        stage: recover ? "recovery" : "deployment",
        transaction: id ? { id } : undefined,
        note: !success && retryable ? "Inspect the deployment and recover before retrying." : undefined,
      });
    }
  }
  process.exitCode = success ? 0 : 1;
}

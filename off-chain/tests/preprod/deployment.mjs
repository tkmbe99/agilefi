import { assertCaseRunning, caseSignal, registerDeploymentRecord } from "./evidence-case.mjs";
import { builtEvidence } from "./ledger-evidence.mjs";
import { agileFiAddress, loadChainEnv } from "../../dist/node.js";
import { fork } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { deploymentPath, findResults, instanceDirectory, instanceId, network, offChain, pendingSubmit, recordsRoot, settingsPath } from "./paths.mjs";

import { createTransactionRecord, updateTransactionRecord } from "../../tools/transaction-archive.mjs";

export async function runDeployment(testId, args = process.argv.slice(2)) {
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
      const file = existsSync(destination) ? destination : pendingPath;
      if (!previous || !existsSync(file)) throw new Error("Recovery requires matching unresolved transaction and deployment files");
      const payload = JSON.parse(readFileSync(file, "utf8"));
      const storedId = payload?.[isSettings ? "settings" : "account"]?.creationTxId;
      if (!storedId || previous.transaction?.id && previous.transaction.id !== storedId) {
        throw new Error("Recovery deployment does not match unresolved transaction");
      }
      evidencePath = join(instanceDirectory, "transactions", previous.recordId + ".json");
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
  if (evidencePath) registerDeploymentRecord(evidencePath);
  assertCaseRunning();
  const child = fork(join(offChain, "dist/agilefi-preprod.js"), command, {
    cwd: offChain, stdio: ["ignore", "pipe", "pipe", "ipc"], execArgv: [],
  });
  const signal = caseSignal();
  const interrupt = () => {
    if (child.connected) child.send("interrupt", () => {});
  };
  signal?.addEventListener("abort", interrupt, { once: true });
  let lastError = "";
  let transaction;
  let evidenceError;
  let sent = false;
  child.stdout.on("data", (data) => process.stdout.write(data));
  child.stderr.on("data", (data) => {
    lastError = (lastError + data.toString()).slice(-4096);
    process.stderr.write(data);
  });
  child.on("message", (message) => {
    if (!evidencePath) return;
    try {
      if (message.kind === "built") {
        transaction = {
          ...builtEvidence({ cbor: message.cbor }, message.id),
          [`${message.contract}Nft`]: message.ref.unit, scriptAddress: message.ref.address,
        };
        updateTransactionRecord(evidencePath, "PENDING", { transaction, stage: "built" });
      } else if (message.kind === "submitted" && transaction?.id === message.id) {
        sent = true;
        updateTransactionRecord(evidencePath, "SUBMITTED", { stage: "submission" });
      }
    } catch (error) {
      evidenceError = error;
    }
  });
  const outcome = await new Promise((resolve) => {
    child.once("error", (error) => resolve({ error }));
    child.once("close", (status, signal) => resolve({ status, signal }));
  }).finally(() => signal?.removeEventListener("abort", interrupt));
  const success = outcome.status === 0 && !outcome.error && !evidenceError;
  if (evidenceError) console.error("Could not record structured deployment evidence");
  if (evidencePath) {
    if (recover && !success) {
      console.error("Recovery did not confirm the transaction. The existing record is still available.");
    } else if (!submit && !recover) {
      const id = transaction?.id;
      updateTransactionRecord(evidencePath, success && id ? "DRY_RUN_SUCCESS" : "ERROR", {
        stage: "build", transaction: id ? { id } : undefined,
      });
      if (!id) {
        process.exitCode = 1;
        return;
      }
    } else {
      const evidence = existsSync(destination) ? destination : pendingPath;
      const payload = existsSync(evidence) ? JSON.parse(readFileSync(evidence, "utf8")) : null;
      const id = payload?.[isSettings ? "settings" : "account"]?.creationTxId;
      const retryable = Boolean(id || (sent && transaction?.id));
      const timedOut = lastError.includes("was not confirmed in time");
      const status = success ? "CONFIRMED" : timedOut ? "TIMEOUT" : sent ? "SUBMITTED" : retryable ? "PENDING" : "ERROR";
      updateTransactionRecord(evidencePath, status, {
        stage: recover ? "recovery" : "deployment",
        transaction: id ? { id } : undefined,
        note: !success && retryable ? "Inspect the deployment and recover before retrying." : undefined,
      });
    }
  }
  process.exitCode = success ? 0 : 1;
}

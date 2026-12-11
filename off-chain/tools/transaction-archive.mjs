import {
  chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync,
  readdirSync, renameSync, rmSync, rmdirSync, writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const terminalStates = new Set(["DRY_RUN_SUCCESS", "CONFIRMED", "REJECTED", "ERROR"]);
const transitions = {
  PENDING: new Set(["PENDING", "SUBMITTED", "TIMEOUT", ...terminalStates]),
  SUBMITTED: new Set(["SUBMITTED", "CONFIRMED", "TIMEOUT"]),
  TIMEOUT: new Set(["TIMEOUT", "CONFIRMED"]),
};

function timestamp() {
  return new Date().toISOString();
}

function writeAtomic(path, record, replace) {
  const temporary = mkdtempSync(join(dirname(path), ".write-"));
  try {
    const file = join(temporary, "record.json");
    const json = JSON.stringify(record, (_, value) =>
      typeof value === "bigint" ? value.toString() : value, 2);
    writeFileSync(file, `${json}\n`, { mode: 0o644 });
    chmodSync(file, 0o644);
    if (replace) renameSync(file, path);
    else linkSync(file, path);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export function withTransactionArchiveLock(instanceDirectory, action) {
  mkdirSync(instanceDirectory, { recursive: true });
  const lock = join(instanceDirectory, ".transaction-archive.lock");
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (let attempt = 0; ; attempt++) {
    try {
      mkdirSync(lock);
      break;
    } catch (error) {
      if (error.code !== "EEXIST" || attempt >= 80) throw error;
      Atomics.wait(wait, 0, 0, 25);
    }
  }
  try {
    return action();
  } finally {
    rmdirSync(lock);
  }
}

/** Store public metadata only. Never pass a wallet, provider configuration or raw error. */
export function createTransactionRecord({
  recordsRoot, network, instanceId, operation, slug, actor, provider, mode, testId, transaction,
  status = "PENDING",
}) {
  if (!["preprod", "preview", "devnet", "mainnet"].includes(network) ||
      !/^AGILEFI\d+$/.test(instanceId) || !/^[a-z]+(?:-[a-z]+)*$/.test(slug) ||
      /(?:^|-)pp(?:-|$)/.test(slug) ||
      (status !== "PENDING" && !terminalStates.has(status))) {
    throw new Error("Invalid transaction archive parameters");
  }
  if (mode !== "dry-run" && mode !== "submit") throw new Error("Invalid archive mode");
  const instanceDirectory = resolve(recordsRoot, network, instanceId);
  return withTransactionArchiveLock(instanceDirectory, () => {
    const directory = join(instanceDirectory, mode === "dry-run" ? "dry-runs" : "transactions");
    const stem = mode === "dry-run" ? `${instanceId}-DRY` : instanceId;
    mkdirSync(directory, { recursive: true });
    const pattern = new RegExp(`^${stem}-(\\d{6})-[a-z-]+\\.json$`);
    let last = 0;
    for (const entry of readdirSync(directory)) {
      const match = pattern.exec(entry);
      if (match) last = Math.max(last, Number(match[1]));
    }
    const sequence = last + 1;
    if (sequence > 999999) throw new Error("Transaction archive sequence exhausted");
    const number = String(sequence).padStart(6, "0");
    const recordId = `${stem}-${number}-${slug}`;
    const path = join(directory, `${recordId}.json`);
    const recordedAt = timestamp();
    writeAtomic(path, {
      schemaVersion: 1, recordId, sequence, instanceId, testId, recordedAt,
      network, provider, operation, actor, mode, transaction, status,
      ...(testId ? { logicalOperationId: `${network}/${instanceId}/${testId}/${operation}` } : {}),
      history: [{ status, at: recordedAt }],
    }, false);
    return path;
  });
}

export function readTransactionRecord(path) {
  const record = JSON.parse(readFileSync(path, "utf8"));
  if (record.schemaVersion !== 1 || `${record.recordId}.json` !== basename(path)) {
    throw new Error("Transaction record identity does not match its filename");
  }
  return record;
}

/** Change the state in place while retaining the previous events and the same sequence. */
export function updateTransactionRecord(path, status, details = {}) {
  const instanceDirectory = dirname(dirname(resolve(path)));
  return withTransactionArchiveLock(instanceDirectory, () => {
    const record = readTransactionRecord(path);
    if (!transitions[record.status]?.has(status)) {
      throw new Error(`Invalid archive transition: ${record.status} → ${status}`);
    }
    const { transaction, stateBefore, stateAfter, stage, note, relatedDryRunId } = details;
    const at = timestamp();
    if (transaction) record.transaction = { ...record.transaction, ...transaction };
    if (record.mode === "submit" && (relatedDryRunId || (transaction?.id && !record.relatedDryRunId))) {
      const dryDirectory = join(instanceDirectory, "dry-runs");
      if (relatedDryRunId) {
        if (!new RegExp(`^${record.instanceId}-DRY-\\d{6}-[a-z-]+$`).test(relatedDryRunId)) {
          throw new Error("Invalid related dry-run ID");
        }
        const dry = readTransactionRecord(join(dryDirectory, `${relatedDryRunId}.json`));
        if (dry.mode !== "dry-run" || dry.network !== record.network ||
            dry.instanceId !== record.instanceId || dry.operation !== record.operation ||
            (dry.testId && record.testId && dry.testId !== record.testId)) {
          throw new Error("Related dry-run does not match the submit operation");
        }
        record.relatedDryRunId = dry.recordId;
      } else if (existsSync(dryDirectory)) {
        const matching = readdirSync(dryDirectory)
          .filter((name) => name.endsWith(".json"))
          .map((name) => readTransactionRecord(join(dryDirectory, name)))
          .filter((dry) => dry.mode === "dry-run" && dry.network === record.network &&
            dry.instanceId === record.instanceId && dry.operation === record.operation &&
            dry.testId === record.testId && dry.status === "DRY_RUN_SUCCESS" &&
            dry.transaction?.id === transaction.id);
        if (matching.length === 1) record.relatedDryRunId = matching[0].recordId;
      }
    } else if (relatedDryRunId) {
      throw new Error("Only submit records can reference dry-runs");
    }
    if (stateBefore) record.stateBefore = stateBefore;
    if (stateAfter) record.stateAfter = stateAfter;
    if (status === "SUBMITTED" && !record.submittedAt) record.submittedAt = at;
    if (status === "CONFIRMED") record.confirmedAt = at;
    record.status = status;
    record.history.push({ status, at, stage, note });
    writeAtomic(path, record, true);
    return record;
  });
}

/** Attach independently captured states without altering a deployment verdict or its history. */
export function attachDeploymentStates(path, stateBefore, stateAfter) {
  const directory = dirname(dirname(resolve(path)));
  return withTransactionArchiveLock(directory, () => {
    const record = readTransactionRecord(path);
    if (!["SettingsLaunch", "OpenAccount"].includes(record.operation)) {
      throw new Error("Only deployment records accept independent deployment states");
    }
    if (stateBefore && !record.stateBefore) record.stateBefore = stateBefore;
    if (stateAfter) record.stateAfter = stateAfter;
    writeAtomic(path, record, true);
  });
}

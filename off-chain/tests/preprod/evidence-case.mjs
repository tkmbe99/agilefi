import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import {
  createAgileFiWallet, createProvider, loadAgileFiDeployment, loadAgileFiEnv, loadChainEnv,
} from "../../dist/node.js";
import { loadAgileFiSettingsDeployment } from "../../dist/agilefi-deployment.js";
import { finishEvidence, json, openEvidenceDirectory } from "./evidence-files.mjs";
import { caseFiles, checkEvidencePath, copyRecords, evidenceRedactor, inventory, operationalFiles } from "./evidence-records.mjs";
import { deploymentPath, instanceId, invocationDirectory, network, offChain, settingsPath } from "./paths.mjs";

const execute = promisify(execFile);
const expectedResults = JSON.parse(readFileSync(new URL("./expected-results.json", import.meta.url), "utf8"));
let active;

export function assertCaseRunning() {
  if (active?.interrupted) throw new Error("Execution interrupted before submission");
}

export function positiveControl(result) {
  const built = result?.built ?? result;
  active?.controls.push({ status: "BUILT", txId: built?.txHash ?? null, feeLovelace: built?.fee ?? null });
  return result;
}

export async function intermediateEvidence(label) {
  if (!active) return;
  if (!/^[a-z]+(?:-[a-z]+)*$/.test(label)) throw new Error("Invalid intermediate evidence label");
  if (active.interrupted) throw new Error("Execution interrupted before next operation");
  await capture(active, join("intermediate", label), "intermediate");
  if (active.interrupted) throw new Error("Execution interrupted before next operation");
}

function caseOptions(args) {
  const forwarded = [];
  let output;
  let zip = true;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--no-zip") {
      zip = false;
      continue;
    }
    if (arg !== "--output-dir" && !arg.startsWith("--output-dir=")) {
      forwarded.push(arg);
      continue;
    }
    if (output !== undefined) throw new Error("--output-dir supplied more than once");
    output = arg === "--output-dir" ? args[++i] : arg.slice("--output-dir=".length);
    if (!output || output.startsWith("--")) throw new Error("--output-dir requires a directory");
  }
  return { forwarded, output, zip };
}

async function contractState() {
  const deploymentFile = existsSync(deploymentPath) ? deploymentPath : deploymentPath + ".pending";
  const settingsFile = existsSync(settingsPath) ? settingsPath : settingsPath + ".pending";
  const accountExists = existsSync(deploymentFile);
  if (!accountExists && !existsSync(settingsFile)) return { account: null, settings: null };
  const config = loadAgileFiEnv("owner");
  if (!config.ok) throw new Error(`Missing configuration: ${config.missing.join(", ")}`);
  if (config.env.network !== network || config.env.provider.kind !== "koios") throw new Error("Expected Preprod via Koios");
  const input = { ...await createAgileFiWallet("owner", config.env), network };
  const restored = accountExists ? loadAgileFiDeployment(deploymentFile, input)
    : loadAgileFiSettingsDeployment(settingsFile, input);
  async function live(contract, kind) {
    if (!contract) return null;
    const refs = await input.provider.fetchAddressUTxOs(contract.ref.address, contract.ref.unit);
    if (!refs.some(({ output }) => output.address === contract.ref.address &&
        output.amount.some(({ unit, quantity }) => unit === contract.ref.unit && quantity === "1"))) return null;
    const value = await contract.fetch();
    const utxo = {
      input: value.utxo.input, address: value.utxo.output.address,
      amount: value.utxo.output.amount.map(({ unit, quantity }) => ({ unit, quantity })),
    };
    return kind === "account"
      ? { utxo, balanceLovelace: String(value.funds.lovelace ?? 0n), financeSpentLovelace: String(value.financeSpent) }
      : { utxo, datum: value.datum };
  }
  const [account, settings] = await Promise.all([live(restored.account, "account"), live(restored.settings, "settings")]);
  return { account, settings };
}

async function capture(context, subdir, phase) {
  const dir = join(context.dir, subdir);
  let failure;
  try {
    const { stdout } = await execute(process.execPath, [
      join(offChain, "tools/wallet-snapshot.mjs"), "--output-dir", dir,
    ], { cwd: offChain });
    context.snapshots.push({ phase, file: relative(context.dir, stdout.trim()), state: join(subdir, "state.json"), status: "OK" });
  } catch (error) {
    const output = error.stdout?.trim();
    context.snapshots.push({ phase, file: output ? relative(context.dir, output) : null, state: join(subdir, "state.json"), status: "ERROR" });
    failure = "Wallet snapshot failed";
  }
  let state;
  try {
    state = await contractState();
    json(join(dir, "state.json"), state);
  } catch {
    json(join(dir, "state.json"), { status: "ERROR", message: "Unable to verify Account and Settings" });
    failure = [failure, "Unable to verify Account and Settings"].filter(Boolean).join("; ");
  }
  if (failure) {
    context.errors.push(`${subdir}: ${failure}`);
    throw new Error(failure);
  }
  return state;
}

export function blockchainTargets(testId, records) {
  const targets = new Map();
  for (const { name, record } of records) {
    const id = record.transaction?.id;
    if (record.status === "CONFIRMED" && /^[a-f0-9]{64}$/.test(id ?? "")) targets.set(id, name);
  }
  if (testId === "PP-03" && existsSync(deploymentPath)) {
    const deployment = JSON.parse(readFileSync(deploymentPath, "utf8"));
    for (const ref of [deployment.account, deployment.settings]) {
      if (/^[a-f0-9]{64}$/.test(ref?.creationTxId ?? "")) targets.set(ref.creationTxId, "deployment");
    }
  }
  return targets;
}

async function captureBlockchain(context, records) {
  const targets = blockchainTargets(context.testId, records);
  if (!targets.size) return [];
  const config = loadChainEnv();
  if (!config.ok || config.env.network !== network || config.env.provider.kind !== "koios") {
    throw new Error("Unable to initialize the Preprod verification provider");
  }
  const provider = createProvider(config.env.provider);
  const confirmations = [];
  for (const [id, operationRecord] of targets) {
    try {
      const [info, utxos] = await Promise.all([provider.fetchTxInfo(id), provider.fetchUTxOs(id)]);
      if (info.hash !== id || !info.block || info.validContract === false || !utxos.length) throw new Error("Missing indexed confirmation");
      const outputs = utxos.map(({ input, output }) => ({
        txHash: input.txHash, outputIndex: input.outputIndex, address: output.address,
        amount: output.amount.map(({ unit, quantity }) => ({ unit, quantity })),
      }));
      json(join(context.dir, "blockchain", id + ".json"), {
        txId: id, operationRecord, block: info.block, slot: info.slot, fees: info.fees, validContract: info.validContract ?? null, outputs,
      });
      confirmations.push(id);
    } catch {
      json(join(context.dir, "blockchain", id + ".json"), { txId: id, operationRecord, status: "ERROR" });
      context.errors.push(`Blockchain verification failed for ${id}`);
    }
  }
  return confirmations;
}

function checkExpected(context, expected, records, after, before, args) {
  const attempts = records.map(({ record }) => record).filter(({ testId }) => testId === context.testId);
  const confirmed = attempts.filter(({ status }) => status === "CONFIRMED").length;
  const stage = context.testId === "PP-12" && ["propose", "apply"].includes(args[0]) ? args[0] : undefined;
  const submitting = args.includes("--submit") || args.includes("--recover");
  if (expected.rejectionStage) {
    if (!attempts.some(({ status, history }) =>
      status === "REJECTED" && history.at(-1)?.stage === expected.rejectionStage)) {
      context.errors.push("Expected local script rejection was not recorded");
    }
    if (!context.controls.length) context.errors.push("Expected successful positive control was not recorded");
    const beforeWallets = context.snapshots.find(({ phase }) => phase === "before");
    const afterWallets = context.snapshots.find(({ phase }) => phase === "after");
    if (beforeWallets?.status === "OK" && afterWallets?.status === "OK") {
      const addresses = ({ file }) => JSON.parse(readFileSync(join(context.dir, file), "utf8")).wallets
        .map(({ address, utxos }) => ({ address, utxos }));
      if (!isDeepStrictEqual(addresses(beforeWallets), addresses(afterWallets))) {
        context.errors.push("Wallet UTxOs changed during the rejected operation");
      }
    }
    if (!isDeepStrictEqual(before, after)) context.errors.push("Contract state changed during the rejected operation");
  } else if (expected.confirmedTransactions && !submitting) {
    if (!attempts.some(({ status }) => status === "DRY_RUN_SUCCESS")) context.errors.push("Expected dry-run record is missing");
  } else {
    const resumedProposal = context.testId === "PP-12" && !stage && confirmed === 1 && before?.settings?.datum?.next != null;
    const count = stage || resumedProposal ? 1 : expected.confirmedTransactions;
    if (confirmed !== count) context.errors.push(`Expected ${count} confirmed operation(s) in this test`);
  }
  if (!after) return;
  if (expected.confirmedTransactions && !submitting) {
    if (!isDeepStrictEqual(before, after)) context.errors.push("Contract state changed during dry-run");
  } else if ((after.account?.balanceLovelace ?? null) !== expected.balanceLovelace ||
      (after.account?.financeSpentLovelace ?? null) !== expected.financeSpentLovelace ||
      Boolean(after.settings) !== expected.settingsPresent) {
    context.errors.push("Observed Account or Settings state differs from expectations");
  }
}

function captureLogs(redact) {
  return ["stdout", "stderr"].map((channel) => {
    const stream = process[channel];
    const write = stream.write;
    const chunks = [];
    stream.write = function (data, ...args) {
      chunks.push(Buffer.isBuffer(data) ? Buffer.from(data) : Buffer.from(String(data)));
      return write.call(stream, redact(data), ...args);
    };
    return { channel, close() {
      stream.write = write;
      return redact(Buffer.concat(chunks).toString("utf8"));
    } };
  });
}

export async function withCaseEvidence(testId, operation, args = process.argv.slice(2)) {
  try {
    const { forwarded, output, zip } = caseOptions(args);
    if (forwarded.includes("--help")) {
      await operation(forwarded);
      console.log("Evidence options: --output-dir DIRECTORY, --no-zip");
      return;
    }
    checkEvidencePath(output);
    if (zip) await execute("zip", ["-v"]);
    const dir = openEvidenceDirectory(output, invocationDirectory, `${instanceId}-${testId}`);
    const expected = expectedResults[testId];
    const redact = evidenceRedactor();
    const context = { testId, dir, snapshots: [], controls: [], errors: [] };
    const startedAt = new Date().toISOString();
    const logs = captureLogs(redact);
    const interrupt = () => { context.interrupted = true; };
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);
    active = context;
    let beforeInventory;
    let before;
    let after;
    let records = [];
    let confirmed = [];
    let related = [];
    let operationExitCode;
    try {
      json(join(dir, "expected.json"), expected);
      beforeInventory = inventory(caseFiles());
      before = await capture(context, "before", "before");
      if (context.interrupted) throw new Error("Execution interrupted before test operation");
      await operation(forwarded);
      operationExitCode = process.exitCode ?? 0;
      if (operationExitCode) context.errors.push(`Test script exited with code ${operationExitCode}`);
    } catch (error) {
      console.error(redact(error?.message ?? "Test operation failed"));
      if (context.errors.length === 0) context.errors.push("Test operation or preflight failed");
    } finally {
      try { after = await capture(context, "after", "after"); } catch { /* checked in capture */ }
      try {
        if (beforeInventory) {
          records = copyRecords(caseFiles(), join(dir, "records"), beforeInventory);
          const archive = operationalFiles();
          const references = new Map();
          for (const { record } of records) {
            if (!record.relatedDryRunId) continue;
            const name = join("dry-runs", record.relatedDryRunId + ".json");
            if (!archive.has(name)) throw new Error("A related dry-run record is missing");
            if (!records.some((item) => item.name === name)) references.set(name, archive.get(name));
          }
          related = copyRecords(references, join(dir, "records"));
        }
      }
      catch { context.errors.push("Unable to copy all changed operational records"); }
      try { confirmed = await captureBlockchain(context, records); }
      catch { context.errors.push("Unable to collect blockchain verification data"); }
      try {
        if (operationExitCode === 0) checkExpected(context, expected, records, after, before, forwarded);
      } catch {
        context.errors.push("Unable to compare observed and expected results");
      }
      if (context.interrupted) context.errors.push("Execution interrupted");
      active = undefined;
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
      for (const log of logs) writeFileSync(join(dir, log.channel + ".log"), log.close(), { flag: "wx" });
      const result = {
        testId, instanceId, status: context.errors.length ? "FAIL" : "PASS", startedAt,
        endedAt: new Date().toISOString(), operationExitCode: operationExitCode ?? null,
        interrupted: Boolean(context.interrupted), errors: context.errors,
      };
      const report = [`${testId} ${result.status}`, ...context.errors].join("\n");
      json(join(dir, "positive-controls.json"), context.controls);
      json(join(dir, "evidence-manifest.json"), {
        testId, instanceId, snapshots: context.snapshots, positiveControls: "positive-controls.json",
        relatedDryRuns: related.map(({ name }) => join("records", name)),
        records: records.map(({ name, record }) => ({
          file: join("records", name), status: record.status ?? null, txId: record.transaction?.id ?? null,
        })),
        confirmed, expected: "expected.json", result: "result.json",
      });
      json(join(dir, "result.json"), result);
      writeFileSync(join(dir, "report.txt"), report + "\n", { flag: "wx" });
      finishEvidence(dir, result, report, { zip });
      process.exitCode = result.status === "FAIL" ? 1 : 0;
    }
  } catch (error) {
    console.error(evidenceRedactor()(error.message));
    process.exitCode = 1;
  }
}

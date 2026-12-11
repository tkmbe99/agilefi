import { attachDeploymentStates } from "../../tools/transaction-archive.mjs";
import { deserializeAddress } from "@meshsdk/core";
import { encodeAgileFiPolicy } from "../../dist/agilefi.js";
import { writeRunMetadata } from "./run-metadata.mjs";
import { confirmedTransaction } from "./ledger-evidence.mjs";
import { effectiveExpected, reconcile, reconcileProjection, verifyRevocationStage } from "./reconciliation.mjs";
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import {
  createAgileFiWallet, createProvider, loadAgileFiDeployment, loadAgileFiEnv, loadChainEnv,
} from "../../dist/node.js";
import { loadAgileFiSettingsDeployment } from "../../dist/agilefi-deployment.js";
import { filesIn, finishEvidence, hash, json, openEvidenceDirectory } from "./evidence-files.mjs";
import { caseFiles, checkEvidencePath, copyRecords, evidenceRedactor, inventory, operationalFiles } from "./evidence-records.mjs";
import { deploymentPath, findResults, instanceId, invocationDirectory, network, offChain, settingsPath } from "./paths.mjs";

const execute = promisify(execFile);
const expectedResults = JSON.parse(readFileSync(new URL("./expected-results.json", import.meta.url), "utf8"));
let active;

export function registerDeploymentRecord(path) {
  if (active) active.deploymentRecord = path;
}

export function caseSignal() { return active?.controller.signal; }

export function assertCaseRunning() {
  if (active?.interrupted) throw new Error("Execution interrupted before submission");
}

export async function positiveControl(details, build) {
  const base = { ...details, signed: false, submitted: false, at: new Date().toISOString() };
  try {
    const result = await build();
    const built = result?.built ?? result;
    active?.controls.push({ ...base, evaluation: "PASSED", txId: built?.txHash ?? null, feeLovelace: built?.fee ?? null });
    return result;
  } catch (error) {
    active?.controls.push({ ...base, evaluation: "FAILED", txId: null, feeLovelace: null });
    throw error;
  }
}

export async function intermediateEvidence(label) {
  if (!active) return;
  if (!/^[a-z]+(?:-[a-z]+)*$/.test(label)) throw new Error("Invalid intermediate evidence label");
  if (active.interrupted) throw new Error("Execution interrupted before next operation");
  const intermediate = await capture(active, join("intermediate", label), "intermediate");
  active.intermediate = intermediate;
  if (active.testId === "PP-12" && active.before.state.settings?.datum.next == null) {
    const record = findResults("PP-12", "CONFIRMED", "SettingsPropose")[0];
    const config = loadChainEnv();
    if (!record || !config.ok) throw new Error("Missing PP-12 proposal confirmation");
    const tx = await confirmedTransaction(createProvider(config.env.provider), record.transaction.id);
    active.proposalConfirmation = tx;
    const expected = effectiveExpected(expectedResults["PP-12"], "PP-12", ["propose", "--submit"]);
    const checks = [...verifyRevocationStage("propose", active.before, intermediate),
      ...reconcile(expected, active.before, intermediate, [tx]).map((c) => ({ ...c, name: "propose." + c.name }))];
    active.checks.push(...checks);
    json(join(active.dir, "intermediate", label, "verification.json"), checks);
    if (checks.some(({ pass }) => !pass)) throw new Error("PP-12 proposal verification failed; Apply blocked");
  }
  if (active.interrupted) throw new Error("Execution interrupted before next operation");
}

const reportValue = (value) => JSON.stringify(value, (_, item) => typeof item === "bigint" ? item.toString() : item);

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
  if (!accountExists && !existsSync(settingsFile)) return { account: null, settings: null, identities: { account: null, settings: null } };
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
      input: value.utxo.input, address: value.utxo.output.address, datumCbor: value.utxo.output.plutusData ?? null,
      amount: value.utxo.output.amount.map(({ unit, quantity }) => ({ unit, quantity })),
    };
    return kind === "account"
      ? { utxo, balanceLovelace: String(value.funds.lovelace ?? 0n), financeSpentLovelace: String(value.financeSpent) }
      : { utxo, datum: value.datum };
  }
  const [account, settings] = await Promise.all([live(restored.account, "account"), live(restored.settings, "settings")]);
  const decodePolicy = (data) => {
    if (data === null) return null;
    const [finance, suppliers, limit] = data.fields;
    const unused = BigInt(limit) - BigInt(account?.financeSpentLovelace ?? 0);
    return {
      finance: finance.alternative === 0 ? finance.fields[0] : null, suppliers,
      budgetLimitLovelace: String(limit), budgetConsumedLovelace: account?.financeSpentLovelace ?? "0",
      budgetRemainingLovelace: String(unused),
    };
  };
  if (settings) {
    settings.policy = { current: decodePolicy(settings.datum.current), pending: decodePolicy(settings.datum.next) };
  }
  return { account, settings, identities: { account: restored.account?.ref ?? null, settings: restored.settings.ref } };
}

async function chainTip() {
  try {
    const chain = loadChainEnv();
    if (!chain.ok || chain.env.network !== network || chain.env.provider.kind !== "koios") return null;
    const { hash, slot, height, time } = await createProvider(chain.env.provider).get("blocks/latest");
    return { hash, slot, height, time };
  } catch {
    return null;
  }
}

async function capture(context, subdir, phase) {
  const dir = join(context.dir, subdir);
  let failure;
  let wallets;
  const startedTip = await chainTip();
  try {
    const { stdout } = await execute(process.execPath, [
      join(offChain, "tools/wallet-snapshot.mjs"), "--output-dir", dir,
    ], { cwd: offChain });
    wallets = JSON.parse(readFileSync(stdout.trim(), "utf8")).wallets;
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
    context.snapshots.at(-1).status = "ERROR";
    json(join(dir, "state.json"), { status: "ERROR", message: "Unable to verify Account and Settings" });
    failure = [failure, "Unable to verify Account and Settings"].filter(Boolean).join("; ");
  }
  const endedTip = await chainTip();
  const possibleRollback = Boolean(startedTip && endedTip && (endedTip.slot < startedTip.slot ||
    (endedTip.slot === startedTip.slot && endedTip.hash !== startedTip.hash)));
  json(join(dir, "chain-tip.json"), { startedTip, endedTip, possibleRollback });
  if (possibleRollback) {
    context.snapshots.at(-1).status = "ERROR";
    failure = [failure, "Possible chain rollback during snapshot"].filter(Boolean).join("; ");
  }
  if (failure) {
    context.errors.push(`${subdir}: ${failure}`);
    throw new Error(failure);
  }
  return { phase, wallets, state };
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
      const transaction = context.proposalConfirmation?.id === id ? context.proposalConfirmation : await confirmedTransaction(provider, id);
      json(join(context.dir, "blockchain", id + ".json"), { ...transaction, operationRecord });
      confirmations.push(transaction);
    } catch {
      json(join(context.dir, "blockchain", id + ".json"), { txId: id, operationRecord, status: "ERROR" });
      context.errors.push(`Blockchain verification failed for ${id}`);
    }
  }
  return confirmations;
}

function checkExpected(context, expected, records, after, before, confirmed) {
  const attempts = records.map(({ record }) => record).filter(({ testId }) => testId === context.testId);
  const { definition, effective, stage } = expected;
  const operationOutcome = effective.outcome === "VERIFIED" && confirmed.length === 2
    ? "VERIFIED" : attempts.at(-1)?.status ?? "MISSING";
  const check = (name, wanted, observed) => context.checks.push({
    name, expected: wanted, observed, pass: isDeepStrictEqual(wanted, observed),
  });
  check("operation outcome", effective.outcome, operationOutcome);
  const confirmedAttempts = attempts.filter(({ status }) => status === "CONFIRMED");
  const resumedProposal = context.testId === "PP-12" && !stage && confirmedAttempts.length === 1 &&
    before?.state.settings?.datum?.next != null;
  check("confirmed operation count", resumedProposal ? 1 : effective.confirmedTransactions, confirmedAttempts.length);
  check("indexed confirmation count", effective.outcome === "VERIFIED" ? 2 : confirmedAttempts.length, confirmed.length);
  if (definition.rejectionStage) {
    check("rejection stage", definition.rejectionStage, attempts.at(-1)?.history?.at(-1)?.stage ?? null);
    const control = context.controls[0];
    check("positive control count", 1, context.controls.length);
    check("positive control scenario", definition.positiveControl, control ? {
      actor: control.actor, operation: control.operation, amountLovelace: control.amountLovelace,
    } : null);
    check("positive control evaluation", "PASSED", control?.evaluation ?? null);
    check("positive control transaction ID present", true, /^[a-f0-9]{64}$/.test(control?.txId ?? ""));
    check("positive control fee present", true, /^\d+$/.test(String(control?.feeLovelace)));
    check("positive control signed or submitted", false, control ? control.signed || control.submitted : null);
  }
  if (effective.projectedFinancial) {
    check("estimated fee present", true, /^\d+$/.test(String(attempts.at(-1)?.transaction?.feeLovelace)));
    const projected = attempts.at(-1)?.transaction?.projectedState;
    check("builder projection present", true, Boolean(projected));
    const projectionResult = projected && before ? reconcileProjection(expected, before, attempts.at(-1).transaction) : null;
    if (projectionResult) context.checks.push(...projectionResult.checks);
    json(join(context.dir, "projected-state.json"), {
      projectedBalances: projectionResult?.projected ?? null, projectionChecks: projectionResult?.checks ?? [],
      calculatedFeeLovelace: attempts.at(-1)?.transaction?.feeLovelace ?? null,
      expected: effective.projectedFinancial, projectedState: projected ?? null,
    });
  }
  for (const tx of confirmed) {
    const record = confirmedAttempts.find((item) => item.transaction.id === tx.id)?.transaction;
    if (!record) continue;
    const refs = (items) => items.map(({ txHash, outputIndex }) => `${txHash}#${outputIndex}`).sort();
    check(`${tx.id}.fee matches builder`, String(record.feeLovelace), tx.fee);
    check(`${tx.id}.inputs match builder`, record.consumedUtxos ? refs(record.consumedUtxos) : null, [...tx.inputs].sort());
    check(`${tx.id}.reference inputs match builder`, record.referenceUtxos ? refs(record.referenceUtxos) : null, [...tx.referenceInputs].sort());
  }
  if (before && after) {
    context.checks.push(...reconcile(expected, before, after, effective.unchanged ? [] : confirmed));
    if (context.testId === "PP-12" && !effective.unchanged && expected.mode !== "recovery") {
      const which = stage ?? "apply";
      const base = context.intermediate ?? before;
      const checks = verifyRevocationStage(which, base, after);
      if (!stage) {
        const tx = confirmed.at(-1);
        checks.push(...reconcile(effectiveExpected(definition, "PP-12", ["apply", "--submit"]), base, after, [tx])
          .map((c) => ({ ...c, name: "apply." + c.name })));
      }
      context.checks.push(...checks);
      json(join(context.dir, which + "-verification.json"), checks);
    }
    const settings = after.state.settings;
    if (!effective.unchanged && settings) {
      const address = (role) => after.wallets.find((wallet) => wallet.role === role).address;
      const financeKey = deserializeAddress(address("finance")).pubKeyHash;
      const policy = (financeKeyHash) => encodeAgileFiPolicy({
        financeKeyHash, suppliers: [address("supplier")], budgetLovelace: 30_000_000n,
      });
      const normalize = (datum) => JSON.stringify(datum, (_, value) =>
        typeof value === "number" || typeof value === "bigint" ? String(value) : value);
      const revocation = context.testId === "PP-12" && stage !== "propose";
      const pending = context.testId === "PP-12" && stage === "propose";
      check("Settings reserve", "5000000", settings.utxo.amount.find(({ unit }) => unit === "lovelace")?.quantity ?? null);
      check("current financial policy", normalize(policy(revocation ? null : financeKey)), normalize(settings.datum.current));
      check("pending financial policy", normalize(pending ? policy(null) : null), normalize(settings.datum.next));
    }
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
    const expected = effectiveExpected(expectedResults[testId], testId, forwarded);
    const redact = evidenceRedactor();
    const context = { testId, dir, snapshots: [], controls: [], errors: [], checks: [], controller: new AbortController() };
    const startedAt = new Date().toISOString();
    const logs = captureLogs(redact);
    const interrupt = () => { context.interrupted = true; context.controller.abort(); };
    process.on("SIGINT", interrupt);
    process.on("SIGTERM", interrupt);
    active = context;
    let beforeInventory;
    let before;
    let after;
    let records = [];
    let confirmed = [];
    let related = [];
    let originalPaths = new Map();
    let operationExitCode;
    try {
      writeRunMetadata(dir, startedAt, testId);
      json(join(dir, "expected.json"), expected);
      beforeInventory = inventory(caseFiles());
      before = await capture(context, "before", "before");
      context.before = before;
      if (context.interrupted) throw new Error("Execution interrupted before test operation");
      await operation(forwarded);
      operationExitCode = process.exitCode ?? 0;
      if (operationExitCode) context.errors.push(`Test script exited with code ${operationExitCode}`);
    } catch (error) {
      console.error(redact(error?.message ?? "Test operation failed"));
      if (context.errors.length === 0) context.errors.push("Test operation or preflight failed");
    } finally {
      try { after = await capture(context, "after", "after"); } catch { /* checked in capture */ }
      if (context.deploymentRecord && (before || after)) {
        try { attachDeploymentStates(context.deploymentRecord, before?.state, after?.state); }
        catch { context.errors.push("Unable to attach captured deployment states"); }
      }
      try {
        if (beforeInventory) {
          originalPaths = caseFiles();
          records = copyRecords(originalPaths, join(dir, "records"), beforeInventory);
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
        if (operationExitCode === 0) checkExpected(context, expected, records, after, before, confirmed);
      } catch {
        context.errors.push("Unable to compare observed and expected results");
      }
      if (context.interrupted) context.errors.push("Execution interrupted");
      for (const check of context.checks) if (!check.pass) context.errors.push(`Verification failed: ${check.name}`);
      const timeout = records.some(({ record }) => record.status === "TIMEOUT");
      const missingChecks = context.checks.some(({ name, pass }) => !pass && /missing| present| count/.test(name));
      const unresolved = records.some(({ record }) => ["PENDING", "SUBMITTED"].includes(record.status));
      const incomplete = operationExitCode === undefined || missingChecks || unresolved || context.errors.some((error) =>
        /snapshot failed|Unable to|Possible chain rollback|Blockchain verification failed/i.test(error));
      active = undefined;
      process.off("SIGINT", interrupt);
      process.off("SIGTERM", interrupt);
      for (const log of logs) writeFileSync(join(dir, log.channel + ".log"), log.close(), { flag: "wx" });
      const result = {
        testId, instanceId, status: context.interrupted ? "INTERRUPTED" : incomplete || timeout ? "INCOMPLETE" : context.errors.length ? "FAIL" : "PASS", startedAt,
        category: context.interrupted ? "interrupted" : timeout ? "timeout" : incomplete ? "evidence-or-infrastructure" : context.errors.length ? "verification" : "passed",
        expectedOutcome: expected.effective.outcome,
        actualOutcome: context.checks.find(({ name }) => name === "operation outcome")?.observed ?? null,
        checks: context.checks,
        endedAt: new Date().toISOString(), operationExitCode: operationExitCode ?? null,
        interrupted: Boolean(context.interrupted), errors: context.errors,
      };
      const report = [`${testId} ${result.status}`, ...context.errors, ...context.checks.map((check) =>
        `${check.pass ? "PASS" : "FAIL"} ${check.name} | expected ${reportValue(check.expected)} | observed ${reportValue(check.observed)}`)].join("\n");
      json(join(dir, "positive-controls.json"), context.controls);
      json(join(dir, "result.json"), result);
      writeFileSync(join(dir, "report.txt"), report + "\n", { flag: "wx" });
      json(join(dir, "evidence-manifest.json"), {
        files: filesIn(dir).filter((path) => !path.endsWith("/.started")).map((path) => ({
          path: relative(dir, path), sha256: hash(readFileSync(path)),
        })),
        testId, instanceId, snapshots: context.snapshots, positiveControls: "positive-controls.json",
        relatedDryRuns: related.map(({ name }) => join("records", name)),
        records: records.map(({ name, record }) => ({
          file: join("records", name), logicalOperationId: record.logicalOperationId ?? null, original: originalPaths.get(name) ?? null, recordId: record.recordId ?? null, status: record.status ?? null, txId: record.transaction?.id ?? null,
        })),
        confirmed: confirmed.map(({ id }) => ({ id, file: `blockchain/${id}.json` })), expected: "expected.json", result: "result.json",
      });
      finishEvidence(dir, result, report, { zip });
      process.exitCode = result.status === "PASS" ? 0 : 1;
    }
  } catch (error) {
    console.error(evidenceRedactor()(error.message));
    process.exitCode = 1;
  }
}

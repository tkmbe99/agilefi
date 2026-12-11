import { captureEndpoints, writeRunMetadata } from "./run-metadata.mjs";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { checkEvidencePath, copyRecords, evidenceRedactor, operationalFiles } from "./evidence-records.mjs";
import { finishEvidence, openEvidenceDirectory, verifyCaseEvidence } from "./evidence-files.mjs";
import { instanceId, invocationDirectory, network } from "./paths.mjs";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

const cases = [
  "create-settings", "open-account", "verify-deployment", "finance-payment",
  "budget-rejection", "finance-payment", "cumulative-limit", "owner-payment",
  "unauthorized-payment", "owner-deposit", "unauthorized-settings", "revoke-finance",
  "revoked-finance-payment", "close-settings", "close-account",
].map((slug, index) => {
  const number = index + 1;
  const suffix = String(number).padStart(2, "0");
  return { id: `PP-${suffix}`, file: `pp-${suffix}-${slug}.mjs`, mutates: [1, 2, 4, 6, 8, 10, 12, 14, 15].includes(number) };
});
const usage = "Usage: node tests/preprod/run-all.mjs [--from PP-01] [--to PP-15] [--submit] [--allow-close] [--output-dir DIRECTORY]";

function execute(file, args, running) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(new URL(file, import.meta.url)), ...args], { stdio: "inherit" });
    running.child = child;
    child.once("error", (error) => resolve({ error }));
    child.once("close", (status, signal) => resolve({ status, signal }));
  }).finally(() => { running.child = null; });
}

async function run() {
  const { values } = parseArgs({ options: {
    from: { type: "string", default: "PP-01" },
    to: { type: "string", default: "PP-15" },
    submit: { type: "boolean" },
    "allow-close": { type: "boolean" },
    "output-dir": { type: "string" },
    help: { type: "boolean" },
  } });
  if (values.help) {
    console.log(usage);
    return;
  }
  const from = cases.findIndex(({ id }) => id === values.from);
  const to = cases.findIndex(({ id }) => id === values.to);
  if (from < 0 || to < from) throw new Error(usage);
  if (to >= 13) {
    console.log("PP-14 closes Settings. PP-15 closes Account and recovers the funds. Both are irreversible for this instance.");
    if (values.submit && !values["allow-close"]) throw new Error("Narrow --to or explicitly pass --allow-close.");
  }
  if (values["output-dir"] === "") throw new Error("--output-dir requires a directory");
  checkEvidencePath(values["output-dir"]);
  execFileSync("zip", ["-v"], { stdio: "ignore" });
  const dir = openEvidenceDirectory(values["output-dir"], invocationDirectory, instanceId);
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const running = { interrupted: false, child: null };
  const interrupt = () => {
    if (!running.interrupted) running.child?.kill("SIGTERM");
    running.interrupted = true;
  };
  process.on("SIGINT", interrupt);
  process.on("SIGTERM", interrupt);
  const results = [];
  const errors = [];
  let blocked;
  const fullSelection = from === 0 && to === cases.length - 1;
  let endpoints = false;
  try {
    writeRunMetadata(dir, startedAt, "lifecycle");
    for (const [index, { id, file, mutates }] of cases.entries()) {
      if (index < from || index > to) {
        results.push({ id, status: "SKIPPED", reason: "outside selected range" });
        continue;
      }
      if (running.interrupted || blocked) {
        results.push({ id, status: "SKIPPED", reason: blocked ?? "execution interrupted" });
        continue;
      }
      const args = ["--output-dir", join(dir, id), "--no-zip"];
      if (id !== "PP-03" && values.submit) {
        args.push("--submit");
        if (index >= 13) args.push("--allow-close");
      }
      const begin = performance.now();
      console.log(`
${id} ${file}`);
      const child = await execute(file, args, running);
      const seconds = ((performance.now() - begin) / 1000).toFixed(2);
      let result;
      try {
        result = JSON.parse(readFileSync(join(dir, id, "result.json"), "utf8"));
      } catch { /* classified as incomplete below */ }
      let evidenceProblem;
      if (child.status === 0 && result?.status === "PASS") {
        try { verifyCaseEvidence(join(dir, id)); }
        catch (error) { evidenceProblem = evidenceRedactor()(error.message); }
      }
      const status = running.interrupted ? "INTERRUPTED" :
        child.status === 0 && result?.status === "PASS" && !evidenceProblem ? "PASS" :
        result?.status && ["FAIL", "INCOMPLETE", "INTERRUPTED"].includes(result.status) ? result.status : "INCOMPLETE";
      if (status !== "PASS") blocked = `stopped after ${id}`;
      else if (!values.submit && mutates) blocked = `${id} was simulated and did not advance the on-chain state`;
      results.push({ id, status, seconds,
        reason: evidenceProblem ?? result?.category ?? (child.error ? "unable to start case" : child.signal ?? "case result unavailable") });
    }
    if (fullSelection) {
      const archive = join(dir, "agilefi-records", network, instanceId);
      mkdirSync(archive, { recursive: true });
      copyRecords(operationalFiles(), archive);
    }
  } catch (error) {
    errors.push(evidenceRedactor()(error.message));
  } finally {
    const count = (status) => results.filter((result) => result.status === status).length;
    const seconds = ((performance.now() - started) / 1000).toFixed(2);
    try {
      endpoints = captureEndpoints(dir, results);
    } catch {
      errors.push("Unable to preserve initial and final snapshots");
    }
    const complete = count("PASS") === to - from + 1 && endpoints;
    const status = running.interrupted || count("INTERRUPTED") ? "INTERRUPTED" :
      count("FAIL") ? "FAIL" : !complete || errors.length ? "INCOMPLETE" : "PASS";
    const summary = {
      instanceId, network, startedAt, endedAt: new Date().toISOString(), seconds,
      mode: values.submit ? "submit" : "dry-run", from: values.from, to: values.to,
      status, partial: status !== "PASS" || !fullSelection,
      interrupted: running.interrupted, errors, results,
    };
    const report = [
      "Preprod summary",
      ...results.map(({ id, status, seconds = "0.00", reason }) =>
        `${id} ${status} ${seconds}s${reason ? ` — ${reason}` : ""}`),
      ...errors,
      `${status} | PASS ${count("PASS")} | FAIL ${count("FAIL")} | INCOMPLETE ${count("INCOMPLETE")} | INTERRUPTED ${count("INTERRUPTED")} | SKIPPED ${count("SKIPPED")} | ${seconds}s`,
    ].join("\n");
    console.log(report);
    finishEvidence(dir, summary, report);
    if (status !== "PASS") process.exitCode = 1;
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

await run().catch((error) => {
  console.error(evidenceRedactor()(error.message));
  process.exitCode = 1;
});

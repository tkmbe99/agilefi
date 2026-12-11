import { execFileSync, spawn } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { checkEvidencePath, copyRecords, evidenceRedactor, operationalFiles } from "./evidence-records.mjs";
import { finishEvidence, openEvidenceDirectory } from "./evidence-files.mjs";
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
  try {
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
      if (child.status !== 0 || child.error || running.interrupted) {
        blocked = `stopped after ${id}`;
        results.push({
          id, status: "FAIL", seconds,
          reason: child.error ? "Unable to start test script" : child.signal ?? (running.interrupted ? "execution interrupted" : `exit ${child.status}`),
        });
      } else {
        if (!values.submit && mutates) blocked = `${id} was simulated and did not advance the on-chain state`;
        results.push({ id, status: "PASS", seconds, reason: !values.submit && mutates ? "dry-run only" : undefined });
      }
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
    const failed = count("FAIL") > 0 || errors.length > 0 || running.interrupted;
    const summary = {
      instanceId, network, startedAt, endedAt: new Date().toISOString(), seconds,
      mode: values.submit ? "submit" : "dry-run", from: values.from, to: values.to,
      status: failed ? "FAIL" : "PASS", partial: failed || !fullSelection || count("SKIPPED") > 0,
      interrupted: running.interrupted, errors, results,
    };
    const report = [
      "Preprod summary",
      ...results.map(({ id, status, seconds = "0.00", reason }) =>
        `${id} ${status} ${seconds}s${reason ? ` — ${reason}` : ""}`),
      ...errors,
      `PASS ${count("PASS")} | FAIL ${count("FAIL")} | SKIPPED ${count("SKIPPED")} | ${seconds}s`,
    ].join("\n");
    console.log(report);
    finishEvidence(dir, summary, report);
    if (failed) process.exitCode = 1;
    process.off("SIGINT", interrupt);
    process.off("SIGTERM", interrupt);
  }
}

await run().catch((error) => {
  console.error(evidenceRedactor()(error.message));
  process.exitCode = 1;
});

import { spawnSync } from "node:child_process";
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
const usage = "Usage: node tests/preprod/run-all.mjs [--from PP-01] [--to PP-15] [--submit] [--allow-close]";

function run() {
  const { values } = parseArgs({ options: {
    from: { type: "string", default: "PP-01" },
    to: { type: "string", default: "PP-15" },
    submit: { type: "boolean" },
    "allow-close": { type: "boolean" },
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
  const started = performance.now();
  let blocked;
  let failed = false;
  const results = cases.map(({ id, file, mutates }, index) => {
    if (index < from || index > to) return { id, status: "SKIPPED", reason: "outside selected range" };
    if (blocked) return { id, status: "SKIPPED", reason: blocked };
    const args = [];
    if (id !== "PP-03" && values.submit) {
      args.push("--submit");
      if (index >= 13) args.push("--allow-close");
    }
    const begin = performance.now();
    console.log(`\n${id} ${file}`);
    const child = spawnSync(process.execPath, [
      fileURLToPath(new URL(file, import.meta.url)), ...args,
    ], { stdio: "inherit" });
    const seconds = ((performance.now() - begin) / 1000).toFixed(2);
    if (child.status !== 0 || child.error) {
      failed = true;
      blocked = `stopped after ${id}`;
      return { id, status: "FAIL", seconds, reason: child.error?.message ?? child.signal ?? `exit ${child.status}` };
    }
    if (!values.submit && mutates) blocked = `${id} was simulated and did not advance the on-chain state`;
    return { id, status: "PASS", seconds, reason: !values.submit && mutates ? "dry-run only" : undefined };
  });
  console.log("\nPreprod summary");
  for (const { id, status, seconds = "0.00", reason } of results) {
    console.log(`${id} ${status} ${seconds}s${reason ? ` — ${reason}` : ""}`);
  }
  const count = (status) => results.filter((result) => result.status === status).length;
  console.log(`PASS ${count("PASS")} | FAIL ${count("FAIL")} | SKIPPED ${count("SKIPPED")} | ${((performance.now() - started) / 1000).toFixed(2)}s`);
  if (failed) process.exitCode = 1;
}

try {
  run();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

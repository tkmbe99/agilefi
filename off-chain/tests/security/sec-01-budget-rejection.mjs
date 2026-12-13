import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runBudgetCase } from "./budget-case.mjs";

export const run = (args = process.argv.slice(2)) => runBudgetCase("SEC-01", "sec-01-budget-rejection.mjs", args);

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await run();
}

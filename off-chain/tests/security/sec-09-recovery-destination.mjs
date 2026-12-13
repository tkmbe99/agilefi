import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { runPolicyCase } from "./policy-case.mjs";
export const run = (args = process.argv.slice(2)) => runPolicyCase("SEC-09", "sec-09-recovery-destination.mjs", args);
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await run();
}

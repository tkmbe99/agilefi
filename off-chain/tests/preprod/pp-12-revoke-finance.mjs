import { withCaseEvidence, intermediateEvidence } from "./evidence-case.mjs";
import { waitUntil } from "../../dist/node.js";
import { runCase, reportFailure } from "./common.mjs";
import { findResults } from "./paths.mjs";

const proposal = {
  operation: "SettingsPropose",
  slug: "revocation-propose",
  balance: 45_000_000n,
  previous: ["PP-11", "REJECTED"],
  build: async ({ settings, supplier }) =>
    (await settings.propose({ financeKeyHash: null, suppliers: [supplier], budgetLovelace: 30_000_000n })).built,
};
const application = {
  operation: "SettingsApply",
  slug: "revocation-apply",
  balance: 45_000_000n,
  previous: ["PP-12", "CONFIRMED", "SettingsPropose"],
  build: async ({ settings, provider }, { liveSettings }) => {
    const applyAfter = liveSettings.datum.nextApply;
    console.log("Waiting for Preprod chain time to reach " + new Date(applyAfter).toISOString());
    await waitUntil(provider, applyAfter);
    return settings.apply();
  },
};

async function main(args) {
  if (args[0] === "--help") {
    console.log("Usage: PP-12 [propose|apply] [--submit | --recover <record.json>]");
    return;
  }
  if (args[0] === "propose") return runCase("PP-12-propose", proposal, args.slice(1));
  if (args[0] === "apply") return runCase("PP-12-apply", application, args.slice(1));
  if (args.length === 0) return runCase("PP-12-propose", proposal, []);
  if (args.length !== 1 || args[0] !== "--submit") throw new Error("Select propose or apply for recovery");
  if (findResults("PP-12", "CONFIRMED", application.operation).length) {
    throw new Error("PP-12 Apply was already confirmed");
  }
  if (!findResults("PP-12", "CONFIRMED", proposal.operation).length) {
    await runCase("PP-12-propose", proposal, args);
  }
  if (process.exitCode) return;
  await intermediateEvidence("after-propose");
  await runCase("PP-12-apply", application, args);
}
await withCaseEvidence("PP-12", (args) => main(args).catch(reportFailure));

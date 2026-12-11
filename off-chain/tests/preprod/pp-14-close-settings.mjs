import { withCaseEvidence } from "./evidence-case.mjs";
import { runCase, reportFailure } from "./common.mjs";

const spec = {
  operation: "SettingsClose",
  slug: "close-settings",
  balance: 45_000_000n,
  previous: ["PP-13", "REJECTED"],
  revoked: true,
  build: ({ settings }) => settings.close(),
};
await withCaseEvidence("PP-14", (args) => runCase("PP-14", spec, args).catch(reportFailure));

import { withCaseEvidence } from "./evidence-case.mjs";
import { runCase, reportFailure } from "./common.mjs";

const spec = {
  operation: "CloseAccount",
  slug: "close-account",
  balance: 45_000_000n,
  previous: ["PP-14", "CONFIRMED"],
  settingsClosed: true,
  build: ({ account }) => account.close(),
};
await withCaseEvidence("PP-15", (args) => runCase("PP-15", spec, args).catch(reportFailure));

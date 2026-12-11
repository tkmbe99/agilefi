import { withCaseEvidence } from "./evidence-case.mjs";
import { runCase, reportFailure } from "./common.mjs";

const amount = 20_000_000n;
const spec = {
  operation: "Deposit",
  slug: "owner-deposit",
  balance: 25_000_000n,
  amount,
  previous: ["PP-09", "REJECTED"],
  build: ({ account }) => account.deposit({ lovelace: amount }),
};
await withCaseEvidence("PP-10", (args) => runCase("PP-10", spec, args).catch(reportFailure));

import { withCaseEvidence } from "./evidence-case.mjs";
import { runCase, reportFailure } from "./common.mjs";

const amount = 50_000_000n;
const spec = {
  operation: "PayAsOwner",
  slug: "owner-payment",
  balance: 75_000_000n,
  amount,
  previous: ["PP-07", "REJECTED"],
  build: ({ account, supplier }) => account.pay("owner", supplier, amount),
};
await withCaseEvidence("PP-08", (args) => runCase("PP-08", spec, args).catch(reportFailure));

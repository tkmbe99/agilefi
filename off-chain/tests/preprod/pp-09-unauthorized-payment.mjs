import { withCaseEvidence } from "./evidence-case.mjs";
import { runCase, reportFailure } from "./common.mjs";

const amount = 2_000_000n;
const spec = {
  operation: "PayAsFinance",
  slug: "unauthorized-payment-rejected",
  balance: 25_000_000n,
  amount,
  previous: ["PP-08", "CONFIRMED"],
  actor: "unauthorized",
  negative: true,
  build: ({ account, supplier }) => account.pay("finance", supplier, amount),
  controlScenario: { actor: "finance", operation: "PayAsFinance", amountLovelace: "2000000" },
  control: async ({ make, supplier }) => (await make("finance")).account.pay("finance", supplier, amount),
};
await withCaseEvidence("PP-09", (args) => runCase("PP-09", spec, args).catch(reportFailure));

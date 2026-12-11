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
  control: async ({ make, supplier }) => (await make("finance")).account.pay("finance", supplier, amount),
};
await runCase("PP-09", spec).catch(reportFailure);

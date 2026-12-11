import { withCaseEvidence } from "./evidence-case.mjs";
import { runCase, reportFailure } from "./common.mjs";

const amount = 2_000_000n;
const spec = {
  operation: "PayAsFinance",
  slug: "revoked-finance-rejected",
  balance: 45_000_000n,
  amount,
  previous: ["PP-12", "CONFIRMED", "SettingsApply"],
  actor: "finance",
  negative: true,
  revoked: true,
  build: async ({ account, supplier }) => {
    try {
      const payment = await account.pay("finance", supplier, amount);
      console.error("PP-13 diagnostic: the revoked Finance payment built successfully.");
      return payment;
    } catch (error) {
      console.error("PP-13 build error:", error?.name, error?.code, error?.message);
      if (error?.cause) {
        console.error("PP-13 evaluator cause:", error.cause.name, error.cause.message);
      }
      console.error("PP-13 mapped script parts:", error?.details?.failures?.map(({ part }) => part));
      throw error;
    }
  },
  controlScenario: { actor: "owner", operation: "PayAsOwner", amountLovelace: "2000000" },
  control: async ({ make, supplier }) => (await make("owner")).account.pay("owner", supplier, amount),
};
await withCaseEvidence("PP-13", (args) => runCase("PP-13", spec, args).catch(reportFailure));

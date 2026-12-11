import { runCase, reportFailure } from "./common.mjs";

const spec = {
  operation: "CloseAccount",
  slug: "close-account",
  balance: 45_000_000n,
  previous: ["PP-14", "CONFIRMED"],
  settingsClosed: true,
  build: ({ account }) => account.close(),
};
await runCase("PP-15", spec).catch(reportFailure);

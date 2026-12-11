import { runCase, reportFailure } from "./common.mjs";

const spec = {
  operation: "SettingsClose",
  slug: "close-settings",
  balance: 45_000_000n,
  previous: ["PP-13", "REJECTED"],
  revoked: true,
  build: ({ settings }) => settings.close(),
};
await runCase("PP-14", spec).catch(reportFailure);

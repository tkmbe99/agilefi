import { withCaseEvidence } from "./evidence-case.mjs";
import { TxBuilder } from "@meshsdk/core";
import { proposeParts } from "@contracts-library/meshjs";
import { encodeAgileFiPolicy } from "../../dist/agilefi.js";
import { chainTime } from "../../dist/settings.js";
import { runCase, reportFailure } from "./common.mjs";

const revoked = (supplier) => ({ financeKeyHash: null, suppliers: [supplier], budgetLovelace: 30_000_000n });
const spec = {
  operation: "SettingsPropose",
  slug: "unauthorized-settings-rejected",
  balance: 45_000_000n,
  previous: ["PP-10", "CONFIRMED"],
  actor: "finance",
  negative: true,
  controlScenario: { actor: "owner", operation: "SettingsPropose", amountLovelace: "0" },
  control: async ({ make, supplier }) => (await make("owner")).settings.propose(revoked(supplier)),
  build: async ({ network, provider, settings, supplier, signerKey, wallet }, { liveSettings }) =>
    new TxBuilder({ network, provider }).build(proposeParts({
      script: settings.script, settingsUtxo: liveSettings.utxo, datum: liveSettings.datum,
      newValue: encodeAgileFiPolicy(revoked(supplier)), validFrom: await chainTime(provider),
      applyDelay: settings.deployment.applyDelayMs, ttlMs: 180_000,
      proposeAuth: { kind: "key", hash: signerKey },
    }), { payer: wallet }),
};
await withCaseEvidence("PP-11", (args) => runCase("PP-11", spec, args).catch(reportFailure));

import assert from "node:assert/strict";
import { onTestFinished, test } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { finishEvidence, json, verifyCaseEvidence } from "./evidence-files.mjs";
import { cst, MeshWallet } from "@meshsdk/core";
import { builtEvidence, confirmedTransaction } from "./ledger-evidence.mjs";
import { effectiveExpected, reconcile } from "./reconciliation.mjs";

const matrix = JSON.parse(readFileSync(new URL("./expected-results.json", import.meta.url)));
const roles = ["owner", "finance", "supplier", "unauthorized"];
const ref = (digit) => digit.repeat(64) + "#0";
const nft = "d".repeat(56) + "0011";

function point(phase, owner, settings = null) {
  return {
    phase,
    wallets: roles.map((role) => ({
      role, address: role, status: "OK", utxos: role === "owner" ? owner : {},
      balanceLovelace: role === "owner" ? String(Object.values(owner).reduce((sum, entry) => sum + BigInt(entry.lovelace), 0n)) : "0",
      utxoCount: role === "owner" ? Object.keys(owner).length : 0, nativeAssets: {},
    })),
    state: { account: null, settings,
      identities: { account: null, settings: settings ? { address: "settings", unit: nft } : null },
    },
  };
}

const logical = (id, ...flags) => effectiveExpected(matrix[id], id, flags);

test("dry-run expectations preserve the definition but forbid wallet UTxO substitution", () => {
  const expected = logical("PP-01");
  assert.equal(expected.definition.financial.deltaLovelace.settings, "5000000");
  assert.equal(expected.effective.financial.deltaLovelace.settings, "0");
  const before = point("before", { [ref("a")]: { lovelace: "9007199254740993" } });
  const identical = point("after", before.wallets[0].utxos);
  assert(reconcile(expected, before, identical, []).every(({ pass }) => pass));
  const replaced = point("after", { [ref("b")]: { lovelace: "9007199254740993" } });
  const checks = reconcile(expected, before, replaced, []);
  assert(checks.some(({ name, pass }) => name === "owner.UTxO set" && !pass));
  assert(checks.some(({ name, pass }) => name === "owner.lovelace delta" && pass));
});

test("creation reconciles its NFT, real fee, exact balances and all consumed/created UTxOs", () => {
  const before = point("before", { [ref("a")]: { lovelace: "8000000" } });
  const after = point("after", { ["b".repeat(64) + "#1"]: { lovelace: "2800000" } }, {
    utxo: { input: { txHash: "b".repeat(64), outputIndex: 0 }, address: "settings",
      amount: [{ unit: "lovelace", quantity: "5000000" }, { unit: nft, quantity: "1" }] },
  });
  const tx = {
    id: "b".repeat(64), fee: "200000", valid: true, collateralConsumedLovelace: "0", otherValueEffects: false,
    mint: { [nft]: "1" },
    resolvedInputs: [{ ref: ref("a"), address: "owner", value: { lovelace: "8000000" } }],
    outputs: [
      { ref: ref("b"), address: "settings", value: { lovelace: "5000000", [nft]: "1" } },
      { ref: "b".repeat(64) + "#1", address: "owner", value: { lovelace: "2800000" } },
    ],
  };
  assert.deepEqual(reconcile(logical("PP-01", "--submit"), before, after, [tx]).filter(({ pass }) => !pass), []);
  const bad = { ...tx, fee: "100000" };
  assert(reconcile(logical("PP-01", "--submit"), before, after, [bad])
    .some(({ name, pass }) => name.includes("ledger conservation") && !pass));
  assert.deepEqual(reconcile(logical("PP-01", "--recover"), after, after, [tx]).filter(({ pass }) => !pass), []);
});

test("missing wallet evidence stops reconciliation", () => {
  const before = point("before", {}), after = point("after", {});
  after.wallets.pop();
  assert.throws(() => reconcile(logical("PP-09"), before, after, []), /Missing after unauthorized/);
});

test("decodes the builder and verifies confirmed CBOR with resolved input, reference and collateral", async () => {
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const tx = cst.Transaction.fromCore({
    body: { inputs: [{ txId: "a".repeat(64), index: 0 }],
      referenceInputs: [{ txId: "b".repeat(64), index: 0 }],
      collaterals: [{ txId: "c".repeat(64), index: 0 }],
      outputs: [{ address, value: { coins: 5000000n } }], fee: 200000n },
    witness: { signatures: new Map() }, isValid: true,
  });
  const id = tx.getId(), cbor = tx.toCbor();
  assert.equal(builtEvidence({ txHash: id, tx: cbor }).feeLovelace, "200000");
  const provider = {
    fetchTxInfo: async () => ({ hash: id, block: "block", fees: "200000" }),
    fetchUTxOs: async (hash) => [{
      input: { txHash: hash, outputIndex: 0 },
      output: { address, amount: [{ unit: "lovelace", quantity: "5200000" }] },
    }],
  };
  const result = await confirmedTransaction(provider, id, async () => ({ cbor, blockTime: 123 }));
  assert.deepEqual(result.resolvedInputs.map((item) => item.ref), [ref("a")]);
  assert.deepEqual(result.resolvedReferenceInputs.map((item) => item.ref), [ref("b")]);
  assert.deepEqual(result.resolvedCollateralInputs.map((item) => item.ref), [ref("c")]);
  assert.equal(result.collateralConsumedLovelace, "0");
  await assert.rejects(confirmedTransaction({ ...provider, fetchUTxOs: async () => [] }, id, async () => ({ cbor })), /Missing referenced/);
});

test("an apparently successful case is incomplete if a required file is missing or modified", () => {
  const dir = mkdtempSync(join(tmpdir(), "agilefi-evidence-test-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const files = ["run-info.json", "environment.json", "expected.json", "stdout.log", "stderr.log",
    "positive-controls.json", "result.json", "report.txt", "before/wallets.json", "after/wallets.json",
    "before/state.json", "after/state.json"];
  for (const name of files) json(join(dir, name), {});
  json(join(dir, "evidence-manifest.json"), {
    snapshots: ["before", "after"].map((phase) => ({
      phase, status: "OK", file: `${phase}/wallets.json`, state: `${phase}/state.json`,
    })),
  });
  finishEvidence(dir, {}, "test", { zip: false });
  verifyCaseEvidence(dir);
  writeFileSync(join(dir, "after/state.json"), "changed");
  assert.throws(() => verifyCaseEvidence(dir), /checksum failed/);
  rmSync(join(dir, "after/state.json"));
  assert.throws(() => verifyCaseEvidence(dir), /checksum failed/);
});

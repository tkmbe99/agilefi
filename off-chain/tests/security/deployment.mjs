import assert from "node:assert/strict";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  CachedFetcher, DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST, deserializeAddress,
  MeshWallet, toMeshUtxo, YaciProvider,
} from "@meshsdk/core";
import { AgileFiAccount, AgileFiSettings, encodeAgileFiPolicy } from "../../dist/agilefi.js";
import { resolveNetwork, saveAgileFiDeployment, waitForTx } from "../../dist/node.js";
import { localConfig, waitFor } from "./common.mjs";

async function actor(provider) {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({ networkId: 0, fetcher: provider, submitter: provider,
    key: { type: "mnemonic", words } });
  await wallet.init();
  return { wallet, address: await wallet.getChangeAddress() };
}

// The same in-memory fixture pattern as agilefi.lifecycle.test.ts.
// This executes compiled scripts with Mesh, but is never a node or a ledger.
function evaluatorFixture() {
  let utxos = [];
  let now = Math.floor(Date.now()/1000);
  const history = new Map();
  const provider = {
    fetchAddressUTxOs: async (address, unit) => utxos.filter(u =>
      u.output.address === address && (!unit || u.output.amount.some(a => a.unit === unit))),
    fetchUTxOs: async (hash, index) => (history.get(hash) ?? []).filter(u =>
      index === undefined || u.input.outputIndex === index),
    fetchProtocolParameters: async () => DEFAULT_PROTOCOL_PARAMETERS,
    fetchCostModels: async () => [DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST],
    get: async path => {
      if (path !== "blocks/latest") throw new Error("Unsupported fixture endpoint");
      return { time: now };
    },
  };
  return { provider,
    advance(time) { now = Math.max(now, Math.ceil(time/1000)+1); },
    fund(address) {
      const txHash = randomBytes(32).toString("hex");
      const funds = [10n, 1000n, 10000n].map((ada, outputIndex) => ({
        input: { txHash, outputIndex },
        output: { address, amount: [{ unit: "lovelace", quantity: String(ada * 1_000_000n) }] },
      }));
      history.set(txHash, funds);
      utxos.push(...funds);
    },
    async commit(built) {
      await built.sign();
      utxos = utxos.filter(u => !built.inputs.some(i =>
        i.txHash === u.input.txHash && i.outputIndex === u.input.outputIndex));
      const outputs = built.outputs.map(toMeshUtxo);
      utxos.push(...outputs);
      history.set(built.txHash, outputs);
      CachedFetcher.wrap(provider).clearVolatile();
      return { txId: built.txHash, submitted: false, confirmed: false, simulated: true };
    },
  };
}

export async function createHarness(mode) {
  const offline = mode === "local-evaluator";
  const fixture = offline ? evaluatorFixture() : null;
  const config = offline ? null : localConfig();
  const provider = fixture?.provider ?? new YaciProvider(config.indexer, config.admin);
  if (!offline) {
    // Fail early on unreachable Yaci; do not fall back to a public network.
    const res = await fetch(new URL("blocks/latest", config.indexer.endsWith("/") ? config.indexer : config.indexer + "/"),
      { signal: AbortSignal.timeout(5000), redirect: "error" });
    assert.ok(res.ok, "Local Yaci indexer unavailable");
  }
  const actors = Object.fromEntries(await Promise.all(["owner", "finance", "supplier", "unauthorized"]
    .map(async role => [role, await actor(provider)])));
  assert.equal(new Set(Object.values(actors).map(a => a.address)).size, 4);
  for (const role of ["owner", "finance", "unauthorized"]) {
    const address = actors[role].address;
    if (offline) fixture.fund(address);
    else {
      for (const ada of ["10", "1000", "10000"]) await provider.addressTopup(address, ada);
      await waitFor(async () => (await provider.fetchAddressUTxOs(address)).length >= 3, "Yaci funding");
    }
  }
  const network = offline ? "preview" : await resolveNetwork({
    network: "preview", networkId: 0, provider: { kind: "yaci", url: config.indexer, adminUrl: config.admin },
  }, provider);
  async function commit(built, onSubmit) {
    if (offline) return fixture.commit(built);
    const txId = built.txHash;
    await built.sign();
    // Persist an attempt identifier before a potentially uncertain submission.
    onSubmit?.(txId);
    await built.submit();
    await waitForTx(provider, txId);
    CachedFetcher.wrap(provider).clearVolatile();
    return { txId, submitted: true, confirmed: true, simulated: false };
  }
  return { mode, provider, actors, network, commit, advance: fixture?.advance };
}

export async function deployFresh(harness, directory, definition, recordAttempt, recordPlan) {
  const { actors, provider, network, commit } = harness;
  const ownerInput = { provider, network, wallet: actors.owner.wallet };
  const financeInput = { provider, network, wallet: actors.finance.wallet };
  const policy = { budgetLovelace: BigInt(definition.budgetLovelace),
    suppliers: [actors.supplier.address], financeKeyHash: deserializeAddress(actors.finance.address).pubKeyHash };
  const launched = await AgileFiSettings.launch(ownerInput, policy, 0, BigInt(definition.settingsReserveLovelace ?? "2000000"));
  recordPlan?.("settings",{ txId:launched.built.txHash, params:launched.settings.deployment, ref:launched.settings.ref });
  const settingsCreation = await commit(launched.built, id => recordAttempt("settings", id));
  const opened = await AgileFiAccount.open(ownerInput, launched.settings.deployment,
    { lovelace: BigInt(definition.openingTreasuryLovelace ?? definition.initialTreasuryLovelace) });
  recordPlan?.("account",{ txId:opened.built.txHash, params:opened.account.deployment, ref:opened.account.ref });
  const accountCreation = await commit(opened.built, id => recordAttempt("account", id));
  saveAgileFiDeployment(join(directory, "deployment.json"), ownerInput, opened.account.deployment,
    { settings: settingsCreation.txId, account: accountCreation.txId });
  return { settings: launched.settings, account: opened.account,
    financeAccount: new AgileFiAccount(financeInput, opened.account.deployment),
    policyData: encodeAgileFiPolicy(policy), settingsCreation, accountCreation };
}

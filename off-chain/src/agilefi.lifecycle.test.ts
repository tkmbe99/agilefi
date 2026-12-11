import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { config as loadDotenv } from "dotenv";
import {
  CachedFetcher, DEFAULT_PROTOCOL_PARAMETERS, DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST, deserializeAddress, getOutputMinLovelace, MeshWallet, mint, output,
  resolveNativeScriptHash, serializeNativeScript, stringToHex, toMeshUtxo, TxBuilder, YaciProvider,
  type BuiltTx, type NetworkInput, type UTxO,
} from "@meshsdk/core";
import { describe, expect, it } from "vitest";

import { AgileFiAccount, AgileFiSettings } from "./agilefi.js";
import { bundledBlueprint, type GiftCardProvider } from "./contract.js";
import { loadAgileFiDeployment, resolveNetwork, saveAgileFiDeployment, waitForTx, waitUntil } from "./node.js";
import { loadAgileFiSettingsDeployment, saveAgileFiSettingsDeployment } from "./agilefi-deployment.js";

for (const path of ["../.env", ".env.local", ".env"]) {
  if (existsSync(path)) loadDotenv({ path, override: false });
}
const indexerUrl = (process.env.INDEXER_URL ?? "").trim();
const adminUrl = (process.env.YACI_ADMIN_URL ?? "http://localhost:10000").trim();
const blueprintReady = bundledBlueprint?.validators.some((item) =>
  item.title === "agilefi_account.agilefi_account.mint",
) ?? false;

async function walletFor(provider: GiftCardProvider) {
  const brewed = MeshWallet.brew();
  const words = Array.isArray(brewed) ? brewed : String(brewed).split(" ");
  const wallet = new MeshWallet({
    networkId: 0, fetcher: provider, submitter: provider,
    key: { type: "mnemonic", words },
  });
  await wallet.init();
  return { wallet, words, address: await wallet.getChangeAddress() };
}

type Harness = {
  provider: GiftCardProvider;
  network: NetworkInput;
  owner: Awaited<ReturnType<typeof walletFor>>;
  finance: Awaited<ReturnType<typeof walletFor>>;
  supplier: Awaited<ReturnType<typeof walletFor>>;
  commit: (built: BuiltTx) => Promise<void>;
  advance: (time: number) => Promise<void>;
};

async function runLifecycle({ provider, network, owner, finance, supplier, commit, advance }: Harness) {
  const ownerInput = { provider, network, wallet: owner.wallet };
  const financeInput = { provider, network, wallet: finance.wallet };
  const policy = {
    budgetLovelace: 30_000_000n, suppliers: [supplier.address],
    financeKeyHash: deserializeAddress(finance.address).pubKeyHash,
  };

  const launched = await AgileFiSettings.launch(ownerInput, policy, 0, 2_000_000n);
  await commit(launched.built);
  const settingsDirectory = mkdtempSync(join(tmpdir(), "agilefi-settings-"));
  try {
    const path = join(settingsDirectory, "settings.json");
    saveAgileFiSettingsDeployment(path, ownerInput, launched.settings.deployment, launched.built.txHash);
    const restored = loadAgileFiSettingsDeployment(path, ownerInput);
    expect(restored.settings.ref).toEqual(launched.settings.ref);
    expect(restored.record.settings.creationTxId).toBe(launched.built.txHash);
    expect((await restored.settings.fetch()).utxo.input.txHash).toBe(launched.built.txHash);
  } finally {
    rmSync(settingsDirectory, { recursive: true });
  }
  await expect(AgileFiAccount.open(financeInput, launched.settings.deployment, {
    lovelace: 100_000_000n,
  })).rejects.toThrow("Account Owner must match the Settings Owner");
  const opened = await AgileFiAccount.open(ownerInput, launched.settings.deployment, { lovelace: 100_000_000n });
  await commit(opened.built);
  const directory = mkdtempSync(join(tmpdir(), "agilefi-deployment-"));
  const { settings, account } = (() => {
    const path = join(directory, "deployment.json");
    try {
      saveAgileFiDeployment(path, ownerInput, opened.account.deployment, {
        settings: launched.built.txHash, account: opened.built.txHash,
      });
      const restored = loadAgileFiDeployment(path, ownerInput);
      expect(restored.settings.ref).toEqual(launched.settings.ref);
      expect(restored.account.ref).toEqual(opened.account.ref);
      const wrongNetwork = network === "preprod" ? "preview" : "preprod";
      expect(() => loadAgileFiDeployment(path, { ...ownerInput, network: wrongNetwork }))
        .toThrow("AgileFi deployment belongs to a different network");
      return restored;
    } finally {
      rmSync(directory, { recursive: true });
    }
  })();
  const financeAccount = new AgileFiAccount(financeInput, account.deployment);

  const tokenName = stringToHex("agilefi-devnet-test");
  const nativeScript = { type: "sig", keyHash: settings.deployment.ownerKeyHash } as const;
  const unit = resolveNativeScriptHash(nativeScript) + tokenName;
  const builder = new TxBuilder(ownerInput);
  await commit(await builder.build([
    mint.native({ script: nativeScript, assets: { [tokenName]: 2n } }),
    output({ address: owner.address, value: { lovelace: 3_000_000n, [unit]: 2n } }),
  ], { payer: owner.wallet }));

  await commit(await account.deposit({ lovelace: 10_000_000n, [unit]: 2n }));
  expect((await account.fetch()).funds[unit]).toBe(2n);

  await commit(await financeAccount.pay("finance", supplier.address, 10_000_000n));
  expect((await account.fetch()).financeSpent).toBe(10_000_000n);
  await expect(financeAccount.pay("finance", supplier.address, 21_000_000n)).rejects.toThrow();

  await commit(await account.pay("owner", supplier.address, 25_000_000n));
  expect((await account.fetch()).financeSpent).toBe(10_000_000n);

  const balance = await account.fetch();
  const minimum = getOutputMinLovelace({
    address: account.ref.address,
    amount: balance.utxo.output.amount.map((asset) =>
      asset.unit === "lovelace" ? { ...asset, quantity: "1" } : asset,
    ),
    datum: { type: "Inline", data: { type: "CBOR", content: balance.utxo.output.plutusData! } },
  }, (await provider.fetchProtocolParameters(Number.NaN)).coinsPerUtxoSize);
  const boundary = await account.pay("owner", supplier.address, balance.funds.lovelace - minimum);
  expect(boundary.outputs.find((out) => out.label === "account")?.value.lovelace).toBe(minimum);
  await expect(account.pay("owner", supplier.address, balance.funds.lovelace - minimum + 1n))
    .rejects.toThrow(/less than .* needs/);

  const expanded = {
    ...policy, financeKeyHash: null,
    suppliers: [supplier.address, owner.address, ...Array.from({ length: 10 }, (_, index) =>
      serializeNativeScript({ type: "sig", keyHash: (index + 1).toString(16).padStart(56, "0") }).address,
    )],
  };
  await expect(settings.propose(expanded, 30_000)).rejects.toThrow(/less than .* needs/);
  const proposal = await settings.propose(expanded, 30_000, 3_000_000n);
  expect(proposal.built.outputs.find((out) => out.label === "settings")?.value.lovelace).toBe(5_000_000n);
  await commit(proposal.built);
  await commit(await financeAccount.pay("finance", supplier.address, 10_000_000n));
  expect((await account.fetch()).financeSpent).toBe(20_000_000n);
  await advance(proposal.applyAfter);
  await commit(await settings.apply());
  expect((await account.fetch()).financeSpent).toBe(20_000_000n);
  await expect(account.pay("owner", owner.address, 2_000_000n)).rejects.toThrow();
  await expect(financeAccount.pay("finance", supplier.address, 2_000_000n)).rejects.toThrow();

  await commit(await settings.close());
  await expect(settings.fetch()).rejects.toThrow("Settings UTxO not found");
  await expect(account.deposit({ lovelace: 5_000_000n })).rejects.toThrow("Settings UTxO not found");
  const before = await account.fetch();
  const close = await account.close(2_000_000n);
  expect(close.referenceInputs).toHaveLength(0);
  await commit(close);
  const recovery = (await provider.fetchUTxOs(close.txHash)).find(
    (utxo) => utxo.input.outputIndex === close.outputs.find((out) => out.label === "recovery")?.outputIndex,
  );
  expect(recovery?.output.address).toBe(owner.address);
  // Yaci may include indexer metadata alongside the asset unit and quantity.
  expect(recovery?.output.amount.map(({ unit, quantity }) => ({ unit, quantity }))).toEqual(
    expect.arrayContaining([
      { unit, quantity: "2" },
      { unit: "lovelace", quantity: String(before.funds.lovelace + 2_000_000n) },
    ]),
  );
  expect(recovery?.output.amount.some((asset) => asset.unit === account.ref.unit)).toBe(false);
  await expect(account.fetch()).rejects.toThrow("Account UTxO not found");

  const freshSettings = await AgileFiSettings.launch(ownerInput, policy);
  await commit(freshSettings.built);
  const freshAccount = await AgileFiAccount.open(ownerInput, freshSettings.settings.deployment, {
    lovelace: 20_000_000n, [unit]: 2n,
  });
  await commit(freshAccount.built);
  expect(freshSettings.settings.ref.unit).not.toBe(settings.ref.unit);
  expect(freshAccount.account.ref.unit).not.toBe(account.ref.unit);
  expect(await freshAccount.account.fetch()).toMatchObject({ financeSpent: 0n, funds: { [unit]: 2n } });
}

it.skipIf(!blueprintReady)("builds and evaluates every AgileFi transition with the Mesh Plutus evaluator", async () => {
  let now = Math.floor(Date.now() / 1000);
  let utxos: UTxO[] = [];
  const history = new Map<string, UTxO[]>();
  const provider = {
    fetchAddressUTxOs: async (address: string, unit?: string) => utxos.filter((u) =>
      u.output.address === address && (!unit || u.output.amount.some((asset) => asset.unit === unit)),
    ),
    fetchUTxOs: async (hash: string, index?: number) => (history.get(hash) ?? []).filter(
      (u) => index === undefined || u.input.outputIndex === index,
    ),
    fetchProtocolParameters: async () => DEFAULT_PROTOCOL_PARAMETERS,
    fetchCostModels: async () => [
      DEFAULT_V1_COST_MODEL_LIST, DEFAULT_V2_COST_MODEL_LIST, DEFAULT_V3_COST_MODEL_LIST,
    ],
    get: async (path: string) => {
      if (path !== "blocks/latest") throw new Error(`Unexpected endpoint: ${path}`);
      return { time: now };
    },
  } as unknown as GiftCardProvider;
  const [owner, finance, supplier] = await Promise.all([walletFor(provider), walletFor(provider), walletFor(provider)]);
  for (const [actorIndex, actor] of [owner, finance].entries()) {
    const txHash = String(actorIndex + 1).repeat(64);
    const funds = [10n, 1000n, 10000n].map((ada, outputIndex): UTxO => ({
      input: { txHash, outputIndex },
      output: { address: actor.address, amount: [{ unit: "lovelace", quantity: String(ada * 1_000_000n) }] },
    }));
    history.set(txHash, funds);
    utxos.push(...funds);
  }
  await runLifecycle({
    provider, network: "preview", owner, finance, supplier,
    advance: async (time) => { now = Math.ceil(time / 1000) + 1; },
    commit: async (built) => {
      await built.sign();
      utxos = utxos.filter((u) => !built.inputs.some((input) =>
        input.txHash === u.input.txHash && input.outputIndex === u.input.outputIndex,
      ));
      const outputs = built.outputs.map(toMeshUtxo);
      utxos.push(...outputs);
      history.set(built.txHash, outputs.map((utxo) => ({
        ...utxo,
        output: {
          ...utxo.output,
          amount: utxo.output.amount.map((asset) => ({
            ...asset,
            policy_id: asset.unit === "lovelace" ? null : asset.unit.slice(0, 56),
          })),
        },
      })));
      CachedFetcher.wrap(provider).clearVolatile();
    },
  });
}, 120_000);

describe.skipIf(!indexerUrl)("AgileFi on Yaci DevKit", () => {
  it("submits the complete lifecycle and recovers after Settings closes", async () => {
    expect(blueprintReady, "Build the AgileFi on-chain blueprint first").toBe(true);
    const provider = new YaciProvider(indexerUrl, adminUrl);
    const owner = await walletFor(provider);
    const finance = await walletFor(provider);
    const supplier = await walletFor(provider);

    for (const actor of [owner, finance]) {
      for (const ada of ["10", "1000", "10000"]) await provider.addressTopup(actor.address, ada);
      const deadline = Date.now() + 90_000;
      while ((await provider.fetchAddressUTxOs(actor.address)).length < 3) {
        if (Date.now() >= deadline) throw new Error("Yaci faucet funding did not reach the indexer");
        await new Promise((resolve) => setTimeout(resolve, 1000));
      }
    }
    const network = await resolveNetwork({
      network: "preview", networkId: 0,
      provider: { kind: "yaci", url: indexerUrl, adminUrl },
      mnemonic: owner.words,
    }, provider);

    await runLifecycle({
      provider, network, owner, finance, supplier,
      advance: (time) => waitUntil(provider, time + 1000),
      commit: async (built) => {
        await built.sign();
        await built.submit();
        await waitForTx(provider, built.txHash);
        CachedFetcher.wrap(provider).clearVolatile();
      },
    });
  }, 900_000);
});

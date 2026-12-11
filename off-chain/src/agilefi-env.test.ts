import { serializeNativeScript, MeshWallet } from "@meshsdk/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { agileFiAddresses, createAgileFiWallet, loadAgileFiEnv, loadChainEnv, loadEnv } from "./node.js";

describe("AgileFi configuration", () => {
  beforeEach(() => {
    vi.stubEnv("CARDANO_NETWORK", "preprod");
    vi.stubEnv("CARDANO_PROVIDER", "koios");
    vi.stubEnv("INDEXER_URL", "");
    vi.stubEnv("AGILEFI_MNEMONIC_OWNER", undefined);
    vi.stubEnv("AGILEFI_MNEMONIC_FINANCE", undefined);
  });

  afterEach(() => vi.unstubAllEnvs());

  it("reads provider configuration even when no AgileFi signing phrase is set", () => {
    expect(loadChainEnv([])).toMatchObject({
      ok: true, env: { network: "preprod", provider: { kind: "koios" } },
    });
    expect(loadAgileFiEnv("owner", [])).toEqual({ ok: false, missing: ["AGILEFI_MNEMONIC_OWNER"] });
  });

  it("keeps GiftCard and AgileFi signer configuration independent", () => {
    vi.stubEnv("MNEMONIC", "giftcard placeholder");
    vi.stubEnv("AGILEFI_MNEMONIC_FINANCE", "  finance   placeholder ");
    expect(loadEnv([])).toMatchObject({ ok: true, env: { mnemonic: ["giftcard", "placeholder"] } });
    expect(loadAgileFiEnv("finance", [])).toMatchObject({
      ok: true, env: { mnemonic: ["finance", "placeholder"] },
    });
    expect(loadAgileFiEnv("owner", [])).toEqual({ ok: false, missing: ["AGILEFI_MNEMONIC_OWNER"] });
  });

  it("rejects a configured script address as a wallet address", () => {
    const { address } = serializeNativeScript({ type: "sig", keyHash: "1".repeat(56) }, undefined, 0);
    vi.stubEnv("AGILEFI_OWNER_ADDRESS", address);
    expect(() => agileFiAddresses("preprod")).toThrow("AGILEFI_OWNER_ADDRESS");
  });

  it("rejects reuse of the same payment key for distinct roles", async () => {
    const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() as string[] } });
    await wallet.init();
    const address = await wallet.getChangeAddress();
    for (const role of ["OWNER", "FINANCE", "SUPPLIER", "UNAUTHORIZED"]) {
      vi.stubEnv(`AGILEFI_${role}_ADDRESS`, address);
    }
    expect(() => agileFiAddresses("preprod")).toThrow("distinct payment keys");
    await expect(createAgileFiWallet("owner", {
      network: "preprod",
      networkId: 0,
      provider: { kind: "koios", network: "preprod" },
      mnemonic: MeshWallet.brew() as string[],
    })).rejects.toThrow("Signer address does not match AGILEFI_OWNER_ADDRESS");
  });
});

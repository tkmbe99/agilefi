export type WalletApi = {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getUtxos(): Promise<string[] | null>;
  signTx(tx: string, partial: boolean): Promise<string>;
};
export type WalletEntry = { name?: string; enable(): Promise<WalletApi> };

export async function walletSnapshot(
  entry: WalletEntry | undefined,
  expected?: string | null,
) {
  // Refresh the CIP-30 handle; never trust a previously cached wallet API.
  try {
    if (!entry) throw Error("Wallet connector is unavailable.");
    const w = await entry.enable();
    const networkId = await w.getNetworkId();
    if (networkId !== 0)
      throw Error("Mainnet or unsupported network detected.");
    const change = await w.getChangeAddress();
    const utxos = await w.getUtxos();
    if (
      networkId !== (await w.getNetworkId()) ||
      change !== (await w.getChangeAddress()) ||
      (expected && change !== expected)
    )
      throw Error("Wallet identity or network changed.");
    if (!utxos?.length) throw Error("Cannot verify a funded Preprod wallet.");
    return { w, networkId, change, utxos };
  } catch (e) {
    throw Error(
      "Reconnect a verified Preprod wallet: " +
        (e instanceof Error ? e.message : String(e)),
      { cause: e },
    );
  }
}

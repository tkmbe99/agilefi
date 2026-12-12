export type WalletApi = {
  getNetworkId(): Promise<number>;
  getChangeAddress(): Promise<string>;
  getUtxos(): Promise<string[] | null>;
  getBalance?(): Promise<string>;
  signTx(tx: string, partial: boolean): Promise<string>;
};
export type WalletEntry = { name?: string; enable(): Promise<WalletApi> };

// CIP-30 getBalance returns the CBOR of a Cardano Value: coin or [coin, multiasset].
// Decode only the ledger Value shape, retaining exact lovelace without new dependencies.
export function decodeWalletBalance(cbor: string): string | null {
  try {
    if (
      typeof cbor !== "string" ||
      !/^(?:[0-9a-f]{2})+$/i.test(cbor) ||
      cbor.length > 2_000_000
    )
      return null;
    const bytes = Uint8Array.from(cbor.match(/../g)!, (b) => parseInt(b, 16));
    let offset = 0;
    function head() {
      if (offset >= bytes.length) throw Error("Truncated CBOR");
      const b = bytes[offset++],
        major = b >> 5,
        a = b & 31;
      if (a === 31 && (major === 4 || major === 5))
        return { major, value: null };
      if (a < 24) return { major, value: BigInt(a) };
      const size =
        a === 24 ? 1 : a === 25 ? 2 : a === 26 ? 4 : a === 27 ? 8 : 0;
      if (!size || offset + size > bytes.length) throw Error("Invalid CBOR");
      let value = 0n;
      for (let i = 0; i < size; i++)
        value = (value << 8n) | BigInt(bytes[offset++]);
      return { major, value };
    }
    function uint() {
      const h = head();
      if (h.major !== 0 || h.value === null) throw Error("Invalid coin");
      return h.value;
    }
    function byteString(max: number, exact = false) {
      const h = head();
      if (
        h.major !== 2 ||
        h.value === null ||
        h.value > BigInt(max) ||
        (exact && h.value !== BigInt(max)) ||
        h.value > BigInt(bytes.length - offset)
      )
        throw Error("Invalid asset identifier");
      offset += Number(h.value);
    }
    function map(readEntry: () => void) {
      const h = head();
      if (
        h.major !== 5 ||
        (h.value !== null && h.value > BigInt(bytes.length - offset))
      )
        throw Error("Invalid asset map");
      if (h.value === null) {
        while (bytes[offset] !== 255) readEntry();
        offset++;
      } else for (let i = 0n; i < h.value; i++) readEntry();
    }
    const first = head();
    let coin: bigint;
    if (first.major === 0 && first.value !== null) coin = first.value;
    else {
      if (first.major !== 4 || (first.value !== null && first.value !== 2n))
        return null;
      coin = uint();
      map(() => {
        byteString(28, true);
        map(() => {
          byteString(32);
          uint();
        });
      });
      if (first.value === null && bytes[offset++] !== 255) return null;
    }
    return offset === bytes.length ? coin.toString() : null;
  } catch {
    return null;
  }
}

async function readBalance(w: WalletApi): Promise<string | null> {
  if (typeof w.getBalance !== "function") return null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const result = await Promise.race([
      w.getBalance(),
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), 4000);
      }),
    ]);
    return result === null ? null : decodeWalletBalance(result);
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function walletSnapshot(
  entry: WalletEntry | undefined,
  expected?: string | null,
  includeBalance = false,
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
    const balanceLovelace = includeBalance ? await readBalance(w) : null;
    if (
      networkId !== (await w.getNetworkId()) ||
      change !== (await w.getChangeAddress()) ||
      (expected && change !== expected)
    )
      throw Error("Wallet identity or network changed.");
    if (!utxos?.length) throw Error("Cannot verify a funded Preprod wallet.");
    return { w, networkId, change, utxos, balanceLovelace };
  } catch (e) {
    throw Error(
      "Reconnect a verified Preprod wallet: " +
        (e instanceof Error ? e.message : String(e)),
      { cause: e },
    );
  }
}

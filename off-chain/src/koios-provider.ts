import { KoiosProvider as MeshKoiosProvider } from "@meshsdk/core";

const API_URLS = {
  mainnet: "https://api.koios.rest/api/v1",
  preprod: "https://preprod.koios.rest/api/v1",
  preview: "https://preview.koios.rest/api/v1",
} as const;

type Network = keyof typeof API_URLS;
const LANGUAGES = ["PlutusV1", "PlutusV2", "PlutusV3"] as const;

/** Supplies the ordered ledger cost models missing from Mesh KoiosProvider. */
export class KoiosProvider extends MeshKoiosProvider {
  private readonly costModelsApiUrl: string;

  constructor(network: Network, private readonly costModelsApiToken?: string) {
    // Mesh omits Authorization only for an undefined token; an empty string sends
    // "Bearer " and can produce HTTP 403. Its declaration omits the anonymous overload.
    super(network === "mainnet" ? "api" : network, (costModelsApiToken || undefined)!);
    this.costModelsApiUrl = API_URLS[network];
  }

  // Settings expects the Blockfrost-style chain time in seconds. Koios /tip
  // returns an array, with block_time and abs_slot instead of time and slot.
  override async get(endpoint: string): Promise<any> {
    if (endpoint !== "blocks/latest") return super.get(endpoint);
    const response = await fetch(`${this.costModelsApiUrl}/tip`, {
      headers: { Accept: "application/json", ...(this.costModelsApiToken ? { Authorization: `Bearer ${this.costModelsApiToken}` } : {}) },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) throw new Error(`Koios tip failed (HTTP ${response.status})`);
    const rows = await response.json();
    const tip = Array.isArray(rows) && rows.length === 1 ? rows[0] : undefined;
    if (!tip || !Number.isSafeInteger(tip.block_time) || tip.block_time <= 0 ||
        !Number.isSafeInteger(tip.abs_slot) || tip.abs_slot < 0 ||
        !Number.isSafeInteger(tip.block_height) || tip.block_height < 0 ||
        typeof tip.hash !== "string" || !/^[a-f0-9]{64}$/i.test(tip.hash)) {
      throw new Error("Koios returned an invalid chain tip");
    }
    return { time: tip.block_time, slot: tip.abs_slot, height: tip.block_height, hash: tip.hash };
  }

  override async fetchCostModels(epoch?: number): Promise<number[][]> {
    if (epoch !== undefined && (!Number.isSafeInteger(epoch) || epoch < 0)) {
      throw new Error(`Invalid epoch: ${epoch}`);
    }
    const query = new URLSearchParams({ order: "epoch_no.desc", limit: "1" });
    if (epoch !== undefined) query.set("_epoch_no", String(epoch));

    // Use native fetch to avoid the SDK's Node.js HTTP error parsing issue.
    const response = await fetch(`${this.costModelsApiUrl}/epoch_params?${query}`, {
      headers: { Accept: "application/json", ...(this.costModelsApiToken ? { Authorization: `Bearer ${this.costModelsApiToken}` } : {}) },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      throw new Error(`Koios epoch_params failed (HTTP ${response.status}): ${await response.text()}`);
    }
    const rows = await response.json();
    if (!Array.isArray(rows) || rows.length !== 1 ||
        !Number.isSafeInteger(rows[0]?.epoch_no) ||
        (epoch !== undefined && rows[0].epoch_no !== epoch)) {
      throw new Error("Koios returned no matching epoch parameters");
    }
    // Preserve language order and the original parameter order, including negatives.
    return LANGUAGES.map(language => {
      const model = rows[0]?.cost_models?.[language];
      if (!Array.isArray(model) || model.length === 0 ||
          !model.every((value: unknown) => Number.isSafeInteger(value))) {
        throw new Error(`Koios returned no valid cost model for ${language}`);
      }
      return model;
    });
  }
}

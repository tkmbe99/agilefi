import {
  applyParamsToScript, deserializeAddress, deserializeDatum,
  guard, mConStr0, mConStr1, mConStr2, mConStr3, mint, mPubKeyAddress,
  mScriptAddress, networkConfig, output, referenceInput,
  resolveScriptHash, serializePlutusScript, spend, stringToHex, toMeshUtxo, TxBuilder, validity,
  type PartEntry,
  type Data, type DeserializedAddress, type UTxO,
} from "@meshsdk/core";
import {
  applyParts, closeParts, launchParts, proposalTiming, proposeParts, SETTINGS_TOKEN_NAME,
  type SettingsDatum,
} from "@contracts-library/meshjs";

import { bundledBlueprint, findValidator, LANGUAGE_VERSION, type SeedUtxo } from "./contract.js";
import { chainTime, PROPOSE_TTL_MS, type SettingsInput } from "./settings.js";

// Opt-in browser deadline; existing CLI callers and explicit proposal timing are unchanged.
export type AgileFiInput = SettingsInput & { validityUntil?: number };
function boundedParts(input: AgileFiInput, parts: readonly PartEntry[]): readonly PartEntry[] {
  if (input.validityUntil === undefined) return parts;
  const until = input.validityUntil;
  let found = false;
  function bound(part: PartEntry): PartEntry {
    if (Array.isArray(part)) return part.map(bound);
    if (part && typeof part === "object" && "kind" in part && part.kind === "validity") {
      found = true;
      // Preserve the proposal's exact upper bound and the Apply lower bound.
      return part.until !== undefined || part.invalidHereafter !== undefined
        ? part : { ...part, until };
    }
    return part;
  }
  const result = parts.map(bound);
  return found ? result : [...result, validity({ until })];
}

const accountToken = stringToHex("account");

export type AgileFiPolicy = {
  financeKeyHash: string | null;
  suppliers: readonly string[];
  budgetLovelace: bigint;
};

export type AgileFiSettingsDeployment = {
  seed: SeedUtxo;
  ownerKeyHash: string;
  applyDelayMs: number;
};

export type AgileFiAccountDeployment = {
  seed: SeedUtxo;
  ownerKeyHash: string;
  recoveryAddress: string;
  settings: AgileFiSettingsDeployment;
};

type PlutusJson = {
  constructor?: number | bigint;
  fields?: PlutusJson[];
  int?: number | bigint;
  bytes?: string;
  list?: PlutusJson[];
};

type Funds = Record<string, bigint>;

function scriptFor(name: string, params: Data[]) {
  if (!bundledBlueprint) throw new Error("Build the on-chain blueprint first");
  const code = applyParamsToScript(findValidator(bundledBlueprint, name), params, "Mesh");
  return { code, version: LANGUAGE_VERSION };
}

function addressData(address: DeserializedAddress): Data {
  const stake = address.stakeScriptCredentialHash || address.stakeCredentialHash || undefined;
  const stakeIsScript = Boolean(address.stakeScriptCredentialHash);
  if (address.pubKeyHash) return mPubKeyAddress(address.pubKeyHash, stake, stakeIsScript);
  if (address.scriptHash) return mScriptAddress(address.scriptHash, stake, stakeIsScript);
  throw new Error("Expected a Shelley payment address");
}

export function encodeAgileFiPolicy(policy: AgileFiPolicy): Data {
  if (policy.budgetLovelace < 0n) throw new Error("Budget must be nonnegative");
  if (policy.financeKeyHash !== null && !/^[0-9a-f]{56}$/i.test(policy.financeKeyHash)) {
    throw new Error("Finance must be a 28-byte payment key hash");
  }
  const suppliers = policy.suppliers.map((address) => addressData(deserializeAddress(address)));
  if (new Set(suppliers.map((address) => JSON.stringify(address))).size !== suppliers.length) {
    throw new Error("Supplier addresses must be unique");
  }
  return mConStr0([
    policy.financeKeyHash === null ? mConStr1([]) : mConStr0([policy.financeKeyHash]),
    suppliers,
    policy.budgetLovelace,
  ]);
}

function fields(value: PlutusJson | undefined, index: number, arity: number): PlutusJson[] {
  if (value?.constructor !== index && value?.constructor !== BigInt(index)) {
    throw new Error("Unexpected Plutus constructor");
  }
  if (value.fields?.length !== arity) throw new Error("Unexpected Plutus field count");
  return value.fields;
}

function option(value: PlutusJson) {
  if (value.constructor === 1 || value.constructor === 1n) {
    fields(value, 1, 0);
    return null;
  }
  return fields(value, 0, 1)[0];
}

function toData(value: PlutusJson): Data {
  if (value.bytes !== undefined) return value.bytes;
  if (value.int !== undefined) return value.int;
  if (value.list !== undefined) return value.list.map(toData);
  const index = value.constructor;
  if ((typeof index === "number" || typeof index === "bigint") && value.fields) {
    return { alternative: Number(index), fields: value.fields.map(toData) };
  }
  throw new Error("Unsupported AgileFi datum");
}

function decodeSettings(cbor: string): SettingsDatum {
  const [current, next, applies] = fields(deserializeDatum<PlutusJson>(cbor), 0, 3);
  const pending = option(next);
  const time = option(applies);
  const nextApply = time === null ? null : Number(time.int);
  if ((pending === null) !== (time === null) || (nextApply !== null && !Number.isSafeInteger(nextApply))) {
    throw new Error("Malformed Settings proposal");
  }
  return {
    current: toData(current),
    next: pending === null ? null : toData(pending),
    nextApply,
  };
}

function accountSpent(utxo: UTxO): bigint {
  const [spent] = fields(deserializeDatum<PlutusJson>(utxo.output.plutusData!), 0, 1);
  if (spent.int === undefined || BigInt(spent.int) < 0n) throw new Error("Malformed Account datum");
  return BigInt(spent.int);
}

function valueOf(utxo: UTxO): Funds {
  return Object.fromEntries(utxo.output.amount.map(({ unit, quantity }) => [unit, BigInt(quantity)]));
}

function requireFunds(value: Funds) {
  const amounts = Object.values(value);
  if (amounts.length === 0 || amounts.some((amount) => amount <= 0n)) {
    throw new Error("Expected positive asset quantities");
  }
}

function networkId(input: AgileFiInput): 0 | 1 {
  return networkConfig(input.network).networkId === 1 ? 1 : 0;
}

function identity(script: ReturnType<typeof scriptFor>, tokenName: string, input: AgileFiInput) {
  const policyId = resolveScriptHash(script.code, script.version);
  const address = serializePlutusScript(script, undefined, networkId(input)).address;
  return { policyId, address, unit: policyId + tokenName };
}

async function findState(input: AgileFiInput, ref: { address: string; unit: string }) {
  const matches = (await input.provider.fetchAddressUTxOs(ref.address, ref.unit)).filter(
    (utxo) => utxo.output.address === ref.address && utxo.output.plutusData &&
      utxo.output.amount.some((asset) => asset.unit === ref.unit && asset.quantity === "1"),
  );
  if (matches.length > 1) throw new Error(`Multiple state UTxOs for ${ref.unit}`);
  return matches[0];
}

function keyHash(address: string): string {
  const key = deserializeAddress(address).pubKeyHash;
  if (!key) throw new Error("Expected a payment key address");
  return key;
}

async function seedFor(builder: TxBuilder, input: AgileFiInput) {
  const { utxos } = await builder.readPayer(input.wallet);
  // Keep the smallest ADA-only UTxO free for collateral where possible.
  const seed = utxos.reduce<(typeof utxos)[number] | undefined>((largest, utxo) => {
    const ada = (value: typeof utxo) => value.value.lovelace ?? 0n;
    return !largest || ada(utxo) > ada(largest) ? utxo : largest;
  }, undefined);
  if (!seed) throw new Error("No wallet seed UTxO found");
  return seed;
}

export class AgileFiSettings {
  readonly script;
  readonly ref;
  private readonly builder: TxBuilder;

  constructor(private readonly input: AgileFiInput, readonly deployment: AgileFiSettingsDeployment) {
    this.script = scriptFor("agilefi_settings.mint", [
      mConStr0([deployment.seed.txHash, deployment.seed.outputIndex]),
      deployment.ownerKeyHash,
      deployment.applyDelayMs,
    ]);
    this.ref = identity(this.script, SETTINGS_TOKEN_NAME, input);
    this.builder = new TxBuilder(input);
  }

  static async launch(input: AgileFiInput, policy: AgileFiPolicy, applyDelayMs = 0, reserveLovelace = 5_000_000n) {
    if (reserveLovelace <= 0n) throw new Error("Settings reserve must be positive");
    if (!Number.isSafeInteger(applyDelayMs) || applyDelayMs < 0) throw new Error("Invalid Settings delay");
    const builder = new TxBuilder(input);
    const seed = await seedFor(builder, input);
    const ownerKeyHash = keyHash(await input.wallet.getChangeAddress());
    const settings = new AgileFiSettings(input, {
      seed: { txHash: seed.txHash, outputIndex: seed.outputIndex },
      ownerKeyHash, applyDelayMs,
    });
    const built = await builder.build(boundedParts(input, launchParts({
      script: settings.script,
      seedUtxo: toMeshUtxo(seed),
      datum: { current: encodeAgileFiPolicy(policy), next: null, nextApply: null },
      applyAuth: { kind: "key", hash: ownerKeyHash },
      networkId: networkId(input),
      minUtxoLovelace: reserveLovelace,
    })), { payer: input.wallet });
    return { settings, built };
  }

  async fetch() {
    const utxo = await findState(this.input, this.ref);
    if (!utxo) throw new Error("AgileFi Settings UTxO not found");
    return { utxo, datum: decodeSettings(utxo.output.plutusData!) };
  }

  async propose(policy: AgileFiPolicy, ttlMs = PROPOSE_TTL_MS, topUp = 0n) {
    if (topUp < 0n) throw new Error("Settings top-up cannot be negative");
    if (!Number.isSafeInteger(ttlMs) || ttlMs <= 0) throw new Error("Invalid proposal TTL");
    const { utxo, datum } = await this.fetch();
    const timing = {
      validFrom: await chainTime(this.input.provider), ttlMs,
      applyDelay: this.deployment.applyDelayMs,
    };
    const parts = proposeParts({
      ...timing, script: this.script, settingsUtxo: utxo, datum,
      newValue: encodeAgileFiPolicy(policy),
      proposeAuth: { kind: "key", hash: this.deployment.ownerKeyHash },
    }).map((part) => {
      if (topUp === 0n || !part || !("kind" in part) || part.kind !== "output" || part.label !== "settings") {
        return part;
      }
      const { amount } = part.output;
      return {
        ...part,
        output: { ...part.output, amount: { ...amount, coin: String(BigInt(amount.coin ?? 0) + topUp) } },
      };
    });
    const built = await this.builder.build(parts, { payer: this.input.wallet });
    return { built, applyAfter: proposalTiming(timing).nextApply };
  }

  async apply() {
    const { utxo, datum } = await this.fetch();
    return this.builder.build(boundedParts(this.input, applyParts({
      script: this.script, settingsUtxo: utxo, datum,
      validFrom: await chainTime(this.input.provider),
      applyAuth: { kind: "key", hash: this.deployment.ownerKeyHash },
    })), { payer: this.input.wallet });
  }

  async close() {
    const { utxo } = await this.fetch();
    return this.builder.build(boundedParts(this.input, closeParts({
      script: this.script, settingsUtxo: utxo,
      applyAuth: { kind: "key", hash: this.deployment.ownerKeyHash },
    })), { payer: this.input.wallet });
  }
}

export class AgileFiAccount {
  readonly script;
  readonly ref;
  private readonly settings: AgileFiSettings;
  private readonly builder: TxBuilder;

  constructor(private readonly input: AgileFiInput, readonly deployment: AgileFiAccountDeployment) {
    this.settings = new AgileFiSettings(input, deployment.settings);
    this.script = scriptFor("agilefi_account.mint", [
      mConStr0([deployment.seed.txHash, deployment.seed.outputIndex]),
      deployment.ownerKeyHash,
      addressData(deserializeAddress(deployment.recoveryAddress)),
      this.settings.ref.policyId,
    ]);
    this.ref = identity(this.script, accountToken, input);
    this.builder = new TxBuilder(input);
  }

  static async open(input: AgileFiInput, settings: AgileFiSettingsDeployment, funds: Funds) {
    requireFunds(funds);
    const recoveryAddress = await input.wallet.getChangeAddress();
    const ownerKeyHash = keyHash(recoveryAddress);
    if (ownerKeyHash !== settings.ownerKeyHash.toLowerCase()) {
      throw new Error("Account Owner must match the Settings Owner");
    }
    const builder = new TxBuilder(input);
    const seed = await seedFor(builder, input);
    const account = new AgileFiAccount(input, {
      seed: { txHash: seed.txHash, outputIndex: seed.outputIndex },
      ownerKeyHash, recoveryAddress, settings,
    });
    const { utxo } = await account.settings.fetch();
    const built = await builder.build(boundedParts(input, [
      guard.pubKey({ keyHash: account.deployment.ownerKeyHash }),
      spend.pubKey({ utxo: seed }),
      referenceInput({ utxo }),
      mint.plutus({
        script: account.script,
        assets: { [accountToken]: 1n },
        redeemer: { data: (tx) => mConStr0([tx.output("account")]) },
      }),
      account.continuation({ ...funds, [account.ref.unit]: 1n }, 0n),
    ]), { payer: input.wallet });
    return { account, built };
  }

  async fetch() {
    const utxo = await findState(this.input, this.ref);
    if (!utxo) throw new Error("AgileFi Account UTxO not found");
    return { utxo, funds: valueOf(utxo), financeSpent: accountSpent(utxo) };
  }

  private continuation(value: Funds, financeSpent: bigint) {
    return output({
      address: this.ref.address, value, label: "account",
      datum: { type: "inline", data: mConStr0([financeSpent]) },
    });
  }

  async deposit(added: Funds) {
    requireFunds(added);
    if (added[this.ref.unit] !== undefined) throw new Error("Cannot deposit the Account NFT");
    const { utxo, funds, financeSpent } = await this.fetch();
    const settings = await this.settings.fetch();
    for (const [unit, amount] of Object.entries(added)) funds[unit] = (funds[unit] ?? 0n) + amount;
    return this.builder.build(boundedParts(this.input, [
      guard.pubKey({ keyHash: this.deployment.ownerKeyHash }),
      referenceInput({ utxo: settings.utxo }),
      spend.plutus({
        utxo, script: this.script, redeemer: { data: (tx) => mConStr0([tx.output("account")]) },
      }),
      this.continuation(funds, financeSpent),
    ]), { payer: this.input.wallet });
  }

  async pay(role: "owner" | "finance", supplier: string, lovelace: bigint) {
    const { utxo, funds, financeSpent } = await this.fetch();
    if (lovelace <= 0n || lovelace >= (funds.lovelace ?? 0n)) throw new Error("Invalid payment amount");
    const settings = await this.settings.fetch();
    const delegated = role === "finance";
    funds.lovelace -= lovelace;
    return this.builder.build(boundedParts(this.input, [
      guard.pubKey({ keyHash: delegated ? keyHash(await this.input.wallet.getChangeAddress()) : this.deployment.ownerKeyHash }),
      referenceInput({ utxo: settings.utxo }),
      spend.plutus({
        utxo, script: this.script,
        redeemer: { data: (tx) => {
          const indices = [tx.output("account"), tx.output("supplier")];
          return delegated ? mConStr1(indices) : mConStr2(indices);
        } },
      }),
      this.continuation(funds, delegated ? financeSpent + lovelace : financeSpent),
      output({ address: supplier, value: { lovelace }, label: "supplier" }),
    ]), { payer: this.input.wallet });
  }

  async close(topUp = 0n) {
    if (topUp < 0n) throw new Error("Recovery top-up cannot be negative");
    const { utxo, funds } = await this.fetch();
    delete funds[this.ref.unit];
    funds.lovelace = (funds.lovelace ?? 0n) + topUp;
    return this.builder.build(boundedParts(this.input, [
      guard.pubKey({ keyHash: this.deployment.ownerKeyHash }),
      spend.plutus({
        utxo, script: this.script, redeemer: { data: (tx) => mConStr3([tx.output("recovery")]) },
      }),
      mint.plutus({ script: this.script, assets: { [accountToken]: -1n }, redeemer: { data: mConStr1([]) } }),
      output({ address: this.deployment.recoveryAddress, value: funds, label: "recovery" }),
    ]), { payer: this.input.wallet });
  }
}

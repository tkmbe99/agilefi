import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { networkConfig, type NetworkInput } from "@meshsdk/core";

import {
  AgileFiAccount, AgileFiSettings,
  type AgileFiAccountDeployment, type AgileFiSettingsDeployment,
} from "./agilefi.js";
import type { SeedUtxo } from "./contract.js";
import type { SettingsInput } from "./settings.js";

type CreationIds = { settings: string; account: string };

function txHash(value: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{64}$/.test(value)) {
    throw new Error("Expected a lowercase 32-byte transaction hash");
  }
  return value;
}

function seedRecord(seed: SeedUtxo): SeedUtxo {
  if (!Number.isSafeInteger(seed.outputIndex) || seed.outputIndex < 0) {
    throw new Error("Invalid deployment seed output index");
  }
  return { txHash: txHash(seed.txHash), outputIndex: seed.outputIndex };
}

function keyHash(value: string): string {
  if (typeof value !== "string" || !/^[0-9a-f]{56}$/.test(value)) {
    throw new Error("Expected a lowercase 28-byte Owner key hash");
  }
  return value;
}

function networkRecord(network: NetworkInput) {
  const { name, networkId, magic, slotConfig } = networkConfig(network);
  const { zeroTime, zeroSlot, slotLength, startEpoch, epochLength } = slotConfig;
  return {
    name, networkId, magic: magic ?? null,
    slotConfig: { zeroTime, zeroSlot, slotLength, startEpoch, epochLength },
  };
}

function reconstruct(input: SettingsInput, deployment: AgileFiAccountDeployment, ids: CreationIds) {
  const owner = keyHash(deployment.ownerKeyHash);
  const settingsOwner = keyHash(deployment.settings.ownerKeyHash);
  if (owner !== settingsOwner) throw new Error("Account Owner must match the Settings Owner");
  const delay = deployment.settings.applyDelayMs;
  if (!Number.isSafeInteger(delay) || delay < 0) throw new Error("Invalid Settings apply delay");
  const settingsParams: AgileFiSettingsDeployment = {
    seed: seedRecord(deployment.settings.seed),
    ownerKeyHash: settingsOwner,
    applyDelayMs: delay,
  };
  const settings = new AgileFiSettings(input, settingsParams);
  const account = new AgileFiAccount(input, {
    seed: seedRecord(deployment.seed),
    ownerKeyHash: owner,
    recoveryAddress: deployment.recoveryAddress,
    settings: settingsParams,
  });
  const record = {
    version: 1,
    network: networkRecord(input.network),
    settings: { params: settings.deployment, ...settings.ref, creationTxId: txHash(ids.settings) },
    account: { params: account.deployment, ...account.ref, creationTxId: txHash(ids.account) },
  };
  return { settings, account, record };
}

type DeploymentRecord = ReturnType<typeof reconstruct>["record"];

/** Save public parameters after confirming both creation transactions. */
export function saveAgileFiDeployment(
  path: string,
  input: SettingsInput,
  deployment: AgileFiAccountDeployment,
  ids: CreationIds,
): void {
  const { record } = reconstruct(input, deployment, ids);
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" });
}

/** Restore using an externally supplied wallet and provider. */
export function loadAgileFiDeployment(path: string, input: SettingsInput) {
  const saved = JSON.parse(readFileSync(path, "utf8")) as DeploymentRecord;
  if (saved?.version !== 1) throw new Error("Unsupported AgileFi deployment version");
  if (!isDeepStrictEqual(networkRecord(input.network), saved.network)) {
    throw new Error("AgileFi deployment belongs to a different network");
  }
  const restored = reconstruct(input, saved.account.params, {
    settings: saved.settings.creationTxId,
    account: saved.account.creationTxId,
  });
  if (!isDeepStrictEqual(saved, restored.record)) {
    throw new Error("AgileFi deployment does not match its derived script references");
  }
  return restored;
}

function settingsRecord(input: SettingsInput, deployment: AgileFiSettingsDeployment, id: string) {
  if (!Number.isSafeInteger(deployment.applyDelayMs) || deployment.applyDelayMs < 0) {
    throw new Error("Invalid Settings apply delay");
  }
  const params = {
    seed: seedRecord(deployment.seed),
    ownerKeyHash: keyHash(deployment.ownerKeyHash),
    applyDelayMs: deployment.applyDelayMs,
  };
  const settings = new AgileFiSettings(input, params);
  return {
    settings,
    record: {
      version: 1,
      network: networkRecord(input.network),
      settings: { params, ...settings.ref, creationTxId: txHash(id) },
    },
  };
}

/** Save a Settings deployment independently of Account. */
export function saveAgileFiSettingsDeployment(
  path: string, input: SettingsInput, deployment: AgileFiSettingsDeployment, id: string,
) {
  const { record } = settingsRecord(input, deployment, id);
  writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx" });
}

export function loadAgileFiSettingsDeployment(path: string, input: SettingsInput) {
  const saved = JSON.parse(readFileSync(path, "utf8")) as ReturnType<typeof settingsRecord>["record"];
  if (saved?.version !== 1 || !isDeepStrictEqual(networkRecord(input.network), saved.network)) {
    throw new Error("Settings record version or network does not match");
  }
  const restored = settingsRecord(input, saved.settings.params, saved.settings.creationTxId);
  if (!isDeepStrictEqual(saved, restored.record)) {
    throw new Error("Settings deployment does not match its derived script reference");
  }
  return restored;
}

// Local AgileFi browser API. No signing keys or recovery phrases are accepted.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import {
  core,
  deserializeAddress,
  serializeData,
  toMeshUtxo,
} from "@meshsdk/core";
import { config as loadDotenv } from "dotenv";
import {
  createTransactionRecord,
  readTransactionRecord,
  updateTransactionRecord,
} from "./transaction-archive.mjs";
import {
  saveAgileFiSettingsDeployment,
  saveAgileFiDeployment,
} from "../dist/agilefi-deployment.js";
import { chainTime } from "../dist/settings.js";
import { AgileFiAccount, AgileFiSettings } from "../dist/agilefi.js";
import { KoiosProvider } from "../dist/koios-provider.js";
import { getKoiosApiToken, redactKoiosError } from "../dist/koios-auth.js";

const root = fileURLToPath(new URL("../../", import.meta.url));
const encode = (value) =>
  JSON.stringify(value, (_, v) => (typeof v === "bigint" ? String(v) : v));
const hash = /^[0-9a-f]{64}$/;
const key = /^[0-9a-f]{56}$/;
const hex = /^(?:[0-9a-f]{2})+$/i;
const network = "preprod";
const operationNames = {
  launch: "SettingsLaunch",
  open: "OpenAccount",
  pay: "Payment",
  deposit: "Deposit",
  propose: "Propose",
  apply: "Apply",
  "close-settings": "CloseSettings",
  "close-account": "CloseAccount",
};
export function frontendConfig() {
  for (const file of ["frontend/.env.local", "frontend/.env", ".env"])
    loadDotenv({ path: join(root, file), override: false });
  if (
    (process.env.CARDANO_NETWORK || network) !== network ||
    (process.env.CARDANO_PROVIDER || "koios") !== "koios"
  )
    throw Error("Frontend requires Preprod / Koios.");
  if (process.env.INDEXER_URL?.trim())
    throw Error("Clear INDEXER_URL before starting the Preprod frontend.");
  const instanceId = process.env.AGILEFI_INSTANCE_ID || "AGILEFI002";
  if (!/^AGILEFI\d+$/.test(instanceId) || instanceId === "AGILEFI001")
    throw Error("Select a new instance, never historical AGILEFI001.");
  return { instanceId };
}

export function ada(value, allowZero = false) {
  if (typeof value !== "string" || !/^\d{1,12}(?:\.\d{1,6})?$/.test(value))
    throw Error("Enter an ADA amount with up to six decimal places.");
  const [whole, fraction = ""] = value.split(".");
  const amount = BigInt(whole) * 1000000n + BigInt(fraction.padEnd(6, "0"));
  if (!allowZero && amount === 0n) throw Error("Amount must be positive.");
  return amount;
}
function address(value) {
  if (typeof value !== "string") throw Error("Invalid payment address.");
  const result = core.addressToBech32(core.deserializeAddress(value));
  if (!result.startsWith("addr_test1"))
    throw Error("Use a Preprod testnet payment address.");
  return result;
}
function paymentKey(value) {
  const result = deserializeAddress(address(value)).pubKeyHash;
  if (!key.test(result)) throw Error("Expected a payment-key address.");
  return result;
}
export function decodePolicy(data) {
  if (!data) return null;
  const [finance, suppliers, budget] = data.fields;
  return {
    financeKeyHash: finance.alternative === 1 ? null : finance.fields[0],
    suppliers: suppliers.map((a) =>
      core.serializePlutusAddressToBech32(serializeData(a, "Mesh"), 0),
    ),
    budgetLovelace: String(budget),
  };
}
function policy(form) {
  if (form.finance && !/^addr_test1[a-z0-9]+$/.test(form.finance))
    throw Error("Enter one Finance payment address without separators.");
  const suppliers = String(form.suppliers ?? "")
    .split(/[\n,]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .map(address);
  if (!suppliers.length || new Set(suppliers).size !== suppliers.length)
    throw Error("Provide distinct supplier addresses.");
  return {
    financeKeyHash: form.finance ? paymentKey(form.finance) : null,
    suppliers,
    budgetLovelace: ada(form.budget, true),
  };
}
export function paymentCheck(
  role,
  current,
  spent,
  balance,
  supplier,
  amount,
  change,
) {
  if (!["Owner", "Finance"].includes(role))
    throw Error("This wallet is not authorized to pay.");
  if (!current?.suppliers.includes(supplier))
    throw Error("Supplier is not on the active allowlist.");
  if (supplier === change)
    throw Error("Supplier must differ from the payer change address.");
  if (amount <= 0n || amount >= balance)
    throw Error("Payment must leave funds for the account continuation.");
  if (role === "Finance" && spent + amount > BigInt(current.budgetLovelace))
    throw Error("Payment exceeds the remaining Finance budget.");
}
function read(path) {
  return JSON.parse(readFileSync(path, "utf8"));
}
function write(path, value) {
  const tmp = path + "." + randomUUID();
  writeFileSync(tmp, encode(value) + "\n", { flag: "wx", mode: 0o644 });
  renameSync(tmp, path);
}
function recordsIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir)
    .filter((n) => n.endsWith(".json"))
    .sort()
    .map((n) => read(join(dir, n)));
}
export function historyRow(r) {
  const before = r.stateBefore,
    after = r.stateAfter;
  const reserve = after?.settings?.utxo?.amount?.find(
    (a) => a.unit === "lovelace",
  )?.quantity;
  const initial = after?.account?.utxo?.amount?.find(
    (a) => a.unit === "lovelace",
  )?.quantity;
  const amount =
    r.transaction?.amountLovelace ??
    (r.operation === "SettingsLaunch"
      ? reserve
      : r.operation === "OpenAccount"
        ? initial
        : r.operation === "CloseAccount"
          ? before?.accountBalanceLovelace
          : r.operation === "SettingsClose"
            ? before?.settingsReserveLovelace
            : undefined);
  return {
    operation: r.operation,
    status: r.status,
    actor: r.actor?.role ?? r.actor,
    txId: r.transaction?.id,
    feeLovelace: r.transaction?.feeLovelace,
    amountLovelace: amount,
    rejectionReason:
      r.status === "REJECTED"
        ? r.history?.findLast((h) => h.status === "REJECTED")?.note
        : undefined,
    supplierAddress: r.transaction?.supplierAddress,
    mode: r.mode,
    source: r.status === "CONFIRMED" ? "Archived confirmation" : "Local record",
    at: r.confirmedAt ?? r.recordedAt,
    testId: r.testId,
  };
}
function verifyParamSeed(params) {
  if (
    !hash.test(params?.seed?.txHash) ||
    !Number.isSafeInteger(params.seed.outputIndex) ||
    params.seed.outputIndex < 0 ||
    !key.test(params.ownerKeyHash)
  )
    throw Error("Invalid deployment parameters.");
}
export function createFrontendApi(options = {}) {
  const {
    instanceId = "AGILEFI002",
    provider = new KoiosProvider(network, getKoiosApiToken()),
    runtime = join(root, "frontend", ".runtime", instanceId),
    recordsRoot = join(root, "agilefi-records"),
  } = options;
  if (!/^AGILEFI\d+$/.test(instanceId) || instanceId === "AGILEFI001")
    throw Error("Historical AGILEFI001 cannot be modified.");
  const recordDir = join(recordsRoot, network, instanceId, "transactions");
  mkdirSync(runtime, { recursive: true });
  const storePath = join(runtime, "deployment.json"),
    pendingPath = join(runtime, "pending.json");
  const readStore = () => (existsSync(storePath) ? read(storePath) : {});
  const journal = () =>
    [
      ...recordsIn(recordDir),
      ...recordsIn(join(recordsRoot, network, instanceId, "dry-runs")),
    ]
      .sort((a, b) => a.recordedAt.localeCompare(b.recordedAt))
      .map(historyRow);
  function recordFor(p) {
    const existing = recordsIn(recordDir).find(
      (r) => r.transaction?.id === p.txId,
    );
    if (existing) return join(recordDir, existing.recordId + ".json");
    return createTransactionRecord({
      recordsRoot,
      network,
      instanceId,
      operation:
        p.operation === "pay"
          ? p.actor === "Owner"
            ? "PayAsOwner"
            : "PayAsFinance"
          : operationNames[p.operation],
      slug:
        p.operation === "pay"
          ? p.actor.toLowerCase() + "-payment"
          : p.operation,
      actor: { role: p.actor },
      provider: "koios",
      mode: "submit",
      transaction: {
        id: p.txId,
        feeLovelace: p.feeLovelace,
        amountLovelace: p.amountLovelace,
        supplierAddress: p.supplierAddress,
        expectedOutputs: p.outputs,
        validity: p.validity,
      },
      status: "PENDING",
    });
  }
  const pending = () => (existsSync(pendingPath) ? read(pendingPath) : null);
  const setPending = (p) => write(pendingPath, p);
  const prepared = new Map();
  let busy = false;
  const readonlyInput = {
    provider,
    network,
    wallet: {
      getChangeAddress: async () => {
        throw Error("Connect a wallet first.");
      },
    },
  };
  function restore(saved, input = readonlyInput) {
    let settings, account;
    if (
      saved.settings &&
      (saved.version !== 1 || saved.network?.name !== network)
    )
      throw Error("Invalid deployment network/version.");
    if (saved.settings) {
      verifyParamSeed(saved.settings.params);
      if (
        !Number.isSafeInteger(saved.settings.params.applyDelayMs) ||
        saved.settings.params.applyDelayMs < 0
      )
        throw Error("Invalid Settings delay.");
      settings = new AgileFiSettings(input, saved.settings.params);
      if (
        settings.ref.address !== saved.settings.address ||
        settings.ref.unit !== saved.settings.unit ||
        settings.ref.policyId !== saved.settings.policyId ||
        !hash.test(saved.settings.creationTxId)
      )
        throw Error("Settings identity mismatch.");
    }
    if (saved.account) {
      verifyParamSeed(saved.account.params);
      if (
        !settings ||
        saved.account.params.ownerKeyHash !==
          settings.deployment.ownerKeyHash ||
        paymentKey(saved.account.params.recoveryAddress) !==
          settings.deployment.ownerKeyHash
      )
        throw Error("Account Owner mismatch.");
      account = new AgileFiAccount(input, {
        ...saved.account.params,
        settings: settings.deployment,
      });
      if (
        account.ref.address !== saved.account.address ||
        account.ref.unit !== saved.account.unit ||
        account.ref.policyId !== saved.account.policyId ||
        !hash.test(saved.account.creationTxId)
      )
        throw Error("Account identity mismatch.");
    }
    return { settings, account };
  }
  async function live(contract) {
    if (!contract) return null;
    try {
      return await contract.fetch();
    } catch (e) {
      if (/^AgileFi (Settings|Account) UTxO not found$/.test(e.message))
        return null;
      throw e;
    }
  }
  async function state(change) {
    const saved = readStore(),
      { settings, account } = restore(saved);
    const [s, a] = await Promise.all([live(settings), live(account)]);
    const current = decodePolicy(s?.datum.current),
      next = decodePolicy(s?.datum.next);
    const spent = a?.financeSpent ?? 0n;
    const history = journal();
    const outstanding = pending();
    // The durable pending marker precedes submission. Only the transaction
    // record (never a dry run with the same hash) acknowledges broadcast.
    const recorded =
      outstanding &&
      history.find(
        (r) =>
          r.txId === outstanding.txId &&
          r.mode !== "dry-run" &&
          ["SUBMITTED", "TIMEOUT", "UNKNOWN"].includes(r.status),
      );
    const role = !change
      ? "Disconnected"
      : !settings
        ? "Prospective Owner"
        : paymentKey(change) === settings.deployment.ownerKeyHash
          ? "Owner"
          : paymentKey(change) === current?.financeKeyHash
            ? "Finance"
            : "Unauthorized";
    return {
      network,
      instanceId,
      role,
      change: change ? address(change) : null,
      settings: saved.settings ?? null,
      account: saved.account ?? null,
      settingsLive: !!s,
      accountLive: !!a,
      current,
      next,
      applyAfter: s?.datum.nextApply ?? null,
      balanceLovelace: String(a?.funds.lovelace ?? 0n),
      spentLovelace: String(spent),
      remainingLovelace: String(
        current && BigInt(current.budgetLovelace) > spent
          ? BigInt(current.budgetLovelace) - spent
          : 0n,
      ),
      assets: a?.funds ?? {},
      pending: outstanding && {
        ...outstanding,
        status: recorded?.status ?? "UNKNOWN",
      },
      history,
    };
  }
  // CIP-30 network ID 0 covers all testnets. Require wallet UTxOs corroborated
  // by the configured Preprod provider; an empty wallet cannot prove the network.
  async function checkWallet(form) {
    try {
      return await verifyWalletSnapshot(form);
    } catch (error) {
      throw Error(
        "Reconnect a verified Preprod wallet: " +
          redactKoiosError(error?.message ?? "Wallet verification failed"),
      );
    }
  }
  async function verifyWalletSnapshot(form) {
    if (form.networkId !== 0)
      throw Error("Switch your wallet to Preprod. Mainnet is disabled.");
    const change = address(form.change);
    paymentKey(change);
    if (
      !Array.isArray(form.utxos) ||
      !form.utxos.length ||
      form.utxos.length > 500 ||
      !form.utxos.every((u) => typeof u === "string" && hex.test(u))
    )
      throw Error(
        "Cannot verify Preprod wallet: no valid UTxOs. Reconnect a funded Preprod wallet.",
      );
    const supplied = form.utxos.map(toMeshUtxo);
    const amount = (u) =>
      encode(u.output.amount.map((a) => [a.unit, a.quantity]).sort());
    for (const addr of new Set(supplied.map((u) => u.output.address))) {
      const live = await provider.fetchAddressUTxOs(addr);
      for (const u of supplied.filter((u) => u.output.address === addr)) {
        const match = live.find(
          (v) =>
            v.input.txHash === u.input.txHash &&
            v.input.outputIndex === u.input.outputIndex,
        );
        const reason = !match
          ? "missing reference"
          : match.output.address !== u.output.address
            ? "address mismatch"
            : amount(match) !== amount(u)
              ? "value mismatch"
              : null;
        if (!reason) continue;
        // Local diagnostics only. Never print wallet payloads or credentials.
        console.warn(
          "[AgileFi] Preprod UTxO",
          reason,
          u.input.txHash + "#" + u.input.outputIndex,
        );
        throw Error(
          "Wallet UTxOs could not be verified on Preprod. Check that your wallet is on Preprod. Wallet or indexer synchronization may still be pending.",
        );
      }
    }
    return change;
  }
  async function checkBuilt(built) {
    const selected = [
      ...built.inputs,
      ...(built.collateral?.inputs ?? []),
      ...(built.referenceInputs ?? []),
    ];
    for (const addr of new Set(selected.map((u) => u.address))) {
      const live = await provider.fetchAddressUTxOs(addr);
      if (
        selected
          .filter((u) => u.address === addr)
          .some(
            (u) =>
              !live.some(
                (v) =>
                  v.input.txHash === u.txHash &&
                  v.input.outputIndex === u.outputIndex,
              ),
          )
      )
        throw Error(
          "Selected or reference input is no longer live on Preprod. Refresh and rebuild.",
        );
    }
  }

  async function prepare(form) {
    if (pending())
      throw Error(
        "An unresolved submission exists. Recover it before building another transaction.",
      );
    prepared.clear();
    const change = await checkWallet(form);
    const chainNow = await chainTime(provider);
    if (!Number.isSafeInteger(chainNow) || chainNow <= 0)
      throw Error("Cannot read Preprod chain time.");
    const wallet = {
      getChangeAddress: async () => change,
      getUtxos: async () => form.utxos.map(toMeshUtxo),
      getNetworkId: async () => 0,
    };
    const input = {
        provider,
        wallet,
        network,
        validityUntil: chainNow + 180000,
      },
      saved = readStore(),
      { settings, account } = restore(saved, input),
      view = await state(change);
    const op = form.operation,
      owner = view.role === "Owner";
    if (
      op !== "pay" &&
      !owner &&
      !(op === "launch" && view.role === "Prospective Owner")
    )
      throw Error("Only Owner can perform this operation.");
    let built, created;
    if (op === "launch") {
      if (saved.settings || recordsIn(recordDir).length)
        throw Error(
          "Deployment or existing records found. Select a fresh unused instance ID.",
        );
      const res = await AgileFiSettings.launch(input, policy(form));
      built = res.built;
      created = {
        kind: "settings",
        params: res.settings.deployment,
        ...res.settings.ref,
        creationTxId: built.txHash,
      };
    } else if (op === "open") {
      if (!view.settingsLive || saved.account)
        throw Error("A live Settings and no prior Account are required.");
      const res = await AgileFiAccount.open(input, settings.deployment, {
        lovelace: ada(form.amount),
      });
      built = res.built;
      created = {
        kind: "account",
        params: res.account.deployment,
        ...res.account.ref,
        creationTxId: built.txHash,
      };
    } else if (op === "pay") {
      if (!view.accountLive || !view.settingsLive)
        throw Error("Account and Settings must both be live.");
      const supplier = address(form.supplier),
        amount = ada(form.amount);
      paymentCheck(
        view.role,
        view.current,
        BigInt(view.spentLovelace),
        BigInt(view.balanceLovelace),
        supplier,
        amount,
        change,
      );
      built = await account.pay(owner ? "owner" : "finance", supplier, amount);
    } else if (op === "deposit") {
      if (!view.accountLive || !view.settingsLive)
        throw Error("Account and Settings must both be live.");
      built = await account.deposit({ lovelace: ada(form.amount) });
    } else if (op === "propose") {
      if (!view.settingsLive) throw Error("Settings is closed.");
      built = (
        await settings.propose(
          policy(form),
          undefined,
          ada(form.topUp || "0", true),
        )
      ).built;
    } else if (op === "apply") {
      if (!view.settingsLive || !view.next) throw Error("No pending policy.");
      built = await settings.apply();
    } else if (op === "close-settings" || op === "close-account") {
      if (form.confirmClose !== true)
        throw Error("Explicit closure confirmation is required.");
      if (op === "close-settings" && view.settingsLive)
        built = await settings.close();
      else if (op === "close-account" && view.accountLive)
        built = await account.close(ada(form.topUp || "0", true));
      else throw Error("Contract not live.");
    } else throw Error("Unknown operation.");
    prepared.clear();
    const id = randomUUID();
    const expectedOutputs = built.outputs.map((o) => ({
      address: o.address,
      label: o.label,
      value: o.value,
    }));
    // CIP-30 distinguishes Mainnet from testnets, not Preprod from Preview.
    // Verify selected inputs against the Preprod provider before asking for a signature.
    await checkBuilt(built);
    const ledgerUntil = built.validity?.until;
    const ledgerSlot = built.validity?.invalidHereafter;
    if (
      !Number.isSafeInteger(ledgerUntil) ||
      !Number.isSafeInteger(ledgerSlot) ||
      ledgerUntil <= (await chainTime(provider)) ||
      ledgerUntil <= Date.now()
    )
      throw Error(
        "Unsigned transaction has no usable finite validity interval.",
      );
    // Verify requested intent against the evaluated unsigned output set.
    const byLabel = (label) => built.outputs.filter((o) => o.label === label);
    if (op === "pay") {
      const outs = byLabel("supplier");
      if (
        outs.length !== 1 ||
        outs[0].address !== address(form.supplier) ||
        outs[0].value.lovelace !== ada(form.amount)
      )
        throw Error("Unsigned payment does not match requested intent.");
    }
    if (
      op === "open" &&
      (byLabel("account").length !== 1 ||
        byLabel("account")[0].value.lovelace !== ada(form.amount))
    )
      throw Error("Unsigned Account output does not match requested amount.");
    const payerKey = paymentKey(change);
    if (!built.signers.keyHashes.includes(payerKey))
      throw Error(
        "Unsigned transaction does not require the connected payment key.",
      );
    const amountLovelace = ["open", "deposit", "pay"].includes(op)
      ? String(ada(form.amount))
      : undefined;
    const supplierAddress = op === "pay" ? address(form.supplier) : undefined;
    const preview = {
      id,
      txId: built.txHash,
      cbor: built.tx,
      feeLovelace: String(built.fee),
      operation: op,
      actor: view.role,
      created,
      expectedOutputs,
      amountLovelace,
      supplierAddress,
      validity: built.validity,
      expiresAt: Math.min(Date.now() + 120000, ledgerUntil),
    };
    const dryPath = createTransactionRecord({
      recordsRoot,
      network,
      instanceId,
      operation:
        op === "pay"
          ? owner
            ? "PayAsOwner"
            : "PayAsFinance"
          : operationNames[op],
      slug: op === "pay" ? view.role.toLowerCase() + "-payment" : op,
      actor: { role: view.role },
      provider: "koios",
      mode: "dry-run",
      status: "DRY_RUN_SUCCESS",
      transaction: {
        id: built.txHash,
        feeLovelace: String(built.fee),
        amountLovelace,
        supplierAddress,
        expectedOutputs,
        validity: built.validity,
      },
    });
    preview.dryRunId = readTransactionRecord(dryPath).recordId;
    prepared.set(id, {
      built,
      preview,
      created,
      change,
      expires: preview.expiresAt,
    });
    return preview;
  }
  async function verifyPending() {
    const p = pending();
    if (!p) return { status: "NONE" };
    // An unknown result is never resubmitted. Confirm via indexed transaction outputs.
    let outputs, info;
    try {
      info = await provider.fetchTxInfo(p.txId);
      outputs = await provider.fetchUTxOs(p.txId);
    } catch {
      return { status: "UNKNOWN", txId: p.txId };
    }
    if (
      !outputs?.length ||
      info?.hash !== p.txId ||
      String(info.fees) !== p.feeLovelace ||
      info.validContract !== true
    )
      return { status: "UNKNOWN", txId: p.txId };
    if (
      p.created &&
      !outputs.some(
        (u) =>
          u.output.address === p.created.address &&
          u.output.amount.some(
            (a) => a.unit === p.created.unit && a.quantity === "1",
          ),
      )
    )
      throw Error("Creation transaction does not contain the expected NFT.");
    // Require expected normal outputs (collateral return alone is not confirmation).
    if (
      p.outputs?.some(
        (ref) =>
          !outputs.some(
            (u) =>
              u.input.outputIndex === ref.index &&
              u.output.address === ref.address &&
              encode(
                u.output.amount.map((a) => [a.unit, a.quantity]).sort(),
              ) === encode(ref.amount),
          ),
      )
    )
      return { status: "UNKNOWN", txId: p.txId };
    // Wait for the indexer to expose the new state, not merely the transaction ID.
    for (const ref of p.outputs ?? []) {
      if (ref.address.startsWith("addr_test1w")) {
        const live = await provider.fetchAddressUTxOs(ref.address);
        if (
          !live.some(
            (u) =>
              u.input.txHash === p.txId && u.input.outputIndex === ref.index,
          )
        )
          return { status: "UNKNOWN", txId: p.txId };
      }
    }
    const saved = readStore();
    if (
      p.operation === "close-settings" &&
      (await live(restore(saved).settings))
    )
      return { status: "UNKNOWN", txId: p.txId };
    if (p.operation === "close-account" && (await live(restore(saved).account)))
      return { status: "UNKNOWN", txId: p.txId };
    if (p.created) {
      const { kind, params, creationTxId } = p.created;
      const temp = storePath + "." + randomUUID();
      if (kind === "settings")
        saveAgileFiSettingsDeployment(
          temp,
          readonlyInput,
          params,
          creationTxId,
        );
      else
        saveAgileFiDeployment(temp, readonlyInput, params, {
          settings: readStore().settings.creationTxId,
          account: creationTxId,
        });
      chmodSync(temp, 0o644);
      renameSync(temp, storePath);
    }
    const recordPath = recordFor(p);
    if (readTransactionRecord(recordPath).status !== "CONFIRMED")
      updateTransactionRecord(recordPath, "CONFIRMED", {
        relatedDryRunId: p.dryRunId,
        stage: "indexed-confirmation",
        transaction: {
          confirmedFeeLovelace: String(info.fees),
          block: info.block ?? null,
          validContract: true,
        },
      });
    setPending(null);
    return { status: "CONFIRMED", txId: p.txId };
  }
  async function revalidate(form) {
    if (pending()) throw Error("Recover the unresolved transaction first.");
    const item = prepared.get(form.id);
    try {
      if (!item || Date.now() >= item.expires)
        throw Error("Transaction preview expired. Build it again.");
      const change = await checkWallet(form);
      if (change !== item.change)
        throw Error("Wallet identity changed. Refresh and rebuild.");
      const current = await state(change);
      if (current.role !== item.preview.actor)
        throw Error("Wallet authorization changed. Refresh and rebuild.");
      await checkBuilt(item.built);
      if (
        (await chainTime(provider)) >= item.preview.validity.until ||
        Date.now() >= item.expires
      )
        throw Error("Transaction validity expired. Build it again.");
      if (prepared.get(form.id) !== item)
        throw Error("Transaction preview was invalidated. Build it again.");
      return item;
    } catch (error) {
      prepared.delete(form.id);
      throw error;
    }
  }
  async function submit(form) {
    const item = await revalidate(form);
    if (typeof form.witness !== "string" || !hex.test(form.witness))
      throw Error("Invalid wallet witness.");
    await item.built.addWitnesses(form.witness);
    if (!item.built.signedTx)
      throw Error("Required wallet signatures are missing.");
    if (Date.now() >= item.expires || prepared.get(form.id) !== item) {
      prepared.delete(form.id);
      throw Error("Transaction preview expired.");
    }
    prepared.delete(form.id);
    // Persist before broadcast; never retry, even if provider response is lost.
    const { preview, built, created } = item;
    const outputs = built.outputs.map((o, index) => {
      const u = o.utxo ?? o;
      const mesh = toMeshUtxo(u);
      return {
        index,
        address: mesh.output.address,
        amount: mesh.output.amount.map((a) => [a.unit, a.quantity]).sort(),
      };
    });
    const p = {
      validity: preview.validity,
      txId: preview.txId,
      operation: preview.operation,
      actor: preview.actor,
      feeLovelace: preview.feeLovelace,
      created,
      outputs,
      amountLovelace: preview.amountLovelace,
      supplierAddress: preview.supplierAddress,
      dryRunId: preview.dryRunId,
      status: "SUBMITTING",
      at: new Date().toISOString(),
    };
    setPending(p);
    const recordPath = recordFor(p);
    try {
      await built.submit();
    } catch {
      updateTransactionRecord(recordPath, "TIMEOUT", {
        relatedDryRunId: p.dryRunId,
        stage: "submission",
        note: "Submission outcome unknown; do not retry.",
      });
      return { status: "UNKNOWN", txId: p.txId };
    }
    updateTransactionRecord(recordPath, "SUBMITTED", {
      relatedDryRunId: p.dryRunId,
      stage: "submission",
    });
    return { status: "SUBMITTED", txId: p.txId };
  }
  async function dispatch(route, body) {
    if (route === "historical")
      return {
        instanceId: "AGILEFI001",
        closed: true,
        history: recordsIn(
          join(
            root,
            "agilefi-records",
            "preprod",
            "AGILEFI001",
            "transactions",
          ),
        ).map(historyRow),
      };
    if (route === "state") {
      prepared.clear();
      if (!body.change) return state(null);
      await checkWallet(body);
      return state(body.change);
    }
    if (route === "verify") {
      if (!hash.test(body.txId)) throw Error("Invalid transaction ID.");
      const source =
        body.historical === true
          ? join(root, "agilefi-records", network, "AGILEFI001", "transactions")
          : recordDir;
      const record = recordsIn(source).find(
        (r) => r.transaction?.id === body.txId,
      );
      if (!record) throw Error("Record not found.");
      const info = await provider.fetchTxInfo(body.txId);
      if (
        info.hash !== body.txId ||
        info.validContract !== true ||
        String(info.fees) !== String(record.transaction.feeLovelace)
      )
        throw Error(
          "Indexed transaction does not match the expected successful record.",
        );
      return {
        status: "VERIFIED",
        txId: body.txId,
        block: info.block ?? null,
        feeLovelace: String(info.fees),
      };
    }
    if (busy) throw Error("Another operation is running.");
    busy = true;
    try {
      if (route === "prepare") return await prepare(body);
      if (route === "preflight") {
        await revalidate(body);
        return { status: "READY" };
      }
      if (route === "submit") return await submit(body);
      if (route === "recover") return await verifyPending();
      throw Error("Unknown API route.");
    } finally {
      busy = false;
    }
  }
  return async (req, res, next) => {
    if (!req.url?.startsWith("/api/agilefi/")) return next();
    const send = (code, value) => {
      res.writeHead(code, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(encode(value));
    };
    try {
      if (
        req.method !== "POST" ||
        req.headers.origin !== "http://" + req.headers.host ||
        !/^localhost:\d+$|^127\.0\.0\.1:\d+$/.test(req.headers.host ?? "") ||
        !req.headers["content-type"]?.startsWith("application/json")
      )
        return send(403, { error: "Use the local AgileFi application." });
      let body = "";
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 2_000_000) throw Error("Request too large.");
      }
      const route = req.url.split("?")[0].slice("/api/agilefi/".length);
      const payload = JSON.parse(body || "{}");
      const fields = {
        state: ["change", "networkId", "utxos"],
        preflight: ["id", "change", "networkId", "utxos"],
        historical: [],
        verify: ["txId", "historical"],
        prepare: [
          "operation",
          "amount",
          "supplier",
          "finance",
          "suppliers",
          "budget",
          "topUp",
          "confirmClose",
          "networkId",
          "change",
          "utxos",
        ],
        submit: ["id", "witness", "change", "networkId", "utxos"],
        recover: [],
      };
      if (
        !fields[route] ||
        !payload ||
        Array.isArray(payload) ||
        Object.keys(payload).some((k) => !fields[route].includes(k))
      )
        throw Error("Unexpected request fields.");
      send(200, await dispatch(route, payload));
    } catch (error) {
      send(400, {
        error: redactKoiosError(error?.message ?? "Operation failed").slice(
          0,
          1000,
        ),
      });
    }
  };
}

import {
  decodeWalletBalance,
  walletSnapshot,
} from "../../frontend/src/wallet-session.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MeshWallet,
  core,
  toMeshUtxo,
  DEFAULT_PROTOCOL_PARAMETERS,
  DEFAULT_V1_COST_MODEL_LIST,
  DEFAULT_V2_COST_MODEL_LIST,
  DEFAULT_V3_COST_MODEL_LIST,
} from "@meshsdk/core";
import {
  ada,
  decodePolicy,
  paymentCheck,
  createFrontendApi,
} from "./frontend-api.mjs";
import { encodeAgileFiPolicy } from "../dist/agilefi.js";

test("exact decimal, budget and supplier restrictions", () => {
  assert.equal(ada("1.000001"), 1000001n);
  assert.throws(() => ada("0.0000001"));
  assert.throws(() => ada("0"));
  const p = { suppliers: ["supplier"], budgetLovelace: "30000000" };
  paymentCheck(
    "Finance",
    p,
    25000000n,
    75000000n,
    "supplier",
    5000000n,
    "payer",
  );
  assert.throws(
    () =>
      paymentCheck(
        "Finance",
        p,
        25000000n,
        75000000n,
        "supplier",
        6000000n,
        "payer",
      ),
    /budget/,
  );
  assert.throws(
    () =>
      paymentCheck(
        "Unauthorized",
        p,
        0n,
        75000000n,
        "supplier",
        1000000n,
        "payer",
      ),
    /authorized/,
  );
  assert.throws(
    () =>
      paymentCheck("Owner", p, 0n, 75000000n, "supplier", 1000000n, "supplier"),
    /change/,
  );
  assert.throws(
    () => paymentCheck("Owner", p, 0n, 75000000n, "other", 1000000n, "payer"),
    /allowlist/,
  );
});
test("CIP-30 full lifecycle through API, signatures and restart recovery", async () => {
  const runtime = mkdtempSync(join(tmpdir(), "agilefi-ui-"));
  let utxos = [],
    submitted = 0,
    now = Math.floor(Date.now() / 1000);
  const history = new Map();
  let txPreview,
    deferConfirmation = false,
    delayedSigned;
  const provider = {
    fetchAddressUTxOs: async (a, unit) =>
      utxos.filter(
        (u) =>
          u.output.address === a &&
          (!unit || u.output.amount.some((v) => v.unit === unit)),
      ),
    fetchUTxOs: async (id) => history.get(id)?.outputs ?? [],
    fetchTxInfo: async (id) => history.get(id)?.info,
    fetchProtocolParameters: async () => DEFAULT_PROTOCOL_PARAMETERS,
    fetchCostModels: async () => [
      DEFAULT_V1_COST_MODEL_LIST,
      DEFAULT_V2_COST_MODEL_LIST,
      DEFAULT_V3_COST_MODEL_LIST,
    ],
    get: async () => ({ time: now }),
    submitTx: async (signed) => {
      submitted++;
      if (deferConfirmation) {
        delayedSigned = signed;
        throw Error("Simulated lost provider response");
      }
      return applySigned(signed);
    },
  };
  const applySigned = (signed) => {
    const tx = core.deserializeTx(signed);
    const id = tx.getId();
    const body = tx.body();
    const outputs = body.outputs().map((out, outputIndex) =>
      toMeshUtxo(
        core.fromTxUnspentOutput(
          core.toTxUnspentOutput({
            input: { txHash: id, outputIndex },
            output: {
              address: out.address().toBech32(),
              amount: [
                { unit: "lovelace", quantity: String(out.amount().coin()) },
                ...Array.from(out.amount().multiasset() ?? [], ([u, q]) => ({
                  unit: u,
                  quantity: String(q),
                })),
              ],
              ...(out.datum()?.asInlineData()
                ? { plutusData: out.datum().asInlineData().toCbor() }
                : {}),
            },
          }),
        ),
      ),
    );
    const inputs = body.inputs().values();
    utxos = utxos.filter(
      (u) =>
        !inputs.some(
          (i) =>
            i.transactionId() === u.input.txHash &&
            Number(i.index()) === u.input.outputIndex,
        ),
    );
    utxos.push(...outputs);
    history.set(id, {
      outputs,
      info: { hash: id, fees: txPreview.feeLovelace, validContract: true },
    });
    return id;
  };
  const wallet = async () => {
    const w = new MeshWallet({
      networkId: 0,
      fetcher: provider,
      submitter: provider,
      key: { type: "mnemonic", words: MeshWallet.brew() },
    });
    await w.init();
    return w;
  };
  const owner = await wallet(),
    finance = await wallet(),
    supplier = await wallet();
  const ownerAddress = await owner.getChangeAddress(),
    financeAddress = await finance.getChangeAddress(),
    supplierAddress = await supplier.getChangeAddress();
  for (const [i, a] of [ownerAddress, financeAddress].entries())
    for (const [outputIndex, amount] of [
      "10000000",
      "1000000000",
      "10000000000",
    ].entries())
      utxos.push({
        input: { txHash: String(i + 1).repeat(64), outputIndex },
        output: {
          address: a,
          amount: [{ unit: "lovelace", quantity: amount }],
        },
      });
  const pol = encodeAgileFiPolicy({
    financeKeyHash: null,
    suppliers: [supplierAddress],
    budgetLovelace: 30000000n,
  });
  assert.deepEqual(decodePolicy(pol).suppliers, [supplierAddress]);
  let middleware = createFrontendApi({
    provider,
    runtime,
    recordsRoot: join(runtime, "records"),
  });
  const server = createServer((req, res) =>
    middleware(req, res, () => res.end("404")),
  );
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = "http://127.0.0.1:" + server.address().port;
  const call = async (route, body = {}) => {
    const r = await fetch(origin + "/api/agilefi/" + route, {
      method: "POST",
      headers: { origin, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await r.json();
    if (!r.ok) throw Error(data.error);
    return data;
  };
  const snapshot = async (w) => ({
    change: core.deserializeAddress(await w.getChangeAddress()).toBytes(),
    networkId: 0,
    utxos: utxos
      .filter(
        (u) =>
          u.output.address === ownerAddress ||
          u.output.address === financeAddress,
      )
      .filter(
        (u) =>
          u.output.address === (w === owner ? ownerAddress : financeAddress),
      )
      .map((u) => core.toTxUnspentOutput(u).toCbor()),
  });
  const prepare = async (w, form) => {
    const p = await call("prepare", { ...form, ...(await snapshot(w)) });
    assert(Number.isSafeInteger(p.validity.invalidHereafter));
    assert.equal(
      Number(core.deserializeTx(p.cbor).body().ttl()),
      p.validity.invalidHereafter,
    );
    return p;
  };
  const submit = async (w, body) =>
    call("submit", { ...body, ...(await snapshot(w)) });
  const stateOf = async (w) => call("state", await snapshot(w));
  try {
    const historical = (await call("historical")).history;
    assert.equal(historical.length, 15);
    assert.equal(historical.filter((r) => r.status === "CONFIRMED").length, 10);
    assert.equal(
      historical.filter((r) => r.status === "REJECTED" && r.rejectionReason)
        .length,
      5,
    );
    assert.equal(
      historical.find((r) => r.testId === "PP-01").amountLovelace,
      "5000000",
    );
    assert.equal(
      historical.find((r) => r.testId === "PP-02").amountLovelace,
      "100000000",
    );
    assert.equal(
      historical.find((r) => r.testId === "PP-15").amountLovelace,
      "45000000",
    );
    assert.equal((await stateOf(owner)).role, "Prospective Owner");
    assert.equal((await stateOf(finance)).role, "Prospective Owner");
    assert.equal((await call("state")).role, "Disconnected");
    await assert.rejects(
      call("state", { ...(await snapshot(owner)), networkId: 1 }),
      /Mainnet/,
    );
    const wrong = await snapshot(owner);
    wrong.utxos = [
      core
        .toTxUnspentOutput({
          ...utxos[0],
          input: { txHash: "f".repeat(64), outputIndex: 0 },
        })
        .toCbor(),
    ];
    await assert.rejects(call("state", wrong), /verified on Preprod/);
    const launchForm = {
      operation: "launch",
      finance: financeAddress,
      suppliers: supplierAddress,
      budget: "30",
    };
    await assert.rejects(
      prepare(owner, {
        ...launchForm,
        finance: financeAddress + "\n" + financeAddress,
      }),
      /one Finance payment address/,
    );
    txPreview = await prepare(owner, launchForm);
    assert.equal(submitted, 0);
    await assert.rejects(
      call("preflight", { id: txPreview.id, ...(await snapshot(finance)) }),
      /identity changed/,
    );
    await assert.rejects(
      call("preflight", { id: txPreview.id, ...(await snapshot(owner)) }),
      /expired/,
    );
    txPreview = await prepare(owner, launchForm);
    const prevNow = now;
    now = Math.ceil(txPreview.validity.until / 1000);
    await assert.rejects(
      call("preflight", { id: txPreview.id, ...(await snapshot(owner)) }),
      /validity expired/,
    );
    now = prevNow;
    txPreview = await prepare(owner, launchForm);
    await assert.rejects(
      call("state", { ...(await snapshot(owner)), networkId: 1 }),
      /Mainnet/,
    );
    await assert.rejects(
      call("preflight", { id: txPreview.id, ...(await snapshot(owner)) }),
      /expired/,
    );
    txPreview = await prepare(owner, launchForm);
    assert.equal(
      (
        await call("preflight", {
          id: txPreview.id,
          ...(await snapshot(owner)),
        })
      ).status,
      "READY",
    );
    // A valid witness must not bypass a changed network at submission.
    const staleWitness = await owner.signTx(txPreview.cbor, true, false);
    await assert.rejects(
      call("submit", {
        id: txPreview.id,
        witness: staleWitness,
        ...(await snapshot(owner)),
        networkId: 1,
      }),
      /Mainnet/,
    );
    assert.equal(submitted, 0);
    await assert.rejects(
      call("preflight", { id: txPreview.id, ...(await snapshot(owner)) }),
      /expired/,
    );
    txPreview = await prepare(owner, launchForm);
    const witness = await owner.signTx(txPreview.cbor, true, false);
    deferConfirmation = true;
    assert.equal(
      (await submit(owner, { id: txPreview.id, witness })).status,
      "UNKNOWN",
    );
    assert.equal((await call("state", {})).pending.status, "TIMEOUT");
    assert.equal((await call("recover")).status, "UNKNOWN");
    await assert.rejects(
      submit(owner, { id: txPreview.id, witness }),
      /Recover/,
    );
    await assert.rejects(
      prepare(owner, {
        operation: "launch",
        finance: financeAddress,
        suppliers: supplierAddress,
        budget: "30",
      }),
      /unresolved/,
    );
    deferConfirmation = false;
    applySigned(delayedSigned);
    middleware = createFrontendApi({
      provider,
      runtime,
      recordsRoot: join(runtime, "records"),
    });
    assert.equal((await call("recover")).status, "CONFIRMED");
    assert.equal(submitted, 1);
    assert.equal((await stateOf(finance)).role, "Finance");
    txPreview = await prepare(owner, { operation: "open", amount: "100" });
    assert.equal(
      (
        await submit(owner, {
          id: txPreview.id,
          witness: await owner.signTx(txPreview.cbor, true, false),
        })
      ).status,
      "SUBMITTED",
    );
    const outstanding = (await call("state", {})).pending;
    assert.equal(outstanding.status, "SUBMITTED");
    assert.equal(outstanding.txId, txPreview.txId);
    assert.ok(Number.isFinite(Date.parse(outstanding.at)));
    assert.equal((await call("recover")).status, "CONFIRMED");
    assert.equal((await stateOf(owner)).balanceLovelace, "100000000");
    await assert.rejects(
      prepare(finance, {
        operation: "pay",
        amount: "50",
        supplier: supplierAddress,
      }),
      /budget/,
    );
    txPreview = await prepare(finance, {
      operation: "pay",
      amount: "10",
      supplier: supplierAddress,
    });
    assert.equal(
      (
        await submit(finance, {
          id: txPreview.id,
          witness: await finance.signTx(txPreview.cbor, true, false),
        })
      ).status,
      "SUBMITTED",
    );
    assert.equal((await call("recover")).status, "CONFIRMED");
    const state = await stateOf(finance);
    assert.equal(state.balanceLovelace, "90000000");
    assert.equal(state.spentLovelace, "10000000");
    assert.equal(
      state.history.filter((r) => r.status === "CONFIRMED").length,
      3,
    );
    assert.equal(submitted, 3);
    const execute = async (w, form) => {
      txPreview = await prepare(w, form);
      assert.equal(
        (
          await submit(w, {
            id: txPreview.id,
            witness: await w.signTx(txPreview.cbor, true, false),
          })
        ).status,
        "SUBMITTED",
      );
      assert.equal((await call("recover")).status, "CONFIRMED");
    };
    await execute(owner, {
      operation: "pay",
      amount: "50",
      supplier: supplierAddress,
    });
    await execute(owner, { operation: "deposit", amount: "20" });
    await execute(owner, {
      operation: "propose",
      finance: "",
      suppliers: supplierAddress,
      budget: "30",
    });
    let after = await stateOf(finance);
    assert.equal(after.role, "Finance");
    assert.equal(after.next.financeKeyHash, null);
    assert.equal(after.spentLovelace, "10000000");
    now = Math.ceil(after.applyAfter / 1000) + 1;
    await execute(owner, { operation: "apply" });
    after = await stateOf(finance);
    assert.equal(after.role, "Unauthorized");
    assert.equal(after.current.financeKeyHash, null);
    assert.equal(after.next, null);
    await assert.rejects(
      prepare(finance, {
        operation: "pay",
        amount: "1",
        supplier: supplierAddress,
      }),
      /authorized/,
    );
    await assert.rejects(
      prepare(owner, { operation: "close-settings" }),
      /confirmation/,
    );
    await execute(owner, { operation: "close-settings", confirmClose: true });
    await execute(owner, { operation: "close-account", confirmClose: true });
    after = await stateOf(owner);
    assert.equal(after.settingsLive, false);
    assert.equal(after.accountLive, false);
    assert.equal(
      after.history.filter((r) => r.status === "CONFIRMED").length,
      9,
    );
    assert.equal(
      after.history.filter((r) => r.status === "DRY_RUN_SUCCESS").length,
      13,
    );
    assert.equal(submitted, 9);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(runtime, { recursive: true, force: true });
  }
});

test("browser wallet refresh opens a fresh connector and fails on account/network drift", async () => {
  let currentNet = 0,
    currentAddress = "owner",
    calls = 0;
  const entry = {
    enable: async () => {
      calls++;
      const net = currentNet,
        addr = currentAddress;
      return {
        getNetworkId: async () => net,
        getChangeAddress: async () => addr,
        getUtxos: async () => ["fixture"],
      };
    },
  };
  assert.equal((await walletSnapshot(entry)).change, "owner");
  currentNet = 1;
  await assert.rejects(walletSnapshot(entry, "owner"), /Mainnet/);
  currentNet = 0;
  currentAddress = "finance";
  await assert.rejects(walletSnapshot(entry, "owner"), /identity/);
  assert.equal((await walletSnapshot(entry)).change, "finance");
  assert.equal(calls, 4);
  let count = 0;
  await assert.rejects(
    walletSnapshot({
      enable: async () => ({
        getNetworkId: async () => (count++ === 0 ? 0 : 1),
        getChangeAddress: async () => "owner",
        getUtxos: async () => ["fixture"],
      }),
    }),
    /network changed/,
  );
  await assert.rejects(
    walletSnapshot({
      enable: async () => ({
        getNetworkId: async () => 0,
        getChangeAddress: async () => "owner",
        getUtxos: async () => [],
      }),
    }),
    /funded Preprod/,
  );
});

test("CIP-30 wallet balance decodes exact coin and multiasset Values without rounding", () => {
  assert.equal(decodeWalletBalance("00"), "0");
  assert.equal(decodeWalletBalance("1b000000012e84db75"), String(0x12e84db75n));
  assert.equal(
    decodeWalletBalance("1bffffffffffffffff"),
    "18446744073709551615",
  );
  assert.equal(decodeWalletBalance("821a000f4240a0"), "1000000");
  const assets = "a1581c" + "ab".repeat(28) + "a1410102";
  assert.equal(decodeWalletBalance("821a000f4240" + assets), "1000000");
  assert.equal(decodeWalletBalance("9f1a000f4240" + assets + "ff"), "1000000");
  for (const malformed of [
    "",
    "xyz",
    "20",
    "18",
    "8201",
    "8201a1",
    "8201f6",
    "0102",
    "8301a000",
    "9f01a0",
  ])
    assert.equal(decodeWalletBalance(malformed), null);
});

test("CIP-30 balance refresh is optional and identity is revalidated after reading", async () => {
  let balance = "01",
    address = "owner";
  const entry = {
    enable: async () => ({
      getNetworkId: async () => 0,
      getChangeAddress: async () => address,
      getUtxos: async () => ["fixture"],
      getBalance: async () => balance,
    }),
  };
  assert.equal(
    (await walletSnapshot(entry, "owner", true)).balanceLovelace,
    "1",
  );
  balance = "02";
  assert.equal(
    (await walletSnapshot(entry, "owner", true)).balanceLovelace,
    "2",
  );
  balance = "bad";
  assert.equal(
    (await walletSnapshot(entry, "owner", true)).balanceLovelace,
    null,
  );
  assert.equal((await walletSnapshot(entry, "owner")).balanceLovelace, null);
  const unavailable = {
    enable: async () => ({
      ...(await entry.enable()),
      getBalance: async () => {
        throw Error("Unavailable");
      },
    }),
  };
  assert.equal(
    (await walletSnapshot(unavailable, "owner", true)).balanceLovelace,
    null,
  );
  const drift = {
    enable: async () => ({
      ...(await entry.enable()),
      getBalance: async () => {
        address = "finance";
        return "03";
      },
    }),
  };
  await assert.rejects(walletSnapshot(drift, "owner", true), /identity/);
});

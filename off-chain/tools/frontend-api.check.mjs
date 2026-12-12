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
  const prepare = async (w, form) =>
    call("prepare", {
      ...form,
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
  try {
    assert.equal((await call("historical")).history.length, 15);
    txPreview = await prepare(owner, {
      operation: "launch",
      finance: financeAddress,
      suppliers: supplierAddress,
      budget: "30",
    });
    assert.equal(submitted, 0);
    await assert.rejects(
      call("prepare", {
        operation: "launch",
        networkId: 1,
        change: ownerAddress,
        utxos: [],
      }),
      /Preprod/,
    );
    const witness = await owner.signTx(txPreview.cbor, true, false);
    deferConfirmation = true;
    assert.equal(
      (await call("submit", { id: txPreview.id, witness })).status,
      "UNKNOWN",
    );
    assert.equal((await call("recover")).status, "UNKNOWN");
    await assert.rejects(
      call("submit", { id: txPreview.id, witness }),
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
    assert.equal(
      (await call("state", { change: financeAddress })).role,
      "Finance",
    );
    txPreview = await prepare(owner, { operation: "open", amount: "100" });
    assert.equal(
      (
        await call("submit", {
          id: txPreview.id,
          witness: await owner.signTx(txPreview.cbor, true, false),
        })
      ).status,
      "SUBMITTED",
    );
    assert.equal((await call("recover")).status, "CONFIRMED");
    assert.equal(
      (await call("state", { change: ownerAddress })).balanceLovelace,
      "100000000",
    );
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
        await call("submit", {
          id: txPreview.id,
          witness: await finance.signTx(txPreview.cbor, true, false),
        })
      ).status,
      "SUBMITTED",
    );
    assert.equal((await call("recover")).status, "CONFIRMED");
    const state = await call("state", { change: financeAddress });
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
          await call("submit", {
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
    let after = await call("state", { change: financeAddress });
    assert.equal(after.role, "Finance");
    assert.equal(after.next.financeKeyHash, null);
    assert.equal(after.spentLovelace, "10000000");
    now = Math.ceil(after.applyAfter / 1000) + 1;
    await execute(owner, { operation: "apply" });
    after = await call("state", { change: financeAddress });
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
    after = await call("state", { change: ownerAddress });
    assert.equal(after.settingsLive, false);
    assert.equal(after.accountLive, false);
    assert.equal(
      after.history.filter((r) => r.status === "CONFIRMED").length,
      9,
    );
    assert.equal(
      after.history.filter((r) => r.status === "DRY_RUN_SUCCESS").length,
      9,
    );
    assert.equal(submitted, 9);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    rmSync(runtime, { recursive: true, force: true });
  }
});

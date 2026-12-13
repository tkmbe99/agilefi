import assert from "node:assert/strict";
import { join } from "node:path";
import { assertUnusedLocalId, definitions, snapshot, assertBaseline, classifyRejection, normalized } from "./common.mjs";
import { createHarness, deployFresh } from "./deployment.mjs";
import { startEvidence } from "./evidence-case.mjs";

export async function runBudgetCase(testId, filename, args = process.argv.slice(2), context = null) {
  const definition = definitions[testId];
  assert.ok(definition, "Missing case definition");
  if (args.includes("--help")) {
    console.log(`Usage: node tests/security/${filename} [--local-evaluator]`);
    return 0;
  }
  assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--local-evaluator"),
    "Unknown arguments");
  const mode = context?.mode ?? (args.length ? "local-evaluator" : "yaci-devnet");
  const e = startEvidence(mode, testId, definition, { instanceId: context?.instanceId });
  let stage = "isolation";
  let status = "INCONCLUSIVE";
  let negative = { stage: null, outcome: "NOT_RUN", signed: false, submitted: false, confirmed: false };
  let positive = { outcome: "NOT_RUN", submitted: false, confirmed: false };
  let collateral = { negative: "not assessed", positive: "not assessed" };
  let failure = null;
  try {
    (context?.assertUnused ?? assertUnusedLocalId)();
    stage = "environment";
    const harness = context ? await context.createHarness(e) : await createHarness(mode);
    stage = "deployment";
    const deployment = await deployFresh(harness, join(e.dir, testId), definition,
      (step, txId) => e.save("setup-" + step + "-attempt.json", { txId, submissionStatus: "attempting" }),
      context ? (step, planned) => {e.save("setup-"+step+"-planned.json",planned);harness.recordPlan?.(step,planned);} : undefined);
    e.save("setup.json", { settings: deployment.settingsCreation, account: deployment.accountCreation });
    stage = "setup-baseline";
    const opening = await snapshot(harness, deployment);
    e.save("setup/opening.json", opening);
    assertBaseline(opening, harness, deployment.policyData, {
      ...definition, initialTreasuryLovelace: definition.openingTreasuryLovelace ?? definition.initialTreasuryLovelace,
      initialFinanceSpentLovelace: "0",
    });
    let setupState = opening;
    for (const [index, raw] of (definition.setupPaymentsLovelace ?? []).entries()) {
      stage = "setup-payment-" + (index + 1);
      const prefix = "setup/payment-" + (index + 1);
      const amount = BigInt(raw);
      e.save(prefix + "/before.json", setupState);
      const payment = await deployment.financeAccount.pay("finance", harness.actors.supplier.address, amount);
      e.save(prefix + "/build.json", { txId: payment.txHash, amountLovelace: raw, feeLovelace: payment.fee, collateral: payment.collateral ?? null });
      const committed = await harness.commit(payment, txId => e.save(prefix + "/attempt.json",
        { txId, submissionStatus: "attempting" }));
      e.save(prefix + "/submission.json", committed);
      const next = await snapshot(harness, deployment);
      e.save(prefix + "/after.json", next);
      const check = verifyPayment(setupState, next, payment, amount);
      e.save(prefix + "/reconciliation.json", { status: "PASS", feeLovelace: check.fee, collateral: check.collateral });
      setupState = next;
    }
    stage = "baseline";
    const before = await snapshot(harness, deployment);
    e.save("before/state.json", before);
    assertBaseline(before, harness, deployment.policyData, definition);
    assert.deepEqual(before, setupState);
    assert.equal(BigInt(definition.budgetLovelace) - BigInt(before.account.financeSpent), BigInt(definition.controlAmountLovelace));
    assert.ok(BigInt(definition.rejectedAmountLovelace) > BigInt(definition.controlAmountLovelace));

    stage = "negative";
    let rejection;
    try {
      await deployment.financeAccount.pay("finance", harness.actors.supplier.address,
        BigInt(definition.rejectedAmountLovelace));
    } catch (err) { rejection = err; }
    negative = { ...negative, ...classifyRejection(rejection, deployment.account.ref.policyId) };
    e.save("negative/response.json", { ...negative, causeVerified: null, causeAssessment: "pending" });

    stage = "negative-reconciliation";
    const after = await snapshot(harness, deployment);
    e.save("after/state.json", after);
    if (JSON.stringify(after) !== JSON.stringify(before)) {
      status = "FAIL";
      throw new Error("Unexpected state change after negative evaluation");
    }
    collateral.negative = "all configured wallet UTxOs unchanged; no signing or submission";
    if (negative.outcome === "ACCEPTED") {
      status = "FAIL";
      throw new Error("Above-budget evaluation unexpectedly succeeded");
    }

    stage = "positive-control";
    const control = await deployment.financeAccount.pay("finance", harness.actors.supplier.address,
      BigInt(definition.controlAmountLovelace));
    // The paired control uses the same signer, supplier, UTxO and policy.
    // Only the amount varies. No negative transaction can be submitted here.
    positive = { outcome: "BUILT", stage: "script evaluation", submitted: false, confirmed: false, txId: control.txHash };
    e.save("positive-control/before.json", after);
    e.save("positive-control/build.json", { ...positive, feeLovelace: control.fee,
      collateral: control.collateral ?? null });

    if (mode === "preprod" && !negative.spendingFailure) throw new Error("No verified script rejection; control will not be submitted");
    stage = "positive-control-commit";
    const committed = await harness.commit(control, txId => e.save("positive-control/attempt.json",
      { txId, submissionStatus: "attempting" }));
    positive = { ...positive, ...committed, outcome: committed.confirmed ? "CONFIRMED" : "SIMULATED",
      stage: committed.confirmed ? "indexed ledger confirmation" : "script evaluation" };
    e.save("positive-control/submission.json", positive);
    stage = "positive-control-reconciliation";
    const final = await snapshot(harness, deployment);
    e.save("positive-control/after.json", final);
    const { fee, collateral: controlCollateral } = verifyPayment(before, final, control, BigInt(definition.controlAmountLovelace));
    collateral.positive = controlCollateral;
    positive.feeLovelace = fee.toString();
    positive.reconciled = true;
    if (negative.spendingFailure) {
      negative.causeVerified = true;
      negative.causeEvidence = `Verified baseline and identical policy/signer/supplier; ${definition.rejectedAmountLovelace} lovelace failed the sole spending-script evaluation while the exact remaining ${definition.controlAmountLovelace} lovelace boundary passed. The error identifies the Account script. No budget-specific trace is emitted; the policy cause is established by the paired boundary test.`;
      status = "PASS";
    }
    stage = "complete";
  } catch (err) {
    if (err?.code === "ERR_ASSERTION" && ["negative-reconciliation", "positive-control-reconciliation"].includes(stage)) status = "FAIL";
    // Errors can include SDK internals. Emit only controlled status information.
    failure = { at: stage, name: err?.name ?? "Error",
      reason: stage === "environment" ? "Local Yaci unavailable or configuration invalid"
        : err?.code === "ERR_ASSERTION" ? "State or isolation assertion failed"
        : ["negative", "negative-reconciliation"].includes(stage) ? "Negative result could not be verified"
        : "Test interrupted; inspect partial evidence" };
    if (stage === "positive-control-commit" && ["yaci-devnet","preprod"].includes(mode)) { positive.outcome = "SUBMISSION_UNCERTAIN"; positive.submitted = null; }
  }
  e.save("negative/assessment.json", negative);
  const result = e.finish({ testId, status, stage, negative, positive, collateral, failure,
    nodeRejectionVerified: false, ledgerConfirmationVerified: ["yaci-devnet","preprod"].includes(mode) && positive.confirmed === true });
  console.log(JSON.stringify(result, null, 2));
  return result.status === "PASS" ? 0 : result.status === "FAIL" ? 1 : 2;
}

export function verifyPayment(before, final, control, amount, payer = "finance", delegated = true) {
    assert.equal(BigInt(final.account.funds.lovelace), BigInt(before.account.funds.lovelace) - amount);
    assert.equal(BigInt(final.account.financeSpent), BigInt(before.account.financeSpent) + (delegated ? amount : 0n));
    assert.equal(final.account.nft, before.account.nft);
    assert.equal(final.account.funds[final.account.nft], "1");
    assert.deepEqual(final.account.funds, { ...before.account.funds, lovelace: String(BigInt(before.account.funds.lovelace) - amount) });
    assert.deepEqual(final.settings, before.settings);
    assert.notDeepEqual(final.account.utxo.input, before.account.utxo.input);
    assert.equal(BigInt(final.wallets.supplier.balances.lovelace ?? 0) -
      BigInt(before.wallets.supplier.balances.lovelace ?? 0), amount);
    for (const role of Object.keys(before.wallets)) if (role !== payer && role !== "supplier") assert.deepEqual(final.wallets[role], before.wallets[role]);
    const financeDelta = BigInt(before.wallets[payer].balances.lovelace) - BigInt(final.wallets[payer].balances.lovelace);
    const fee = BigInt(control.fee);
    assert.equal(financeDelta, fee, "Finance delta must equal fee");
    assert.deepEqual(final.wallets[payer].balances, { ...before.wallets[payer].balances,
      lovelace: String(BigInt(before.wallets[payer].balances.lovelace) - fee) });
    assert.deepEqual(final.wallets.supplier.balances, { ...before.wallets.supplier.balances,
      lovelace: String(BigInt(before.wallets.supplier.balances.lovelace ?? 0) + amount) });
    // Collateral must not cause a separate debit in a successful transaction.
    const spent = new Set(control.inputs.map(i => i.txHash + "#" + i.outputIndex));
    const finalRefs = new Set(final.wallets[payer].utxos.map(u => u.input.txHash + "#" + u.input.outputIndex));
    for (const u of before.wallets[payer].utxos) {
      const ref = u.input.txHash + "#" + u.input.outputIndex;
      assert.ok(spent.has(ref) || finalRefs.has(ref), "Unexpected Finance UTxO consumption");
    }
    assert.ok(control.collateral?.inputs?.length, "Expected positive-control collateral inputs");
    for (const input of control.collateral.inputs) {
      const ref = input.txHash + "#" + input.outputIndex;
      assert.ok(!spent.has(ref) && finalRefs.has(ref), "Collateral must remain unspent");
    }
    const collateral = { status: "unchanged", inputs: normalized(control.collateral.inputs.map(i =>
      ({txHash: i.txHash, outputIndex: i.outputIndex}))), feeOnly: true };
    return { fee, collateral };
}

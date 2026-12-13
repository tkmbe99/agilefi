import assert from "node:assert/strict";
import { join } from "node:path";
import { deserializeAddress, guard, spend, mint, output, referenceInput, mConStr0, mConStr1, mConStr3, TxBuilder, stringToHex } from "@meshsdk/core";
import { proposeParts } from "@contracts-library/meshjs";
import { AgileFiAccount, encodeAgileFiPolicy } from "../../dist/agilefi.js";
import { chainTime } from "../../dist/settings.js";
import { assertUnusedLocalId, definitions, snapshot, assertBaseline, classifyRejection, normalized, balances, waitFor } from "./common.mjs";
import { createHarness, deployFresh } from "./deployment.mjs";
import { startEvidence } from "./evidence-case.mjs";
import { verifyPayment } from "./budget-case.mjs";

const key = actor => deserializeAddress(actor.address).pubKeyHash;
const refs = list => new Set(list.map(i => i.txHash + "#" + i.outputIndex));
function walletChange(before, after, built, role, delta = 0n) {
  const fee = BigInt(built.fee);
  for (const name of Object.keys(before.wallets)) {
    if (name !== role) assert.deepEqual(after.wallets[name], before.wallets[name]);
  }
  const old = before.wallets[role], current = after.wallets[role];
  assert.deepEqual(current.balances, { ...old.balances, lovelace: String(BigInt(old.balances.lovelace) + delta - fee) });
  const used = refs(built.inputs), retained = refs(current.utxos.map(u => u.input));
  for (const u of old.utxos) {
    const ref = u.input.txHash + "#" + u.input.outputIndex;
    assert.ok(used.has(ref) || retained.has(ref), "Unexpected wallet UTxO consumption");
  }
  assert.ok(built.collateral?.inputs?.length);
  for (const ref of refs(built.collateral.inputs)) assert.ok(!used.has(ref) && retained.has(ref), "Unexpected collateral consumption");
  return { feeLovelace: fee.toString(), collateral: { status:"unchanged", inputs: normalized(built.collateral.inputs.map(i => ({txHash:i.txHash,outputIndex:i.outputIndex}))) } };
}
function settingsChange(before, after, built, expectedCurrent, expectedNext) {
  assert.deepEqual(after.account, before.account);
  assert.equal(after.settings.nft, before.settings.nft);
  assert.deepEqual(balances([after.settings.utxo]), balances([before.settings.utxo]));
  assert.notDeepEqual(after.settings.utxo.input, before.settings.utxo.input);
  assert.deepEqual(after.settings.datum.current, normalized(expectedCurrent));
  assert.deepEqual(after.settings.datum.next, expectedNext === null ? null : normalized(expectedNext));
  assert.equal(after.settings.datum.nextApply === null, expectedNext === null);
  return walletChange(before, after, built, "owner");
}
function paymentCheck(before, after, built, amount, payer, delegated) {
  const r = verifyPayment(before, after, built, amount, payer, delegated);
  return { feeLovelace: r.fee.toString(), collateral: r.collateral };
}

export async function runPolicyCase(testId, filename, args = process.argv.slice(2)) {
  if (args.includes("--help")) { console.log(`Usage: node tests/security/${filename} [--local-evaluator]`); return 0; }
  assert.ok(args.length === 0 || (args.length === 1 && args[0] === "--local-evaluator"), "Unknown arguments");
  const definition = definitions[testId];
  const mode = args.length ? "local-evaluator" : "yaci-devnet";
  const e = startEvidence(mode, testId, definition);
  let stage = "isolation", status = "INCONCLUSIVE", failure = null;
  let negative = {stage:null, outcome:"NOT_RUN", signed:false, submitted:false, confirmed:false};
  let positive = {outcome:"NOT_RUN", submitted:false, confirmed:false};
  let collateral = {negative:"not assessed",positive:"not assessed"};
  try {
    assertUnusedLocalId();
    stage = "environment";
    const h = await createHarness(mode);
    stage = "deployment";
    const d = await deployFresh(h, join(e.dir,testId), definition,
      (step,txId)=>e.save("setup-"+step+"-attempt.json",{txId,submissionStatus:"attempting"}));
    e.save("setup.json",{settings:d.settingsCreation,account:d.accountCreation});
    const input = role => ({provider:h.provider, network:h.network, wallet:h.actors[role].wallet});
    const unauthorized = new AgileFiAccount(input("unauthorized"),d.account.deployment);
    const supplier = h.actors.supplier.address;
    const amount = BigInt(definition.amountLovelace ?? "5000000");
    const opening = await snapshot(h,d);
    e.save("setup/opening.json", opening);
    assertBaseline(opening,h,d.policyData,definition);
    const revoked = {financeKeyHash:null, suppliers:[supplier],budgetLovelace:BigInt(definition.budgetLovelace)};
    const revokedData = encodeAgileFiPolicy(revoked);
    let before = opening;

    async function setupPayment(label,built,check) {
      stage = "setup-"+label+"-commit";
      e.save("setup/"+label+"/before.json",before);
      e.save("setup/"+label+"/build.json",{txId:built.txHash,feeLovelace:built.fee,collateral:built.collateral??null});
      const submitted = await h.commit(built,txId=>e.save("setup/"+label+"/attempt.json",{txId,submissionStatus:"attempting"}));
      e.save("setup/"+label+"/submission.json",submitted);
      stage = "setup-"+label+"-reconciliation";
      const after = await snapshot(h,d);
      e.save("setup/"+label+"/after.json",after);
      const result = check(before,after,built);
      e.save("setup/"+label+"/reconciliation.json",{status:"PASS",...result});
      before = after;
    }
    // Each scenario uses only the new fixture created in this execution.
    if(testId==="SEC-05") {
      stage="setup-revoke-propose";
      const proposal=await d.settings.propose(revoked,30000);
      await setupPayment("propose",proposal.built,(b,a,t)=>settingsChange(b,a,t,d.policyData,revokedData));
      stage="setup-revoke-wait";
      h.advance?.(proposal.applyAfter);
      await waitFor(async()=>await chainTime(h.provider)>=proposal.applyAfter+1000,"Policy activation");
      await setupPayment("apply",await d.settings.apply(),(b,a,t)=>settingsChange(b,a,t,revokedData,null));
    }
    if(testId==="SEC-08") {
      const spent=BigInt(definition.setupAmountLovelace);
      await setupPayment("initial-payment",await d.financeAccount.pay("finance",supplier,spent),
        (b,a,t)=>paymentCheck(b,a,t,spent,"finance",true));
      assert.equal(before.account.financeSpent,spent.toString());
    }
    stage="baseline";
    assert.deepEqual(await snapshot(h,d),before);
    e.save("before/state.json",before);

    // Negative fixtures are evaluation-only. They can never reach sign/submit.
    // The test-specific candidates use the same supported SDK parts as the
    // production validators and the existing isolated Preprod evaluation tests.
    async function negativeClose(role,destination) {
      const live=await d.account.fetch();
      const funds={...live.funds};
      delete funds[d.account.ref.unit];
      return new TxBuilder(input(role)).build([
        guard.pubKey({keyHash:key(h.actors[role])}),
        spend.plutus({utxo:live.utxo,script:d.account.script,redeemer:{data:tx=>mConStr3([tx.output("recovery")])}}),
        mint.plutus({script:d.account.script,assets:{[stringToHex("account")]:-1n},redeemer:{data:mConStr1([])}}),
        output({address:destination,value:funds,label:"recovery"}),
      ],{payer:h.actors[role].wallet});
    }
    async function resetDeposit() {
      const live=await d.account.fetch(), settings=await d.settings.fetch();
      return new TxBuilder(input("owner")).build([
        guard.pubKey({keyHash:key(h.actors.owner)}),referenceInput({utxo:settings.utxo}),
        spend.plutus({utxo:live.utxo,script:d.account.script,redeemer:{data:tx=>mConStr0([tx.output("account")])}}),
        output({address:d.account.ref.address,value:{...live.funds,lovelace:live.funds.lovelace+BigInt(definition.depositLovelace)},
          label:"account",datum:{type:"inline",data:mConStr0([0n])}}),
      ],{payer:h.actors.owner.wallet});
    }
    const scenarios={
      "SEC-03":{negative:()=>unauthorized.pay("finance",supplier,amount),positive:()=>d.financeAccount.pay("finance",supplier,amount),
        check:(b,a,t)=>paymentCheck(b,a,t,amount,"finance",true),change:"payment signer"},
      "SEC-04":{negative:async()=>{
        const live=await d.settings.fetch();
        return new TxBuilder(input("finance")).build(proposeParts({
          script:d.settings.script,settingsUtxo:live.utxo,datum:live.datum,newValue:revokedData,
          validFrom:await chainTime(h.provider),applyDelay:d.settings.deployment.applyDelayMs,ttlMs:30000,
          proposeAuth:{kind:"key",hash:key(h.actors.finance)}
        }),{payer:h.actors.finance.wallet});
      },positive:async()=>(await d.settings.propose(revoked,30000)).built,
      check:(b,a,t)=>settingsChange(b,a,t,d.policyData,revokedData),change:"Settings proposal signer",settings:true},
      "SEC-05":{negative:()=>d.financeAccount.pay("finance",supplier,amount),positive:()=>d.account.pay("owner",supplier,amount),
        check:(b,a,t)=>paymentCheck(b,a,t,amount,"owner",false),change:"revoked Finance versus authorized Owner"},
      "SEC-06":{negative:()=>negativeClose("unauthorized",d.account.deployment.recoveryAddress),positive:()=>d.account.close(),change:"closure signer",close:true},
      "SEC-07":{negative:()=>d.financeAccount.pay("finance",h.actors.unauthorized.address,amount),positive:()=>d.financeAccount.pay("finance",supplier,amount),
        check:(b,a,t)=>paymentCheck(b,a,t,amount,"finance",true),change:"supplier address"},
      "SEC-08":{negative:resetDeposit,positive:()=>d.account.deposit({lovelace:BigInt(definition.depositLovelace)}),change:"continuing spending datum",
        check:(b,a,t)=>{
          const deposit=BigInt(definition.depositLovelace);
          assert.equal(a.account.financeSpent,b.account.financeSpent);
          assert.equal(a.account.nft,b.account.nft);
          assert.deepEqual(a.account.funds,{...b.account.funds,lovelace:String(BigInt(b.account.funds.lovelace)+deposit)});
          assert.notDeepEqual(a.account.utxo.input,b.account.utxo.input);
          assert.deepEqual(a.settings,b.settings);
          return walletChange(b,a,t,"owner",-deposit);
        }},
      "SEC-09":{negative:()=>negativeClose("owner",h.actors.unauthorized.address),positive:()=>d.account.close(),change:"closure recovery address",close:true}
    };
    const spec=scenarios[testId];
    e.save("scenario.json",{changedCondition:spec.change,expectedScript:spec.settings?d.settings.ref.policyId:d.account.ref.policyId});
    stage="negative";
    let error;
    try {await spec.negative();} catch(err){error=err;}
    negative={...negative,...classifyRejection(error,spec.settings?d.settings.ref.policyId:d.account.ref.policyId)};
    e.save("negative/response.json",{...negative,causeVerified:null,causeAssessment:"pending"});
    stage="negative-reconciliation";
    const after=await snapshot(h,d);
    e.save("after/state.json",after);
    assert.deepEqual(after,before);
    collateral.negative="all configured wallet UTxOs unchanged; no signing or submission";
    if(negative.outcome==="ACCEPTED"){status="FAIL";throw new Error("Invalid candidate unexpectedly evaluated successfully");}
    stage="positive-control";
    const control=await spec.positive();
    positive={outcome:"BUILT",stage:"script evaluation",submitted:false,confirmed:false,txId:control.txHash};
    e.save("positive-control/before.json",after);
    e.save("positive-control/build.json",{...positive,feeLovelace:control.fee,collateral:control.collateral??null});
    stage="positive-control-commit";
    const committed=await h.commit(control,txId=>e.save("positive-control/attempt.json",{txId,submissionStatus:"attempting"}));
    positive={...positive,...committed,outcome:committed.confirmed?"CONFIRMED":"SIMULATED",stage:committed.confirmed?"indexed ledger confirmation":"script evaluation"};
    e.save("positive-control/submission.json",positive);
    stage="positive-control-reconciliation";
    const final=await snapshot(h,d,{closed:spec.close===true});
    e.save("positive-control/after.json",final);
    let checked;
    if(spec.close){
      assert.equal(final.account,null);
      assert.deepEqual(final.settings,before.settings);
      assert.ok(!Object.values(final.wallets).some(w=>w.balances[before.account.nft]));
      checked=walletChange(before,final,control,"owner",BigInt(before.account.funds.lovelace));
    }else checked=spec.check(before,final,control);
    positive.feeLovelace=checked.feeLovelace;positive.reconciled=true;collateral.positive=checked.collateral;
    if(negative.spendingFailure || (testId==="SEC-06" && negative.matchingFailure)){
      negative.causeVerified=true;
      negative.causeEvidence=`Verified baseline, expected script hash, failed evaluation and successful reconciled control; changed condition: ${spec.change}. No invariant-specific validator trace is claimed.`;
      status="PASS";
    }
    stage="complete";
  } catch(err) {
    if(err?.code==="ERR_ASSERTION" && stage.endsWith("-reconciliation")) status="FAIL";
    failure={at:stage,name:err?.name??"Error",code:typeof err?.code==="string"&&/^[A-Z_0-9]+$/.test(err.code)?err.code:null,reason:stage==="environment"?"Local Yaci unavailable or configuration invalid":err?.code==="ERR_ASSERTION"?"State or isolation assertion failed":"Test interrupted; review partial evidence"};
    if(stage==="positive-control-commit" && mode==="yaci-devnet"){positive.outcome="SUBMISSION_UNCERTAIN";positive.submitted=null;}
  }
  e.save("negative/assessment.json",negative);
  const result=e.finish({testId,status,stage,negative,positive,collateral,failure,nodeRejectionVerified:false,ledgerConfirmationVerified:mode==="yaci-devnet"&&positive.confirmed===true});
  console.log(JSON.stringify(result,null,2));
  return result.status==="PASS"?0:result.status==="FAIL"?1:2;
}

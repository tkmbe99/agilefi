import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CachedFetcher, MeshWallet, toMeshUtxo } from "@meshsdk/core";
import { loadAgileFiEnv, agileFiAddresses, createProvider, waitForTx } from "../../dist/node.js";
import { canonicalUtxos, balances, root, normalized, waitFor } from "./common.mjs";

export const preprodId="AGILEFI004";
const baseline="65aebaa485518fd51f3db0dbcb9516b7a47a6c78";

export function assertPreprodUnused() {
  const git=args=>execFileSync("git",args,{cwd:root,encoding:"utf8",timeout:5000,stdio:["ignore","pipe","ignore"]}).trim();
  assert.equal(git(["branch","--show-current"]),"feature/security-preprod","Use the independent feature branch");
  assert.equal(git(["rev-parse","HEAD"]),baseline,"Unexpected base commit");
  // Runtime/deployment and archive naming conventions. The ID is an off-chain
  // label; this is a local uniqueness check, not a global chain lookup.
  for(const parent of ["off-chain","agilefi-records","agilefi-records/preprod","agilefi-records/security","agilefi-records/security/preprod",
    "agilefi-tests","agilefi-tests/preprod","agilefi-tests/security","agilefi-tests/security/preprod","agilefi-tests/devnet","frontend/.runtime"]){
    const path=join(root,parent);
    if(existsSync(path))assert.ok(!readdirSync(path).some(n=>n.toUpperCase().includes(preprodId)),
      "AGILEFI004 already exists; inspect previous evidence before any new submission");
  }
}

const inputRef=i=>i.txHash+"#"+i.outputIndex;
const refSet=utxos=>new Set(utxos.map(u=>inputRef(u.input)));
function same(a,b){return JSON.stringify(a)===JSON.stringify(b);}
function comparable(utxos){
  return utxos.map(u=>({input:u.input,address:u.output.address,amount:u.output.amount}));
}

export async function preflight() {
  assertPreprodUnused();
  // Explicitly resolve the configured Preprod provider and wallets. A local
  // Yaci endpoint, another testnet, or Mainnet must fail the preflight.
  const envFiles=[join(root,".env"),join(root,"off-chain/.env.local"),join(root,"off-chain/.env")];
  const owner=loadAgileFiEnv("owner",envFiles);
  const finance=loadAgileFiEnv("finance",envFiles);
  assert.ok(owner.ok&&finance.ok,"Missing Owner/Finance signing configuration");
  for(const conf of [owner.env,finance.env]){
    assert.equal(conf.network,"preprod");
    assert.equal(conf.networkId,0);
    assert.equal(conf.provider.kind,"koios");
    assert.equal(conf.provider.network,"preprod");
  }
  const provider=createProvider(owner.env.provider);
  const addresses=agileFiAddresses("preprod");
  const actors=Object.fromEntries(Object.entries(addresses).map(([role,address])=>[role,{address}]));
  for(const [role,conf] of [["owner",owner.env],["finance",finance.env]]){
    const wallet=new MeshWallet({networkId:0,fetcher:provider,submitter:provider,key:{type:"mnemonic",words:conf.mnemonic}});
    await wallet.init();
    assert.equal(await wallet.getChangeAddress(),actors[role].address,"Signer address mismatch");
    actors[role].wallet=wallet;
  }
  const tip=await provider.get("blocks/latest");
  async function walletSnapshot(){
    CachedFetcher.wrap(provider).clearVolatile();
    const result={};
    for(const [role,actor] of Object.entries(actors)){
      const utxos=canonicalUtxos(await provider.fetchAddressUTxOs(actor.address));
      result[role]={address:actor.address,utxos,balances:balances(utxos)};
    }
    return result;
  }
  const wallets=await walletSnapshot();
  // Read-only check that both development signers have separate plain ADA
  // UTxOs available for funding and collateral. No faucet or submission here.
  for(const [role,minimum] of [["owner",105_000_000n],["finance",5_000_000n]]){
    const adaOnly=wallets[role].utxos.filter(u=>u.output.amount.length===1&&u.output.amount[0].unit==="lovelace");
    assert.ok(adaOnly.length>=2&&BigInt(balances(adaOnly).lovelace??0)>=minimum,
      "Insufficient distinct ADA-only funding/collateral UTxOs");
  }
  return {provider,actors,tip,walletSnapshot,wallets};
}

export async function createPreprodHarness(e) {
  const {provider,actors,tip,walletSnapshot,wallets}=await preflight();
  // Durable, exclusive reservation AFTER explicit submission authorization.
  // Retain it even on failure. An uncertain submission must never be retried
  // automatically or silently replaced by another AGILEFI004 deployment.
  const recordRoot=join(root,"agilefi-records","preprod");
  mkdirSync(recordRoot,{recursive:true});
  const reservation=join(recordRoot,preprodId);
  mkdirSync(reservation);
  writeFileSync(join(reservation,"security-reservation.json"),JSON.stringify({
    instanceId:preprodId,network:"preprod",testId:"SEC-01",evidenceDirectory:e.dir,createdAt:new Date().toISOString()
  },null,2)+"\n",{flag:"wx"});
  e.save("preflight.json",{instanceId:preprodId,network:"preprod",provider:"koios",tip,wallets,
    isolationScope:"local deployment and archive names; fresh contract seeds"});
  let step=0;
  const plans={};
  const recordPlan=(name,plan)=>{plans[name]=plan;};
  async function commit(built,onSubmit){
    const name=["settings","account","control"][step];
    assert.ok(name,"Unexpected additional Preprod submission");
    const payer=step===2?"finance":"owner";
    if(step<2)assert.equal(built.txHash,plans[name]?.txId);
    const before=await walletSnapshot();
    const payerRefs=refSet(before[payer].utxos);
    const inputs=new Set(built.inputs.map(inputRef));
    const outside=built.inputs.filter(i=>!payerRefs.has(inputRef(i)));
    if(step<2)assert.equal(outside.length,0,"Setup must use only configured wallet inputs");
    else {
      assert.equal(outside.length,1,"Expected one Account spend");
      assert.equal(outside[0].txHash,plans.account.txId,"Only the fresh Account creation output may be spent");
      // The production builder uses the freshly created Account instance.
      const accountOutputs=await provider.fetchAddressUTxOs(plans.account.ref.address,plans.account.ref.unit);
      assert.equal(accountOutputs.length,1);
      assert.equal(inputRef(accountOutputs[0].input),inputRef(outside[0]));
    }
    assert.ok(built.collateral?.inputs?.length,"Missing selected collateral");
    for(const c of built.collateral.inputs)assert.ok(payerRefs.has(inputRef(c))&&!inputs.has(inputRef(c)),"Unexpected collateral input");
    const outputs=canonicalUtxos(built.outputs.map(toMeshUtxo));
    const expected={};
    for(const [role,w] of Object.entries(before)){
      const remaining=w.utxos.filter(u=>!inputs.has(inputRef(u.input)));
      expected[role]=canonicalUtxos([...remaining,...outputs.filter(u=>u.output.address===w.address)]);
    }
    const prefix="preprod-commits/"+name;
    e.save(prefix+"/before.json",before);
    e.save(prefix+"/plan.json",{txId:built.txHash,feeLovelace:built.fee,inputs:[...inputs],outputs,
      collateral:built.collateral.inputs.map(inputRef),payer});
    await built.sign();
    onSubmit?.(built.txHash);
    await built.submit();
    await waitForTx(provider,built.txHash);
    e.save(prefix+"/indexed.json",{txId:built.txHash,confirmed:true,stage:"indexed ledger confirmation"});
    let after;
    try {
      await waitFor(async()=>{
        after=await walletSnapshot();
        return Object.keys(expected).every(role=>same(comparable(expected[role]),comparable(after[role].utxos)));
      },"Indexed wallet reconciliation",90000);
    } finally {
      if(after)e.save(prefix+"/after.json",after);
    }
    for(const c of built.collateral.inputs)assert.ok(refSet(after[payer].utxos).has(inputRef(c)),"Collateral UTxO consumed");
    e.save(prefix+"/reconciled.json",{status:"PASS",collateral:"unchanged",feeLovelace:built.fee});
    step++;
    return {txId:built.txHash,submitted:true,confirmed:true,simulated:false};
  }
  return {mode:"preprod",network:"preprod",provider,actors,recordPlan,commit};
}

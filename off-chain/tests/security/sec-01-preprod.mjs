import { runBudgetCase } from "./budget-case.mjs";
import { preprodId, assertPreprodUnused, preflight, createPreprodHarness } from "./preprod-harness.mjs";
const args=process.argv.slice(2);
if(args.length===1&&args[0]==="--help"){
  console.log("Usage: node tests/security/sec-01-preprod.mjs [--preflight | --submit]");
  process.exit(0);
}
if(args.length===0||(args.length===1&&args[0]==="--preflight")){
  try{
    const {wallets,tip}=await preflight();
    console.log(JSON.stringify({instanceId:preprodId,network:"preprod",provider:"koios",branch:"feature/security-preprod",
      status:"PREFLIGHT_OK",tip,baseline:Object.fromEntries(Object.entries(wallets).map(([role,w])=>[role,{address:w.address,balances:w.balances,utxoCount:w.utxos.length}])),submitted:false,
      planned:{settingsReserveLovelace:"2000000",treasuryLovelace:"100000000",financeBudgetLovelace:"30000000",rejectedPaymentLovelace:"31000000",positiveControlLovelace:"30000000",maxSubmissions:3}},null,2));
  }catch(err){
    // Do not print SDK errors that could expose credentials.
    console.error("Preflight INCONCLUSIVE:",err?.code==="ERR_ASSERTION"?String(err.message).split("\n")[0]:"Provider or Git check failed");
    process.exitCode=2;
  }
}else if(args.length===1&&args[0]==="--submit"){
  process.exitCode=await runBudgetCase("SEC-01","sec-01-preprod.mjs",[],{
    instanceId:preprodId,mode:"preprod",assertUnused:assertPreprodUnused,createHarness:createPreprodHarness
  });
}else{
  console.error("Invalid argument; use --help");process.exitCode=2;
}

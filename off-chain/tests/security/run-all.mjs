import { parseArgs } from "node:util";
import { openSync,closeSync,readFileSync,copyFileSync } from "node:fs";
import { join,resolve,relative } from "node:path";
import { tmpdir } from "node:os";
import { openEvidenceDirectory,json,hash,finishEvidence,filesIn } from "../preprod/evidence-files.mjs";
import { definitions,instanceId,root } from "./common.mjs";
import { gitInfo } from "./evidence-case.mjs";
import { startManagedDevnet } from "./managed-devnet.mjs";
import { sourceInventory,checkOutputDirectory,verifyEvidenceZip,executeBounded } from "./runner-utils.mjs";

const allCases = [
 ["SEC-01","sec-01-budget-rejection.mjs"],["SEC-02","sec-02-cumulative-limit.mjs"],
 ["SEC-03","sec-03-unauthorized-payment.mjs"],["SEC-04","sec-04-unauthorized-settings.mjs"],
 ["SEC-05","sec-05-revoked-finance.mjs"],["SEC-06","sec-06-unauthorized-close.mjs"],
 ["SEC-07","sec-07-supplier-allowlist.mjs"],["SEC-08","sec-08-spending-datum.mjs"],
 ["SEC-09","sec-09-recovery-destination.mjs"]
];
const {values}=parseArgs({options:{
  from:{type:"string",default:allCases[0][0]},to:{type:"string",default:allCases.at(-1)[0]},
  "local-evaluator":{type:"boolean"},"existing-devnet":{type:"boolean"},
  "output-dir":{type:"string"},help:{type:"boolean"},
}});
if(values.help){
  console.log("Usage: node tests/security/run-all.mjs [--from SEC-01] [--to SEC-09] [--local-evaluator | --existing-devnet] [--output-dir DIRECTORY]");
  process.exit(0);
}
const offline=Boolean(values["local-evaluator"]),existing=Boolean(values["existing-devnet"]);
const from=values.from,to=values.to;
if(offline&&existing)throw new Error("Select only one execution mode");
if(!allCases.some(([id])=>id===from)||!allCases.some(([id])=>id===to))throw new Error("Unknown case");
checkOutputDirectory(values["output-dir"]);
const first=allCases.findIndex(([id])=>id===from),last=allCases.findIndex(([id])=>id===to);
if(first>last) throw new Error("Invalid case range");
const cases=allCases.slice(first,last+1);
const selectedCases=cases.map(([id])=>id);
const managed=!offline&&!existing;
const mode=offline?"local-evaluator":"yaci-devnet";
const directory=openEvidenceDirectory(values["output-dir"],process.cwd(),instanceId+"-security-batch-"+mode);
const startedAt=new Date().toISOString();
const started=Date.now();
const controller=new AbortController();
let devnet=null,infra=null;
const sourceSha256=sourceInventory();
const signalHandler=()=>controller.abort();
process.on("SIGINT",signalHandler);process.on("SIGTERM",signalHandler);
json(join(directory,"run-info.json"),{instanceId,mode,managed,selectedCases,from,to,startedAt,git:gitInfo(),node:process.version,sourceSha256});
const results=[];
async function execute(id,file,env){
  const stdout=join(directory,id+".stdout.log"),stderr=join(directory,id+".stderr.log");
  let out=openSync(stdout,"wx"),err=openSync(stderr,"wx");
  let exitCode;
  try {
    const execution=await executeBounded(process.execPath,[join(root,"off-chain/tests/security",file),...(offline?["--local-evaluator"]:[])],{
      cwd:join(root,"off-chain"),env:{...process.env,...env},stdio:["ignore",out,err]
    },{signal:controller.signal});
    exitCode=execution.code;
    if(!execution.terminationVerified){
      controller.abort();
      infra="Child process termination could not be verified";
      return {testId:id,status:"INCONCLUSIVE",reason:infra,exitCode};
    }
    if(execution.timedOut||execution.interrupted)
      return {testId:id,status:"INCONCLUSIVE",reason:execution.timedOut?"Case timed out":"Case interrupted",exitCode};
  } finally {closeSync(out);closeSync(err);}
  const text=readFileSync(stdout,"utf8");
  const match=text.match(/^Evidence directory: (.+)$/m);
  if(!match) return {testId:id,status:"INCONCLUSIVE",reason:"Missing case evidence",exitCode};
  const path=resolve(match[1]);
  if(!path.startsWith(join(tmpdir(),instanceId+"-security-"+mode+"-"))) return {testId:id,status:"INCONCLUSIVE",reason:"Unexpected evidence directory",exitCode};
  try{
    const summary=JSON.parse(readFileSync(join(path,"summary.json"),"utf8"));
    const result=JSON.parse(readFileSync(join(path,id,"result.json"),"utf8"));
    if(JSON.stringify(summary)!==JSON.stringify(result)||summary.testId!==id||summary.mode!==mode)throw new Error("Result mismatch");
    const manifest=readFileSync(join(path,"SHA256SUMS"));
    const checks=new Map();
    for(const line of manifest.toString("utf8").trim().split("\n")){
      const m=line.match(/^([a-f0-9]{64})  (.+)$/);
      if(!m||checks.has(m[2]))throw new Error("Invalid checksum manifest");
      const f=resolve(path,m[2]);
      if(!f.startsWith(path+"/")||hash(readFileSync(f))!==m[1])throw new Error("Checksum mismatch");
      checks.set(m[2],m[1]);
    }
    const actual=filesIn(path).map(f=>relative(path,f)).filter(n=>![".started","SHA256SUMS"].includes(n));
    if(actual.length!==checks.size||!actual.every(n=>checks.has(n)))throw new Error("Incomplete manifest");
    if(!["PASS","FAIL","INCONCLUSIVE"].includes(summary.status))throw new Error("Invalid classification");
    if(exitCode!==({PASS:0,FAIL:1,INCONCLUSIVE:2})[summary.status])throw new Error("Unexpected exit status");
    const caseInfo=JSON.parse(readFileSync(join(path,"run-info.json"),"utf8"));
    if(JSON.stringify(caseInfo.sourceSha256)!==JSON.stringify(sourceSha256)||summary.sourceChangeDetected)throw new Error("Source hash mismatch");
    const archived=join(directory,id+".evidence.zip");
    copyFileSync(path+".zip",archived);
    const zipVerifiedHashes=verifyEvidenceZip(archived,manifest,checks);
    return {testId:id,status:summary.status,negative:summary.negative,positive:summary.positive,
      nodeRejectionVerified:summary.nodeRejectionVerified,ledgerConfirmationVerified:summary.ledgerConfirmationVerified,
      evidence:id+".evidence.zip",verifiedHashes:checks.size,zipVerifiedHashes,exitCode};
  }catch{return {testId:id,status:"INCONCLUSIVE",reason:"Evidence verification failed",exitCode};}
}
try{
  if(managed)devnet=await startManagedDevnet(directory,controller.signal);
  for(const [id,file] of cases){
    if(controller.signal.aborted)break;
    console.log("Running "+id+" ...");
    try {results.push(await execute(id,file,devnet?.env??{}));}
    catch {results.push({testId:id,status:"INCONCLUSIVE",reason:"Case runner failed"});}
    console.log(id+" "+results.at(-1).status);
  }
}catch(err){infra=err.message;}
finally {
  if(devnet){try{await devnet.stop();}catch(err){infra=err.message;}}
  process.off("SIGINT",signalHandler);process.off("SIGTERM",signalHandler);
}
for(const [id] of cases)if(!results.some(r=>r.testId===id))results.push({testId:id,status:"INCONCLUSIVE",reason:"NOT_RUN"});
if(JSON.stringify(sourceInventory())!==JSON.stringify(sourceSha256))infra="Security sources changed during the batch";
const counts=Object.fromEntries(["PASS","FAIL","INCONCLUSIVE"].map(s=>[s,results.filter(r=>r.status===s).length]));
const status=counts.FAIL?"FAIL":counts.INCONCLUSIVE||infra||controller.signal.aborted?"INCONCLUSIVE":"PASS";
const summary={instanceId,mode,managed,selectedCases,from,to,partial:status!=="PASS"||cases.length!==allCases.length,startedAt,endedAt:new Date().toISOString(),durationMs:Date.now()-started,status,counts,
  infrastructureFailure:infra,interrupted:controller.signal.aborted,cases:results,
  nodeRejectionVerified:false,ledgerConfirmations:results.filter(r=>r.ledgerConfirmationVerified).length};
finishEvidence(directory,summary,["Security batch "+status,...results.map(r=>r.testId+" "+r.status),JSON.stringify(counts)].join("\n"));
console.log(JSON.stringify({status,counts,infrastructureFailure:infra},null,2));
process.exitCode=status==="PASS"?0:status==="FAIL"?1:2;

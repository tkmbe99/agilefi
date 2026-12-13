import { spawn, execFileSync } from "node:child_process";
import { readFileSync, existsSync, realpathSync } from "node:fs";
import { join, resolve, relative, dirname, isAbsolute, sep } from "node:path";
import { filesIn, hash } from "../preprod/evidence-files.mjs";
import { root } from "./common.mjs";

export function sourceInventory() {
  const directory = join(root,"off-chain/tests/security");
  const files=filesIn(directory).filter(f=>/\.(mjs|json)$/.test(f));
  files.push(join(root,"off-chain/tests/preprod/evidence-files.mjs"));
  return Object.fromEntries(files.sort().map(f=>[relative(root,f),hash(readFileSync(f))]));
}

function resolveExistingParents(path) {
  return existsSync(path) ? realpathSync(path) : join(resolveExistingParents(dirname(path)),path.split(sep).at(-1));
}
export function checkOutputDirectory(output) {
  if(output===undefined)return;
  if(!output.trim())throw new Error("--output-dir requires a directory");
  const target=resolveExistingParents(resolve(output));
  for(const location of ["agilefi-records","agilefi-tests/preprod","agilefi-tests/devnet","off-chain/tests/security","off-chain/tests/preprod","frontend/.runtime"]){
    const protectedPath=resolveExistingParents(join(root,location));
    const diff=relative(protectedPath,target);
    if(diff===""||(!isAbsolute(diff)&&diff!==".."&&!diff.startsWith(".."+sep)))
      throw new Error("Evidence directory must be outside source and permanent evidence directories");
  }
}

const validName=name=>/^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(name)&&
  name.split("/").every(part=>part!=="."&&part!=="..");

export function verifyEvidenceZip(archive, manifestBytes, expectedChecks) {
  // No extraction: read each expected entry directly, after rejecting unsafe,
  // duplicate and unexpected paths. Check the exact archive retained by the batch.
  const command=args=>execFileSync("unzip",args,{timeout:10000,maxBuffer:32*1024*1024,stdio:["ignore","pipe","pipe"]});
  const entries=command(["-Z1",archive]).toString("utf8").trimEnd().split("\n");
  if(new Set(entries).size!==entries.length||entries.some(n=>!validName(n.endsWith("/")?n.slice(0,-1):n)))
    throw new Error("Invalid archive entry");
  const files=entries.filter(n=>!n.endsWith("/"));
  if(files.length!==expectedChecks.size+1||!files.includes("SHA256SUMS")||
    !files.every(n=>n==="SHA256SUMS"||expectedChecks.has(n)))throw new Error("ZIP contents do not match manifest");
  const manifest=command(["-p",archive,"SHA256SUMS"]);
  if(!manifest.equals(manifestBytes))throw new Error("ZIP manifest differs from verified evidence");
  for(const [name,digest] of expectedChecks){
    if(!validName(name)||hash(command(["-p",archive,name]))!==digest)throw new Error("ZIP checksum mismatch");
  }
  return expectedChecks.size;
}

export function executeBounded(command,args,options,{signal,timeoutMs=600000,graceMs=5000,killWaitMs=5000}={}){
  return new Promise((resolveResult,reject)=>{
    const child=spawn(command,args,{...options,detached:true});
    const group=child.pid ? -child.pid : null;
    let timedOut=false,interrupted=false,terminated=false,settled=false;
    let deadline,escalation,hardDeadline,groupPoll;
    let exited=null;
    const groupAlive=()=>{if(!group)return false;try{process.kill(group,0);return true;}catch(err){return err.code==="EPERM";}};
    const send=sig=>{if(groupAlive()){try{process.kill(group,sig);}catch(err){if(err.code!=="ESRCH")throw err;}}};
    function cleanup(){
      clearTimeout(deadline);clearTimeout(escalation);clearTimeout(hardDeadline);clearInterval(groupPoll);
      signal?.removeEventListener("abort",onAbort);
    }
    function finish(value,error){
      if(settled)return;settled=true;cleanup();
      if(error)reject(error);else resolveResult(value);
    }
    function check(){
      if(exited&&!groupAlive())finish({...exited,timedOut,interrupted,terminationVerified:true});
    }
    function terminate(){
      if(terminated)return;
      terminated=true;send("SIGTERM");
      escalation=setTimeout(()=>{send("SIGKILL");check();},graceMs);
      hardDeadline=setTimeout(()=>{
        if(!groupAlive()&&exited){check();return;}
        child.unref();
        finish({code:exited?.code??null,signal:exited?.signal??null,timedOut,interrupted,terminationVerified:false});
      },graceMs+killWaitMs);
      groupPoll=setInterval(check,100);
    }
    function onAbort(){interrupted=true;terminate();}
    child.once("error",err=>finish(null,err));
    child.once("close",(code,exitSignal)=>{
      exited={code,signal:exitSignal};
      if(groupAlive())terminate();
      check();
    });
    deadline=setTimeout(()=>{timedOut=true;terminate();},timeoutMs);
    signal?.addEventListener("abort",onAbort,{once:true});
    if(signal?.aborted)onAbort();
  });
}

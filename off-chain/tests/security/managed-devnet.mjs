import { spawn } from "node:child_process";
import { openSync, closeSync, existsSync, readFileSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { pause, root } from "./common.mjs";

const indexer = "http://127.0.0.1:8080/api/v1/";
const admin = "http://127.0.0.1:10000";
const alive = pid => { try { process.kill(pid,0); return true; } catch(err) { return err.code === "EPERM"; } };
const portOpen = port => new Promise(resolve => {
  const socket=connect({host:"127.0.0.1",port});
  let settled=false;
  function done(value){if(!settled){settled=true;socket.destroy();resolve(value);}}
  socket.once("connect",()=>done(true));socket.once("error",()=>done(false));
  socket.setTimeout(1000,()=>done(true)); // uncertain occupancy: refuse
});

export async function startManagedDevnet(directory, signal) {
  if(await portOpen(8080)||await portOpen(10000)) throw new Error("Existing endpoint is running; stop it or use --existing-devnet");
  const pidPath=join(homedir(),".yaci-cli","yaci-cli.pid");
  if(existsSync(pidPath)){
    const pid=Number(readFileSync(pidPath,"utf8").trim());
    if(!Number.isSafeInteger(pid)||pid<=1||alive(pid)) throw new Error("Existing Yaci PID file; inspect the running process before starting");
  }
  const log=openSync(join(directory,"yaci.stdout-stderr.log"),"wx");
  let child;
  try {
    child=spawn("yaci-devkit",["up","--enable-yaci-store"],{
      cwd:join(root,"devnet"),detached:true,stdio:["ignore",log,log]});
  } finally {closeSync(log);}
  let spawnError=null;
  child.once("error",err=>{spawnError=err;});
  const group=child.pid ? -child.pid : null;
  const stop=async()=>{
    if(group&&alive(group)){
      try{process.kill(group,"SIGTERM");}catch(err){if(err.code!=="ESRCH")throw err;}
      for(let i=0;i<15&&alive(group);i++) await pause(1000);
      if(alive(group)) {try{process.kill(group,"SIGKILL");}catch(err){if(err.code!=="ESRCH")throw err;}}
      for(let i=0;i<5&&alive(group);i++) await pause(1000);
    }
    // Never signal a process belonging to another session or a preexisting
    // devnet. A surviving group or endpoint is reported to the operator.
    if((group&&alive(group))||await portOpen(8080)||await portOpen(10000))
      throw new Error("Devnet teardown could not be verified");
  };
  try{
    let firstHeight,chainReady=false;
    const deadline=Date.now()+150000;
    while(Date.now()<deadline){
      if(signal.aborted) throw new Error("Interrupted");
      if(spawnError||child.exitCode!==null||child.signalCode!==null) throw new Error("Yaci startup failed");
      try{
        if(!chainReady){
          const [a,b]=await Promise.all([
            fetch(indexer+"blocks/latest",{signal:AbortSignal.timeout(5000),redirect:"error"}),
            fetch(admin+"/local-cluster/api/admin/devnet/tip",{signal:AbortSignal.timeout(5000),redirect:"error"}),
          ]);
          if(a.ok&&b.ok){
            const block=await a.json(),{tips}=await b.json();
            const tip=tips?.find(t=>t.nodeName==="node-1");
            if(Number.isInteger(tip?.blockNumber)&&tip.blockNumber>=0&&Number.isInteger(block.height)&&block.height>=0){
              firstHeight??=tip.blockNumber;
              chainReady=tip.blockNumber>firstHeight&&block.height>=firstHeight;
            }
          }
        }
        if(chainReady){
          // Same throwaway faucet readiness probe as the existing devnet script.
          const res=await fetch(admin+"/local-cluster/api/addresses/topup",{method:"POST",
            headers:{"Content-Type":"application/json"},body:JSON.stringify({
            address:"addr_test1vqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqd9tg5t",adaAmount:2}),
            signal:AbortSignal.timeout(20000),redirect:"error"});
          if(res.ok) return {env:{INDEXER_URL:indexer,YACI_ADMIN_URL:admin},stop};
        }
      }catch{}
      await pause(1000);
    }
    throw new Error("Yaci readiness timed out");
  }catch(err){await stop();throw err;}
}

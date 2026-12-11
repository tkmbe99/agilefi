import assert from "node:assert/strict";
import { spawn, execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { cst, MeshWallet } from "@meshsdk/core";
import { onTestFinished, test } from "vitest";

const source = fileURLToPath(new URL("../../", import.meta.url));
const read = (path) => JSON.parse(readFileSync(path, "utf8"));
const childExit = (child) => new Promise((resolve, reject) => {
  child.once("error", reject);
  child.once("close", (code, signal) => resolve({ code, signal }));
});

async function fixture() {
  const root = mkdtempSync(join(tmpdir(), "agilefi-interrupt-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const offChain = join(root, "off-chain");
  for (const folder of ["dist", "tests", "tools"]) mkdirSync(join(offChain, folder), { recursive: true });
  cpSync(join(source, "tests/preprod"), join(offChain, "tests/preprod"), { recursive: true });
  cpSync(join(source, "tools/transaction-archive.mjs"), join(offChain, "tools/transaction-archive.mjs"));
  for (const file of ["package.json", "package-lock.json"]) cpSync(join(source, file), join(offChain, file));
  symlinkSync(join(source, "node_modules"), join(offChain, "node_modules"));
  const wallet = new MeshWallet({ networkId: 0, key: { type: "mnemonic", words: MeshWallet.brew() } });
  await wallet.init();
  const address = await wallet.getChangeAddress();
  const tx = cst.Transaction.fromCore({
    body: { inputs: [{ txId: "a".repeat(64), index: 0 }], outputs: [{ address, value: { coins: 5000000n } }], fee: 200000n },
    witness: { signatures: new Map() }, isValid: true,
  });
  const id = tx.getId();
  const ref = { address, unit: "b".repeat(56) + "0011" };
  writeFileSync(join(offChain, "dist/node.js"), `
    export function loadChainEnv(){return {ok:true,env:{network:"preprod",provider:{kind:"koios"}}};}
    export const loadAgileFiEnv=loadChainEnv;
    export function agileFiAddresses(){return {owner:"owner",finance:"finance",supplier:"supplier",unauthorized:"unauthorized"};}
    export function agileFiAddress(role){return agileFiAddresses()[role];}
    export function createProvider(){return {get:async()=>({hash:"tip",slot:1}),fetchAddressUTxOs:async()=>[]};}
    export async function createAgileFiWallet(){return {wallet:{},provider:createProvider()};}
    export function loadAgileFiDeployment(){throw Error("Unexpected account");}
  `);
  writeFileSync(join(offChain, "dist/agilefi.js"), "export function encodeAgileFiPolicy(){return null;}");
  writeFileSync(join(offChain, "dist/agilefi-deployment.js"), `export function loadAgileFiSettingsDeployment(){return {settings:{ref:${JSON.stringify(ref)}}};}`);
  writeFileSync(join(offChain, "dist/koios-auth.js"), "export function getKoiosApiToken(){return undefined;}");
  writeFileSync(join(offChain, "tools/wallet-snapshot.mjs"), `
    import { mkdirSync,writeFileSync } from "node:fs";
    import {join} from "node:path";
    const dir=process.argv.at(-1);mkdirSync(dir,{recursive:true});
    const file=join(dir,"wallets.json");
    writeFileSync(file,JSON.stringify({wallets:["owner","finance","supplier","unauthorized"].map(role=>({role,address:role,status:"OK",balanceLovelace:"0",nativeAssets:{},utxos:{},utxoCount:0}))}));
    console.log(file);
  `);
  // Fake deployment subprocess: it cannot access the network and only models a pending
  // submission using local files. No actual signing or submission takes place.
  writeFileSync(join(offChain, "dist/agilefi-preprod.js"), `
    import {writeFileSync,appendFileSync,renameSync} from "node:fs";
    const [command,path]=process.argv.slice(2);
    const id=${JSON.stringify(id)};
    if(command==="resume-settings"){
      appendFileSync("operations.log","RECOVER\\n");renameSync(path+".pending",path);process.disconnect();
    }else{
      appendFileSync("operations.log","ONE_ATTEMPT\\n");
      writeFileSync(path+".pending",JSON.stringify({settings:{creationTxId:id}}));
      process.send({kind:"built",contract:"settings",id,cbor:${JSON.stringify(tx.toCbor())},ref:${JSON.stringify(ref)}});
      process.send({kind:"submitted",id});
      process.on("message",m=>{if(m==="interrupt"){process.exitCode=1;process.disconnect();}});
      writeFileSync("child-ready.json",JSON.stringify({pid:process.pid}));
    }
  `);
  return { root, offChain, id };
}

for (const signal of ["SIGINT", "SIGTERM"]) test(`real ${signal} preserves partial evidence and pending record without retrying`, async () => {
  const { root, offChain, id } = await fixture();
  const output = join(root, "evidence");
  const runner = spawn(process.execPath, ["tests/preprod/run-all.mjs", "--submit", "--allow-close", "--output-dir", output],
    { cwd: offChain, stdio: "ignore", env: { ...process.env, AGILEFI_INSTANCE_ID: "AGILEFI001" } });
  const exited = childExit(runner);
  onTestFinished(() => { if (runner.exitCode === null && runner.signalCode === null) runner.kill("SIGKILL"); });
  const ready = join(offChain, "child-ready.json");
  const folder = join(root, "agilefi-records/preprod/AGILEFI001/transactions");
  let recordPath;
  for (let i = 0; i < 150; i++) {
    if (existsSync(ready) && existsSync(folder)) {
      const entries = readdirSync(folder).filter((name) => name.endsWith(".json"));
      if (entries.length && read(join(folder, entries[0])).status === "SUBMITTED") {
        recordPath = join(folder, entries[0]);
        break;
      }
    }
    await delay(50);
  }
  assert(recordPath, "Mock subprocess did not reach pending submission");
  const pid = read(ready).pid;
  runner.kill(signal);
  assert.equal((await exited).code, 1);
  assert.equal(read(join(output, "summary.json")).status, "INTERRUPTED");
  assert.equal(read(join(output, "PP-01/result.json")).status, "INTERRUPTED");
  execFileSync("unzip", ["-tq", output + ".zip"]);
  execFileSync("sha256sum", ["-c", "SHA256SUMS"], { cwd: output });
  execFileSync("sha256sum", ["-c", "SHA256SUMS"], { cwd: join(output, "PP-01") });
  assert.throws(() => process.kill(pid, 0), { code: "ESRCH" });
  assert.equal(read(recordPath).transaction.id, id);
  assert.equal(read(recordPath).status, "SUBMITTED");
  assert(existsSync(join(offChain, "settings-preprod.json.pending")));
  assert.equal(readFileSync(join(offChain, "operations.log"), "utf8"), "ONE_ATTEMPT\n");
  const retained = process.env.AGILEFI_INTERRUPT_EVIDENCE_DIR && join(process.env.AGILEFI_INTERRUPT_EVIDENCE_DIR, signal);
  if (retained) {
    mkdirSync(retained, { recursive: true });
    cpSync(output + ".zip", join(retained, "partial.zip"), { errorOnExist: true, force: false });
    cpSync(recordPath, join(retained, "pending.json"), { errorOnExist: true, force: false });
  }
  const run = (args) => spawn(process.execPath, ["--input-type=module", "-e",
    `import {runDeployment} from "./tests/preprod/deployment.mjs"; await runDeployment("PP-01",${JSON.stringify(args)});`],
    { cwd: offChain, stdio: "ignore", env: { ...process.env, AGILEFI_INSTANCE_ID: "AGILEFI001" } });
  assert.equal((await childExit(run(["--submit"]))).code, 1);
  assert.equal((await childExit(run(["--recover"]))).code, 0);
  assert.equal(read(recordPath).status, "CONFIRMED");
  assert.equal(read(recordPath).transaction.id, id);
  assert.equal(readFileSync(join(offChain, "operations.log"), "utf8"), "ONE_ATTEMPT\nRECOVER\n");
  if (retained) {
    cpSync(recordPath, join(retained, "recovered.json"), { errorOnExist: true, force: false });
    writeFileSync(join(retained, "checks.json"), JSON.stringify({
      signal, status: "PASS", partialZip: true, checksums: true, pendingPreserved: true,
      childExited: true, blockedResubmit: true, recovery: "CONFIRMED", actualNetworkSubmission: false,
    }, null, 2), { flag: "wx" });
  }
}, 20000);

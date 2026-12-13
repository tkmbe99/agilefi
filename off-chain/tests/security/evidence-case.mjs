import { execFileSync } from "node:child_process";
import { join, relative } from "node:path";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { openEvidenceDirectory, json, filesIn, hash, finishEvidence } from "../preprod/evidence-files.mjs";
import { instanceId as defaultInstanceId, root } from "./common.mjs";
import { sourceInventory } from "./runner-utils.mjs";

export function gitInfo() {
  try {
    const read = args => execFileSync("git", args, { cwd: root, encoding: "utf8", timeout: 5000, stdio: ["ignore","pipe","ignore"] }).trim();
    const sha = read(["rev-parse","HEAD"]);
    const status = read(["status","--porcelain=v1","--untracked-files=all"]);
    return { sha, dirty: status.length > 0, status };
  } catch { return { sha: null, dirty: null, status: null, reason: "Git metadata unavailable in source archive" }; }
}

export function startEvidence(mode, testId, definition, { instanceId = defaultInstanceId } = {}) {
  const dir = openEvidenceDirectory(undefined, root, instanceId + "-security-" + mode);
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const sourceSha256=sourceInventory();
  json(join(dir, testId, "expected.json"), definition);
  json(join(dir, "run-info.json"), { instanceId, mode, startedAt, node: process.version, git: gitInfo(), sourceSha256,
    packageLockSha256: hash(readFileSync(join(root, "off-chain", "package-lock.json"))),
    blueprintSha256: existsSync(join(root, "blueprint", "plutus.json")) ? hash(readFileSync(join(root, "blueprint", "plutus.json"))) : null });
  const save = (path, value) => json(join(dir, testId, path), value);
  function finish(result) {
    if(JSON.stringify(sourceInventory())!==JSON.stringify(sourceSha256)) {
      result={...result,status:result.status==="FAIL"?"FAIL":"INCONCLUSIVE",sourceChangeDetected:true};
    }
    const summary = { instanceId, mode, startedAt, endedAt: new Date().toISOString(),
      durationMs: Date.now() - started, ...result };
    save("result.json", summary);
    writeFileSync(join(dir, testId, "diagnostic-summary.json"), JSON.stringify(summary, null, 2) + "\n", { flag: "wx" });
    writeFileSync(join(dir, testId, "diagnostic-error.json"), JSON.stringify(summary.failure, null, 2) + "\n", { flag: "wx" });
    save("evidence-manifest.json", { files: filesIn(join(dir, testId)).map(path =>
      ({ path: relative(dir, path), sha256: hash(readFileSync(path)) })) });
    finishEvidence(dir, summary,
      `${testId} ${summary.status} — ${summary.negative.stage ?? "no validation stage"} — ${mode}`);
    return summary;
  }
  return { dir, save, finish };
}

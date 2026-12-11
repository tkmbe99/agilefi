import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { agileFiAddresses, loadChainEnv } from "../../dist/node.js";
import { json } from "./evidence-files.mjs";
import { evidenceRedactor } from "./evidence-records.mjs";
import { instanceId, offChain } from "./paths.mjs";

function command(file, args) {
  try {
    return execFileSync(file, args, { cwd: offChain, encoding: "utf8", timeout: 5000, stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

export function writeRunMetadata(dir, startedAt, scope) {
  const manifest = JSON.parse(readFileSync(join(offChain, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(offChain, "package-lock.json"), "utf8"));
  const status = command("git", ["status", "--porcelain", "--untracked-files=normal"]);
  const redact = evidenceRedactor();
  json(join(dir, "run-info.json"), {
    scope, instanceId, startedAt,
    git: {
      sha: command("git", ["rev-parse", "HEAD"]), branch: command("git", ["branch", "--show-current"]),
      dirty: status === null ? null : status !== "", status: status === null ? null : redact(status),
    },
    versions: {
      project: manifest.version, node: process.version, npm: command("npm", ["--version"]),
      aiken: command("aiken", ["--version"]), git: command("git", ["--version"]),
      dependencies: Object.fromEntries(Object.entries(manifest.dependencies ?? {})
        .map(([name, declared]) => [name, lock.packages?.[`node_modules/${name}`]?.version ?? declared])),
    },
  });
  const config = loadChainEnv();
  let addresses;
  try { if (config.ok) addresses = agileFiAddresses(config.env.network); } catch { /* reported during capture */ }
  json(join(dir, "environment.json"), {
    instanceId,
    network: config.ok ? config.env.network : null, provider: config.ok ? config.env.provider.kind : null,
    addresses: addresses ?? null, missing: config.ok ? [] : config.missing,
  });
}

export function captureEndpoints(dir, results) {
  const captures = [];
  for (const { id } of results) {
    let manifest;
    try {
      manifest = JSON.parse(readFileSync(join(dir, id, "evidence-manifest.json"), "utf8"));
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      continue;
    }
    for (const snapshot of manifest.snapshots) {
      if (snapshot.status === "OK" && snapshot.file && snapshot.state) captures.push({ id, ...snapshot });
    }
  }
  const initial = captures.find(({ phase }) => phase === "before");
  const final = captures.findLast(({ phase }) => phase === "after");
  const copy = (endpoint, capture) => {
    const target = join(dir, endpoint);
    mkdirSync(target);
    json(join(target, "capture.json"), capture ?? { status: "MISSING" });
    if (!capture) return;
    copyFileSync(join(dir, capture.id, capture.file), join(target, "wallets.json"));
    copyFileSync(join(dir, capture.id, capture.state), join(target, "state.json"));
  };
  copy("initial", initial);
  copy("final", final);
  return Boolean(initial && final);
}

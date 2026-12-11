import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  rmSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";

const stamp = (iso) => iso.replaceAll("-", "").replaceAll(":", "").replace("T", "-").replace(".", "-");
export const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function openEvidenceDirectory(output, cwd, label) {
  const dir = output === undefined
    ? mkdtempSync(join(tmpdir(), `${label}-${stamp(new Date().toISOString())}-`))
    : resolve(cwd, output);
  mkdirSync(dir, { recursive: true });
  if (readdirSync(dir).length || existsSync(dir + ".zip")) {
    throw new Error(`Evidence already exists: ${dir}. Use a new directory.`);
  }
  writeFileSync(join(dir, ".started"), "", { flag: "wx", mode: 0o600 });
  return dir;
}

export function json(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, (_, data) => typeof data === "bigint" ? data.toString() : data, 2) + "\n", { flag: "wx" });
}

export function filesIn(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) throw new Error("Symbolic links are not supported in the evidence tree");
    if (entry.isDirectory()) return filesIn(path);
    return entry.isFile() ? [path] : [];
  }).sort();
}

export function finishEvidence(dir, summary, report, { zip = true } = {}) {
  json(join(dir, "summary.json"), summary);
  writeFileSync(join(dir, "summary.txt"), report + "\n", { flag: "wx" });
  const files = filesIn(dir).filter((path) => basename(path) !== ".started");
  const sums = files.map((path) => `${hash(readFileSync(path))}  ${relative(dir, path)}`);
  writeFileSync(join(dir, "SHA256SUMS"), sums.join("\n") + "\n", { flag: "wx" });
  console.log(`Evidence directory: ${dir}`);
  if (!zip) return;

  const staging = mkdtempSync(join(dirname(dir), ".evidence-zip-"));
  try {
    const temporary = join(staging, "evidence.zip");
    execFileSync("zip", ["-q", "-r", temporary, ".", "-x", "*/.started", ".started"], { cwd: dir });
    linkSync(temporary, dir + ".zip");
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
  console.log(`Evidence ZIP: ${dir}.zip`);
}

/** A successful child exit is insufficient when the audit files are missing. */
export function verifyCaseEvidence(dir) {
  const required = [
    "run-info.json", "environment.json", "expected.json", "stdout.log", "stderr.log", "positive-controls.json",
    "evidence-manifest.json", "result.json", "report.txt", "summary.json", "summary.txt",
  ];
  const files = new Map(filesIn(dir).map((path) => [relative(dir, path), path]));
  const checksums = new Map();
  const lines = readFileSync(join(dir, "SHA256SUMS"), "utf8").trim().split("\n");
  for (const line of lines) {
    const match = /^([a-f0-9]{64})  (.+)$/.exec(line);
    if (!match || checksums.has(match[2])) throw new Error("Invalid case checksums");
    checksums.set(match[2], match[1]);
  }
  const requiredSnapshots = JSON.parse(readFileSync(join(dir, "evidence-manifest.json"), "utf8")).snapshots;
  for (const phase of ["before", "after"]) {
    const entry = requiredSnapshots.find((snapshot) => snapshot.phase === phase && snapshot.status === "OK");
    if (!entry?.file || !entry.state) throw new Error(`Missing ${phase} snapshot`);
    required.push(entry.file, entry.state);
  }
  for (const name of required) {
    if (!checksums.has(name)) throw new Error(`Missing evidence file: ${name}`);
  }
  for (const [name, expected] of checksums) {
    if (!files.has(name) || hash(readFileSync(files.get(name))) !== expected) {
      throw new Error(`Evidence checksum failed: ${name}`);
    }
  }
}

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { getKoiosApiToken } from "../../dist/koios-auth.js";
import { deploymentPath, instanceDirectory, invocationDirectory, recordsRoot, settingsPath } from "./paths.mjs";
import { filesIn, hash } from "./evidence-files.mjs";

function secretValues() {
  const values = Object.entries(process.env)
    .filter(([name]) => /MNEMONIC|API_KEY|API_TOKEN|SECRET|PASSWORD|PRIVATE_KEY|AUTH_TOKEN/.test(name))
    .map(([, value]) => value?.trim()).filter(Boolean);
  try {
    const token = getKoiosApiToken();
    if (token) values.push(token);
  } catch {
    // Invalid provider credentials are already reported by configuration checks.
  }
  const representations = values.flatMap((value) => [value, value.replace(/\s+/g, " "), encodeURIComponent(value)]);
  return [...new Set(representations)].sort((a, b) => b.length - a.length);
}

export function evidenceRedactor() {
  const secrets = secretValues();
  return (value) => {
    let safe = String(value);
    for (const secret of secrets) safe = safe.split(secret).join("[REDACTED]");
    return safe.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]");
  };
}

function resolveExistingParents(path) {
  if (existsSync(path)) return realpathSync(path);
  return join(resolveExistingParents(dirname(path)), basename(path));
}

export function checkEvidencePath(output) {
  if (output === undefined) return;
  const archive = resolveExistingParents(recordsRoot);
  const evidence = resolveExistingParents(resolve(invocationDirectory, output));
  const relativeToRecords = relative(archive, evidence);
  if (relativeToRecords === "" ||
      (!relativeToRecords.startsWith(".." + sep) && relativeToRecords !== ".." && !isAbsolute(relativeToRecords))) {
    throw new Error("Evidence directory must be outside the permanent transaction archive");
  }
}

export function operationalFiles() {
  const paths = filesIn(instanceDirectory).filter((path) =>
    path.endsWith(".json") && !relative(instanceDirectory, path).split("/").some((part) => part.startsWith(".env")));
  return new Map(paths.map((path) => [relative(instanceDirectory, path), path]));
}

export function caseFiles() {
  const files = operationalFiles();
  for (const [name, source] of [["settings.json", settingsPath], ["deployment.json", deploymentPath]]) {
    for (const suffix of ["", ".pending"]) {
      if (existsSync(source + suffix)) {
        files.set(join("local-deployment", name + suffix), source + suffix);
      }
    }
  }
  return files;
}

export function inventory(files) {
  return new Map([...files].map(([name, path]) => [name, hash(readFileSync(path))]));
}

export function copyRecords(files, dir, previous = new Map()) {
  const copied = [];
  const redact = evidenceRedactor();
  for (const [name, source] of files) {
    const bytes = readFileSync(source);
    if (previous.get(name) === hash(bytes)) continue;
    const content = bytes.toString("utf8");
    const record = JSON.parse(content);
    if (redact(content) !== content || /"(?:[^"]*mnemonic|[^"]*api[_-]?(?:token|key)|[^"]*private[_-]?key|authorization|[^"]*password)"\s*:/i.test(content)) {
      throw new Error(`Sensitive content detected in operational file ${name}`);
    }
    const target = join(dir, name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, bytes, { flag: "wx" });
    copied.push({ name, record });
  }
  return copied;
}

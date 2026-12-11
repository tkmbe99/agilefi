import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import {
  chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync,
  renameSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { readTransactionRecord, withTransactionArchiveLock } from "./transaction-archive.mjs";

const usage = "Usage: node tools/migrate-transaction-archive.mjs [--plan | --apply | --verify] [network] [instance]";
const subdirectories = ["transactions", "dry-runs"];

function readRecords(root, network, instanceId) {
  const records = [];
  const ids = new Set();
  for (const folder of subdirectories) {
    const directory = join(root, folder);
    if (!existsSync(directory)) continue;
    for (const file of readdirSync(directory, { withFileTypes: true })) {
      assert.ok(file.isFile() && file.name.endsWith(".json"), `Unexpected entry: ${folder}/${file.name}`);
      const path = join(directory, file.name);
      const record = readTransactionRecord(path);
      assert.equal(record.network, network, `Network mismatch: ${file.name}`);
      assert.equal(record.instanceId, instanceId, `Instance mismatch: ${file.name}`);
      assert.ok(!ids.has(record.recordId), `Duplicate record ID: ${record.recordId}`);
      ids.add(record.recordId);
      assert.ok(record.mode === "dry-run" || record.mode === "submit", `Invalid mode: ${file.name}`);
      const match = new RegExp(`^${instanceId}-(?:DRY-)?(\\d{6})-([a-z]+(?:-[a-z]+)*)$`).exec(record.recordId);
      const legacy = record.recordId === `${instanceId}-PP-04-finance-payment` &&
        record.testId === "PP-04" && record.mode === "submit" &&
        record.status === "CONFIRMED" && record.operation === "PayAsFinance" &&
        /^[a-f0-9]{64}$/.test(record.transaction?.id ?? "");
      assert.ok(match || legacy, `Unsupported record name: ${file.name}`);
      if (match) {
        assert.equal(record.sequence, Number(match[1]), `Sequence mismatch: ${file.name}`);
        assert.ok(record.sequence > 0, `Invalid sequence: ${file.name}`);
      }
      records.push({ path, folder, record, slug: match?.[2] ?? "finance-payment", legacy });
    }
  }
  return records;
}

function verify(root, network, instanceId) {
  const entries = readRecords(root, network, instanceId);
  const ids = new Map(entries.map(({ record }) => [record.recordId, record]));
  for (const folder of subdirectories) {
    assert.ok(existsSync(join(root, folder)), `Missing ${folder} directory`);
    const ordered = entries.filter((entry) => entry.folder === folder)
      .sort((a, b) => a.record.sequence - b.record.sequence);
    for (const [index, { path, record, slug }] of ordered.entries()) {
      const dry = folder === "dry-runs";
      const sequence = index + 1;
      const stem = dry ? `${instanceId}-DRY` : instanceId;
      assert.equal(record.sequence, sequence, `Sequence gap in ${folder}`);
      assert.equal(record.recordId, `${stem}-${String(sequence).padStart(6, "0")}-${slug}`);
      assert.equal(record.mode, dry ? "dry-run" : "submit");
      assert.equal(statSync(path).mode & 0o777, 0o644, `Unexpected permissions: ${path}`);
      if (record.relatedDryRunId !== undefined) {
        const linked = ids.get(record.relatedDryRunId);
        assert.ok(!dry && linked?.mode === "dry-run" && linked.operation === record.operation &&
          (!linked.testId || !record.testId || linked.testId === record.testId),
        `Invalid dry-run reference in ${record.recordId}: ${record.relatedDryRunId}`);
      }
    }
    console.log(`Verified ${ordered.length} records in ${folder}/`);
  }
}

function containsEvidence(actual, original) {
  if (original !== null && typeof original === "object" && !Array.isArray(original)) {
    return actual !== null && typeof actual === "object" &&
      Object.entries(original).every(([key, value]) => containsEvidence(actual[key], value));
  }
  return isDeepStrictEqual(actual, original);
}

function consolidateLegacy(entries) {
  const active = entries.filter((entry) => !entry.legacy);
  for (const legacy of entries.filter((entry) => entry.legacy)) {
    const matching = active.filter(({ record }) =>
      record.mode === "submit" && record.testId === "PP-04" && record.operation === legacy.record.operation);
    if (matching.length === 0) {
      active.push(legacy);
      continue;
    }
    assert.equal(matching.length, 1, "Ambiguous PP-04 duplicate");
    const [current] = matching;
    const { recordId, sequence, ...original } = legacy.record;
    assert.equal(current.record.transaction?.id, original.transaction.id, "PP-04 transaction IDs differ");
    assert.ok(containsEvidence(current.record, original), "Numbered PP-04 does not preserve all legacy evidence");
    current.record = {
      ...current.record,
      legacyRecordIds: [...new Set([...(current.record.legacyRecordIds ?? []), recordId])],
    };
    current.consolidated = recordId;
  }
  return active;
}

function plan(entries, instanceId) {
  const counts = { "dry-run": 0, submit: 0 };
  const ids = new Map();
  const legacyIds = new Map();
  const mapped = consolidateLegacy(entries).sort((a, b) =>
    (a.record.sequence ?? 0) - (b.record.sequence ?? 0) || a.record.recordId.localeCompare(b.record.recordId),
  ).map(({ record, slug, folder: oldFolder, consolidated }) => {
    const dry = record.mode === "dry-run";
    const sequence = ++counts[record.mode];
    const stem = dry ? `${instanceId}-DRY` : instanceId;
    const recordId = `${stem}-${String(sequence).padStart(6, "0")}-${slug}`;
    const migrated = { ...record, recordId, sequence };
    if (recordId !== record.recordId) {
      migrated.legacyRecordIds = [...new Set([...(record.legacyRecordIds ?? []), record.recordId])];
    }
    const folder = dry ? "dry-runs" : "transactions";
    ids.set(record.recordId, recordId);
    for (const oldId of record.legacyRecordIds ?? []) {
      if (!legacyIds.has(oldId)) legacyIds.set(oldId, new Set());
      legacyIds.get(oldId).add(recordId);
    }
    return { oldId: record.recordId, oldFolder, folder, record: migrated, consolidated };
  });
  const byNewId = new Map(mapped.map(({ record }) => [record.recordId, record]));
  for (const { record } of mapped) {
    if (record.relatedDryRunId === undefined) continue;
    const activeId = ids.get(record.relatedDryRunId);
    const historical = [...(legacyIds.get(record.relatedDryRunId) ?? [])];
    const candidates = [...new Set([activeId, ...historical])].filter((id) => {
      const target = byNewId.get(id);
      return target?.mode === "dry-run" && target.operation === record.operation &&
        (!target.testId || !record.testId || target.testId === record.testId);
    });
    const relatedId = candidates.includes(activeId) ? activeId : candidates.length === 1 ? candidates[0] : null;
    assert.ok(record.mode === "submit" && relatedId, `Unresolved dry-run reference: ${record.relatedDryRunId}`);
    record.relatedDryRunId = relatedId;
  }
  return mapped;
}

function apply(root, mapped, network, instanceId) {
  const staging = mkdtempSync(join(root, ".archive-migration-"));
  const backup = join(staging, "original");
  const next = join(staging, "next");
  mkdirSync(backup);
  mkdirSync(next);
  for (const folder of subdirectories) mkdirSync(join(next, folder));
  const replaced = [];
  const saved = [];
  try {
    for (const { folder, record } of mapped) {
      const path = join(next, folder, `${record.recordId}.json`);
      writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, { flag: "wx", mode: 0o644 });
      chmodSync(path, 0o644);
      assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), record);
    }
    verify(next, network, instanceId);
    for (const folder of subdirectories) {
      const current = join(root, folder);
      if (existsSync(current)) {
        renameSync(current, join(backup, folder));
        saved.push(folder);
      }
      renameSync(join(next, folder), current);
      replaced.push(folder);
    }
    verify(root, network, instanceId);
  } catch (error) {
    for (const folder of replaced.reverse()) renameSync(join(root, folder), join(next, folder));
    for (const folder of saved.reverse()) renameSync(join(backup, folder), join(root, folder));
    throw error;
  }
  rmSync(next, { recursive: true });
  console.log(`Migration complete. Original files preserved at ${backup}`);
}

function main(args) {
  if (args[0] === "--help") {
    console.log(usage);
    return;
  }
  const [action = "--plan", network = "preprod", instanceId = "AGILEFI001"] = args;
  assert.ok(args.length <= 3 && ["--plan", "--apply", "--verify"].includes(action), usage);
  assert.ok(["preprod", "preview", "devnet", "mainnet"].includes(network), "Unsupported network");
  assert.match(instanceId, /^AGILEFI\d+$/);
  const root = resolve("../agilefi-records", network, instanceId);
  assert.ok(existsSync(root), `Instance does not exist: ${root}`);
  withTransactionArchiveLock(root, () => {
    if (action === "--verify") {
      verify(root, network, instanceId);
      return;
    }
    const entries = readRecords(root, network, instanceId);
    const mapped = plan(entries, instanceId);
    for (const { oldId, oldFolder, folder, record, consolidated } of mapped) {
      console.log(`${oldFolder}/${oldId}.json -> ${folder}/${record.recordId}.json`);
      if (consolidated) console.log(`Consolidated verified duplicate: ${consolidated}.json`);
    }
    if (action === "--apply") {
      const unchanged = mapped.length === entries.length && mapped.every(({ oldId, oldFolder, folder, record }) =>
        oldId === record.recordId && oldFolder === folder) &&
        subdirectories.every((folder) => existsSync(join(root, folder))) &&
        entries.every(({ path }) => (statSync(path).mode & 0o777) === 0o644);
      if (unchanged) verify(root, network, instanceId);
      else apply(root, mapped, network, instanceId);
    }
  });
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}

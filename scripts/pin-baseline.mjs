#!/usr/bin/env node
/**
 * Pin integrity baseline.
 *
 * package-lock.json records a sha512 for every pin, but that record only means
 * something when it is compared against something that does not move. This
 * script is that fixed point: it writes the baseline once, deliberately, and
 * verifies against it from then on.
 *
 * Why it exists: a "N of M pins drifted" claim was reported once with no named
 * baseline and could not be reproduced. Every future count should be able to
 * say what it was counted against.
 *
 *   node scripts/pin-baseline.mjs                 verify lockfile against baseline
 *   node scripts/pin-baseline.mjs --write         regenerate baseline (deliberate act)
 *   node scripts/pin-baseline.mjs --registry      also compare against registry metadata
 *   node scripts/pin-baseline.mjs --json          machine-readable output
 *   node scripts/pin-baseline.mjs --baseline=path verify against a different baseline
 *   node scripts/pin-baseline.mjs --lock=path     verify a different lockfile (e.g. another branch)
 *
 * Exit codes: 0 clean, 1 drift detected, 2 usage or IO error.
 *
 * --registry is opt-in because it is the only layer that touches the network,
 * and because comparing against live registry metadata is what produced the
 * unreproducible count in the first place. Offline verification is the default.
 */
import { readFile, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");

const argv = process.argv.slice(2);
const has = (flag) => argv.some((a) => a === flag || a.startsWith(`${flag}=`));
const value = (flag) => {
  const hit = argv.find((a) => a.startsWith(`${flag}=`));
  return hit ? hit.slice(flag.length + 1) : null;
};

const LOCK_PATH = value("--lock")
  ? path.resolve(value("--lock"))
  : path.join(ROOT, "package-lock.json");
const DEFAULT_BASELINE = path.join(HERE, "pin-baseline.json");

/** Editors and shells on Windows happily prepend a BOM; JSON.parse refuses it. */
const stripBom = (text) => text.replace(/^\uFEFF/, "");

const WRITE = has("--write");
const REGISTRY = has("--registry");
const JSON_OUT = has("--json");
const BASELINE_PATH = value("--baseline") ?? DEFAULT_BASELINE;

/** Read the lockfile into a name@version -> integrity map. */
async function readLock() {
  const lock = JSON.parse(stripBom(await readFile(LOCK_PATH, "utf8")));
  const pins = new Map();
  const conflicts = [];

  for (const [entryPath, entry] of Object.entries(lock.packages ?? {})) {
    // The "" entry is the root project, not a pin. Link entries carry no bytes.
    if (!entryPath || !entry.version) continue;

    const at = entryPath.lastIndexOf("node_modules/");
    const name = entry.name ?? (at >= 0 ? entryPath.slice(at + "node_modules/".length) : entryPath);
    const key = `${name}@${entry.version}`;
    const integrity = entry.integrity ?? null;

    if (pins.has(key) && pins.get(key) !== integrity) {
      // Same name and version pinned to two different byte sets. This is an
      // anomaly in its own right, not something to silently overwrite.
      conflicts.push({ key, entries: [pins.get(key), integrity] });
      continue;
    }
    pins.set(key, integrity);
  }

  return { lockfileVersion: lock.lockfileVersion ?? null, pins, conflicts };
}

function diff(baselinePins, lockPins) {
  const added = [];
  const removed = [];
  const changed = [];

  for (const [key, integrity] of lockPins) {
    if (!(key in baselinePins)) {
      added.push({ key, integrity });
    } else if (baselinePins[key] !== integrity) {
      changed.push({ key, baseline: baselinePins[key], current: integrity });
    }
  }
  for (const key of Object.keys(baselinePins)) {
    if (!lockPins.has(key)) removed.push(key);
  }

  return { added, removed, changed };
}

async function checkRegistry(pins) {
  const keys = [...pins.keys()];
  const results = [];
  let cursor = 0;

  const worker = async () => {
    while (cursor < keys.length) {
      const key = keys[cursor++];
      const at = key.lastIndexOf("@");
      const name = key.slice(0, at);
      const version = key.slice(at + 1);
      const url = `https://registry.npmjs.org/${name.replace("/", "%2f")}/${version}`;

      try {
        const res = await fetch(url);
        if (!res.ok) {
          results.push({ key, status: res.status });
          continue;
        }
        const body = await res.json();
        const remote = body?.dist?.integrity ?? null;
        results.push({ key, remote, match: remote === pins.get(key) });
      } catch (err) {
        results.push({ key, error: err.message });
      }
    }
  };

  await Promise.all(Array.from({ length: 8 }, worker));
  return results;
}

function report({ lock, baseline, drift, registry }) {
  const clean =
    drift.added.length === 0 &&
    drift.removed.length === 0 &&
    drift.changed.length === 0 &&
    lock.conflicts.length === 0 &&
    (!registry || registry.every((r) => r.match === true));

  if (JSON_OUT) {
    return {
      clean,
      lockfileVersion: lock.lockfileVersion,
      pinCount: lock.pins.size,
      baselineGeneratedAt: baseline.generatedAt ?? null,
      baselinePinCount: Object.keys(baseline.pins ?? {}).length,
      drift,
      conflicts: lock.conflicts,
      registry: registry ?? null,
    };
  }

  const lines = [];
  lines.push(
    `openlevel pin baseline — ${lock.pins.size} pins (lockfileVersion ${lock.lockfileVersion})`,
  );
  lines.push(`baseline generated ${baseline.generatedAt ?? "unknown"}`);

  if (lock.conflicts.length > 0) {
    lines.push("");
    lines.push(`CONFLICT  ${lock.conflicts.length} name@version pinned to differing bytes`);
    for (const c of lock.conflicts) lines.push(`  ${c.key}`);
  }

  const total = drift.added.length + drift.removed.length + drift.changed.length;
  lines.push("");
  if (total === 0 && lock.conflicts.length === 0) {
    lines.push("OK  no drift");
  } else if (total > 0) {
    lines.push(`DRIFT  ${total}`);
    for (const c of drift.changed) {
      lines.push(`  changed  ${c.key}`);
      lines.push(`    baseline ${c.baseline}`);
      lines.push(`    current  ${c.current}`);
    }
    for (const a of drift.added) lines.push(`  added    ${a.key}`);
    for (const r of drift.removed) lines.push(`  removed  ${r}`);
  }

  if (registry) {
    const bad = registry.filter((r) => r.match !== true);
    lines.push("");
    lines.push(
      bad.length === 0
        ? `registry  ${registry.length} pins match published metadata`
        : `registry  ${bad.length} of ${registry.length} disagree with published metadata`,
    );
    for (const b of bad.slice(0, 20)) {
      lines.push(`  ${b.key}${b.status ? `  http ${b.status}` : ""}${b.error ? `  ${b.error}` : ""}`);
      if (b.remote) lines.push(`    published ${b.remote}`);
    }
    if (bad.length > 20) lines.push(`  ... ${bad.length - 20} more`);
  }

  return { clean, text: lines.join("\n") };
}

async function main() {
  const lock = await readLock();

  if (WRITE) {
    const pins = {};
    for (const key of [...lock.pins.keys()].sort()) pins[key] = lock.pins.get(key);

    const baseline = {
      generatedAt: new Date().toISOString(),
      lockfileVersion: lock.lockfileVersion,
      pinCount: lock.pins.size,
      pins,
    };
    await writeFile(BASELINE_PATH, `${JSON.stringify(baseline, null, 2)}\n`, "utf8");

    if (!JSON_OUT) {
      console.log(`wrote ${BASELINE_PATH}`);
      console.log(`  ${lock.pins.size} pins, lockfileVersion ${lock.lockfileVersion}`);
    }
    return 0;
  }

  let baseline;
  try {
    baseline = JSON.parse(stripBom(await readFile(BASELINE_PATH, "utf8")));
  } catch (err) {
    console.error(`cannot read baseline at ${BASELINE_PATH}`);
    console.error(`  ${err.message}`);
    console.error("  run: node scripts/pin-baseline.mjs --write");
    return 2;
  }

  const drift = diff(baseline.pins ?? {}, lock.pins);
  const registry = REGISTRY ? await checkRegistry(lock.pins) : null;
  const out = report({ lock, baseline, drift, registry });

  console.log(JSON_OUT ? JSON.stringify(out, null, 2) : out.text);
  return out.clean ? 0 : 1;
}

process.exitCode = await main();

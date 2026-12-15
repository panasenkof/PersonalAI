"use strict";
/**
 * PLAN.md orders current work. The register tracks its status separately
 * from the historical IDs. Structural checks are not product acceptance.
 *
 * Usage from mobile/: node scripts/check-roadmap-integrity.cjs
 * Zero npm dependencies so it can run before npm ci.
 */
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..", "..");
const read = file => fs.readFileSync(path.join(root, file), "utf8");
const plan = read("PLAN.md");
const ledger = read("Plans/ROADMAP_STATUS.md");

assert.match(plan, /^# Единый план PersAI — ред\. \d+/);
assert.match(plan, /\[Plans\/ROADMAP_STATUS\.md\]\(Plans\/ROADMAP_STATUS\.md\)/);

// Compare the active tables, not prose, historical stages or archived rows.
// Use author-controlled keys so inserting a new step needs no CI code change.
function currentRows(document, column) {
  const lines = document.split(/\r?\n/);
  const headers = lines.filter(line => line.startsWith("| Ключ | " + column + " |"));
  assert.equal(headers.length, 1, "Expected one current table: " + column);
  const rows = new Map();
  for (const line of lines.slice(lines.indexOf(headers[0]) + 2)) {
    if (!line.startsWith("|")) break;
    const cells = line.slice(1, -1).split("|").map(cell => cell.trim());
    assert.ok(line.endsWith("|") && cells.length === 3 && cells.every(Boolean), "Incomplete row: " + line);
    assert.ok(!rows.has(cells[0]), "Duplicate current key: " + cells[0]);
    rows.set(cells[0], cells[1]);
  }
  assert.ok(rows.size, "No current entries: " + column);
  return rows;
}
const queue = currentRows(plan, "Что получает человек");
const statuses = currentRows(ledger, "Состояние");
assert.deepEqual([...statuses.keys()].sort(), [...queue.keys()].sort(), "Plan and status keys differ");
const next = [...queue.keys()].find(key => statuses.get(key) !== "DONE");
const active = [...queue.keys()].filter(key => statuses.get(key) === "ACTIVE");
assert.deepEqual(active, next ? [next] : [], "Mark only the first unfinished plan entry ACTIVE");

const cases = read("Plans/AGENT_SCENARIO_ACCEPTANCE.md");
const ids = [...cases.matchAll(/^### ([SA]\d{2}|X\d{3})\./gm)].map(m => m[1]);
const base = Array.from({length: 24}, (_, i) => "S" + String(i + 1).padStart(2, "0"))
  .filter(id => id !== "S15").concat(["A01","A02","A03","A04","A05","A06","A07"]);
const extensions = ids.filter(id => id.startsWith("X"));
assert.deepEqual(ids.filter(id => !id.startsWith("X")).sort(), base.sort(), "Missing or duplicate S/A scenario");
assert.ok(extensions.length >= 15, "Lost universal scenarios X001–X015");
assert.deepEqual(extensions, extensions.map((_, i) => "X" + String(i + 1).padStart(3, "0")),
  "Append X scenarios without gaps or duplicates");
for (const ref of plan.matchAll(/\b([SA]\d{2}|X\d{3})\b/g)) {
  assert.ok(ids.includes(ref[1]), "Unknown scenario in PLAN.md: " + ref[1]);
}

const ledgerRows = [...ledger.matchAll(/^\|\s*(\d{1,3})\s*\|\s*([^|\n]+)\|\s*([^|\n]+)\|\s*([^|\n]+)\|$/gm)]
  .map(match => ({
    id: Number(match[1]),
    status: match[2].trim(),
    title: match[3].trim(),
    remaining: match[4].trim(),
  }));
const expected = Array.from({ length: 91 }, (_, i) => i + 1);
assert.deepEqual(ledgerRows.map(row => row.id), expected, "Plan register must list IDs 1–91 exactly once in order");
for (const row of ledgerRows) {
  assert.ok(row.status.length > 2 && row.title.length > 2 && row.remaining.length > 3,
    "Roadmap entry is incomplete: " + row.id);
}

// Since PLAN.md ред. 96 (11.11.2026) the ledger above is the single registry of
// IDs 1–91; the former duplicate «Постоянные номера новых задач (54–91)» table
// is preserved verbatim in the archived snapshot below, not in the work queue.
const archive = read("Plans/history/PLAN_FULL_2026-11-11.md");
assert.ok(archive.includes("### Постоянные номера новых задач (54–91)"),
  "Archived PLAN.md snapshot with the former 54–91 registry must be preserved");

for (const file of ["ARCHITECTURE.md", "Plans/UNIVERSAL_MEMORY.md", "openspec/changes/knowledge-export/proposal.md"]) {
  assert.ok(plan.includes("](" + file + ")") && read(file).trim(), "Missing plan contract or link: " + file);
}

const required = [
  "Plans/ASSISTANT_FEATURES.md",
  "Plans/LOCAL_MULTIMODAL_AI.md",
  "Plans/SMART_HOME.md",
  "Plans/ANDROID_PERFORMANCE.md",
  "docs/ANDROID_UI_TESTING.md",
  "docs/design/NEBULA_PRODUCTION_ROLLOUT.md",
  "docs/design/NEBULA_PERFORMANCE_GATE.md",
  "docs/DEVICE_QA.md",
  "openspec/changes/harness-evidence-improvement/tasks.md",
];
required.forEach(file => assert.ok(fs.existsSync(path.join(root, file)), "Missing preserved subplan: " + file));
assert.match(ledger, /42–53/);
assert.match(ledger, /83\.0–83\.6/);
assert.match(ledger, /№91/);
console.log(`Roadmap OK: ${queue.size} current entries, ${ids.length} assistant scenarios, 91 historical IDs and required documents.`);

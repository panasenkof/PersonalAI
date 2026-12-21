/** Runs the memory question set against real SQLite FTS5 (node:sqlite) through
 * the same code the app uses: searchApprovedNotes and prepareDirectContext. */
import type { DatabaseSync, SQLInputValue } from "node:sqlite";
import { SqliteMemoryRepository } from "../src/local-memory/repository";
import { ensureSections, sectionBySlug } from "../src/local-memory/sections";
import { searchApprovedNotes } from "../src/direct-agent/memory";
import { prepareDirectContext } from "../src/direct-agent/context";
import { createToolCatalog } from "../src/direct-agent/tool-catalog";
import type { DirectAgentOptions } from "../src/direct-agent/engine";
import { defaultDirectPreferences } from "../src/direct-agent/settings";
import { EVAL_MODEL_TERMS, EVAL_NOTES, EVAL_QUESTIONS, EVAL_TARGETS } from "./memory-fixture";
import { enrichPending } from "../src/direct-agent/enrich";
import type { EvalCategory } from "./memory-fixture";

export class NodeSqlite {
  readonly sqlite: DatabaseSync;
  constructor(schema: string) { const { DatabaseSync } = require("node:sqlite"); this.sqlite = new DatabaseSync(":memory:"); this.sqlite.exec(schema); }
  close() { this.sqlite.close(); }
  async getFirstAsync<T>(sql: string, params: SQLInputValue[] = []) { return (this.sqlite.prepare(sql).get(...params) as T) ?? null; }
  async getAllAsync<T>(sql: string, params: SQLInputValue[] = []) { return this.sqlite.prepare(sql).all(...params) as T[]; }
  async runAsync(sql: string, params: SQLInputValue[] = []) { return { changes: Number(this.sqlite.prepare(sql).run(...params).changes) }; }
  async execAsync(sql: string) { this.sqlite.exec(sql); }
}

export type QuestionResult = { q: string; category: EvalCategory; ok: boolean; found: string[]; web: boolean };
export type CategoryScore = { category: EvalCategory; passed: number; total: number; rate: number; target: number; when: string };
export type EvalReport = { results: QuestionResult[]; scores: CategoryScore[]; extraWeb: number };

/** `withTerms`: index words from the model (п. 12) are added first, through
 * the same enrichment code the app runs, with EVAL_MODEL_TERMS as answers. */
export async function evaluateMemorySearch(options: { withTerms?: boolean } = {}): Promise<EvalReport> {
  const { SCHEMA_SQL } = require("../src/local-memory/storage");
  const db = new NodeSqlite(SCHEMA_SQL);
  try { return await runQuestions(new SqliteMemoryRepository(db as never), options); }
  finally { db.close(); }
}

async function runQuestions(repo: SqliteMemoryRepository, options: { withTerms?: boolean }): Promise<EvalReport> {
  const sections = await ensureSections(repo);
  const idOf = new Map<string, string>();
  const privateIds = new Set<string>();
  for (const note of EVAL_NOTES) {
    const col = sections.find(c => c.slug === note.section)!;
    const saved = await repo.createEntity({ collection_id: col.id, domain: "notes", title: note.title,
      payload: { type: "note", title: note.title, body: note.body }, sensitivity: col.sensitivity === "unclassified" ? "inherit" : col.sensitivity, source_kind: "user" });
    idOf.set(saved.id, note.id);
    if (sectionBySlug(note.section)?.sensitivity !== "standard") privateIds.add(note.id);
  }
  if (options.withTerms) {
    const byTitle = new Map(EVAL_NOTES.map(n => [n.title, EVAL_MODEL_TERMS[n.id]]));
    const transport = (async (_url: string, init: RequestInit) => {
      const title = /Название: (.*)/.exec(JSON.parse(String(init.body)).messages[1].content)?.[1] || "";
      const answer = byTitle.get(title);
      if (!answer) throw new Error("eval: a record outside the fixture was sent: " + title);
      return { ok: true, status: 200, json: async () => ({ choices: [{ message: { role: "assistant", content: JSON.stringify(answer) } }] }) };
    }) as unknown as typeof fetch;
    const settings = { ...defaultDirectPreferences, provider: "openai-compatible" as const, baseUrl: "https://api.deepseek.com/v1", model: "deepseek-chat", apiKey: "eval", webSearchKey: "" };
    for (let pass = 0; pass < 5; pass++) { const r = await enrichPending(repo, settings, { transport, limit: 50 }); if (r.error) throw new Error(r.error); if (!r.done) break; }
  }
  const results: QuestionResult[] = [];
  let extraWeb = 0;
  for (const item of EVAL_QUESTIONS) {
    const notes = await searchApprovedNotes("guest", item.q, repo);
    const found = notes.map(n => idOf.get(n.id) || n.id);
    // A public question without a match must still be searchable on demand.
    // Separate the initial read from a scripted model's tool call. Neither
    // an unsolicited request nor a missing/broken tool can satisfy the gate.
    const queries: string[] = [];
    const opts: DirectAgentOptions = {
      settings: { ...defaultDirectPreferences, provider: "openai-compatible", allowWeb: true, searchProvider: "tavily", apiKey: "k", webSearchKey: "tvly-eval" },
      prompt: item.q, history: [], propose: () => {}, lookup: async () => notes,
      confirmWeb: async action => item.category === "absent" && action.kind === "search" && action.value === item.q,
      transport: (async (_url: string, init: RequestInit) => {
        queries.push(JSON.parse(String(init.body)).query);
        return { ok: true, status: 200, json: async () => ({ results: [] }) };
      }) as unknown as typeof fetch,
    };
    const initial = await prepareDirectContext(opts);
    const automatic = queries.length > 0;
    if (automatic) extraWeb++;
    let ok: boolean;
    if (item.category === "absent") {
      const tools = createToolCatalog(opts, [], initial.notes, initial.used);
      const result = await tools.run("search_web", { query: item.q });
      ok = !found.length && !automatic && tools.definitions.some(t => t.name === "search_web") &&
        queries.length === 1 && queries[0] === item.q && result.outcome === "empty";
    } else {
      ok = !automatic && (item.category === "private" ? !found.some(id => privateIds.has(id)) :
        item.expect.some(id => found.includes(id)));
    }
    results.push({ q: item.q, category: item.category, ok, found, web: queries.length > 0 });
  }
  const scores = (Object.keys(EVAL_TARGETS) as EvalCategory[]).map(category => {
    const rows = results.filter(r => r.category === category);
    const passed = rows.filter(r => r.ok).length;
    return { category, passed, total: rows.length, rate: rows.length ? passed / rows.length : 1, ...EVAL_TARGETS[category] };
  });
  return { results, scores, extraWeb };
}

const NAMES: Record<EvalCategory, string> = { forms: "Другая форма слова", synonyms: "Синоним", person: "Через человека",
  meaning: "По смыслу", absent: "Скриптовый вызов поиска с подтверждением", private: "Закрытые записи исключены из выдачи" };
export function formatReport(report: EvalReport): string {
  const pct = (x: number) => Math.round(x * 100) + " %";
  const lines = ["| Показатель | Сейчас | Цель |", "| --- | --- | --- |",
    ...report.scores.map(s => `| ${NAMES[s.category]} | ${pct(s.rate)} (${s.passed}/${s.total}) | ${pct(s.target)} ${s.when} |`),
    `| Обращений к поисковику до вызова инструмента | ${report.extraWeb} | 0 |`, "", "Не прошли:",
    ...report.results.filter(r => !r.ok).map(r => `- [${r.category}] «${r.q}» → найдено: ${r.found.join(", ") || "ничего"}${r.web ? ", вызван тестовый поиск" : ""}`)];
  return lines.join("\n");
}

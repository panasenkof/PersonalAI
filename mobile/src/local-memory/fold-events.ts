import { indexEntity } from "./search-index";
import { uid, type Row, type SQL } from "./repository/shared";
import { observationTime } from "./temporal-claims";

const PRIVACY = ["inherit", "standard", "sensitive", "secret"];

/** Text of a retired event. Without a text field its own words are kept, never dropped. */
function eventText(payload: Record<string, unknown>, kind: string): string {
  const words = (values: unknown[]) => values.filter((v): v is string => typeof v === "string" && Boolean(v.trim()));
  const named = words([payload.text, payload.body]);
  return (named.length ? named : words(Object.values(payload))).join("\n").trim() || kind;
}
function eventLine(row: Row): string {
  const text = eventText(JSON.parse(String(row.payload_json)), String(row.kind));
  const stamp = observationTime(row.occurred_at);
  const day = stamp ? new Date(stamp).toLocaleDateString("ru-RU", stamp.length === 10 ? { timeZone: "UTC" } : undefined) : "";
  return day ? day + " — " + text : text;
}

/** Notes used to carry separate dated events. They are now ordinary lines of
 * the note's own text. Runs inside the caller's transaction: once on upgrade
 * and after restoring an older backup. A note that held a private event
 * becomes private itself, so its text never opens to a provider this way. */
export async function foldEvents(db: SQL): Promise<void> {
  const owners = await db.getAllAsync<Row>("SELECT DISTINCT entity_id FROM memory_observations ORDER BY entity_id");
  for (const { entity_id: id } of owners) {
    const before = await db.getFirstAsync<Row>("SELECT * FROM memory_entities WHERE id=?", [String(id)]);
    const events = await db.getAllAsync<Row>(
      "SELECT * FROM memory_observations WHERE entity_id=? ORDER BY occurred_at,created_at,id", [String(id)]);
    if (!before) continue;
    let payload: Record<string, unknown>, lines: string[];
    // Unreadable JSON stays where it is: an upgrade must neither fail nor lose it.
    try { payload = JSON.parse(String(before.payload_json)); lines = events.map(eventLine); } catch { continue; }
    const body = [typeof payload.body === "string" ? payload.body.trimEnd() : "", ...lines].filter(Boolean).join("\n");
    const timestamp = new Date().toISOString();
    const after: Row = { ...before, payload_json: JSON.stringify({ ...payload, body }),
      sensitivity: [before, ...events].map(r => String(r.sensitivity))
        .reduce((a, b) => PRIVACY.indexOf(b) > Math.max(1, PRIVACY.indexOf(a)) ? b : a),
      record_version: Number(before.record_version) + 1, updated_at: timestamp };
    await db.runAsync("UPDATE memory_entities SET payload_json=?,sensitivity=?,record_version=?,updated_at=? WHERE id=?",
      [String(after.payload_json), String(after.sensitivity), Number(after.record_version), timestamp, String(id)]);
    await db.runAsync(`INSERT INTO memory_revisions(id,record_type,entity_id,observation_id,version,
      reason,actor_kind,before_json,after_json,created_at) VALUES (?,'entity',?,NULL,?,?,'system',?,?,?)`,
      [uid(), String(id), Number(after.record_version), "Отдельные события перенесены в текст",
        JSON.stringify(before), JSON.stringify(after), timestamp]);
    await db.runAsync("DELETE FROM memory_observations WHERE entity_id=?", [String(id)]);
    await indexEntity(db, String(id), timestamp);
  }
}

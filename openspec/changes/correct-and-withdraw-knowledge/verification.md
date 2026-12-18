# Проверка исходного поведения · Актуальность памяти · исправление, история и отзыв факта

Сохранённый этап — проверены код и контрольный опыт. Дальше оформить выводы в audit.md, подготовить proposal, design, tasks и specs/memory-integrity/spec.md, повторно проверить требования в review.md и OpenSpec. До открытия PR сверить все три проекта. Не реализовывать функции.

База [8243ac61](https://github.com/panasenkof/PersonalAI/commit/8243ac61e0933a613e6b48ec891865e283a41b93), 18.12.2026. Node 22.24.0, Europe/Moscow. Временная SQLite 3.54.1 с FTS5, схема и читатели приложения. Для тестовой среды мобильный crypto заменён на Node. База закрывается после опыта. Внешние модели не вызывались. Личные данные не использовались.

## Контроль до подготовки требований

Проверить сначала обновление ровно одной версии, отказ повторной записи и устаревшей ссылки. Затем отдельно проверить видимость старого маркера в теле, распознанном тексте и копии, до и после перестройки индекса. В конце убрать оба источника в одноразовой БД как отрицательный контроль. Это диагностика различия правки и отзыва.

## Повторение из корня репозитория

После установки зависимостей mobile. Команда извлекает тест из этого документа во временный файл mobile/eval и удаляет его по завершении.

```bash
cd mobile
export TZ=Europe/Moscow
(
  set -eu
  f=eval/audit-case2.ts
  test ! -e "$f"
  trap 'rm -f "$f"' EXIT
  sed -n '/^```ts$/,/^```$/p' ../openspec/changes/correct-and-withdraw-knowledge/verification.md | sed '1d;$d' >"$f"
  node node_modules/jest/bin/jest.js --ci --runInBand --testMatch "**/$f"
)
node node_modules/jest/bin/jest.js --ci --runInBand --runTestsByPath src/local-memory/__tests__/repository.test.ts src/local-memory/__tests__/temporal-claims.test.ts src/local-memory/__tests__/cross-domain-temporal.test.ts src/local-memory/__tests__/transaction.test.ts src/local-memory/__tests__/search-index.test.ts src/local-memory/__tests__/source-retrieval.test.ts src/local-memory/__tests__/backup.test.ts src/local-memory/__tests__/backup-msg6-roundtrip.test.ts src/local-memory/__tests__/upgrade.test.ts src/local-memory/__tests__/trash-clear.test.ts src/local-memory/__tests__/relational-proof.test.ts src/direct-agent/__tests__/memory-atomic-acl.test.ts src/direct-agent/__tests__/memory-dialogue-simulation.test.ts src/direct-agent/__tests__/memory-sql-acceptance.test.ts src/direct-agent/__tests__/proposals.test.ts src/direct-agent/__tests__/chat-proposals-unified.test.ts
```

Успешно прошли 352 тестов из 16 наборов. Наборы разных ревизий пересекаются. Два запуска отдельного опыта дали одинаковые строки измерений. После реализации сравнить изменения по смыслу. Дефект не следует фиксировать как обязательную норму.

```text
MEASURE {"was":true,"revision":2,"inRead":true,"inBody":false,"inCopy":true,"found":["D","M"],"rebuilt":["D","M"],"withoutCopy":["M"],"noOCR":[]}
```

NOT_RUN_PHYSICAL, NOT_RUN_LIVE_MODEL. В независимой слепой проверке и свободном использовании этот открытый пример не засчитывается.

## Изолированная диагностическая проверка

```ts
import { reindexAll } from "../src/local-memory/search-index";
import { NodeSqlite } from "./evaluate";
import { SCHEMA_SQL } from "../src/local-memory/storage";
import { SqliteMemoryRepository } from "../src/local-memory/repository";
import { insertEntity } from "../src/local-memory/repository/entities";
import { readApprovedNote, searchApprovedNotes, verifyNoteSources } from "../src/direct-agent/memory";

test("Смешанное свидетельство, независимая копия и конкурирующая правка", async () => {
  const db = new NodeSqlite(SCHEMA_SQL);
  const repo = new SqliteMemoryRepository(db as never);
  try {
    const c = await repo.createCollection({name:"Входящие", slug:"notes", sensitivity:"standard"});
    const old = "КОД771905", current = "КОД772006", keep = "Портовая 8";
    const original = {type:"note", title:"Офис", body:old+" · "+keep,
      extracted_text:"Скан: "+old, source_media:"document"};
    for (const [key,payload] of [["M",original],["D",{type:"note",body:"Копия "+old}]] as const) {
      await insertEntity(db as never, {collection_id:c.id, domain:"notes", sensitivity:"standard",
        source_kind:"user", title:"Офис", payload}, undefined, undefined, key);
    }
    const before = await readApprovedNote("eval","M",1,0,500,repo);
    await repo.reviseEntity("M",1,{...original,body:current+" · "+keep},"Исправление строки");
    await expect(repo.reviseEntity("M",1,{body:"устарело"},"Повтор")).rejects.toThrow("stale_memory_version");
    await expect(verifyNoteSources("eval",[{id:"M",version:1}],repo)).rejects.toThrow();
    const after = await readApprovedNote("eval","M",2,0,500,repo);
    expect(after.content).toContain(keep);
    expect(after.content).toContain(current);
    const found = (await searchApprovedNotes("eval",old,repo)).map(n=>n.id).sort();
    const bodyAfterEdit = String((await repo.entity("M"))?.payload.body);
    const copy = await readApprovedNote("eval","D",1,0,500,repo);
    await reindexAll(db as never);
    const rebuilt=(await searchApprovedNotes("eval",old,repo)).map(n=>n.id).sort();
    await repo.setEntityStatus("D",1,"archived");
    const withoutCopy=(await searchApprovedNotes("eval",old,repo)).map(n=>n.id).sort();
    await repo.reviseEntity("M",2,{type:"note",title:"Офис",body:current+" · "+keep},"Контроль без OCR");
    const noOCR=(await searchApprovedNotes("eval",old,repo)).map(n=>n.id).sort();
    console.log("MEASURE",JSON.stringify({
      was:before.content.includes(old), revision:after.revision, inRead:after.content.includes(old),
      inBody: bodyAfterEdit.includes(old),
      inCopy:copy.content.includes(old), found, rebuilt, withoutCopy, noOCR
    }));
  } finally { db.close(); }
});

jest.mock("expo-crypto",()=>({
  randomUUID:()=>require("node:crypto").randomUUID(),
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_:string,s:string)=>require("node:crypto").createHash("sha256").update(s).digest("hex"),
}));
```

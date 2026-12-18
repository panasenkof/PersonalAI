# Проверка исходного поведения · Выгрузка знаний · проверяемая сводка и локальный файл

Сохранённый этап — проверены код и контрольный опыт. Дальше оформить выводы в audit.md, подготовить proposal, design, tasks и specs/knowledge-export/spec.md, повторно проверить требования в review.md и OpenSpec. До открытия PR сверить все три проекта. Не реализовывать функции.

База [8243ac61](https://github.com/panasenkof/PersonalAI/commit/8243ac61e0933a613e6b48ec891865e283a41b93), 18.12.2026. Node 22.24.0, Europe/Moscow. Временная SQLite 3.54.1 с FTS5, схема и читатели приложения. Для тестовой среды мобильный crypto заменён на Node. База закрывается после опыта. Внешние модели не вызывались. Личные данные не использовались.

## Контроль до подготовки требований

Проверить гипотезу, что повторной проверки отмеченных строк и количества хватает для выдачи «всех». При неизменных отмеченных A и B заменить третью подходящую запись, затем добавить новую и изменить включённую. Независимый эталон — явные ID и версии. Файл не создаётся.

## Повторение из корня репозитория

После установки зависимостей mobile. Команда извлекает тест из этого документа во временный файл mobile/eval и удаляет его по завершении.

```bash
cd mobile
export TZ=Europe/Moscow
(
  set -eu
  f=eval/audit-case4.ts
  test ! -e "$f"
  trap 'rm -f "$f"' EXIT
  sed -n '/^```ts$/,/^```$/p' ../openspec/changes/knowledge-export/verification.md | sed '1d;$d' >"$f"
  node node_modules/jest/bin/jest.js --ci --runInBand --testMatch "**/$f"
)
node node_modules/jest/bin/jest.js --ci --runInBand --runTestsByPath src/local-memory/__tests__/agent-catalog.test.ts src/local-memory/__tests__/source-retrieval.test.ts src/local-memory/__tests__/extractions.test.ts src/local-memory/__tests__/backup.test.ts src/local-memory/__tests__/backup-settings.test.ts src/direct-agent/__tests__/article-citations.test.ts src/direct-agent/__tests__/article-read-coverage.test.ts src/direct-agent/__tests__/article-selection.test.ts src/direct-agent/__tests__/chat-local-articles.test.ts src/direct-agent/__tests__/selected-article-read.test.ts src/direct-agent/__tests__/tool-catalog-articles.test.ts src/direct-agent/__tests__/tool-catalog-note-reads.test.ts src/direct-agent/__tests__/multi-source-synthesis-scenarios.test.ts src/direct-agent/__tests__/agent-result.test.ts src/media/__tests__/share-destination.test.ts
```

Успешно прошли 188 тестов из 15 наборов. Наборы разных ревизий пересекаются. Два запуска отдельного опыта дали одинаковые строки измерений. После реализации сравнить изменения по смыслу. Дефект не следует фиксировать как обязательную норму.

```text
MEASURE {"start":3,"end":3,"before":[{"id":"A","version":1},{"id":"B","version":1},{"id":"C","version":1}],"now":[{"id":"A","version":1},{"id":"B","version":1},{"id":"D","version":1}],"afterInsert":[{"id":"A","version":1},{"id":"B","version":1},{"id":"D","version":1},{"id":"E","version":1}],"afterEdit":[{"id":"A","version":1},{"id":"B","version":2},{"id":"D","version":1},{"id":"E","version":1}]}
```

NOT_RUN_PHYSICAL, NOT_RUN_LIVE_MODEL. В независимой слепой проверке и свободном использовании этот открытый пример не засчитывается.

## Изолированная диагностическая проверка

```ts
import { NodeSqlite } from "./evaluate";
import { SCHEMA_SQL } from "../src/local-memory/storage";
import { SqliteMemoryRepository } from "../src/local-memory/repository";
import { insertEntity } from "../src/local-memory/repository/entities";
import { listAllowedNotes, countAllowedNotes } from "../src/local-memory/agent-catalog";
import { verifyNoteSources } from "../src/direct-agent/memory";

test("Версии показанного и актуальность области при том же количестве", async () => {
  const db=new NodeSqlite(SCHEMA_SQL);
  const sql=db as unknown as Parameters<typeof listAllowedNotes>[0];
  const repo=new SqliteMemoryRepository(db as never);
  try {
    const c=await repo.createCollection({name:"Входящие",slug:"notes",sensitivity:"standard"});
    const add=(id:string)=>insertEntity(db as never,{collection_id:c.id,domain:"notes",
      sensitivity:"standard",source_kind:"user",title:"Сезон",payload:{type:"note",body:id}},
      undefined,undefined,id);
    for(const id of ["A","B","C"])await add(id);
    const page=async()=> (await listAllowedNotes(sql,{limit:20})).records
      .map(({id,version})=>({id,version})).sort((a,b)=>a.id.localeCompare(b.id));
    const before=await page(), selected=before.filter(x=>x.id!=="C");
    const start=(await countAllowedNotes(sql,{})).count;
    await repo.setEntityStatus("C",1,"archived");
    await add("D");
    await verifyNoteSources("eval",selected,repo);
    await expect(verifyNoteSources("eval",before,repo)).rejects.toThrow();
    const now=await page(), end=(await countAllowedNotes(sql,{})).count;
    expect(start).toBe(end);
    expect(now).not.toEqual(before);
    await add("E");
    await verifyNoteSources("eval",now,repo);
    const afterInsert=await page();
    await repo.reviseEntity("B",1,{type:"note",body:"Правка"},"Контроль версии");
    await expect(verifyNoteSources("eval",now,repo)).rejects.toThrow();
    console.log("MEASURE",JSON.stringify({start,end,before,now,afterInsert,afterEdit:await page()}));
  } finally { db.close(); }
});

jest.mock("expo-crypto",()=>({
  randomUUID:()=>require("node:crypto").randomUUID(),
  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
  digestStringAsync:async(_:string,s:string)=>require("node:crypto").createHash("sha256").update(s).digest("hex"),
}));
```

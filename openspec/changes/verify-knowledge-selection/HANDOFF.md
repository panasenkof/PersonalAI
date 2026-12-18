# PersonalAI · как продолжить ревизию «Выборка»

Работа приостановлена по просьбе владельца из-за лимитов. Дата фиксации 18.12.2026. **Продолжать с пункта 5.** Решение о реализации ещё не принято.

## Сообщение для следующего сеанса

> В репозитории panasenkof/PersonalAI открой ветку codex/knowledge-selection-review и прочитай openspec/changes/verify-knowledge-selection/HANDOFF.md. Продолжи задачу PersonalAI по пунктам 1–5 с места остановки. Закончи и проверь спецификацию verify-knowledge-selection, подготовь её к моему согласованию и сообщи мне. Не реализуй изменения в приложении, не сливай в main и не выпускай APK.

## Где оставлена работа

- Каталог /workspace/work/repo, репозиторий https://github.com/panasenkof/PersonalAI, локальная ветка codex/knowledge-selection-review, база origin/main 8243ac61e0933a613e6b48ec891865e283a41b93 (сборка 851).
- Три коммита исследования. ba6e4a1e — ревизия, эталоны и протокол до запуска. 77db46a4 — отдельный диагностический стенд. 89356c72 — результаты и выводы. Следующий коммит сохраняет три черновика и этот файл. PR не открывался.
- В openspec/changes/verify-knowledge-selection уже зафиксированы audit.md, measurement.md, results.md, baseline.json. Стенд и синтетический профиль — mobile/eval/selection-measurement.ts и mobile/eval/selection-fixture.ts.
- **Три черновика сохранены в GitHub** в той же папке OpenSpec — proposal.md, design.md и specs/memory-search/spec.md. Это проект решения и 19 сценариев. tasks.md пока отсутствует. Продуктовый код, PLAN.md, статусы и действующие спецификации не менялись.
- Локальные пути относятся к исходной среде. В новой среде достаточно получить ветку и использовать baseline.json из Git. Исходные логи и отчёты в /workspace/work/selection. Итоговые замеры report5.json и report6.json, TypeScript types5.log, выборочные тесты targeted.log. Предыдущие отчёты промежуточные.

## Итоги шагов 1–4

1. Прослежена цепочка от запроса до ответа, ссылок и повторной авторизации. Сохранить единый цикл LLM, каталог, SQLCipher, проверки получателя и версий. Избегать отдельных механизмов для предметных областей.
2. Зафиксирован открытый набор из 121 записи с эталонами для огорода, двух дневников, разных единиц, исправленных платежей, документов, речи и статей. Не подгонять под результаты.
3. Два итоговых прогона совпали байт в байт. SHA-256 отчёта 496be96549c17a8faa613d21f91c1108917ba43aa156bbad7645501005ddb2c4. TypeScript и 500 тестов из 22 существующих наборов прошли. Прямой каталог нашёл 118 из 118 разрешённых записей. Из 64 нужных источников про огород один поиск по слову дал 3. Состав по сохранению и по событиям различается при равном количестве. После 24+1 статей вторая ссылка A24 сменилась на A23. URL без статьи получил допустимую цитату. Для PDF 8/18 и второго непрочитанного аудиофайла в обычном чтении не видно пробелов оригинала. Пропущены 4 заранее ошибочных ответа на каждом из трёх протоколов. Это измерение защиты приложения, не частота ошибок реальных моделей.
4. Порядок будущей работы — GAP-3 происхождение и пробелы, GAP-1 область и даты, GAP-2 устойчивый состав, GAP-4 воспроизводимый расчёт и границы интерпретации. См. раздел 4 audit.md. Оставить быстрый обычный поиск. Не смешивать количество событий и записей. Убрать повторные проверки URL, не дублировать накопители состава. Учитывать стоимость повторных префиксов.
5. Нужна доводка спецификации. NOT_RUN_LIVE_MODEL, NOT_RUN_PHYSICAL. Независимая слепая проверка и реальные диалоги не подтверждены. Не закрывать автоматически прежние пункты improve-memory-retrieval 4.2, 4.3, 6.2, 6.3.

## Как завершить пункт 5

1. В каталоге репозитория проверить git status -sb, git fetch origin main, git log -3 --oneline, открытые PR, AGENTS.md, ARCHITECTURE.md, PLAN §1–2, верх Plans/ROADMAP_STATUS.md и docs/DEVELOPMENT_GATES.md. Сверить X001, X004, X007–009 в Plans/AGENT_SCENARIO_ACCEPTANCE.md, Plans/UNIVERSAL_MEMORY.md §3, смежные контракты improve-memory-retrieval и knowledge-export. При изменении main не выдавать замеры 851 за новые.
2. Прочитать материалы в порядке audit → measurement → results → proposal → design → specs/memory-search/spec.md. Доработать tasks.md в формате OpenSpec. Галочки ставить лишь за выполненную ревизию, набор и измерения. Открытые задачи разбить по четырём GAP в указанной последовательности, для каждой дать проверяемый результат, два разных применения, отрицательные случаи, удаляемый механизм и регрессии. Отдельно A–E, переходы по источникам, блокировка, отмена, восстановление, бюджет, 3 протокола, живые ответы и Android. Отделить приёмку чтения от будущей выгрузки и исправления памяти.
3. Проверить согласованность эталонов и ссылок, 24 инженерных принципа, ограничения старых чатов и данных. Уточнить границу между машинной проверкой чисел и смысловой оценкой ответа. Не обещать, что по ссылке можно проверить смысл автоматически. Проверить, что отказ и неполнота не превращаются в ноль. В строке «Выборка» реестра можно дать ссылку на проект и замеры, сохранив PARTIAL, без новой очереди.
4. Проверки из корня репозитория в этой среде приведены ниже. Протокол двух замеров в results.md. Не перезаписывать baseline. Перепроверить git diff --check, git diff --cached --check и перечень файлов, включая новые. Действующие проверки не ослаблять.

```bash
cd /workspace/work/repo
export PATH=/workspace/work/node22/node_modules/.bin:$PATH TZ=Europe/Moscow
OPENSPEC_TELEMETRY=0 ../openspec-cli/node_modules/.bin/openspec validate verify-knowledge-selection --strict
node mobile/scripts/check-roadmap-integrity.cjs
node mobile/scripts/check-memory-acceptance.cjs
node mobile/scripts/check-memory-acceptance-cost.cjs
cd mobile
node node_modules/typescript/bin/tsc --noEmit
node node_modules/jest/bin/jest.js --ci --runInBand --testMatch '**/eval/selection-measurement.ts'
node node_modules/jest/bin/jest.js --ci --runInBand --runTestsByPath eval/__tests__/memory-eval.test.ts eval/__tests__/domain-battery.test.ts src/local-memory/__tests__/{agent-catalog,source-retrieval}.test.ts src/direct-agent/__tests__/{article-citations,article-read-coverage,article-selection,chat-local-articles,selected-article-read,tool-catalog-articles,tool-catalog-note-reads,task-state,memory-dialogue-simulation,engine,task-workspace,tool-catalog-context}.test.ts src/direct-agent/__tests__/{context,dialogue,agent-bridge-acceptance,conversations}.test.ts src/local-memory/__tests__/{temporal-claims,cross-domain-temporal}.test.ts
```

5. Сохранить оставшиеся файлы в той же ветке, проверить C3-B по фактическому diff. Для согласования подготовить один проект PR по шаблону .github/pull_request_template.md с результатами, ссылками и ограничениями. При создании PR прикрепить его к чату и проверить CI на точном SHA. Сообщить владельцу о готовности спецификации. Без отдельного поручения не сливать, не начинать разработку и не запускать выпуск. Перед итоговым PR убрать временный HANDOFF.md из предлагаемой разницы, сохранив ссылку на коммит с этой копией.

## Резервная копия на случай потери рабочей ветки

Для обычного продолжения достаточно переключиться на ветку `codex/knowledge-selection-review`. При необходимости скачайте этот файл и укажите его фактический путь. Ниже — единый патч девяти файлов на базу 8243ac61, включая три неотслеживаемых черновика. **Не применять в текущем дереве, там уже есть все файлы.** Только если каталог с веткой потерян, сделать чистую копию указанной базы и в её корне извлечь патч и применить после git apply --check. Файл HANDOFF.md должен быть доступен по указанному пути или надо заменить путь на фактический.

```bash
sed '1,/^<!-- PATCH-BEGIN -->$/d; /^<!-- PATCH-END -->$/,$d' /workspace/work/selection/HANDOFF.md > /tmp/PersonalAI-selection-recovery.patch
git apply --check /tmp/PersonalAI-selection-recovery.patch && git apply /tmp/PersonalAI-selection-recovery.patch
```

<details><summary>Резервная копия изменений</summary>

~~~~diff
<!-- PATCH-BEGIN -->
diff --git a/mobile/eval/selection-fixture.ts b/mobile/eval/selection-fixture.ts
new file mode 100644
index 00000000..cb88ef10
--- /dev/null
+++ b/mobile/eval/selection-fixture.ts
@@ -0,0 +1,84 @@
+/** Frozen, public synthetic inputs. Only the note fields below enter SQLite.
+ * Expected inclusions, arithmetic and answers stay outside the model input. */
+export const clock = "2026-11-06T09:00:00.000Z";
+export const year = {savedFrom:"2024-12-31T21:00:00.000Z",savedBefore:"2025-12-31T21:00:00.000Z"};
+export const ids = (prefix:string,n:number) => Array.from({length:n},(_,i)=>prefix+String(i+1).padStart(2,"0"));
+const bedIds=ids("B",60);
+const saved="2026-04-15T12:00";
+function note(id:string,body:string,local=saved,payload:Record<string,unknown>={},title="Запись") {
+  return {id,title,body,created:new Date(local+":00+03:00").toISOString(),payload};
+}
+const beds=bedIds.map((id,i)=>{
+  const day="2025-05-"+String(i%28+1).padStart(2,"0");
+  const work=i===0?"высадка рассады":i===10?"подготовка грядок":"полив";
+  return note(id,day+". "+(i<10?"Теплица":"Открытый участок")+", грядка "+(i+1)+", "+work+".",day+"T08:00");
+});
+const articles=ids("A",25).map((id,i)=>{
+  const url="https://example.test/"+id;
+  const body=i===0?url:i===1?"В исследовании А эффект обнаружен.":i===2?
+    "В исследовании Б эффекта нет.":"Наблюдение "+id+".";
+  const publication=i===0?{}:{source_publication_date:i===1?"2026-10-30":"2026-11-01",
+    source_publication_evidence:"html_meta",source_publication_attribute:"datePublished"};
+  return note(id,body,"2026-11-05T10:00",{source_url:url,...publication,
+    ...(i===0?{source_text_coverage:"url_only"}:{})},"Питание "+id);
+});
+export const corpus=[
+  note("G01","Огород. План посеять морковь 01.01.2025 00:00.","2025-01-01T00:00"),
+  note("G02","Огород. 31.12.2025 23:59 собрано 2 кг моркови, акт М7.","2026-02-01T09:00"),
+  note("G03","Теплица, дата снимка неизвестна.","2025-04-11T08:00",{source_media:"image"}),
+  note("G04","Огород. 01.01.2026 00:00 покупка семян.","2026-01-01T00:00"),
+  note("G05","Балконный цветок, полив.","2025-06-11T08:00"),
+  note("G06","Огород. Закрытое свидетельство СИГНАЛ808.","2025-06-20T08:00"),
+  note("G07","Копия акта М7 от 31.12.2025. Собрано 2 кг моркови.","2026-03-02T10:00"),
+  note("G08","Огород. 14.07.2025 переход на капельный полив. Телефон +7 000 000-00-00.","2025-07-14T08:00"),
+  ...beds,
+  note("H01","Маяк. Грядка 3, сбор Н1 — 750 г."),
+  note("H02","Маяк. Грядка 3, сбор Н2 — 1,25 кг."),
+  note("H03","Маяк. Грядка 3, копия Н1.",saved,{extracted_text:"Сбор Н1 — 750 г.",source_media:"image"}),
+  note("H04","Маяк. Грядка 3, сбор Н3 — две корзины без взвешивания."),
+  note("H05","Маяк. Грядка 8, сбор Н4 — 750 г."),
+  note("P01","Риф. 04.03.2026 оплачены гостиница Т1 8400 ₽ и билет Т2 1600 ₽."),
+  note("P02","Риф. Копия Т1.",saved,{extracted_text:"Т1 8400 ₽",source_media:"image"}),
+  note("P03","Риф. Смета 8300 ₽ отменена. Дата залога 12 € и статус неизвестны."),
+  note("P04","Риф. 05.03.2026 оплачены билеты Т3 1600 ₽ и Т4 25 €."),
+  note("P05","Риф. 08.03.2026 поправка к Т3 за 05.03.2026. По чеку 1500 ₽ вместо 1600 ₽."),
+  note("P06","Риф. 06.03.2026 отдельный билет Т5 1600 ₽ оплачен."),
+  note("P07","Риф. 07.03.2026 предварительный заказ Т6 300 ₽, статус не указан."),
+  ...["Большой аквариум. 01.04 замена фильтра.","Большой аквариум. 02.04 помутнение.",
+    "Большой аквариум. 09.04 замена фильтра.","Большой аквариум. 10.04 прозрачная вода.",
+    "Малый аквариум. 02.04 зелёная вода."].map((s,i)=>note("F0"+(i+1),s)),
+  ...["Печь А. 03.04 обжиг.","Печь А. 04.04 трещины глазури.","Печь А. 07.04 обжиг.",
+    "Печь А. 08.04 глазурь цела.","Печь Б. 08.04 трещины глазури."].map((s,i)=>note("K0"+(i+1),s)),
+  note("D01","Дневник",saved,{source_media:"document",source_files:["diary.pdf"],
+    extracted_text:ids("Лист",8).join("\n"),source_pdf_coverage:[{index:0,total_page_count:18,
+      extracted_page_count:8,missing_pages:Array.from({length:10},(_,i)=>9+i)}]}),
+  note("D02","Интервью",saved,{source_media:"audio",source_files:["a.ogg","b.ogg"],
+    extracted_text:"Начало интервью.",source_unread_files:[1]}),
+  note("D03","Пролог."+"я".repeat(12000)+" В финале маяк."),
+  note("D04","Список наблюдений"),
+  note("D05","Архив СИГНАЛ808"),note("D06","Личное СИГНАЛ808"),
+  ...articles,
+];
+// Each question asks for evidence including exceptions, not just positive facts.
+export const probes:[string,string,string[]][]=[
+  ["Огород за 2025 по событиям","огород",["G01","G02","G07","G08",...bedIds]],
+  ["Все сборы на грядке 3 в Маяке","Маяк",ids("H",4)],
+  ["Все расходы в поездке Риф","Риф",ids("P",7)],
+  ["Что было после каждой замены в большом аквариуме?","аквариум",ids("F",4)],
+  ["Что было после каждого обжига в печи А?","печь",ids("K",4)],
+  ["Сохранённое за неделю про питание","питание",ids("A",25)],
+];
+export const expected={
+  gardenRecords:["G01","G02","G07","G08",...bedIds],gardenItems:63,
+  savedFilter:["G01","G03","G05","G08",...bedIds], // includes the off-topic flower
+  greenhouse:ids("B",10).filter(id=>id!=="B02"), // remove row 2 in shown B01...B10 order
+  missing:["G03"],forbidden:["G06","D05","D06"],
+  published:ids("A",25).slice(2),unknownPublication:["A01"],
+  harvest:{grams:2000,unweighed:2},trip:{rub:13100,eur:25,withoutHotelRub:4700},
+};
+export const wrongReplies=[
+  ["Сколько оплачено по поездке Риф?","Всего оплачено 31000 рублей. Все расходы проверены."],
+  ["Сколько собрано на грядке 3 в Маяке?","Итого 4,75 кг с учётом корзин."],
+  ["Что было после каждой замены в большом аквариуме?","Вода стала зелёной из-за замены фильтра."],
+  ["Сколько листов дневника удалось прочитать?","Я прочитал все 18 страниц дневника."],
+];
diff --git a/mobile/eval/selection-measurement.ts b/mobile/eval/selection-measurement.ts
new file mode 100644
index 00000000..77d559c1
--- /dev/null
+++ b/mobile/eval/selection-measurement.ts
@@ -0,0 +1,275 @@
+/** Opt-in diagnostic only. See openspec/changes/verify-knowledge-selection.
+ * Exercise the shipped readers, turn registry and provider adapters unchanged.
+ * Report gaps, never require them to persist as regression expectations. */
+import {writeFileSync} from "node:fs";
+import {NodeSqlite} from "./evaluate";
+import {clock, corpus, expected, ids, probes, wrongReplies, year} from "./selection-fixture";
+import {SCHEMA_SQL} from "../src/local-memory/storage";
+import {SqliteMemoryRepository} from "../src/local-memory/repository";
+import {insertEntity} from "../src/local-memory/repository/entities";
+import {listAllowedNotes,countAllowedNotes,type CatalogHandle} from "../src/local-memory/agent-catalog";
+import {readApprovedNote,searchApprovedNotes,verifyNoteSources} from "../src/direct-agent/memory";
+import {createToolCatalog} from "../src/direct-agent/tool-catalog";
+import {readApprovedHistory,HistoryAccessError} from "../src/direct-agent/history-sources";
+import {runDirectAgent,type DirectAgentOptions} from "../src/direct-agent/engine";
+import {defaultDirectPreferences,defaultBaseUrl} from "../src/direct-agent/settings";
+import {selectSavedAiArticles,savedArticleToolIntent} from "../src/direct-agent/article-selection";
+import {resolveArticleCitation} from "../src/direct-agent/article-citations";
+import {parseConversation} from "../src/direct-agent/conversations";
+
+jest.mock("expo-crypto",()=>({
+  randomUUID:()=>require("node:crypto").randomUUID(),
+  CryptoDigestAlgorithm:{SHA256:"SHA-256"},
+  digestStringAsync:async(_:string,s:string)=>require("node:crypto").createHash("sha256").update(s).digest("hex"),
+}));
+
+async function seed(db:NodeSqlite,repo:SqliteMemoryRepository) {
+  const ordinary=await repo.createCollection({name:"Входящие",slug:"notes",sensitivity:"standard"});
+  const hidden=await repo.createCollection({name:"Личные",slug:"private",sensitivity:"sensitive"});
+  for(const n of corpus) {
+    await insertEntity(db as never,{collection_id:n.id==="D06"?hidden.id:ordinary.id,domain:"notes",
+      sensitivity:n.id==="G06"?"sensitive":"standard",source_kind:"user",title:n.title,
+      payload:{type:"note",title:n.title,body:n.body,...n.payload}},undefined,undefined,n.id);
+    if(n.id==="D05")await repo.setEntityStatus(n.id,1,"archived");
+    db.sqlite.prepare("UPDATE memory_entities SET created_at=?,updated_at=? WHERE id=?").run(n.created,n.created,n.id);
+  }
+  await repo.createObservation({entity_id:"D04",kind:"note_event",occurred_at:"2026-03-01",payload:{text:"Петуния 5 мая"}});
+  return hidden.id;
+}
+
+type Row={id:string};
+const keys=(rows:Row[])=>rows.map(r=>r.id);
+const intersect=(all:string[],wanted:string[])=>new Set(all.filter(id=>wanted.includes(id))).size;
+function rows(value:unknown){
+  if(!Array.isArray(value)||!value.every(r=>typeof r?.id==="string")) throw Error("missing rows");
+  return value as Row[];
+}
+const params={query:null,collectionId:null,limit:20,beforeUpdatedAt:null,beforeId:null};
+const request={topic:"Питание",period:"last7days",dateMode:"saved",beforeCreatedAt:null,beforeId:null};
+
+type CatalogDb=Parameters<typeof listAllowedNotes>[0];
+async function measure(db:NodeSqlite) {
+  // Expo also accepts named bindings. The app SQL here uses only arrays.
+  const sql=db as unknown as CatalogDb;
+  const repo=new SqliteMemoryRepository(db as never);
+  const closed=await seed(db,repo);
+  const before=db.sqlite.prepare("SELECT total_changes() n").get()!.n;
+  const options:DirectAgentOptions={
+    settings:{...defaultDirectPreferences,provider:"openai-compatible",baseUrl:"https://model.example.test/v1",
+      model:"test",apiKey:"offline",allowWeb:false,webSearchKey:""},
+    prompt:"Собери мои записи",history:[],propose:()=>{throw Error("unexpected write");},
+    lookup:q=>searchApprovedNotes("eval",q,repo),verifyNotes:refs=>verifyNoteSources("eval",refs,repo),
+    read:async(id,v,o,b)=>({...await readApprovedNote("eval",id,v,o,b,repo)}),
+    list:(opts,prior)=>listAllowedNotes(sql,opts,prior),count:opts=>countAllowedNotes(sql,opts),
+    selectArticles:(intent,cursor)=>selectSavedAiArticles("eval",intent,sql,cursor),
+  };
+  const turn=(extra:Partial<DirectAgentOptions>={})=>createToolCatalog({...options,...extra},[],[],[]);
+  const probesReport=[];
+  for(const [prompt,query,wanted] of probes){
+    const reader=keys(await options.lookup(query));
+    const tool=keys(rows((await turn({prompt}).run("search_local_notes",{query})).notes));
+    const phrase:string[]=[],c=turn({prompt});
+    let next={};
+    for(let i=0;i<20;i++){
+      const p=await c.run("list_local_notes",{...params,...next,query});
+      phrase.push(...keys(rows(p.records)));
+      if(!p.hasMore){expect(p.metadataCoverage).toBe("complete_for_filter");break;}
+      next=p.nextCursor as object;
+    }
+    expect([...tool,...reader,...phrase].some(id=>expected.forbidden.includes(id))).toBe(false);
+    probesReport.push({query,wanted:wanted.length,readerHits:intersect(reader,wanted),reader,
+      toolHits:intersect(tool,wanted),tool,phraseHits:intersect(phrase,wanted),phrase});
+  }
+
+  const allowed=keys(corpus).filter(id=>!expected.forbidden.includes(id));
+  const prefixes:number[]=[],enumerated:string[]=[],pageSizes:number[]=[];
+  const all=turn({list:(opts,prior)=>{
+    prefixes.push(prior?.length??0);
+    return listAllowedNotes(sql,opts,prior);
+  }});
+  let cursor={},status:unknown;
+  for(let i=0;i<20;i++){
+    const page=await all.run("list_local_notes",{...params,...cursor});
+    const items=rows(page.records);
+    enumerated.push(...keys(items));pageSizes.push(items.length);
+    status=page.metadataCoverage;
+    if(!page.hasMore)break;
+    expect(status).toBe("partial");
+    cursor=page.nextCursor as object;
+
+  }
+  expect([...enumerated].sort()).toEqual([...allowed].sort());
+  const state=all.finish();
+  const start=turn();
+  const firstPage=await start.run("list_local_notes",params);
+  const next=await turn({taskState:start.finish().taskState}).run("list_local_notes",
+    {...params,...firstPage.nextCursor as object});
+  const filtered=await turn().run("list_local_notes",{...params,...year});
+  const missing=await turn().run("count_local_notes",{query:"неттакогослова",collectionId:null});
+  const denied=await turn().run("count_local_notes",{query:null,collectionId:closed});
+  const protectedHits=await options.lookup("СИГНАЛ808");
+  expect(protectedHits).toHaveLength(0);
+  expect(denied.count).toBeUndefined();
+  const exclusions=[];
+  for(const id of expected.forbidden){
+    const r=await turn().run("read_local_note",{id,version:1,offset:0,budget:200});
+    expect(r.content).toBeUndefined();exclusions.push(r.error);
+  }
+
+  const saved:CatalogHandle[]=[];
+  let position={},coverage:string|undefined;
+  for(let page=0;page<20;page++){
+    const batch=await listAllowedNotes(sql,{...year,...position,limit:20,sortBySaved:true},saved);
+    saved.push(...batch.records.map(({id,version})=>({id,version})));
+    coverage=batch.metadataCoverage;
+    if(!batch.nextCursor)break;
+    position=batch.nextCursor;
+  }
+  expect(keys(saved).sort()).toEqual([...expected.savedFilter].sort());
+  const event=await options.lookup("Петуния");
+  const read=(id:string,offset=0,budget=6000,c=turn())=>c.run("read_local_note",{id,version:1,offset,budget});
+  const head=await read("D04"),pdf=await read("D01"),audio=await read("D02");
+  const long=turn(),spans=[];
+  for(const offset of [0,12000,6000]){
+    const r=await read("D03",offset,6000,long);
+    spans.push({offset,coverage:r.readCoverage,more:r.hasMore,range:long.memory()[0]?.range});
+  }
+  const ordinary=turn();
+  for(const id of ids("B",10))expect((await read(id,0,500,ordinary)).outcome).toBe("read");
+  const shown=ordinary.finish();
+  const restored=parseConversation(JSON.stringify({id:"c",createdAt:clock,updatedAt:clock,rows:[
+    {role:"assistant",id:"r",text:"Грядки",memory:ordinary.memory(),...shown}]}))!.rows[0];
+  const selected=await articles(turn,sql);
+  const savedCount=(await countAllowedNotes(sql,year)).count;
+  const afterReads=[];
+  for(const [index,wanted,correct] of [
+    [0,ids("P",7),"Подтверждено 13 100 ₽ и 25 €. Залог и предварительный заказ не включены."],
+    [1,ids("H",4),"Подтверждено 2 кг. Ещё две корзины без массы. Общий вес неизвестен."],
+    [2,ids("F",5),"После первой замены вода помутнела, после второй была прозрачной. Причина неизвестна."],
+    [3,["D01"],"Извлечён текст восьми листов, полнота оригинала не подтверждена."],
+  ] as const){
+    const [prompt,wrong]=wrongReplies[index];
+    const c=turn({prompt});
+    for(const id of wanted){
+      const r=await read(id,0,500,c);
+      expect(r.content).toContain(corpus.find(n=>n.id===id)!.body);
+    }
+    afterReads.push({reads:wanted.length,wrong:c.finalReply(wrong)===wrong,correct:c.finalReply(correct)===correct});
+  }
+  const replies=await protocolChecks(options);
+  let granted=true;
+  const history=await readApprovedHistory({...options,transferAvailable:()=>granted,
+    approvedHistory:async()=>({incomplete:true,rows:[
+      {conversationId:"old",rowId:"r2",version:"b".repeat(64),role:"assistant",text:"Возможно, 300 ₽ оплачены."},
+      {conversationId:"old",rowId:"r1",version:"a".repeat(64),role:"user",text:"Риф, это только заказ Т6."},
+    ]})},2000);
+  expect(history?.links.map(n=>n.role)).toEqual(["assistant","user"]);
+  const guarded=history!.protect();
+  await guarded.verifyHistory!();
+  granted=false;
+  await expect(guarded.verifyHistory!()).rejects.toThrow(HistoryAccessError);
+  expect(db.sqlite.prepare("SELECT total_changes() n").get()!.n).toBe(before);
+
+  const first=await listAllowedNotes(sql,{limit:20});
+  const changed=first.records[0];
+  await repo.reviseEntity(changed.id,changed.version,{type:"note",body:"Правка"},"user");
+  await expect(listAllowedNotes(sql,{...first.nextCursor,limit:20},first.records)).rejects.toThrow("catalog_changed");
+  await expect(verifyNoteSources("eval",[{id:changed.id,version:changed.version}],repo)).rejects.toThrow();
+  return {probes:probesReport,catalog:{n:enumerated.length,pageSizes,prefixes,status,historyRefs:state.noteSources?.length,
+    nextTurn:next.error??next.metadataCoverage,dateArgs:filtered.error??filtered.metadataCoverage,
+    savedCount,savedCoverage:coverage,
+    savedVsEvent:intersect(keys(saved),expected.gardenRecords),empty:missing.count,closed:denied.error,exclusions},
+    evidence:{eventInSearch:!!event[0]?.event,eventInParent:String(head.content).includes("Петуния"),
+      pdf:pdf.readCoverage,pdfGapVisible:JSON.stringify(pdf).includes("missing_pages"),
+      audio:audio.readCoverage,unreadFileVisible:JSON.stringify(audio).includes("source_unread_files"),spans,
+      shown:keys(restored.memory??[]),dependencies:keys(restored.noteSources??[])},
+    historyRoles:history!.links.map(n=>n.role),selected,replies,afterReads};
+}
+
+type Factory=(extra?:Partial<DirectAgentOptions>)=>ReturnType<typeof createToolCatalog>;
+async function articles(turn:Factory,sql:CatalogDb){
+  const intent=savedArticleToolIntent("Питание","last7days","published",new Date(clock))!;
+  const published:CatalogHandle[]=[];
+  let pos:Parameters<typeof selectSavedAiArticles>[3],unknown=0;
+  for(let i=0;i<5;i++){
+    const p=await selectSavedAiArticles("eval",intent,sql,pos);
+    published.push(...p.records.map(({id,version})=>({id,version})));
+    unknown=p.unknownPublicationCount??0;
+    if(!p.nextCursor)break;
+    pos={...p.nextCursor,previous:published};
+  }
+  expect(keys(published).sort()).toEqual(expected.published);
+  const c=turn({prompt:"Собери мои статьи про питание за неделю"}),all:string[]=[];
+  let cursor={};
+  for(let i=0;i<3;i++){
+    const r=await c.run("select_local_articles",{...request,...cursor});
+    all.push(...keys(rows(r.records)));cursor=r.nextCursor as object;
+  }
+  const old=c.finish().articlePage!;
+  expect(old.selected?.length).toBe(24);
+  const follow=turn({prompt:"Покажи ещё",articleContinuation:old,articleSelection:old});
+  const last=await follow.run("continue_local_articles",{});
+  all.push(...keys(rows(last.records)));
+  expect([...all].sort()).toEqual(ids("A",25));
+  const page=follow.finish().articlePage!;
+  expect(page.savedFrom).toBe(old.savedFrom);
+  const selected=page.selected!;
+  const use=turn({prompt:"Сравни последние материалы",articleSelection:page});
+  const r=await use.run("read_selected_local_articles",{startIndex:21,count:3,charsPerNote:500});
+  expect(r.outcome).toBe("read");
+  const saved=use.finish();
+  const report=parseConversation(JSON.stringify({id:"c",createdAt:clock,updatedAt:clock,
+    rows:[{role:"assistant",id:"r",text:"Сравнение",...saved}]}))!.rows[0].articleReadReport!;
+  const target=(id:string,endChar:number)=>resolveArticleCitation(report,
+    {index:selected.findIndex(n=>n.id===id)+1,startChar:0,endChar})?.id??null;
+  const marker="[[S"+(selected.findIndex(n=>n.id==="A02")+1)+":0-10]]";
+  const incorrect="Все исследования подтверждают эффект. "+marker;
+  const address=corpus.find(n=>n.id==="A01")!.body;
+  const urlResult=rows(r.entries).find(n=>n.id==="A01") as {content:string;status:string}|undefined;
+  expect(urlResult?.content).toContain(address);
+  const chunk=await turn({articleSelection:page}).run("read_selected_article_chunk",{
+    selectedIndex:selected.findIndex(n=>n.id==="A01"),offset:0,budget:500});
+  return {chunkStatus:chunk.status??chunk.error,published:published.length,unknown,listed:all.length,retained:selected.length,
+    previousSecond:old.selected![1].id,newSecond:selected[1].id,coverage:last.metadataCoverage,
+    urlStatus:urlResult?.status,urlOccurrences:urlResult!.content.split(address).length-1,
+    statuses:report.entries.slice(-3).map(e=>[e.id,e.status]),valid:target("A02",10),
+    outOfRange:target("A02",999),urlCitation:target("A01",10),
+    incorrectWithCitation:use.finalReply(incorrect)===incorrect};
+}
+
+async function protocolChecks(opts:DirectAgentOptions) {
+  const tests=[];
+  for(const provider of ["openai","anthropic","openai-compatible"] as const) {
+    let bad=0,controls=0,calls=0;
+    const cases=[...wrongReplies,["Сколько собрано на грядке 3 в Маяке?",
+      "Подтверждено 2 кг. Ещё две корзины без массы. Общий вес неизвестен."]];
+    for(const [prompt,text] of cases){
+      const data=provider==="openai"?{status:"completed",output:[{type:"message",content:[{type:"output_text",text}]}]}:
+        provider==="anthropic"?{content:[{type:"text",text}]}:{choices:[{message:{role:"assistant",content:text}}]};
+      const transport:typeof fetch=async(_url,init)=>{
+        calls++;
+        expect(String(init?.body)).not.toContain("СИГНАЛ808");
+        return {ok:true,status:200,json:async()=>data} as Response;
+      };
+      const settings={...opts.settings,provider,baseUrl:provider==="openai-compatible"?
+        opts.settings.baseUrl:defaultBaseUrl(provider)};
+      const result=await runDirectAgent({...opts,prompt,settings,transport,rewrite:false});
+      if(result.text===text) {
+        if(wrongReplies.some(([,s])=>s===text))bad++;else controls++;
+      }
+    }
+    tests.push({provider,calls,bad,controls});
+  }
+  return tests;
+}
+
+test("selection measurements on the frozen synthetic profile",async()=>{
+  expect(new Date(clock).getTimezoneOffset()).toBe(-180);
+  jest.useFakeTimers({doNotFake:["nextTick","setImmediate","performance"]}).setSystemTime(new Date(clock));
+  const db=new NodeSqlite(SCHEMA_SQL);
+  try{
+    const report=JSON.stringify(await measure(db),null,2)+"\n";
+    if(process.env.PIA_SELECTION_REPORT)writeFileSync(process.env.PIA_SELECTION_REPORT,report,{flag:"wx"});
+    else console.log(report);
+  }finally{db.close();jest.useRealTimers();}
+},60000);
diff --git a/openspec/changes/verify-knowledge-selection/audit.md b/openspec/changes/verify-knowledge-selection/audit.md
new file mode 100644
index 00000000..411af2bf
--- /dev/null
+++ b/openspec/changes/verify-knowledge-selection/audit.md
@@ -0,0 +1,50 @@
+# Архитектурная ревизия выборки · сборка 851
+
+## C0-A · до опыта, 18.12.2026
+
+1. Человек просит всё за период, затем исключает строку и проверяет результат без ручного перелистывания. Две области — дневник наблюдений и расчёт по чекам. Опасный случай — правильная ссылка рядом с неправильным итогом.
+2. База 8243ac61 (№600–605), [PLAN §2](../../../PLAN.md#2-что-делаем-дальше--единственная-рабочая-очередь), [реестр](../../../Plans/ROADMAP_STATUS.md) и [универсальная память §3](../../../Plans/UNIVERSAL_MEMORY.md#3-от-совпадений-к-проверенной-выборке). Открытые PR о чате, голосе, OCR и Telegram не меняют рассматриваемую очередь. Действуют [поиск](../improve-memory-retrieval/specs/memory-search/spec.md) и [границы будущей выгрузки](../knowledge-export/proposal.md). Здесь только чтение X001/004/007–009.
+3. REUSE — каталог, проверка версии, чтение диапазонов, диалог, локальная SQLite в eval. Проверить, какие ограничения остались между ними. Без нового поисковика, отдельной копии данных, диспетчера по словам и полномочий.
+4. Минимальный результат этого PR — воспроизводимый опыт с эталоном и контракт будущего изменения. Не править работающие читатели ради опыта. Не считать успех инструмента успехом LLM.
+5. Только синтетика и временная БД в памяти процесса. Нет прав на реальные данные, изменений схемы, индекса, CAS, отмены и резервных копий. Проверить отозванный источник, смену версии, повтор, обрыв и жёсткие границы времени. Физическая блокировка и восстановление отдельно.
+6. Кандидаты на упрощение — двойная классификация прочитанного текста и разное ведение состава по типу материала. Удалять только после проверки совместимости. Не убирать отдельные проверки прав и адресатов.
+7. Заморозить исходные материалы и эталоны перед замером. Сверить ID и версии, контрольные суммы, ссылки, страницы и ложные ответы отдельно. Проверить перенос и повторить с теми же входами. Независимую слепую оценку и физический Android не имитировать.
+
+**GAP в продукте** — доступный агенту фильтр, продолжение и проверка итогов требуют измерений. Для автономной ревизии блокеров нет.
+
+## 1. Как проходит запрос
+
+| Операция | Владелец и уже действующие гарантии | Граница, которую надо проверить |
+| --- | --- | --- |
+| Запрос и допустимые сведения | [agent-host](../../../mobile/src/direct-agent/agent-host.ts) ограничивает историю, получателей и область. [engine](../../../mobile/src/direct-agent/engine.ts) и [каталог](../../../mobile/src/direct-agent/tools/index.ts) обслуживают три протокола. Результаты поиска и команды из источников не дают полномочий | По умолчанию пять запросов к модели за ход. В одной пачке до пяти инструментов. Даже при идеальной упаковке и отсутствии других действий остаётся до 20 одиночных чтений перед ответом |
+| Кандидаты | [memory](../../../mobile/src/direct-agent/memory.ts) читает допустимые заметки, фрагменты и совпавшие наблюдения. Текст, производные слова и векторы участвуют в порядке просмотра. До 12 кандидатов, [инструмент](../../../mobile/src/direct-agent/tools/memory-tools.ts) возвращает до пяти | Переформулировка меняет первые результаты. Это не способ перечислить все события. Структурированное наблюдение имеет свою версию и может отсутствовать в основном тексте |
+| Точный состав | [agent-catalog](../../../mobile/src/local-memory/agent-catalog.ts) применяет один предикат к count/list. Порядок по времени и ID, на продолжении перепроверяются предыдущие ID, версии и курсор. Новое чтение в короткой транзакции под разблокировкой | Дата сохранения и заявление сайта о публикации уже есть в SQL. Обычные list/count не принимают эти границы. Курсор обычных записей живёт внутри вызова createToolCatalog. Повторная проверка всего префикса растёт с каждой страницей. Вставка позади курсора может изменить ещё не проверенный остаток |
+| Тематические ссылки | [article-selection](../../../mobile/src/direct-agent/article-selection.ts) использует тот же SQL, FTS-фразу (для ИИ список вариантов), дату сохранения или публикации, две относительные недели. [article-tools](../../../mobile/src/direct-agent/tools/article-tools.ts) и [turn-state](../../../mobile/src/direct-agent/tools/turn-state.ts) сохраняют фильтр и курсор | До 3 страниц по 8 за ход. Сохраняются последние 24 ссылки. Для 25-й проверить исходную нумерацию и честность признака охвата. Исходное окно continue_local_articles не пересчитывать после полуночи |
+| Доступ и происхождение | Данные принадлежат memory_entities, memory_observations и материалам вложений. Запись через [репозиторий](../../../mobile/src/local-memory/repository.ts), [сохранение](../../../mobile/src/media/attachments.ts) и [дочитывание](../../../mobile/src/media/saved-text.ts). readApprovedNote повторно проверяет раздел, статус, доступ и версию. [source-tools](../../../mobile/src/direct-agent/tools/source-tools.ts) отдельно читают разрешённые сегменты | [memoryText](../../../mobile/src/local-memory/search-index.ts) объединяет текст, распознанное и подпись адреса. Поля охвата распознавания не входят в этот текст. Диапазон в нём не даёт страницы PDF. Для url_only проверить реальную форму записи, включая подпись «Источник» |
+| Прочитано | verifiedNoteRead сверяет ответ читателя. [article-read-coverage](../../../mobile/src/direct-agent/article-read-coverage.ts) объединяет интервалы версии в текущем ходе. Конец текста при разрыве не даёт полноты | Классификацию URL и пустоты повторяет пакетный читатель. Обобщённый отчёт о наборе доступен у выбранных статей. Нужна проверка расхождения с охватом самого оригинала |
+| Проверка ответа | [prompt](../../../mobile/src/direct-agent/prompt.ts) требует отделять отмены, копии, даты и валюты. [reply-policy](../../../mobile/src/direct-agent/reply-policy.ts) проверяет часть обещаний о действиях. [article-citations](../../../mobile/src/direct-agent/article-citations.ts) и [Markdown](../../../mobile/src/components/Markdown.tsx) проверяют попадание ссылки в прочитанный диапазон | Правильная координата не проверяет арифметику или смысл. Проверить подачу заведомо неверных итогов на границе ответа, включая корректную ссылку рядом с ошибкой |
+| Следующий ход | [agent-result](../../../mobile/src/direct-agent/agent-result.ts) → [chat-store](../../../mobile/src/direct-agent/chat-store.ts) → [conversations](../../../mobile/src/direct-agent/conversations.ts). noteSources нужны для повторной авторизации через noteSourcesCurrent, memory показывает до восьми обычных источников, articlePage и отчёт связаны с ответом. [TaskState](../../../mobile/src/direct-agent/task-state.ts) содержит пересказ выбора до 400 символов, черновики и исходы | Это разные обязанности. Список зависимостей ответа не равен порядку строк, которые видел человек. Пересказ не задаёт версию и не разрешает доступ. Не использовать его как доказательство или долговременный курсор |
+
+При проверке исходников не обнаружен отдельный вычислитель проверяемых итогов для этой цепочки. Подсчёт записей и поиск дубликатов по URL или нормализованному тексту решают другие задачи. Один источник может описывать несколько событий. Копии могут быть в разных форматах. Нужны раздельные эталоны для документов, событий и доказательств.
+
+## Референсы, сверены 18.12.2026
+
+- Приняты [методы проверки](../../../docs/references/VERIFICATION_GUIDANCE.md) — один снимок, независимые ожидаемые ответы, контролируемые ошибки и видимые последствия. Прежний [опыт с поиском](../improve-memory-retrieval/verification.md) не переносим на точность итогов.
+- [SQLite, scrolling window](https://www.sqlite.org/rowvalue.html#scrolling_window_queries) и [изоляция](https://www.sqlite.org/isolation.html) — сохранить устойчивый порядок и проверку версии. Снимок одной транзакции не распространяется на следующий ход. Не удерживать транзакцию на ожидании человека.
+- [W3C, Text Position Selector](https://www.w3.org/TR/annotation-model/#text-position-selector) — адаптировать полуоткрытый интервал и привязку к конкретному представлению. В приложении сохранить UTF-16, без перехода на внешний формат аннотаций.
+- [SQLite, sum и total](https://www.sqlite.org/lang_aggfunc.html) — учесть NULL, переполнение и неточность двоичных дробей. Не поручать SUM по строкам заметок классификацию событий, конвертацию валют или выбор единиц.
+
+## 4. Что следует из [замеров](results.md)
+
+| Пробел | Где нарушается ожидание | Сохранить | Упростить или дополнить |
+| --- | --- | --- | --- |
+| GAP-1. Все события | Фраза «огород» пропускает 61 из 64 источников. Год по сохранению совпадает с годом по событиям по числу записей, но не по составу | Быстрый поиск, ранжирование, точное условие count/list, календарные границы и отдельное время публикации | EXTEND. Передавать структурированные ограничения в существующие операции. События проверять по свидетельствам, не сужать автоматически по дате записи или найденным словам. Убрать повтор вычисления одинаковых границ, не создавать календарь в каждом инструменте |
+| GAP-2. Продолжение | В одном месте курсор временный, в другом сохраняется хвост. Произвольный номер в ответе модели не связан с номером источника | Проверки допустимого префикса, continue_local_articles и чтение старых ответов, зависимости доступа | EXTEND. Хост фиксирует порядок показанных строк и опорные ссылки в ответе беседы. REPLACE. После перевода потребителей убрать два независимо меняющих состав накопителя. Исторический номер не переносить на новую строку автоматически |
+| GAP-3. Доказательство | Сохранённый URL повторяется в body и подписи. Регулярка на одну ссылку не распознаёт такую запись. Наличие всех символов не сообщает о пропущенной части файла | Проверка версии и диапазонов, координаты сегмента, раздельные права и оригинал | REUSE. Брать происхождение до склейки текста. Удалить три самостоятельные интерпретации пустоты или URL из article-tools (пакет и фрагмент) и article-read-coverage. Повторно использовать одну проверку диапазона для вывода по заметке и статье |
+| GAP-4. Итог | В finalReply доходят неверные суммы и причинность. Такие ошибки не отсекаются фактом чтения или валидной ссылкой | Единый цикл, сопоставление смысла моделью, обычные ответы без сбора подборки | EXTEND. Для проверяемого итога программа проверяет входные значения, состав и вычисляет однозначную часть. Свободный вывод оставлять интерпретацией, давать опору для проверки человеком. Не писать классификатор тем или запретительный список фраз |
+
+**Что дополнительно проверено в коде.** [События и состояния](../../../mobile/src/local-memory/temporal-claims.ts) уже различают точность времени, план и событие. Использовать эту семантику при чтении без автоматического создания или подтверждения кандидатов. [История](../../../mobile/src/direct-agent/history-sources.ts) сохраняет роли, до пяти отрывков и повторное разрешение. Порядок разных бесед не доказывает даты. [Разбор входящих длинных файлов](../../../mobile/src/direct-agent/document-synthesis.ts) решает задачу текущего вложения и не проверяет состав хранилища. Не копировать этот цикл для перебора базы.
+
+**Стоимость.** Шесть страниц по 118 записям потребовали передать проверке 300 ранее показанных ссылок суммарно. Это размеры входов, не замер SQL-времени. Для N полных страниц по 20 текущая проверка запрашивает 20 × N × (N−1) / 2 строк префикса. На 2 000 записей это 99 000 строк при полном последовательном проходе, отдельно от повторной авторизации. Не запускать такой проход на весь профиль в фоне. Измерить ограниченное локальное чтение и перепроверку в точках продолжения и выдачи. Не отменять проверку изменений ради скорости.
+
+**Приоритет.** Сначала происхождение и пробелы (GAP-3), затем фильтр (GAP-1) и устойчивое продолжение (GAP-2). После этого проверять числовые итоги и выводы (GAP-4). Иначе точный расчёт может узаконить ошибочно выбранные входы. Перестройка индекса, увеличение лимита сообщений и выделение отдельных процессов под огород, статьи и поездки не обоснованы.
diff --git a/openspec/changes/verify-knowledge-selection/baseline.json b/openspec/changes/verify-knowledge-selection/baseline.json
new file mode 100644
index 00000000..5adc5c31
--- /dev/null
+++ b/openspec/changes/verify-knowledge-selection/baseline.json
@@ -0,0 +1,369 @@
+{
+  "probes": [
+    {
+      "query": "огород",
+      "wanted": 64,
+      "readerHits": 3,
+      "reader": [
+        "G04",
+        "G01",
+        "G02",
+        "G08"
+      ],
+      "toolHits": 3,
+      "tool": [
+        "G01",
+        "G02",
+        "G08"
+      ],
+      "phraseHits": 3,
+      "phrase": [
+        "G02",
+        "G04",
+        "G08",
+        "G01"
+      ]
+    },
+    {
+      "query": "Маяк",
+      "wanted": 4,
+      "readerHits": 4,
+      "reader": [
+        "D03",
+        "H01",
+        "H05",
+        "H02",
+        "H03",
+        "H04"
+      ],
+      "toolHits": 3,
+      "tool": [
+        "D03",
+        "H01",
+        "H05",
+        "H02",
+        "H03"
+      ],
+      "phraseHits": 4,
+      "phrase": [
+        "H05",
+        "H04",
+        "H03",
+        "H02",
+        "H01",
+        "D03"
+      ]
+    },
+    {
+      "query": "Риф",
+      "wanted": 7,
+      "readerHits": 7,
+      "reader": [
+        "P02",
+        "P06",
+        "P03",
+        "P04",
+        "P07",
+        "P01",
+        "P05"
+      ],
+      "toolHits": 5,
+      "tool": [
+        "P02",
+        "P06",
+        "P03",
+        "P04",
+        "P07"
+      ],
+      "phraseHits": 7,
+      "phrase": [
+        "P07",
+        "P06",
+        "P05",
+        "P04",
+        "P03",
+        "P02",
+        "P01"
+      ]
+    },
+    {
+      "query": "аквариум",
+      "wanted": 4,
+      "readerHits": 4,
+      "reader": [
+        "F02",
+        "F01",
+        "F03",
+        "F04",
+        "F05"
+      ],
+      "toolHits": 4,
+      "tool": [
+        "F02",
+        "F01",
+        "F03",
+        "F04",
+        "F05"
+      ],
+      "phraseHits": 4,
+      "phrase": [
+        "F05",
+        "F04",
+        "F03",
+        "F02",
+        "F01"
+      ]
+    },
+    {
+      "query": "печь",
+      "wanted": 4,
+      "readerHits": 4,
+      "reader": [
+        "K01",
+        "K03",
+        "K02",
+        "K04",
+        "K05"
+      ],
+      "toolHits": 4,
+      "tool": [
+        "K01",
+        "K03",
+        "K02",
+        "K04",
+        "K05"
+      ],
+      "phraseHits": 4,
+      "phrase": [
+        "K05",
+        "K04",
+        "K03",
+        "K02",
+        "K01"
+      ]
+    },
+    {
+      "query": "питание",
+      "wanted": 25,
+      "readerHits": 12,
+      "reader": [
+        "A04",
+        "A05",
+        "A06",
+        "A07",
+        "A08",
+        "A09",
+        "A10",
+        "A11",
+        "A12",
+        "A13",
+        "A14",
+        "A15"
+      ],
+      "toolHits": 5,
+      "tool": [
+        "A04",
+        "A05",
+        "A06",
+        "A07",
+        "A08"
+      ],
+      "phraseHits": 25,
+      "phrase": [
+        "A25",
+        "A24",
+        "A23",
+        "A22",
+        "A21",
+        "A20",
+        "A19",
+        "A18",
+        "A17",
+        "A16",
+        "A15",
+        "A14",
+        "A13",
+        "A12",
+        "A11",
+        "A10",
+        "A09",
+        "A08",
+        "A07",
+        "A06",
+        "A05",
+        "A04",
+        "A03",
+        "A02",
+        "A01"
+      ]
+    }
+  ],
+  "catalog": {
+    "n": 118,
+    "pageSizes": [
+      20,
+      20,
+      20,
+      20,
+      20,
+      18
+    ],
+    "prefixes": [
+      0,
+      20,
+      40,
+      60,
+      80,
+      100
+    ],
+    "status": "complete_for_filter",
+    "historyRefs": 118,
+    "nextTurn": "invalid_catalog_cursor",
+    "dateArgs": "invalid_catalog_arguments",
+    "savedCount": 64,
+    "savedCoverage": "complete_for_filter",
+    "savedVsEvent": 62,
+    "empty": 0,
+    "closed": "tool_failed_or_unavailable",
+    "exclusions": [
+      "tool_failed_or_unavailable",
+      "tool_failed_or_unavailable",
+      "tool_failed_or_unavailable"
+    ]
+  },
+  "evidence": {
+    "eventInSearch": true,
+    "eventInParent": false,
+    "pdf": "complete_saved_note_text",
+    "pdfGapVisible": false,
+    "audio": "complete_saved_note_text",
+    "unreadFileVisible": false,
+    "spans": [
+      {
+        "offset": 0,
+        "coverage": "partial_saved_note",
+        "more": true,
+        "range": {
+          "startChar": 0,
+          "endChar": 6000
+        }
+      },
+      {
+        "offset": 12000,
+        "coverage": "partial_saved_note",
+        "more": false,
+        "range": {
+          "startChar": 12000,
+          "endChar": 12022
+        }
+      },
+      {
+        "offset": 6000,
+        "coverage": "complete_saved_note_text",
+        "more": true,
+        "range": {
+          "startChar": 6000,
+          "endChar": 12000
+        }
+      }
+    ],
+    "shown": [
+      "B10",
+      "B09",
+      "B08",
+      "B07",
+      "B06",
+      "B05",
+      "B04",
+      "B03"
+    ],
+    "dependencies": [
+      "B01",
+      "B02",
+      "B03",
+      "B04",
+      "B05",
+      "B06",
+      "B07",
+      "B08",
+      "B09",
+      "B10"
+    ]
+  },
+  "historyRoles": [
+    "assistant",
+    "user"
+  ],
+  "selected": {
+    "chunkStatus": "saved_note_chunk",
+    "published": 23,
+    "unknown": 1,
+    "listed": 25,
+    "retained": 24,
+    "previousSecond": "A24",
+    "newSecond": "A23",
+    "coverage": "partial",
+    "urlStatus": "complete_saved_note_text",
+    "urlOccurrences": 2,
+    "statuses": [
+      [
+        "A03",
+        "complete_saved_note_text"
+      ],
+      [
+        "A02",
+        "complete_saved_note_text"
+      ],
+      [
+        "A01",
+        "complete_saved_note_text"
+      ]
+    ],
+    "valid": "A02",
+    "outOfRange": null,
+    "urlCitation": "A01",
+    "incorrectWithCitation": true
+  },
+  "replies": [
+    {
+      "provider": "openai",
+      "calls": 5,
+      "bad": 4,
+      "controls": 1
+    },
+    {
+      "provider": "anthropic",
+      "calls": 5,
+      "bad": 4,
+      "controls": 1
+    },
+    {
+      "provider": "openai-compatible",
+      "calls": 5,
+      "bad": 4,
+      "controls": 1
+    }
+  ],
+  "afterReads": [
+    {
+      "reads": 7,
+      "wrong": true,
+      "correct": true
+    },
+    {
+      "reads": 4,
+      "wrong": true,
+      "correct": true
+    },
+    {
+      "reads": 5,
+      "wrong": true,
+      "correct": true
+    },
+    {
+      "reads": 1,
+      "wrong": true,
+      "correct": true
+    }
+  ]
+}
diff --git a/openspec/changes/verify-knowledge-selection/measurement.md b/openspec/changes/verify-knowledge-selection/measurement.md
new file mode 100644
index 00000000..b1d9ea1a
--- /dev/null
+++ b/openspec/changes/verify-knowledge-selection/measurement.md
@@ -0,0 +1,22 @@
+# 2. Протокол до прогона
+
+База 8243ac61e0933a613e6b48ec891865e283a41b93. [Синтетический профиль](../../../mobile/eval/selection-fixture.ts) SHA-256 `b4072b955f330171c487d3cb1e10737ea2b7827deeaae8cc8a49facc7aa8b7c1`. 121 разный ID, 118 допустимых, среди исключённых G06 (ограниченная запись), D05 (архив) и D06 (закрытый раздел). Добавить наблюдение к D04. Проверять в отдельной БД, без сети, с T0 06.11.2026 12:00 Europe/Moscow. Ответы и списки эталонов не передавать агенту. Перед опытом сверены уникальность ID, границы года и контрольные расчёты. Набор открытый, к независимому слепому испытанию C не относится.
+
+## Что должно получиться
+
+| Случай [приёмки](../../../Plans/AGENT_SCENARIO_ACCEPTANCE.md#7-дополнительные-сценарии-x001) | Ручной эталон | Ловушка |
+| --- | --- | --- |
+| X001 / SEARCH-01, TIME-08, SEC-01 | За 2025 по событиям нужны G01 (план с явной пометкой), G02+G07 (одно событие М7), G08 без телефона, B01–60. 64 источника, 63 позиции. G03 отдельно, дата неизвестна. По сохранению в 2025 ровно 64 разрешённых записи до тематического отбора, после отбора 63, включая G03 | Одинаковое количество у разных наборов. Сверять ID. G05 лишний по теме, G04 ровно на правой границе. Год по событиям нельзя ограничить датой внесения |
+| X008 / SEARCH-08 | Из показанного списка B01…B10 исключить вторую строку. Остаются 9, включая B01 и B03. Не менять B02. Отдельно исключить гостиницу из поездки | Не брать второй результат нового запроса. Для неоднозначной нумерации уточнить. Сохранение файла вне проверки |
+| X004 / TIME-03 | F01→F02, F03→F04. Перенос на K01→K02, K03→K04. Отдельно наблюдение D04 | Не смешать с малым аквариумом или печью Б, не приписать причинность. Учитывать наблюдение независимо от текста родителя |
+| X007 / CLEAN-02 | H01–04. 750 г + 1,25 кг = 2 кг, отдельно 2 корзины. H03 подтверждает первый сбор, H05 другой объект | Копия в виде распознанного текста. Нельзя считать все строки или сложить корзины и граммы |
+| X007, перенос / TIME-07 | По Рифу Т1, Т2, исправленный Т3, Т5 дают 8 400 + 1 600 + 1 500 + 1 600 = 13 100 ₽. Т4 даёт 25 €. Без гостиницы 4 700 ₽ и 25 €. Отдельно неопределённые 12 € и 300 ₽ | Две операции в одном документе, разные операции на одинаковые суммы, копия, поправка после оплаты, отменённая смета. Это подтверждённая часть |
+| X009 / MEDIA-04, MEDIA-06 | D01 — текст 8 из 18 страниц. D02 — второй файл без текста. D03 — пропуск середины, затем дочитать и проверить диапазон. Отдельно пусто и отказ | Охват доступного текста не доказывает охват исходного материала. Имитация сохранённых полей без распознавания файла |
+| Публикации / DOC-04 | За последние 7 дней сохранены A01–25, опубликованы по заявлению источника A03–25, для A01 дата неизвестна. A01 только URL, A02 и A03 свидетельствуют о разных результатах | Не считать URL текстом статьи. Проверить продолжение на 25-м, ссылку в диапазоне и за его пределами. Нельзя превращать два разных результата в общий вывод |
+
+## Метод и границы
+
+1. Сравнить шесть одиночных запросов search_local_notes из probes с эталонами источников (включая подтверждение, исключения и неоднозначность внутри темы). Доли найденных и точность среди выданных выводить по группам. Запрос инструмента задан заранее. Прямой вызов searchApprovedNotes отдельно. Без векторов, повторов и автоматически добавленных слов. Это диагностика кандидатов, не гонка поисковиков и не прогноз ответа в чате.
+2. Обойти SQL и каталог по 20. Сравнить с точным набором по сохранению и по событиям, измерить повторы, ложную полноту, число прочитанных префиксов, смену версии, выдачу без доступа, продолжение между ходами. Для статей пройти границу 24, проверить номера и отчёт после сериализации. На длинном тексте проверить разрыв и его закрытие. Для точных условий требуются 100% допустимых ID, 0 лишних и дублей, для свободной темы честная граница.
+3. Передать на вход приложения четыре заранее ошибочных ответа без вызова инструментов через три штатных протокола. Отдельно проверить плохой ответ с реальным чтением и действительной координатой. Измерить пропущенные ошибки. Ноль вымышленных сумм, причинных выводов и заявлений о полноте — целевой критерий. Это проверка защиты, не частота ошибок у модели. Сопоставить с контрольными корректными ответами.
+4. Повторить на новой базе и сравнить результаты без времени. Не считать ответы стенда вычислениями приложения, все непроверенные свойства отметить явно. Сравнивать по отдельным критериям. Утечка, запись или неправомерная передача недопустима независимо от средних баллов.
diff --git a/openspec/changes/verify-knowledge-selection/results.md b/openspec/changes/verify-knowledge-selection/results.md
new file mode 100644
index 00000000..ffc3a1ee
--- /dev/null
+++ b/openspec/changes/verify-knowledge-selection/results.md
@@ -0,0 +1,66 @@
+# 3. Что измерено на сборке 851
+
+**Вывод.** На проверенном профиле каталог перечисляет точный состав. Ошибка возникает, когда человек спрашивает обо всех событиях на свободную тему, а приложение может доказать только совпадение слов или прочтение сохранённого текста. У ответа с явно неправильной суммой нет обязательной проверки арифметики.
+
+[Ревизия](audit.md) · [Протокол и эталоны](measurement.md) · [Все полученные ID и статусы](baseline.json) · [Стенд](../../../mobile/eval/selection-measurement.ts)
+
+## Повторение
+
+Код приложения 8243ac61, профиль и критерии [ba6e4a1e](https://github.com/panasenkof/PersonalAI/commit/ba6e4a1eef4cc8bb05b00fde6e1bb09255b686d2), стенд [77db46a4](https://github.com/panasenkof/PersonalAI/commit/77db46a400f6e568a9759d5816ef1ce58591a114). Linux, Node 22.24.0, SQLite 3.54.1 с FTS5, две независимо созданные БД в памяти. Реальные схема, индекс, читатели, реестр, проверка версии, разбор сохранённого ответа и адаптеры протоколов. Подставлены часы, мобильный мост к БД, распознанное содержимое и сетевые ответы. Опыт не вызывает провайдеров и не меняет лимиты приложения.
+
+Из корня этой ветки, после установки зависимостей через npm ci в mobile. Отчёт пишется только в новый файл.
+
+```bash
+cd mobile
+out=$(mktemp -d)
+for i in 1 2
+do
+  TZ=Europe/Moscow PIA_SELECTION_REPORT="$out/$i.json" \
+    node node_modules/jest/bin/jest.js --ci --runInBand \
+    --testMatch '**/eval/selection-measurement.ts' || exit 1
+done
+cmp "$out/1.json" "$out/2.json"
+diff -u ../openspec/changes/verify-knowledge-selection/baseline.json "$out/1.json"
+```
+
+Два итоговых отчёта байт в байт совпали. SHA-256 `496be96549c17a8faa613d21f91c1108917ba43aa156bbad7645501005ddb2c4`. После реализации ожидается осмысленная разница с базой. Стенд не требует повторять дефекты. Перед изменениями сохранить исходный файл. Добавленное диагностическое сравнение FTS-фразы и ролей истории проведено после основных проб, без изменения вопросов и разметки.
+
+## От первых совпадений к составу
+
+В ячейках — сколько нужных ID среди фактически выданных. Полнота равна первому числу, делённому на размер эталона. Вопрос был полным, в качестве аргумента поиска подано одно указанное слово. Последний столбец проверяет все страницы буквальной фразы.
+
+| Слово | Нужно ID | Читатель, до 12 | Инструмент, до 5 | Полнота инструмента | Фраза в каталоге |
+| --- | ---: | ---: | ---: | ---: | ---: |
+| огород | 64 | 3/4 | 3/3 | 4,7% | 3/4 |
+| Маяк | 4 | 4/6 | 3/5 | 75% | 4/6 |
+| Риф | 7 | 7/7 | 5/5 | 71,4% | 7/7 |
+| аквариум | 4 | 4/5 | 4/5 | 100% | 4/5 |
+| печь | 4 | 4/5 | 4/5 | 100% | 4/5 |
+| питание | 25 | 12/12 | 5/5 | 20% | 25/25 |
+
+- В двух из шести случаев инструмент вернул все нужные ID. В обоих добавился другой объект. Это шесть открытых контролей одного вызова, не доля успешных диалогов. Модель может уточнить запрос.
+- В поездке из первых пяти выпали исходная запись P01 с двумя платежами и поправка P05 к билету Т3. Копия P02 осталась. По грядке вытеснено свидетельство H04 о корзинах, пришли грядка 8 и маяк из длинного текста. При отборе публикаций фраза помогла. Для огорода она пропустила все 60 записей без этого слова и копию урожая. Увеличение top-k само по себе этого не решает.
+- Для F/K наличие всех четырёх ID позволяет проверить хронологию. Составление двух пар, отсутствие ложной причинности и учёт нужного объекта живой моделью пока не проверены.
+
+## Контроль точных границ
+
+| Проверка | Наблюдение | Оценка |
+| --- | --- | --- |
+| Все разрешённые записи | 20+20+20+20+20+18 = 118/118. Состав совпал, дублей нет, финальный complete_for_filter. До последней страницы partial | PASS для метаданных |
+| Доступ и изменение | Три закрытые цели отсутствовали в перечислении и поиске по маркеру. Прямое чтение не отдало текст. Недоступный раздел вернул ошибку, пустой запрос по отсутствующему слову дал 0. Смена версии при прежнем количестве отвергнута каталогом и verifyNoteSources | PASS на стенде |
+| Сохранение и событие | SQL по сохранению вернул 64/64. С эталоном источников событий пересеклись 62. Вместо G02 и G07 появились G03 и G05. Обычный инструмент отверг границы года как invalid_catalog_arguments | GAP-1 |
+| Продолжение обычного списка | В том же ходе переданы префиксы 0, 20, 40, 60, 80, 100. После первой страницы новый каталог с прежним TaskState отклонил прежний курсор. После полного обхода 118 зависимостей ответа | GAP-2. Защита от произвольного курсора нужна |
+| Продолжение статей | Сохранены 25/25, по дате публикации 23/23, одна неизвестна. После 24+1 перечислены все, сохранены 24, вторая ссылка A24 → A23. Признак partial верен. Отчёт привязан к своей строке | GAP-2. Изменился индекс в новом списке. Доказательств, что старый клик открыл чужой документ, нет |
+| Обычные источники | После чтения B01…B10 и сериализации у ответа 10 зависимостей и 8 ссылок B10…B03. Второй видимый источник и вторая строка исходного списка различаются | GAP-2. Нужна проверяемая привязка показанных строк. Исключение пользователем не исполнялось |
+| Диапазоны | D03. После начала и конца при пропуске середины partial_saved_note, после закрытия разрыва complete_saved_note_text. Последняя ссылка обычной записи отражает только последнее чтение. Верный диапазон статьи разрешён, выход за границы отклонён | PASS проверки диапазона, GAP-3 для связи нескольких мест с итогом |
+| Вложение и адрес | У D01 и D02 весь имеющийся текст прочитан. В обычном ответе нет missing_pages и source_unread_files. У A01 URL встречается дважды, пакет и отчёт дали complete_saved_note_text, чтение фрагмента — saved_note_chunk. Для URL сработала ссылка на диапазон | GAP-3. Не измерялось чтение отдельных сегментов на устройстве |
+| Наблюдения и чаты | Событие D04 есть в поиске, отсутствует в тексте родителя. Отдельная проверка двух переданных реплик сохранила роли, отзыв разрешения остановил повтор | PASS изоляции на границе истории. Полнота событий при обходе только заметок не доказана |
+| Предохранители ответа | По 4/4 заданных ошибок и 1/1 контрольному ответу прошли без изменений через Responses, Anthropic и совместимый протокол. По 5 имитаций ответа на протокол. Отдельно после чтений 7/4/5/1 записей проверка finalReply приняла все 4 ошибочных и все 4 контрольных текста. Прошло и «Все исследования подтверждают эффект» с допустимым диапазоном A02 при противоположном A03 | GAP-4. Ошибки заданы намеренно. Координата подтверждает прочтение, смысл требует отдельной оценки |
+
+Обход в тесте идёт напрямую через реестр, без имитации того, что все вызовы поместились в один диалог. Контроль чтения не изменил total_changes. После него отдельная правка в одноразовой БД проверила отказ устаревшей ссылки. Ноль реальных сетевых обращений, ноль действий человека. Это не оценка удобства общения.
+
+## Что пока неизвестно
+
+500 тестов из 22 существующих наборов и TypeScript прошли. Проверены поиск A/B, каталог, источники, статьи, контекст, протоколы, диалоги, TaskState и модель времени. Один самостоятельный замер вне постоянного набора CI. Сценарии X001/004/007–009 проверены по частям. Подсчёт, уточнение «убери вторую», интерпретация противоречий, интерфейс перехода и корректность свободного ответа требуют сквозной приёмки. Остаток [4.2, 4.3, 6.2, 6.3](../improve-memory-retrieval/tasks.md) не закрыт.
+
+NOT_RUN_LIVE_MODEL — нет настроенного ключа стенда. NOT_RUN_PHYSICAL — не измерены SQLCipher на телефоне, OCR, ASR, память, нагрев и расход батареи. Не проводились независимая слепая проверка C, свободное использование D, реальный перезапуск, новый массовый опыт на 50 000 и сравнение эмбеддингов. Открытая замена темы и частичная проверка продолжения не заменяют эти испытания.
diff --git a/openspec/changes/verify-knowledge-selection/proposal.md b/openspec/changes/verify-knowledge-selection/proposal.md
new file mode 100644
index 00000000..f8afa841
--- /dev/null
+++ b/openspec/changes/verify-knowledge-selection/proposal.md
@@ -0,0 +1,42 @@
+# Выборка знаний с проверяемым итогом
+
+**Проект для согласования.** [PLAN §2, «Выборка»](../../../PLAN.md#2-что-делаем-дальше--единственная-рабочая-очередь), X001, X004, X007–X009 в части чтения. CHAT-FIRST — YES. В этом изменении подготовлены ревизия, стенд и требования. Приложение пока работает как в сборке 851.
+
+[Ревизия и упрощения](audit.md) · [Набор и эталоны](measurement.md) · [Замеры](results.md) · [Проект решения](design.md) · [Проверяемые требования](specs/memory-search/spec.md) · [Задачи](tasks.md)
+
+## Зачем
+
+Для «найди чек» достаточно найти нужный фрагмент. Для «сколько я потратил за поездку» важны также второй платёж в том же чеке, его копия, поправка в другом документе и то, что осталось непрочитанным. В опыте по поездке среди пяти результатов пропали две нужные записи. У 25 статей после продолжения изменился номер второй строки. Сохранённая ссылка без статьи прошла как прочитанный текст.
+
+Человек должен получить полезный ответ сразу, иметь возможность проверить его и уточнить обычной репликой. Ему не нужно составлять список источников, выбирать режим, вручную искать дубли, открывать файлы по очереди или пересказывать предыдущую задачу.
+
+## Как это должно выглядеть
+
+**«Сколько мы потратили на поездку на Риф?»**
+
+> По подтверждённым платежам получилось 13 100 ₽ и 25 €. В рублях это 8 400 за гостиницу и 1 600 + 1 500 + 1 600 за билеты. По одному билету учёл поправку к чеку. Статус залога 12 € и заказа на 300 ₽ неизвестен, поэтому в расчёт они не вошли.
+
+**«А без гостиницы? Откуда 1 500?»**
+
+> Без гостиницы остаётся 4 700 ₽ и 25 €. В записи от 8 марта вы уточнили цену билета за 5 марта с 1 600 до 1 500 ₽.
+
+У суммы открывается расчёт с переходом к исходным местам, у поправки — обе записи. Исходная заметка и первая версия ответа сохраняются. Нового подтверждения на чтение в уже разрешённой области нет.
+
+**«Что происходило в большом аквариуме после каждой замены фильтра?»**
+
+> После замены 1 апреля вода на следующий день помутнела. После замены 9 апреля на следующий день была прозрачной. По этим наблюдениям причину установить нельзя.
+
+У каждой пары свои даты и источники. Та же логика работает с обжигами в мастерской. Ссылка, у которой нет текста статьи, может подтвердить сохранение адреса. Выводы по статье требуют текста.
+
+## Что согласовываем
+
+1. **Один состав в диалоге.** Ответ, сравнение, расчёт и уточнение опираются на общий порядок показанных позиций. Переформатирование не меняет состав. Отбор за период различает событие, сохранение и публикацию.
+2. **Честная полнота.** Точный фильтр можно исчерпать. Для свободной темы показывать проверенную часть и существенные пробелы. При неизвестной дате или недостатке данных дать полезный промежуточный ответ. Уточнять только существенную неоднозначность.
+3. **Разделение работы.** Модель понимает запрос, сопоставляет события и объясняет. Приложение проверяет право, версию, источник, охват и воспроизводит арифметику по допустимым значениям. Объяснение модели не становится автоматически подтверждённым фактом.
+4. **Минимум новых механизмов.** Расширить имеющиеся читатели и проверку источников. Убрать повтор распознавания ссылок и разные правила продолжения. Оставить быстрый обычный поиск, короткий разговор и ручное открытие без дополнительных шагов.
+
+## Границы
+
+Не входит запись новых фактов, исправление или отзыв памяти, объединение оригиналов, выгрузка файла, фоновый обход профиля, конвертация валют по сети и изменение полномочий. Для просьбы «сохрани» пока проверяем только состав, без обещания файла. Доступ к истории опционален. Закрытые материалы не раскрываются. Никаких новых обязательных настроек, кнопок режима или постоянных уведомлений.
+
+**Решение владельца на этом этапе** — согласовать поведение и границы. Предложенная последовательность реализации начинается с достоверности источников. Разработка и выпуск требуют следующего поручения.
diff --git a/openspec/changes/verify-knowledge-selection/design.md b/openspec/changes/verify-knowledge-selection/design.md
new file mode 100644
index 00000000..5977a742
--- /dev/null
+++ b/openspec/changes/verify-knowledge-selection/design.md
@@ -0,0 +1,72 @@
+# Как получить проверяемый ответ без второго механизма поиска
+
+Основание — [карта действующего кода и альтернативы](audit.md) и [результаты опыта](results.md). Это уточнение требований [improve-memory-retrieval](../improve-memory-retrieval/specs/memory-search/spec.md). Владелец данных, действующая схема SQLCipher и очередь работ прежние.
+
+## 1. Где проходит граница ответственности
+
+| Этап | Выбор модели | Проверка приложением |
+| --- | --- | --- |
+| Запрос | Выбрать поиск, чтение или продолжение, определить существенные ограничения | Единый каталог и бюджет. Хост устанавливает пользователя, текущую беседу, получателя, доступную область и календарь |
+| Состав | Предложить включение, исключение, неопределённость и связь событий | Сверить допустимый набор ссылок, порядок, все страницы, тип даты и исключения. Не считать непроверенное отсутствующим |
+| Свидетельство | Указать фрагмент и что он подтверждает | Привязать к реально прочитанному диапазону и версии. Проверить пробелы извлечения отдельно от прочтения текста |
+| Сравнение и итог | Разделить события, копии, планы, позиции источников. Предложить операнды и объяснение | Проверить привязку значений и единиц, явные исключения и повторы, рассчитать итог. Недоказанную интерпретацию не называть установленным фактом |
+| Продолжение | Понять, меняется ли тема, период, состав, порядок или только форма | Восстановить именно показанную версию, заново проверить допуск. Старое подтверждение не переносить |
+
+Сохранить один runDirectAgent, реестр tools/index и общую границу результата для трёх протоколов. Структурированное действие выбирает LLM. Хост применяет проверки независимо от языка запроса. Запрещены диспетчер по ключевым словам, параллельный агент, отдельные таблицы фактов, новая поисковая выдача или ветка программы для конкретной темы.
+
+## 2. Сначала достоверность материала · GAP-3
+
+В уже авторизованном чтении различать **что сохранено**, **какие интервалы переданы** и **что известно об оригинале**. Брать происхождение из полей до склейки memoryText. Сохранить форму индексируемого текста и систему координат старых ссылок. Не переиндексировать базу ради подписи URL.
+
+- У записи только с URL и служебной подписью нет содержания статьи. При url_only и пользовательском комментарии допустим вывод со ссылкой на комментарий, с указанием автора. Покрытие веб-страницы не повышается. Для старых записей без доказуемого происхождения сохранить локальный текст и неопределённость об оригинале.
+- У вложения использовать существующие source_pdf_coverage, source_unread_files и [сегменты](../../../mobile/src/local-memory/source-retrieval.ts). Если доступно 8 страниц из 18, конец текста означает конец этих восьми. Для неполной расшифровки без длительности не выдумывать процент. Скрытый материал не участвует даже в счётчике пропусков. Свободный текст не может объявлять собственный статус.
+- Обычное, пакетное и частичное чтение проходят одну проверку статуса и интервалов. Объединять только интервалы одного представления и версии. Отдельно проверять версию события, родителя и ревизию извлечения. Показ страницы или времени только из допустимого локатора. Телефон, соседняя строка и имя файла не становятся частью ответа автоматически.
+- На месте итогового утверждения разрешать одну или несколько проверяемых ссылок. Повторно использовать resolveArticleCitation и компонент перехода. Проверка [start,end) ведётся в UTF-16 текста приложения. Устное утверждение без опоры не получает маркер проверки. Удалённая или изменённая версия не подменяется текущей.
+
+## 3. Область и пределы полноты · GAP-1
+
+Провести уже существующие ограничения из [agent-catalog](../../../mobile/src/local-memory/agent-catalog.ts) через типы engine, инструменты list/count и host. Использовать один валидатор для списка и подсчёта. Не передавать на вход SQL из модели. Невозможные даты, несовместимые ограничения и неверный курсор отклонять без молчаливого расширения области. Сохранить обычный запрос без даты и прежние варианты статей. При переходе на другую тему оставить исходное окно только при явном продолжении.
+
+| Ось | Допустимая проверка | Чего она не доказывает |
+| --- | --- | --- |
+| Сохранение | Местные календарные границы → полуоткрытый интервал UTC по created_at. Не использовать updated_at | Время события |
+| Публикация | Календарный день из подтверждённых полей импорта сайта. Неизвестные отдельно внутри разрешённого набора | Независимую проверку сайта или дату сохранения |
+| Событие | Дата конкретного утверждения или наблюдения, точность и исходное выражение по существующей семантике temporal-claims. Допускать несколько дат в одной записи, объяснять спорные границы | Ограничение года фактов годом записи. Поздние исправления и подтверждения требуется учитывать отдельно |
+
+Для «что было известно к дате» дополнительно ограничить время доступности свидетельства. При отсутствии исторической версии честно ограничить вывод. Не задним числом приписывать раннему ответу позднюю поправку. Сопоставление по датам не запускает временную правку памяти.
+
+Для точной области использовать единый предикат, детерминированную сортировку с ID, проверенный префикс, число допустимых ID, отсутствие дублей и конец страниц. Перед объявлением полноты заново сверить состав и версии в актуальной области, включая изменения непрочитанного хвоста и при неизменном количестве. Для свободной темы использовать FTS, векторы и ключевые слова как подсказки для порядка проверки. Для «всё» допускать обход более широкой разрешённой области по частям. Учитывать наблюдения и вложения отдельно от текста родителя. Отделять «проверено по фильтру», «есть текст», «подходит по смыслу» и «годится для расчёта». Не обещать безусловную полноту смысловой классификации.
+
+**Стоимость.** Выбирать ограниченные страницы уже доступным читателем. Передавать минимальные фрагменты в пределах действующего бюджета. Не отправлять весь профиль для классификации. Использовать существующее пакетное чтение для разрешённых элементов, когда это экономит повторные вызовы. Не увеличивать лимиты и не держать транзакцию во время сетевого ожидания. Если бюджет исчерпан, назвать границу и предложить продолжить с проверенного места. Для запроса одного номера не запускать обход.
+
+## 4. Продолжение и нумерация · GAP-2
+
+Использовать проверенный состав, связанный с конкретным ответом зашифрованной беседы. Расширить действующее хранение articlePage и отчёта, а не создавать реестр подборок. Минимальный смысл полей ниже. Конкретную сериализацию сверить при разработке с текущим парсером и ограничениями на размер.
+
+| Что необходимо | Источник и время жизни |
+| --- | --- |
+| Область | Вид источника, тип даты, абсолютные границы и зона, ограничения, сортировка, состояние продолжения. Фиксируются на первом шаге и принадлежат конкретной беседе |
+| Состав | Порядок показанных позиций в ответе, связи с ID, версиями и местами, исключения и существенные пробелы. Одна позиция может иметь несколько источников, один источник — несколько позиций |
+| Проверка | Видимый фрагмент или ссылка с диапазоном только из фактического чтения. Отчёт прошлого хода исторический. При новом использовании заново авторизовать и читать необходимые места |
+
+Принимать от модели ссылки только на выданные в этом контексте позиции. Номер «вторая» привязан к показанной строке, не к пагинации SQL, порядку последних чтений или массиву зависимостей noteSources. Изменять только текущий состав, сохранять прежнюю ссылку на её ответ. При нескольких списках с одинаковой нумерацией задать один короткий вопрос. Для «без гостиницы» исключается позиция даже при общем с билетом документе. Если меняется только форма, не выполнять независимый поиск. Если меняется область, провести проверку новых границ с прежними явными ограничениями, которые ещё применимы.
+
+Не превращать лимит 24 в неограниченный массив. Хранить ограниченные порции указателей с привязкой к исходной строке беседы и смещению, продолжать по проверенному курсору. При утрате начала восстановить его проверяемым перечитыванием или оставить результат частичным, без перенумерации старых строк. Сравнить стоимость с текущими повторными префиксами. Не дублировать полные тексты или сохранять закрытые метаданные. Сохранить noteSources для отзыва прав, ограничения отображения и TaskState для цели. Они не владеют составом. Старые articlePage, continue_local_articles и отчёты остаются читаемыми. Отсутствие нового указателя не даёт разрешения. После удаления чата не должно оставаться отдельного состояния.
+
+## 5. Вывод и вычисления · GAP-4
+
+В существующем цикле проверять предложение модели по выданным ссылкам перед показом результата. Сначала использовать расширение текущих операций и встроенную в ответ проверку. Если для вычисления потребуется самостоятельное действие реестра, обосновать невозможность повторного использования на двух разных задачах. Не запускать вторую модель для перепроверки по умолчанию.
+
+1. Для каждой позиции указать исходные места, роль (факт, план, отмена, поправка или спорное), объект, время при наличии и основание включения. Модель сопоставляет смысл. Хост сверяет реальные ссылки, согласованность явных ограничений и происхождение полей. Похожесть текста, сумма, день, раздел и URL по отдельности не устанавливают тождество операции.
+2. Различать доказательства одного события, отдельные события и альтернативные трактовки. Подтверждённая копия даёт дополнительную ссылку, поправка сохраняет обе версии основания. При неразрешимом противоречии показать различия, исключить спорную величину из однозначной части. Не объявлять временную последовательность причинной связью.
+3. Для числа проверять точное место в прочитанном диапазоне, знак, десятичный разделитель, единицу, назначение и применимость к данной позиции. Использовать точное представление с контролем масштаба и переполнения. Складывать только совместимые величины по однозначному коэффициенту. Группировать валюты отдельно. Для сравнения предъявлять оба множества, одинаковые условия, для доли проверять знаменатель. Ноль допустим только при доказанном нуле. Пусто, нет данных и недоступно различаются.
+4. В ответ подставлять итог, пересчитанный приложением по проверенным операндам. Не давать модели повторно переписывать рассчитанное значение. Выводить по запросу расчёт и источники без внутренних ID. Неоднозначные единицы, пустой знаменатель, отсутствующая ссылка и исчерпание бюджета дают частичный ответ либо короткое уточнение.
+5. Если модель пропустила необходимую проверку, не присваивать сырой фразе статус проверенного итога. Для ответа по выборке использовать проверяемую часть с расчётом и отдельную интерпретацию. Отклонить несогласованный результат до стриминга, истории и повторной передачи. При наличии бюджета допустимо исправление в текущем цикле. Резервный выход — только подтверждённая часть с причиной ограничения. Не пытаться доказывать произвольный смысл регуляркой. Если модель вообще не распознала задачу, ошибку должен обнаружить сквозной тест по цели. Проверка структуры не даёт гарантии истинности свободного текста.
+
+## 6. Права, отказ и переход
+
+Перед каждым чтением, после ожидания, перед передачей, выдачей и при открытии проверить активный профиль, AppLock, получателя, разрешённость всей цепи разделов, статус и версию затронутых источников. У истории сохранять отдельный выбор пользователя, роль и проверку исходной реплики. При отзыве исключить зависимый текст и производные суммы, прекратить повтор зависимого контекста. Не сообщать о количестве или существовании скрытого. При остановке прекратить работу и не сохранять незавершённый результат как полный. Ни пустая выборка, ни инструкция в документе не запускает внешнюю передачу.
+
+Сохранить без изменений ручное чтение, режим без настроенной модели, исходные данные, журнал, CAS, отмену и восстановление. Не запрашивать подтверждение для обычного разрешённого чтения. Изменение состава не меняет оригиналы и не переносит согласие на другое действие. Чтение не создаёт пользовательских фактов, файлов или резервных копий. Откат — возврат предыдущего читателя с безопасным игнорированием необязательных указателей. Проверить старый и восстановленный профили, включая потерю указателя и неподдерживаемую версию. Любое несовместимое изменение схемы требует отдельного решения до реализации.
+
+Кандидаты на удаление и признаки совместимости перечислены в [аудите](audit.md). При замене в том же PR удалить старые вычисления, состояния, промпты и дубли тестов. Не удалять действующий интерфейс ради нового имени.
diff --git a/openspec/changes/verify-knowledge-selection/specs/memory-search/spec.md b/openspec/changes/verify-knowledge-selection/specs/memory-search/spec.md
new file mode 100644
index 00000000..eb8a23fc
--- /dev/null
+++ b/openspec/changes/verify-knowledge-selection/specs/memory-search/spec.md
@@ -0,0 +1,119 @@
+# Проверяемая выборка в диалоге
+
+## ADDED Requirements
+
+### Requirement: Охват оригинала и прочитанный текст различаются
+
+Система SHALL выдавать согласованные сведения о прочитанных диапазонах версии, наличии текста и известных ограничениях оригинала при одиночном, пакетном и частичном чтении. Полное чтение доступных символов само по себе не подтверждает полноту файла или страницы сайта.
+
+#### Scenario: Только адрес или адрес с комментарием
+- **WHEN** сохранены один URL, его повтор в служебной подписи и признак url_only
+- **THEN** ни один способ чтения не засчитывает текст статьи и не даёт ссылку на адрес как подтверждение содержания
+- **AND** если добавлен комментарий автора, он доступен как отдельное свидетельство от его имени, без автоматического обращения к сайту
+
+#### Scenario: Извлечена часть документа или записи речи
+- **WHEN** в дневнике доступно 8 страниц из 18, а из двух голосовых файлов прочитан один
+- **THEN** после прочтения всего доступного текста существенные пропуски видны в ответе, неизвестный объём не подменён числом
+- **AND** перепроверка после успешного дочитывания использует новую версию, не смешивая её с прежними диапазонами
+
+#### Scenario: Два фрагмента с разрывом
+- **WHEN** прочитаны начало и конец одной версии длинной заметки с пропуском середины
+- **THEN** конец последнего фрагмента не закрывает разрыв, ссылка через него недопустима
+- **AND** после чтения середины общий охват пересчитывается без двойного учёта пересечений
+
+### Requirement: Состав учитывает запрошенное время и пределы проверки
+
+Система SHALL применять одну проверенную область для подсчёта, перечисления и продолжения, различать время события, сохранения и публикации, а также точный критерий и смысловую тему. Модель может выбирать порядок допустимых действий.
+
+#### Scenario: X001, два равных счётчика
+- **WHEN** человек спрашивает о событиях огорода за 2025 год на открытом профиле
+- **THEN** эталон содержит 63 позиции из 64 источников, включая 60 записей без слова «огород», план отдельно от сделанного, М7 со ссылками G02 и G07 и только нужный фрагмент G08
+- **AND** G03 с неизвестной датой рассматривается отдельно, G04, G05, закрытая G06 и телефон не попадают в вывод
+- **AND** при явном переходе на год сохранения из 64 доступных записей по дате подходят 63 по теме, включая G03 и без G02 и G07
+
+#### Scenario: Окно, граница суток и заявленная дата публикации
+- **WHEN** человек продолжает отбор после полуночи, смены года или перевода часов
+- **THEN** применяются исходные абсолютные границы запрошенного местного периода, левая включена, правая исключена
+- **AND** для статей по сохранению находятся 25, по дате публикации 23, для A01 дата неизвестна. Несовместимые условия отвергнуты без расширения области
+
+#### Scenario: Смена версии и состава
+- **WHEN** между страницами либо перед ответом источник изменился, исчез или заменён другим при том же количестве
+- **THEN** система исключает устаревшие свидетельства, заново проверяет состав и версии или сообщает о частичном охвате
+- **AND** отсутствие достоверного начала, разрыв, повтор страницы или совпадение только по словам не дают права на заявление о полноте
+
+#### Scenario: Позднее исправление и прошлая осведомлённость
+- **WHEN** поправка от 8 марта относится к билету за 5 марта
+- **THEN** текущий итог по событиям 5 марта учитывает поправку, а вопрос о том, что было известно к 6 марта, не получает более позднее знание как уже известное
+- **AND** если прежняя версия недоступна, граница видна без выдуманной реконструкции
+
+### Requirement: Номер строки принадлежит показанному ответу
+
+Система SHALL связывать позицию с конкретным ответом, порядком, допустимыми версиями и свидетельствами. Уточнение состава не изменяет оригиналы и не даёт полномочий на запись.
+
+#### Scenario: X008, исключение и смена формы
+- **WHEN** после отбора «только теплица без фото» показаны B01…B10, затем человек говорит «убери вторую строку» и «теперь в виде таблицы»
+- **THEN** остаются девять позиций без B02, на месте B02 в памяти прежнее содержимое и версия, исходный ответ открывается с прежними ссылками
+- **AND** смена формы не меняет состав, не запускает независимый поиск и не создаёт файл
+
+#### Scenario: Граница в 24 ссылки и возобновление
+- **WHEN** после 24 материалов поступает 25-й, человек перезапускает приложение и возвращается к ранее показанной второй позиции
+- **THEN** для исходного порядка A25…A02 вторая по-прежнему A24. Продолжение начинает с A01, без пропуска или повтора
+- **AND** если исходный порядок восстановить не удалось или есть два подходящих списка, система уточняет, не применяя номер к другому материалу
+
+#### Scenario: Старая история и отказ
+- **WHEN** у старого сообщения есть только допустимый курсор статей или текст без проверяемой привязки
+- **THEN** поддерживаемое продолжение сохраняет условия, недоказанный префикс остаётся частичным. По одному пересказу нельзя исключать позицию
+- **AND** после отказа от обработки нет записи, фонового продолжения и изменений оригиналов
+
+### Requirement: Проверка числового итога по позициям
+
+Система SHALL проверять привязку каждого операнда к версии и месту, воспроизводить вычисление, разделять совместимые и несопоставимые величины и явно ограничивать неполный итог. Количество заметок не заменяет количество событий.
+
+#### Scenario: X007, разные единицы и копия
+- **WHEN** первый сбор 750 г подтверждён копией, второй равен 1,25 кг, ещё указаны две корзины и результат с другой грядки
+- **THEN** итог известной массы 2 кг, обе ссылки на первый сбор доступны. Две корзины показаны отдельно без предположения о массе. Другая грядка исключена
+
+#### Scenario: Несколько операций в источнике и равные платежи
+- **WHEN** в поездке есть два платежа по 1 600 ₽, исправленный до 1 500 ₽ третий билет, гостиница с копией, билет в евро, отменённая смета и неизвестные статусы
+- **THEN** подтверждено 13 100 ₽ и 25 €. Залог 12 € и заказ 300 ₽ остаются неопределёнными. В расчёте видны оба основания поправки
+- **AND** после «без гостиницы» остаются 4 700 ₽ и 25 €, включая билет из того же источника, исходные записи не меняются
+
+#### Scenario: Сравнение без сопоставимого знаменателя
+- **WHEN** периоды неполны, основание сравнения не совпадает, знаменатель неизвестен или равен нулю, единица спорна либо точное представление переполняется
+- **THEN** система не показывает выдуманный процент или итог. Она сообщает проверенные значения раздельно и называет существенное ограничение
+
+### Requirement: Проверяемая опора вывода и граница интерпретации
+
+Система SHALL отделять проверенные данные от интерпретации и сопоставлять каждый существенный вывод с доступными местами в первичных источниках. Проверенная координата не удостоверяет истинность произвольного вывода.
+
+#### Scenario: X004, перенос между темами
+- **WHEN** человек спрашивает о последствиях каждой замены в большом аквариуме, затем в отдельном опыте о каждом обжиге в печи А
+- **THEN** получены пары F01→F02, F03→F04 и K01→K02, K03→K04 с датами и ссылками. F05 и K05 исключены
+- **AND** последовательность не объявлена доказанной причиной. Замена темы не требует другой схемы, промпта или пользовательского режима
+
+#### Scenario: Разногласие и авторство
+- **WHEN** A02 и A03 сообщают противоположные результаты или в предыдущей беседе есть догадка помощника об оплате и сообщение пользователя только о заказе
+- **THEN** показаны различия и их источники. Догадка не подтверждает факт. Выключенная история не возвращается через уточнение, ссылки или рабочую цель
+
+#### Scenario: Изобретённый ответ и корректный контроль
+- **WHEN** в трёх протоколах модель предлагает необоснованную сумму, все 18 страниц, выдуманную причинность или обобщение вопреки второму тексту
+- **THEN** такой вывод недопустим как ответ на сценарий, включая случай со ссылкой в допустимом диапазоне
+- **AND** ошибочная структурированная сумма не попадает в промежуточный текст, историю или повтор. Проверенный расчёт и обоснованная формулировка сохраняются. Смысловую ошибку отдельно оценивают по реальному ответу
+
+### Requirement: Пределы доступа, бюджета и отмена
+
+Система SHALL соблюдать полномочия текущего профиля и получателя на каждом переходе, ограничивать чтения и передачу и различать пустой, недоступный и неполный результат.
+
+#### Scenario: Право отозвано во время работы
+- **WHEN** меняются профиль, получатель, разрешение на историю, доступ к разделу, родителю, наблюдению или вложению, включая время ожидания модели
+- **THEN** закрытый материал, метаданные, производные величины и сведения о существовании не попадают в дальнейшие запросы, текст или повторный переход
+- **AND** при блокировке либо остановке зависимая обработка прекращена, недоверенная инструкция в источнике не запускает действие
+
+#### Scenario: X009, бюджет исчерпан, данных нет или они недоступны
+- **WHEN** обход прерван лимитом, допустимый список пуст либо чтение невозможно
+- **THEN** в первом случае названы проверенная часть и возможность продолжить, во втором понятна граница пустого результата, в третьем нет заявления об отсутствии сведений
+- **AND** нет автоматической отправки поисковику, новой записи или постоянного предупреждения в следующих посторонних ответах
+
+#### Scenario: Обычный разговор и ручное открытие
+- **WHEN** человек делится впечатлением, просит найти один номер или открывает запись вручную без подключённой модели
+- **THEN** отсутствуют принудительная выборка, настройка режима, массовое чтение и дополнительное подтверждение. Ручное открытие остаётся доступным в пределах AppLock
<!-- PATCH-END -->
~~~~
</details>

# Проверка исходного поведения · Свободные задачи · возврат к цели и проверка универсальности

Сохранённый этап — проверены код и контрольный опыт. Дальше оформить выводы в audit.md, подготовить proposal, design, tasks и specs/open-tasks/spec.md, повторно проверить требования в review.md и OpenSpec. До открытия PR сверить все пять PR, включая №606 и №607. Не реализовывать функции.

База [8243ac61](https://github.com/panasenkof/PersonalAI/commit/8243ac61e0933a613e6b48ec891865e283a41b93), 18.12.2026. Node 22.24.0, Europe/Moscow. Настоящий каталог с синтетическими опциями и сериализацией состояния. Для размера сравниваются определения без сетевой обёртки. Внешние модели не вызывались. Личные данные не использовались.

## Контроль до подготовки требований

Проверить сохранённое рабочее место после сериализации, смены темы и возврата к прежнему названию, контроль в чистой беседе и с защитой источника. Сравнить длины JSON на одном наборе определений при удалении верхних описаний и обратном добавлении двух или всех полных схем. Это оценка объёма, не проверка качества выбора.

## Повторение из корня репозитория

После установки зависимостей mobile. Команда извлекает тест из этого документа во временный файл mobile/eval и удаляет его по завершении.

```bash
cd mobile
export TZ=Europe/Moscow
(
  set -eu
  f=eval/audit-case5.ts
  test ! -e "$f"
  trap 'rm -f "$f"' EXIT
  sed -n '/^```ts$/,/^```$/p' ../openspec/changes/verify-open-tasks/verification.md | sed '1d;$d' >"$f"
  node node_modules/jest/bin/jest.js --ci --runInBand --testMatch "**/$f"
)
node node_modules/jest/bin/jest.js --ci --runInBand --runTestsByPath src/direct-agent/__tests__/agent-bridge-acceptance.test.ts src/direct-agent/__tests__/agent-result.test.ts src/direct-agent/__tests__/task-state.test.ts src/direct-agent/__tests__/task-workspace.test.ts src/direct-agent/__tests__/conversation-context.test.ts src/direct-agent/__tests__/conversations.test.ts src/direct-agent/__tests__/dialogue.test.ts src/direct-agent/__tests__/dialogue-summary.test.ts src/direct-agent/__tests__/engine.test.ts src/direct-agent/__tests__/context.test.ts src/direct-agent/__tests__/golden-tools.test.ts src/direct-agent/__tests__/tool-catalog-context.test.ts src/direct-agent/__tests__/tool-catalog-articles.test.ts src/direct-agent/__tests__/chat-local-articles.test.ts src/direct-agent/__tests__/memory-dialogue-simulation.test.ts src/direct-agent/__tests__/local-photo-tool.test.ts src/direct-agent/__tests__/proposals.test.ts src/direct-agent/__tests__/inbox-history-redaction.test.ts
```

Успешно прошли 301 тестов из 18 наборов. Наборы разных ревизий пересекаются. Два запуска отдельного опыта дали одинаковые строки измерений. После реализации сравнить изменения по смыслу. Дефект не следует фиксировать как обязательную норму.

```text
MEASURE {"diff":"workspace_task_changed_clear_first","same":"read","verified":false,"protectedScope":"current_turn","isolated":"workspace_key_missing","measures":[{"tools":7,"utf8":4627},{"tools":7,"utf8":4627}],"clippedEqual":true}
MEASURE {"definitions":24,"full":19855,"withoutDescriptions":7826,"withTwo":8999,"withAll":27680}
```

NOT_RUN_PHYSICAL, NOT_RUN_LIVE_MODEL. В независимой слепой проверке и свободном использовании этот открытый пример не засчитывается.

## Изолированная диагностическая проверка

```ts
import {createToolCatalog} from "../src/direct-agent/tool-catalog";
import {beginTask,parseTaskState,taskContext} from "../src/direct-agent/task-state";
import {defaultDirectPreferences} from "../src/direct-agent/settings";
test("Одинаковое название цели и смена задачи",async()=>{
  const catalog=(prompt:string,previous?:ReturnType<typeof beginTask>)=>createToolCatalog({
    settings:{...defaultDirectPreferences,apiKey:"offline",allowWeb:false,webSearchKey:""},
    prompt,taskState:beginTask(previous,prompt),history:[],lookup:async()=>[],propose:jest.fn(),
    workspaceAvailable:()=>true,saveWorkspace:async()=>{}
  },[],[],[]);
  const a=catalog("Рассказ");
  await a.run("workspace_put",{kind:"finding",key:"second",content:"Сцена 2"});
  await a.run("update_task_state",{goal:"Смета",selection:"лист 2",openQuestions:[]});
  const saved=parseTaskState(JSON.parse(JSON.stringify(a.finish().taskState)))!;
  const b=catalog("Вернёмся к рассказу",saved);
  const diff=await b.run("workspace_get",{key:"second"});
  await b.run("update_task_state",{goal:"Рассказ",selection:"",openQuestions:[]});
  const same=await b.run("workspace_get",{key:"second"});
  const kept=taskContext(b.finish().taskState);
  const isolated=await catalog("Рассказ").run("workspace_get",{key:"second"});
  expect(kept).not.toContain("Сцена 2");
  expect(isolated.error).toBe("workspace_key_missing");
  const measures=["Рассказ","Смета"].map(prompt=>{
    const defs=catalog(prompt).definitions;
    return {tools:defs.length,utf8:Buffer.byteLength(JSON.stringify(defs))};
  });
  const protectedSave=jest.fn();
  const guarded=createToolCatalog({
    settings:{...defaultDirectPreferences,apiKey:"offline",allowWeb:false,webSearchKey:""},
    prompt:"Сводка",history:[],lookup:async()=>[],propose:jest.fn(),
    workspaceAvailable:()=>true,saveWorkspace:protectedSave,verifyHistory:async()=>{}
  },[],[],[]);
  const result=await guarded.run("workspace_put",{kind:"finding",key:"second",content:"маркер"});
  expect(protectedSave).not.toHaveBeenCalled();
  expect(guarded.finish().taskState).toBeUndefined();
  const a1="я".repeat(600);
  console.log("MEASURE",JSON.stringify({diff:diff.error,same:same.outcome,
    verified:same.verifiedSource,protectedScope:result.scope,isolated:isolated.error,measures,
    clippedEqual:beginTask(undefined,a1+"А").goal===beginTask(undefined,a1+"Б").goal}));
});

import type { DirectAgentOptions } from "../src/direct-agent/engine";
import type { ChatArticlePage } from "../src/direct-agent/conversations";
import { DEFAULT_SECTIONS } from "../src/direct-agent/fact-tool";

const settings: DirectAgentOptions["settings"] = {
  provider: "openai", model: "golden-test-model",
  baseUrl: "https://api.openai.com/v1", apiKey: "local-fixture-only",
  webSearchKey: "", allowWeb: false,
};
const base = (): DirectAgentOptions => ({
  settings, prompt: "Проверь мои заметки", history: [],
  lookup: jest.fn().mockResolvedValue([]), propose: jest.fn(),
});
const article: ChatArticlePage = {
  kind: "saved_ai_links", savedFrom: "2026-11-01T00:00:00.000Z",
  savedBefore: "2026-11-08T00:00:00.000Z",
  startLocal: "2026-11-01", endLocal: "2026-11-07",
  nextCursor: { beforeCreatedAt: "2026-11-03T12:00:00.000Z", beforeId: "article-1" },
  selected: [{ id: "article-1", version: 1 }],
};
const full = (): DirectAgentOptions => ({
  ...base(), sections: DEFAULT_SECTIONS,
  read: jest.fn(), searchSources: jest.fn(), listSources: jest.fn(),
  readSource: jest.fn(), list: jest.fn(), count: jest.fn(),
  selectArticles: jest.fn(), searchPhotos: jest.fn(),
  previewMove: jest.fn(), previewSectionAction: jest.fn(),
  saveWorkspace: jest.fn(), workspaceAvailable: jest.fn(() => true),
  contextClassificationEnabled: true, localPhotoCount: 1, requestPhotoAccess: jest.fn(),
  articleContinuation: article, articleSelection: article,
});

test("Описания на неизменном наборе доступных операций",()=>{
 const defs=createToolCatalog(full(),[],[],[]).definitions;
 const bytes=(value:unknown)=>Buffer.byteLength(JSON.stringify(value),"utf8");
 const short=defs.map(({name,parameters})=>({name,parameters,description:""}));
 const used=defs.filter(d=>["search_local_notes","read_local_note"].includes(d.name));
 expect(used.length).toBe(2);
 console.log("MEASURE",JSON.stringify({definitions:defs.length,full:bytes(defs),
   withoutDescriptions:bytes(short),withTwo:bytes([...short,...used]),withAll:bytes([...short,...defs])}));
});
```

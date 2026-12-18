# Проверка исходного поведения · Свободные задачи · возврат к цели и проверка универсальности

Сохранённый этап — проверены код и контрольный опыт. Дальше оформить выводы в audit.md, подготовить proposal, design, tasks и specs/open-tasks/spec.md, повторно проверить требования в review.md и OpenSpec. До открытия PR сверить все три проекта. Не реализовывать функции.

База [8243ac61](https://github.com/panasenkof/PersonalAI/commit/8243ac61e0933a613e6b48ec891865e283a41b93), 18.12.2026. Node 22.24.0, Europe/Moscow. Настоящий каталог с синтетическими опциями и сериализацией состояния. Для размера сравниваются определения без сетевой обёртки. Внешние модели не вызывались. Личные данные не использовались.

## Контроль до подготовки требований

Проверить сохранённое рабочее место после сериализации, смены темы и возврата к прежнему названию, контроль в чистой беседе и с защитой источника. Сравнить длины JSON на одном наборе определений при удалении верхних описаний и обратном добавлении двух или всех полных схем. Это оценка объёма, не проверка качества выбора.

## Повторение из корня репозитория

После установки зависимостей mobile. [Код отдельного опыта](../../../mobile/eval/open-task-measurement.ts) не импортируется приложением.

```bash
cd mobile
export TZ=Europe/Moscow
node node_modules/jest/bin/jest.js --ci --runInBand --testMatch '**/eval/open-task-measurement.ts'
node node_modules/jest/bin/jest.js --ci --runInBand --runTestsByPath src/direct-agent/__tests__/agent-bridge-acceptance.test.ts src/direct-agent/__tests__/agent-result.test.ts src/direct-agent/__tests__/task-state.test.ts src/direct-agent/__tests__/task-workspace.test.ts src/direct-agent/__tests__/conversation-context.test.ts src/direct-agent/__tests__/conversations.test.ts src/direct-agent/__tests__/dialogue.test.ts src/direct-agent/__tests__/dialogue-summary.test.ts src/direct-agent/__tests__/engine.test.ts src/direct-agent/__tests__/context.test.ts src/direct-agent/__tests__/golden-tools.test.ts src/direct-agent/__tests__/tool-catalog-context.test.ts src/direct-agent/__tests__/tool-catalog-articles.test.ts src/direct-agent/__tests__/chat-local-articles.test.ts src/direct-agent/__tests__/memory-dialogue-simulation.test.ts src/direct-agent/__tests__/local-photo-tool.test.ts src/direct-agent/__tests__/proposals.test.ts src/direct-agent/__tests__/inbox-history-redaction.test.ts
```

Успешно прошли 301 тестов из 18 наборов. Наборы разных ревизий пересекаются. Два запуска отдельного опыта дали одинаковые строки измерений. После реализации сравнить изменения по смыслу. Дефект не следует фиксировать как обязательную норму.

```text
MEASURE {"diff":"workspace_task_changed_clear_first","same":"read","verified":false,"protectedScope":"current_turn","isolated":"workspace_key_missing","measures":[{"tools":7,"utf8":4627},{"tools":7,"utf8":4627}],"clippedEqual":true}
MEASURE {"definitions":24,"full":19855,"withoutDescriptions":7826,"withTwo":8999,"withAll":27680}
```

NOT_RUN_PHYSICAL, NOT_RUN_LIVE_MODEL. В независимой слепой проверке и свободном использовании этот открытый пример не засчитывается.

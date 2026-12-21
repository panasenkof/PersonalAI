# Внешние инженерные руководства для PersAI

**Дата составления и проверки источников: 17.11.2026.** Справочник для разработчиков и ИИ-агентов, работающих над мобильным приложением PersAI (React Native / Expo, Android, локальная память и инструменты LLM).

**Статус:** справочные материалы, **не отдельная очередь работ и не новая спецификация**. Приоритет имеют решения владельца, [PLAN.md](../../PLAN.md) (единственная очередь), [AGENTS.md](../../AGENTS.md), [docs/DEVELOPMENT_GATES.md](../DEVELOPMENT_GATES.md), действующие планы и OpenSpec. Из публикаций нельзя автоматически делать вывод «это уже реализовано», менять архитектуру, приватность, CI, разрешения инструментов или сроки.

## Как применять

1. Читай релевантный **конкретному изменению** источник, а не весь каталог на каждом PR. Перед значимым техническим решением проверяй актуальную редакцию, дату, API и совместимость с Expo/Android.
2. Указывай в техническом решении/PR: первоисточник, конкретный принцип, применимость к **существующему** механизму PersAI и способ проверить его на настоящем коде.
3. Разделяй рекомендации, предложения к внедрению и требования владельца. При противоречии с действующей спецификацией согласуй изменение, не меняй поведение молча.
4. Не создавать параллельные хранилища, обработчики действий, поисковые индексы, телеметрию и маршруты LLM ради соответствия статье.
5. В оценках качества сохраняй границу между `PASS_CI`, `PASS_EMULATOR`, `PASS_PHYSICAL`, `NOT_RUN` и `NOT_PROVEN`. Отдельная зелёная сборка не доказывает работоспособность APK на телефоне.
6. При обновлении ссылок указывай дату перепроверки и сохраняй ссылки на профильные документы; не переписывай целиком статьи в репозитории.

## Агенты, контекст репозитория и инженерный процесс

| Первоисточник | Применение к PersAI |
| --- | --- |
| **OpenAI — [Harness engineering: leveraging Codex in an agent-first world](https://openai.com/index/harness-engineering/)** (11.02.2026) | Структура репозитория как источник проверяемых знаний, краткая навигация в `AGENTS.md`, явные ограничения архитектуры, контур обратной связи. У нас уже действуют шесть шагов и C0-A/C3-B; не дублировать их. |
| **OpenAI — [Rethinking skills and prompts for GPT-6 Astra](https://developers.openai.com/blog/rethinking-skills-and-prompts-for-gpt-6-astra)** | Краткое ядро инструкций, контекст по необходимости, профильные навыки и инструменты. Сопоставить с `AGENTS.md`, `docs/architecture/ARCH3_GUIDANCE_MAPPING_2026-11-12.md` и каталогом `ToolSpec.guidance`. Это не разрешение ослаблять условия безопасности/подтверждения действия. |
| **Anthropic — [Best practices for Claude Code](https://code.claude.com/docs/en/best-practices)** (обновляемая документация) | Инструкции по области действия, воспроизводимые критерии готовности, проверка результата агентом. Применять к инструментам разработки, не к системному промпту пользовательского ассистента без отдельного решения. |
| **Anthropic — [Building effective agents](https://www.anthropic.com/research/building-effective-agents)** (19.12.2024, обзор) | Простые композиционные агенты и явные контракты инструментов. Автор отмечает устаревание части инструментального ландшафта: пересматривать детали перед внедрением. |
| **Microsoft — [Freehand: The Bitter Lesson Comes to Agent Harnesses](https://arxiv.org/abs/2612.02442) (01.12.2026), [код Microsoft FreeHand](https://github.com/microsoft/FreeHand)** (проверено 09.12.2026) | Минимум предписаний, инструменты по необходимости, контекст под управлением модели и реальные бюджеты; применять через существующий защищённый tool loop, не shell/SQL. [Согласованный AH этапа 10](../../Plans/SUBPLANS_STAGES_9_12.md#adaptive-agent-harness-ah--этап-10). |
| **[Anthropic — Unhobbling agent harnesses](https://claude.dev/blog/unhobbling-agent-harnesses/) (08.12.2026)** (проверено 09.12.2026) | Убрать избыточные LLM-ритуалы, задавать цели и критерии вместо фиксированных шагов, переоценивать ограничения по мере обновления модели. Не отменяет проверок безопасности и разработки. [AH этапа 10](../../Plans/SUBPLANS_STAGES_9_12.md#adaptive-agent-harness-ah--этап-10). |
| **Google Cloud AI Research — [Harness²: Recursive Agent Harnessing for an Open World](https://arxiv.org/html/2610.14224v1)** (09.10.2026) | Сопоставимые эксперименты с агентной обвязкой, независимая оценка и ограничение самоизменения. Уже есть подробный собственный [разбор](../../openspec/changes/harness-evidence-improvement/design.md); не переписывать его и не переносить лабораторные механизмы в продукт автоматически. |

## Верификация и доказательства качества — ключевой источник

**Addy Osmani, Claude Code / claude.dev — [How the Claude Code team thinks about verification](https://claude.dev/blog/how-the-claude-code-team-thinks-about-verification/)**, **16.11.2026**. Проверено **17.11.2026**.

В статье разбираются три дополняющих метода — **end-to-end (E2E)**, **property-based** и **differential** — и то, как независимые проверяющие, точная привязка к коммитам и контроль самих тестовых ворот уменьшают ложные успехи. Для PersAI важнейший вывод: `Jest PASS` и сборка APK ещё не равны подтверждённому сценарию на реальном Android. **Подробное прикладное сопоставление: [VERIFICATION_GUIDANCE.md](VERIFICATION_GUIDANCE.md).**

Смежные действующие правила: [гейты разработки](../DEVELOPMENT_GATES.md), [приёмка устройства](../DEVICE_QA.md), [проверка Android UI](../ANDROID_UI_TESTING.md), [выпуск APK](../RELEASE_APK.md), [сценарии агента](../../Plans/AGENT_SCENARIO_ACCEPTANCE.md).

## Android, нативная надёжность и фоновые операции

| Первоисточник | Для какой подсистемы PersAI полезен |
| --- | --- |
| **Google — [Test your app (Android Developers)](https://developer.android.com/studio/test)** | Различать модульные, инструментальные и системные проверки, автоматизацию на эмуляторе и реальные сценарии устройства. Сопоставлять с `docs/ANDROID_UI_TESTING.md` и `docs/DEVICE_QA.md`. |
| **Google — [Enable app optimization with R8](https://developer.android.com/topic/performance/app-optimization/enable-app-optimization)** | Защита JNI/TDLib, реактивных bridge-модулей и прочих нативных зависимостей от ошибок сжатой release-сборки. Требуется проверять работу именно в оптимизированном APK, а не добавлять бесконтрольные широкие keep-rules. См. [диагностику JNI](../ANDROID_JNI_CRASH_DIAGNOSTICS.md). |
| **Google — [Task scheduling / WorkManager](https://developer.android.com/develop/background-work/background-tasks/persistent)** | Персистентные задания, повторы, ограничения фоновой работы, синхронизация Telegram и медиа. Не предполагает гарантированного запуска «каждый час» в любой конфигурации устройства. См. [план импорта](../../Plans/MESSENGER_IMPORT_NO_N8N.md). |
| **Google AI Edge — [MediaPipe Universal Embedder](https://developers.google.com/edge/mediapipe/solutions/retrieval/universal_embedder?tab=Android+(Kotlin))** | Локальные мультимодальные эмбеддинги. Действующие сведения о совместимости Kotlin/Expo, памяти, латентности и статусе физической проверки находятся **только** в [профильном плане](../../Plans/LOCAL_MULTIMODAL_AI.md). |
| **Google Play — [Android vitals](https://developer.android.com/google/play/vitals)** | Уточнение критериев стабильности, ANR, производительности и энергопотребления. Никаких дополнительных поимённых сборщиков данных в PersAI не вводить на основании веб-статьи. |

## Пользовательский опыт и интеграции — уже исследовано в репозитории

- [Международные UI/UX-референсы](../design/INTERNATIONAL_CHAT_UI_REFERENCES_2026-10-23.md) — NNG, Apple, Android, опыт голосовых ассистентов; [перепроверка UX памяти](../design/MEMORY_UX_REFERENCE_CROSSCHECK_2026-10-29.md).
- [Мобильное локальное мультимодальное ИИ](../../Plans/LOCAL_MULTIMODAL_AI.md) — официальный Google AI Edge, модели и устройства; не создавать параллельное исследование.
- [Импорт Telegram/MAX](../../Plans/MESSENGER_IMPORT_NO_N8N.md) — Telegram/TDLib, MAX, Android WorkManager.
- [Исследование функций помощника](../../Plans/ASSISTANT_FEATURES_RESEARCH_2026-10-21.md) — внешние материалы и оценка применимости; исторические гипотезы не считать внедрёнными.

## Проверенность и жизненный цикл

**Проверено 17.11.2026:** доступность первоисточников OpenAI, Anthropic/claude.dev, Google Android и Google AI Edge, указанного исследования arXiv. Ссылки на профильные документы PersAI взяты из текущего `main`. Даты документации, обновляемой непрерывно, не приравнивать к дате первоначальной публикации.

**Этим изменением выполняется только документация:** создан каталог, добавлено сопоставление verification и входные ссылки в `AGENTS.md` / `README.md`. Не меняются код приложения, APK, CI, тестовые гейты, телеметрия, бизнес-логика и приоритеты `PLAN.md`. Внедрение новых проверок — самостоятельная задача с выбором минимального набора и оценкой существующих тестов и ресурсов CI.

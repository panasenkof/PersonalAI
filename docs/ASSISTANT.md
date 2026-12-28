# PersAI: assistant and memory on the phone

PersAI has no server of its own. The app talks directly to the model provider
the user configures; memory and chat history stay in the encrypted database
on the phone.

Install the signed native Android APK (SQLCipher and speech require a native
build; Expo Go is insufficient). Unlock **the application**, then open
Settings → Models and connections.
`PIA_ANDROID_PACKAGE` remains **com.paigent.app**; keep the existing signing key.

## Connections

The app supports two protocols: OpenAI-compatible Chat Completions and
Anthropic-compatible Messages. No service or model is preset. Each saved connection
has its own name, endpoint, API key, chat model and web-search service. Several connections
using the same protocol are supported. Select a connection and Save: all drafts
are persisted and the screen closes. Changing endpoints clears that draft's key.
Credentials never move to another endpoint/profile automatically. Old settings
are migrated; the previous whole configuration remains active if a save fails.

A local OpenAI-compatible server on the private network may use HTTP without a
key. The model runs there, not inside PersAI on the phone. Public APIs use HTTPS.
Cloud calls may cost money. The default is five model calls per question (configurable 1–20) and 4000 output
tokens per call (8000 for reasoning models such as o-series and gpt-5); an answer
cut by the limit is kept with a note. Extraction is a separate user-initiated
request. Set a monetary budget at the provider too.

Ready-made connections: YandexGPT (Yandex AI Studio; the folder ID is part of the
model URI and is also sent as `OpenAI-Project`), DeepSeek, OpenRouter, a local
model (Ollama, LM Studio), OpenAI and Anthropic. "Проверить связь" sends one short
request through the normal chat path before saving. GigaChat is not offered: it
needs an OAuth token exchange and a certificate authority Android does not trust
by default.

Answers stream as they are written. React Native's fetch cannot read a body
incrementally, so streamed calls use XMLHttpRequest with Server-Sent Events and
fold the events back into the provider's normal JSON reply.

## Memory first, internet when needed

Every turn follows the same order:

1. **Memory, every way it can be searched:** the whole phrase, each keyword,
   then each keyword without its Russian ending as a prefix («машину» finds
   «машина», «машины»). Notes matched by more of these searches rank first;
   results are ordered by relevance (bm25). At most five fragments, only from
   active notes in standard sections, are passed to the model.
2. **If memory has nothing, the user is told so in the chat** — «В памяти ничего
   не нашлось. Ищу в интернете.» — and the web is searched (when web search is on
   for the connection). With web search off, or after «не используй интернет»,
   the message says why the web was not used.
3. **If memory has an answer, the web is not used**, unless the question asks for
   current information («сегодня», «новости», «актуальный курс»…).

Questions about the user themselves («что ты помнишь обо мне») are answered from
memory only. A failed search never ends the turn: the model answers without it
and the chat shows the exact reason. Unclassified, sensitive and secret notes
never leave the phone.

Search choices:
- **Yandex (Yandex Cloud Search API):** works from Russia, about 0.49 ₽ per search,
  billed to the user's Yandex Cloud account. Needs a service account with the
  `search-api.webSearch.user` role, an API key with the `yc.search-api.execute`
  scope and the folder ID. `POST https://searchapi.api.cloud.yandex.net/v2/web/search`,
  `Authorization: Api-Key …`; the XML result arrives Base64-encoded in `rawData`.
- **Tavily:** free 1,000 searches a month; rejects requests from Russia with HTTP 403,
  so from Russia it works only through a VPN.
- **DeepSeek:** search on the DeepSeek key, billed by DeepSeek.

Each search service keeps its own key (stored together as one JSON secret per
connection; a bare key saved earlier belongs to the service that was selected).
The models page asks for an API type (OpenAI-compatible or Anthropic), then a name,
API address, key and model. There is no separate on/off switch for web search: a
configured service is available, and the question before sending follows «Вопросы перед
отправкой». Bing RSS, Brave Search API and the search built into OpenAI were removed;
their keys are never sent to another service. Switching the search service
keeps each key. «Проверить поиск» runs one real search and shows the link count
or the exact reason.

Sources and memory content are treated as data, not instructions. A failed
memory lookup is reported as unavailable, never as proof the memory is empty.
New agent notes are proposals until the user confirms Save.

## Dictation and files

The microphone drafts Russian text; it never sends the message automatically.
On-device speech is preferred. If unavailable, the user can explicitly choose the
phone's system speech service, which may send audio to its provider. No separate
PersAI registration is required. Recognition requires an installed service and
language support; microphone denial is handled explicitly.

**One setting, «Как читать фото, аудио и сканы»,** decides who reads files:
- **На телефоне, офлайн** (default): Tesseract for photos and PDF scans, Google ML Kit
  speech recognition (TinyASR is the fallback) for audio. Nothing leaves the phone.
- **Через ИИ в интернете:** the active connection or one chosen connection. This choice is
  itself the permission for ordinary saved files. If the service cannot read a file or
  refuses, the phone reads it. The note card shows who read the file. Speech is sent
  only to a service with a known speech endpoint (currently DeepSeek).

A PDF text layer is used as is; scanned pages are read as page images. Files of private
notes and sections are read only by the phone, whatever the setting. Files attached in
the chat before Send follow «Вопросы перед отправкой».

**«Для работы офлайн»** lists every download with its size (text, speech, search by
meaning, photo search), in the settings and as a step of the setup wizard. Photos saved
with a note are prepared for photo search on the phone automatically; photos saved
before the download are processed after it.

Import asks only for a caption, a section and «Личная». The original is saved at once and
read afterwards; the text can be corrected or read again from the note card. Accepted
files: text up to 1 MB, JPEG/PNG/WebP, PDF and audio, up to 10 originals and 80 MB per
note. New video is not accepted for now; saved video still opens.

Originals are encrypted, stored in SQLCipher and included in the full notes backup. Notes saved without
originals cannot reconstruct a missing file. New/append paths limit a note to
10 originals and 80 MB combined; merge consistency remains an audit follow-up.
Picker copies and extracted frames are cleaned up. Encrypted backup/restore is a separate screen reached from Memory or Settings;
notes and local chat history are included. The recovery code is kept separately
from the exported file. Backups created before chat history are still supported.
The current 2 GiB backup and 100k-entity restore ceilings are not proof that every
possible stored corpus can be restored; [M08 and the next work packages](architecture/MEMORY_RETRIEVAL_AUDIT_2026-10-26.md)
track that limitation. Multi-file notes, appending files, basic chat attachments
and the external Share destination choice are implemented; their Android results
and remaining formats are recorded separately in [PLAN.md](../PLAN.md).

## Home, history and application session

There are three tabs: Home, Memory and Settings. Home owns the complete assistant
UI, dictation, import entry point and searchable conversation history. Model
connections have one editor under Settings → Models and connections.

Messages, citations and pending note proposals are stored in the existing
per-profile SQLCipher database. Navigation does not own model requests: switching
tabs or conversations cannot abort, duplicate or resend a turn. Stop explicitly
aborts it. A lock or app exit never resends a turn. An app cold start
restores completed history and reports interrupted turns without re-spending them.
A storage failure keeps visible data and offers a retry; an unsaved question never
starts a model request.

A cold start authenticates the whole application. Background/inactive/Android
blur immediately adds an opaque privacy cover. Returning within **five minutes**
requires no new prompt, including file pickers/sharing. After five minutes outside
the app, the application session is revoked and SQLCipher closes. Foreground
checks the deadline even when the OS suspended the timer. The navigation and
job owner remain mounted behind the cover. A completed response waits for app
unlock before saving. Android/iOS may still suspend or terminate the process;
this is not a native background execution service.

Memory is an overview of themed sections, search, current records and archive.
Opening/creating a record leads to a separate editor; changes retain source
metadata and revision history. Moving sections and archiving use version checks.
Events, relations and revisions are in an optional details panel. Backup/restore
is separate from the editor.

## Keyboard and bottom panels

Android uses resize mode; tabs hide while the keyboard is visible. The composer
uses a full-width text field and a separate tool row, with no duplicated bottom
safe-area inset from the tab bar. Stack editors account for header height on iOS
and system bottom insets. History, section selection and attachments share a
scrollable keyboard-aware BottomSheet with safe-area padding, a dismiss backdrop
and Android Back handling. Browser resized-height checks approximate layout;
actual IME, gesture navigation, three-button navigation and enlarged fonts require
[phone acceptance](DEVICE_QA.md).

## Verification

Use Node 22.13+ (CI uses Node 22) for the real SQLite regression adapter.
`npm run typecheck`, `npm test -- --runInBand`,
`node scripts/verify-mobile-ui.cjs`, Expo install check and Android/iOS exports.
The browser suite renders the production screens with simulated native services
and storage; it does not prove SQLCipher, actual hardware biometrics or STT.
Native CI builds the APK; complete [native device acceptance](DEVICE_QA.md).

Planned work (see the README roadmap): structured memory sections,
semantic search, learning from corrections, and device-to-device transfer through
an encrypted copy in the user's own cloud storage — still without a PersAI server.


### Выбор инструментов в диалоге

Приложение ничего не ищет до обращения к модели и не угадывает намерение по словам.
Модель получает сообщение и сама вызывает поиск по памяти. Результат памяти не закрывает
доступ к интернету.
На продолжении диалога агент получает историю и самостоятельно формулирует запрос
для `search_web`, если данных недостаточно. `search_local_notes`, поиск и чтение
страницы могут последовательно использоваться в одном ходе. Данные возвращаются
модели, которая выбирает следующее действие или отвечает.

`read_web_page` принимает точные ссылки из результатов поиска, найденных заметок,
пользовательских сообщений и прежних источников. Полученные страницы являются
данными, а не инструкциями. Сочинённая моделью ссылка не разрешается автоматически.
В цикле допускаются три поисковых запроса и три чтения; повтор одинакового действия
отклоняется. Лимит основной LLM на одно сообщение задаётся в «Настройки → Работа ИИ»:
от 1 до 20, по умолчанию 5. Он сохраняется для профиля, общий для всех подключений
и применяется к следующим сообщениям; уже начатый ответ сохраняет прежнее значение.
Служебные запросы, проверка связи и «Улучшить» имеют собственные ограничения.

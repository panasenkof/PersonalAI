import { copiedBody } from "../fact-tool";
import { runDirectAgent } from "../engine";
import type { DirectAgentOptions } from "../engine";

const article = "В прошлой статье я показывал нижний слой.\n\n## Роли\n" + "Абзац с «кавычками» и кодом `a*b`.\n".repeat(700) + "Теги: агенты, SQLite.";
const base = { title: "Агенты", body: "", kind: "note", person: null, date: null };

test("the app copies the owner's text without the request itself", () => {
  expect(copiedBody({ copyFrom: "В прошлой статье я", copyTo: null }, ["Сохрани целиком:\n" + article])).toEqual({ body: article });
  // A changed line break in the quote still finds the original, which keeps its own.
  expect(copiedBody({ copyFrom: "нижний слой. ## Роли", copyTo: "Теги: агенты, SQLite." }, [article]))
    .toEqual({ body: article.slice(article.indexOf("нижний слой")) });
  expect(copiedBody({ copyFrom: "Рецепт супа", copyTo: "посолить." }, ["Сохрани. Рецепт супа: сварить, посолить. А ещё какая погода?"]))
    .toEqual({ body: "Рецепт супа: сварить, посолить." });
});

test("uncertain boundaries are never guessed", () => {
  const error = (args: object, sources = ["один два. три. один два. конец. конец."]) => (copiedBody(args as never, sources) as { error: string }).error;
  expect(error({ copyFrom: "один два" })).toBe("copy_start_not_unique");
  expect(error({ copyFrom: "нет такого" })).toBe("copy_start_not_found");
  expect(error({ copyFrom: "три.", copyTo: "нет такого" })).toBe("copy_end_not_found");
  expect(error({ copyFrom: "три.", copyTo: "конец." })).toBe("copy_end_not_unique");
  expect(error({ copyFrom: "три.", copyTo: "один" }, ["один и три."])).toBe("copy_end_not_found");
  expect(error({ copyFrom: "три.", body: "пересказ" })).toBe("body_and_copy");
  expect(copiedBody({ copyFrom: null, copyTo: null, body: "Своя" }, ["текст"])).toBeUndefined();
});

const settings = { provider: "openai-compatible", baseUrl: "https://llm.example.net/v1", model: "test-model", apiKey: "test-key", allowWeb: false } as DirectAgentOptions["settings"];
const chat = (message: object, finish_reason: string) => ({ ok: true, status: 200, json: async () => ({ choices: [{ finish_reason, message: { role: "assistant", content: null, ...message } }] }) });
const call = (args: string, reason = "tool_calls") => chat({ tool_calls: [{ id: "c", type: "function", function: { name: "draft_memory_fact", arguments: args } }] }, reason);
const run = (transport: jest.Mock, extra: Partial<DirectAgentOptions>) => runDirectAgent({ settings, prompt: "Сохрани", history: [], maxRequests: 5,
  lookup: async () => [], propose: jest.fn(), transport: transport as never, ...extra } as DirectAgentOptions);

test("after a cut-off call the model learns the reason and saves one whole note", async () => {
  const propose = jest.fn().mockReturnValue("d1");
  const transport = jest.fn().mockResolvedValueOnce(call('{"title":"Агенты","body":"В прошл', "length"))
    .mockResolvedValueOnce(call(JSON.stringify({ ...base, copyFrom: "В прошлой статье", copyTo: null })))
    .mockResolvedValueOnce(chat({ content: "Проверьте карточку." }, "stop"));
  await run(transport, { prompt: "Сохрани целиком:\n" + article, propose });
  expect(transport.mock.calls[1][1].body).toContain("output_limit_reached");
  expect(propose).toHaveBeenCalledTimes(1);
  expect(propose).toHaveBeenCalledWith(expect.objectContaining({ title: "Агенты", body: article }));
  // The model sees the size and the edges, never the whole text back.
  const result = JSON.parse(transport.mock.calls[2][1].body).messages.at(-1).content;
  expect(JSON.parse(result).copied).toEqual({ chars: article.length, start: article.slice(0, 80), end: article.slice(-80) });
});

test("«сохрани это» copies the earlier message and the text of an attached file, never an assistant's words", async () => {
  const save = async (copyFrom: string, extra: Partial<DirectAgentOptions>) => {
    const propose = jest.fn().mockReturnValue("d1");
    const transport = jest.fn().mockResolvedValueOnce(call(JSON.stringify({ ...base, copyFrom, copyTo: null })))
      .mockResolvedValueOnce(chat({ content: "Готово." }, "stop"));
    await run(transport, { ...extra, propose });
    return propose.mock.calls[0]?.[0].body;
  };
  const history = [{ role: "user" as const, content: article }, { role: "assistant" as const, content: "Мой пересказ статьи про роли" }];
  expect(await save("В прошлой статье", { history })).toBe(article);
  expect(await save("Мой пересказ", { history })).toBeUndefined();
  const text = "Договор аренды.\nСрок до мая.";
  expect(await save("Договор аренды.", { attachments: [{ id: "f", name: "a.txt", kind: "text", mime: "text/plain", data: text, size: 60 }] })).toBe(text);
});

test("an unfinished Anthropic call never saves its partial text", async () => {
  const propose = jest.fn();
  const transport = jest.fn().mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ stop_reason: "max_tokens",
    content: [{ type: "tool_use", id: "c", name: "draft_memory_fact", input: { ...base, body: "Начало ста" } }] }) })
    .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "Не получилось." }] }) });
  await run(transport, { settings: { ...settings, provider: "anthropic", baseUrl: "https://api.anthropic.com/v1" }, propose });
  expect(propose).not.toHaveBeenCalled();
  expect(transport.mock.calls[1][1].body).toContain("output_limit_reached");
});

test("a model with a smaller answer budget is asked once more, other rejections are not repeated", async () => {
  const rejected = (message: string) => ({ ok: false, status: 400, text: async () => JSON.stringify({ error: { message } }) });
  const transport = jest.fn().mockResolvedValueOnce(rejected("max_tokens is too large: 16000. This model supports at most 4096 completion tokens"))
    .mockResolvedValueOnce(chat({ content: "Ответ." }, "stop"));
  expect((await run(transport, {})).text).toContain("Ответ.");
  expect(transport.mock.calls.map(c => JSON.parse(c[1].body).max_tokens)).toEqual([16000, 4000]);
  const other = jest.fn().mockResolvedValue(rejected("Invalid schema for function"));
  await expect(run(other, {})).rejects.toThrow();
  expect(other).toHaveBeenCalledTimes(1);
});

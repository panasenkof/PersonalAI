import { runDirectAgent, type DirectAgentOptions } from "../engine";

const settings: DirectAgentOptions["settings"] = {
  provider: "openai", baseUrl: "https://api.openai.com/v1", model: "gpt-4.1-mini",
  apiKey: "test-key", allowWeb: false, webSearchKey: "",
};
const rejected = { ok: false, status: 400, text: async () => JSON.stringify({
  error: { message: "max_output_tokens must be below 8192" },
}) };
const image = { id: "p", name: "test.jpg", kind: "image" as const, mime: "image/jpeg", data: "/9j/AwUH", size: 6 };

test("a token-budget rejection must not send a one-shot photo twice", async () => {
  const grant = jest.fn(async () => () => [image]);
  const transport = jest.fn().mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
    status: "completed", output: [{ type: "function_call", call_id: "p", name: "request_photo_access", arguments: "{}" }],
  }) }).mockResolvedValue(rejected);
  await expect(runDirectAgent({
    settings, prompt: "Что на фото?", history: [], lookup: async () => [], propose: jest.fn(),
    localPhotoCount: 1, requestPhotoAccess: grant, transferAvailable: () => true, transport,
  })).rejects.toThrow("HTTP 400");
  expect(grant).toHaveBeenCalledTimes(1);
  expect(transport.mock.calls.map(([, request]) => request.body.includes(image.data))).toEqual([false, true]);
});

test("a token-budget rejection must not repeat a native web request", async () => {
  const confirmWeb = jest.fn(async () => true);
  const transport = jest.fn().mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
    status: "completed", output: [{ type: "function_call", call_id: "w", name: "request_online_access",
      arguments: JSON.stringify({ query: "Свежие новости" }) }],
  }) }).mockResolvedValue(rejected);
  await expect(runDirectAgent({
    settings: { ...settings, allowWeb: true, searchProvider: "builtin" },
    prompt: "Найди в интернете свежие новости", history: [], lookup: async () => [], propose: jest.fn(),
    confirmWeb, transferAvailable: () => true, transport,
  })).rejects.toThrow("HTTP 400");
  expect(confirmWeb).toHaveBeenCalledTimes(1);
  expect(JSON.parse(transport.mock.calls[1][1].body).tools).toContainEqual(expect.objectContaining({ type: "web_search" }));
  expect(transport).toHaveBeenCalledTimes(2);
});

test.each(["openai", "openai-compatible", "anthropic"] as const)(
  "%s keeps a lower budget for the photo, only within the same turn", async provider => {
    const responses = provider === "openai", anthropic = provider === "anthropic";
    const name = "request_photo_access";
    const requestPhoto = responses
      ? { status: "completed", output: [{ type: "function_call", call_id: "p", name, arguments: "{}" }] }
      : anthropic
        ? { stop_reason: "tool_use", content: [{ type: "tool_use", id: "p", name, input: {} }] }
        : { choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null,
            tool_calls: [{ type: "function", id: "p", function: { name, arguments: "{}" } }] } }] };
    const reply = responses
      ? { status: "completed", output: [{ type: "message", content: [{ type: "output_text", text: "Ответ" }] }] }
      : anthropic ? { stop_reason: "end_turn", content: [{ type: "text", text: "Ответ" }] }
      : { choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Ответ" } }] };
    const transport = jest.fn().mockResolvedValueOnce(rejected)
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => requestPhoto })
      .mockResolvedValue({ ok: true, status: 200, json: async () => reply });
    const options: DirectAgentOptions = {
      settings: { ...settings, provider, baseUrl: anthropic ? "https://api.anthropic.com/v1" : settings.baseUrl },
      prompt: "Что на фото?", history: [], lookup: async () => [], propose: jest.fn(), transport,
      localPhotoCount: 1, requestPhotoAccess: async () => () => [image], transferAvailable: () => true,
    };
    expect((await runDirectAgent(options)).text).toBe("Ответ");
    await runDirectAgent({ ...options, localPhotoCount: 0, prompt: "Новый вопрос" });
    const budgets = transport.mock.calls.map(([, request]) => {
      const body = JSON.parse(request.body);
      return [body.max_output_tokens ?? body.max_tokens, request.body.includes(image.data)];
    });
    expect(budgets).toEqual([[16_000, false], [4000, false], [4000, true], [16_000, false]]);
  },
);

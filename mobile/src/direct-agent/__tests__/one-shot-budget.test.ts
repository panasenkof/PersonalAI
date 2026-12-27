import { runDirectAgent, type DirectAgentOptions } from "../engine";

const settings: DirectAgentOptions["settings"] = {
  provider: "openai-compatible", baseUrl: "https://model.example/v1", model: "gpt-4.1-mini",
  apiKey: "test-key", webSearchKey: "",
};
const rejected = { ok: false, status: 400, text: async () => JSON.stringify({
  error: { message: "max_tokens must be below 8192" },
}) };
const image = { id: "p", name: "test.jpg", kind: "image" as const, mime: "image/jpeg", data: "/9j/AwUH", size: 6 };

test("a token-budget rejection must not send a one-shot photo twice", async () => {
  const grant = jest.fn(async () => () => [image]);
  const transport = jest.fn().mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({
    choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null,
      tool_calls: [{ type: "function", id: "p", function: { name: "request_photo_access", arguments: "{}" } }] } }],
  }) }).mockResolvedValue(rejected);
  await expect(runDirectAgent({
    settings, prompt: "Что на фото?", history: [], lookup: async () => [], propose: jest.fn(),
    localPhotoCount: 1, requestPhotoAccess: grant, transferAvailable: () => true, transport,
  })).rejects.toThrow("HTTP 400");
  expect(grant).toHaveBeenCalledTimes(1);
  expect(transport.mock.calls.map(([, request]) => request.body.includes(image.data))).toEqual([false, true]);
});

test.each(["openai-compatible", "anthropic"] as const)(
  "%s keeps a lower budget for the photo, only within the same turn", async provider => {
    const anthropic = provider === "anthropic";
    const name = "request_photo_access";
    const requestPhoto = anthropic
        ? { stop_reason: "tool_use", content: [{ type: "tool_use", id: "p", name, input: {} }] }
        : { choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null,
            tool_calls: [{ type: "function", id: "p", function: { name, arguments: "{}" } }] } }] };
    const reply = anthropic ? { stop_reason: "end_turn", content: [{ type: "text", text: "Ответ" }] }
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
      return [body.max_tokens, request.body.includes(image.data)];
    });
    expect(budgets).toEqual([[16_000, false], [4000, false], [4000, true], [16_000, false]]);
  },
);

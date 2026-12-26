/**
 * Scripted provider for tests about what happens AFTER the model has looked
 * into the phone's memory. The app no longer searches by itself, so the first
 * request of each turn is answered with an ordinary search_local_notes call;
 * every later request goes to the wrapped script unchanged.
 */
type Reply = { ok: boolean; status: number; json: () => Promise<unknown> };
const QUESTION = "Вопрос пользователя:\n";
const NOT_CHECKED = "Память телефона для этого сообщения ещё не проверялась.";

function searchCall(body: Record<string, unknown>, query: string): Reply {
  const name = "search_local_notes", id = "memory-first", args = { query };
  const data = "input" in body
    ? { status: "completed", output: [{ type: "function_call", name, call_id: id, arguments: JSON.stringify(args) }] }
    : "system" in body
      ? { content: [{ type: "tool_use", id, name, input: args }] }
      : { choices: [{ message: { role: "assistant", content: null,
          tool_calls: [{ id, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }] };
  return { ok: true, status: 200, json: async () => data };
}

export function memoryFirst(script: (...args: any[]) => any, query?: string): typeof fetch {
  return (async (url: string, init: RequestInit) => {
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};
    const last = (body.input ?? body.messages)?.at?.(-1);
    const text = last?.role === "user"
      ? typeof last.content === "string" ? last.content
        : (last.content ?? []).map((part: { text?: string }) => part.text ?? "").join("\n")
      : "";
    if (!text.includes(NOT_CHECKED)) return script(url, init);
    const question = text.split(QUESTION).at(-1)!.trim();
    return searchCall(body, query ?? question.slice(0, 120));
  }) as unknown as typeof fetch;
}

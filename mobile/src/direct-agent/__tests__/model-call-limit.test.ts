import { runDirectAgent } from "../engine";
import type { DirectProvider } from "../settings";
import { defaultDirectPreferences } from "../settings";

const protocols: DirectProvider[] = ["openai", "openai-compatible", "anthropic"];
function response(provider: DirectProvider, done = false) {
  const data = provider === "openai" ? { status: "completed", output: done
    ? [{ type: "message", content: [{ type: "output_text", text: "Готово" }] }]
    : [{ type: "function_call", name: "search_local_notes", call_id: "call", arguments: '{"query":"заметки"}' }] }
    : provider === "anthropic" ? { content: done ? [{ type: "text", text: "Готово" }]
      : [{ type: "tool_use", id: "call", name: "search_local_notes", input: { query: "заметки" } }] }
    : { choices: [{ message: done ? { role: "assistant", content: "Готово" }
      : { role: "assistant", content: null, tool_calls: [{ id: "call", function: { name: "search_local_notes", arguments: '{"query":"заметки"}' } }] } }] };
  return { ok: true, status: 200, json: async () => data };
}
function run(provider: DirectProvider, maxRequests: number, transport: jest.Mock, status = jest.fn()) {
  return runDirectAgent({ settings: { ...defaultDirectPreferences, provider, apiKey: "test-key", webSearchKey: "" },
    prompt: "Что в моих заметках?", history: [], lookup: async () => [], propose: () => {},
    maxRequests, transport: transport as any, status });
}

test.each(protocols)("%s stops at the chosen limit and displays that limit in progress", async provider => {
  const transport:jest.Mock = jest.fn(async () => response(provider)); const status = jest.fn();
  for (const limit of [1,2]) {
    transport.mockClear();
    await expect(run(provider, limit, transport, status)).rejects.toThrow("лимит обращений к LLM за один вопрос: "+limit);
    expect(transport).toHaveBeenCalledTimes(limit);
    expect(status).toHaveBeenCalledWith("Запрос к LLM ("+limit+"/"+limit+")");
    const payload = JSON.parse(transport.mock.calls[limit-1][1].body);
    expect(payload.tools ?? []).toHaveLength(0);
    expect(JSON.stringify(payload)).not.toContain("draft_memory_fact");
  }
});
test.each(protocols)("%s rejects six calls before executing even the first lookup",async provider=>{
  const lookup=jest.fn(async()=>[]);
  const transport=jest.fn(async()=>{
    const packet:any=await response(provider).json();
    const calls=packet.output ?? packet.content ?? packet.choices[0].message.tool_calls;
    for(let i=1;i<6;i++)calls.push({...calls[0],id:"call"+i,call_id:"call"+i});
    return {ok:true,status:200,json:async()=>packet};
  });
  await expect(runDirectAgent({settings:{...defaultDirectPreferences,provider,apiKey:"test",webSearchKey:""},
    prompt:"Проверь график",history:[],lookup,propose:jest.fn(),transport:transport as any}))
    .rejects.toThrow("слишком много инструментов");
  expect(lookup.mock.calls).toEqual([["Проверь график"]]);
});
test.each(protocols)("%s can finish beyond the old four-call limit when the user raises it", async provider => {
  let count = 0;
  const transport = jest.fn(async () => response(provider, ++count === 20));
  expect(await run(provider, 20, transport)).toMatchObject({ text: "Готово", requests: 20 });
  expect(transport).toHaveBeenCalledTimes(20);
});
test.each(protocols)("%s rejects invalid limits before spending a request", async provider => {
  const transport = jest.fn();
  await expect(run(provider, 0, transport)).rejects.toThrow("от 1 до 20");
  await expect(run(provider, 21, transport)).rejects.toThrow("от 1 до 20");
  expect(transport).not.toHaveBeenCalled();
});


test.each(protocols)("%s defaults to five calls with no explicit user override", async provider => {
  const transport = jest.fn(async () => response(provider));
  const settings = { ...defaultDirectPreferences, provider, apiKey: "test-key", webSearchKey: "" };
  const status = jest.fn();
  await expect(runDirectAgent({
    settings, prompt: "Найди заметку", history: [], lookup: async () => [],
    propose: () => {}, transport: transport as any, status,
  })).rejects.toThrow("лимит обращений к LLM за один вопрос: 5");
  expect(transport).toHaveBeenCalledTimes(5);
  expect(status).toHaveBeenCalledWith("Запрос к LLM (5/5)");
});

test.each(protocols)("%s tells the model how many requests remain and closes an empty search with the original request",async provider=>{
  const transport:jest.Mock=jest.fn(async()=>response(provider,transport.mock.calls.length===3));
  await run(provider,3,transport);
  const bodies=transport.mock.calls.map(([,init])=>init.body as string);
  expect(bodies).toHaveLength(3);
  expect(bodies[0]).toContain("после этого обращения доступно ещё 2");
  expect(bodies[1]).toContain("после этого обращения доступно ещё 1");
  for(const body of bodies.slice(0,2))expect(body).not.toContain("Это последнее обращение");
  expect(bodies[2]).toContain("Это последнее обращение");
  expect(bodies[2]).toContain("предложи продолжить");
  expect(bodies[2]).toContain("Исходная просьба пользователя для итогового ответа");
  expect(bodies[2]).not.toContain("доступно ещё");
});

import { malformedToolText } from "./reply-policy";
import { CORRECT_NOTE } from "./tools/correction-tool";
import { diagnosticToolResultContent } from "./tool-diagnostics";
import { chatContent } from "./chat-attachments";
import type { DirectAgentOptions, DirectResult } from "./engine";
import type { DirectAgentSettings } from "./settings";
import { validateBaseUrl, validateModel } from "./settings";

/** Hidden reasoning can use up the whole reply. */
const SPENT_REPLY = "Модель израсходовала лимит ответа, не успев ответить. Уточните или сократите вопрос.";

export { fetchWebContext } from "./web-search";
import { createToolCatalog, checkToolBatch, batchResult, toolArguments } from "./tool-catalog";
import { buildAgentSystemPrompt } from "./prompt";

import { dialogueHistory } from "./dialogue";
import { prepareDirectContext, withData } from "./context";
import { requestModel } from "./request";



import { DEFAULT_MODEL_CALL_LIMIT, MAX_DIRECT_REPLY_TOKENS, MAX_REPLY_CHARS, TRUNCATED_NOTE, validateModelCallLimit } from "./limits";

const safe = (value: unknown, limit: number) => typeof value === "string" ? value.slice(0, limit) : "";
export { yandexFolder } from "./settings";
import { yandexFolder } from "./settings";

function apiEndpoint(settings: DirectAgentSettings): string {
  const base = validateBaseUrl(settings.baseUrl, settings.provider);
  return base + (settings.provider === "anthropic" ? "/messages" : "/chat/completions");
}
function conversation(options: DirectAgentOptions, context: string) {
  return [
    ...dialogueHistory(options.history).map(turn => ({role:turn.role, content:chatContent(turn.content, turn.attachments, options.settings.provider === "anthropic" ? "anthropic" : "chat")})),
    { role: "user", content: chatContent(withData(context, options.prompt), options.attachments, options.settings.provider === "anthropic" ? "anthropic" : "chat") },
  ];
}

export async function runCompatibleAgent(options: DirectAgentOptions): Promise<DirectResult> {
  const { settings, signal } = options;
  const maxRequests = validateModelCallLimit(options.maxRequests ?? DEFAULT_MODEL_CALL_LIMIT);
  options.diagnostic?.("agent.call_limit", { maxRequests });
  const endpoint = apiEndpoint(settings);
  const model = validateModel(settings.model);
  const search = await prepareDirectContext(options);
  if (search.protect) options=search.protect();
  options.diagnostic?.("agent.context", { chars: search.context.length });
  const sources: string[] = [];
  // No provider-specific instruction inventory: the one catalog is authoritative.
  const catalog = createToolCatalog(options, sources);
  const messages: Array<Record<string, unknown>> = conversation(options, search.context);
  const anthropic = settings.provider === "anthropic";
  let maxTokens = MAX_DIRECT_REPLY_TOKENS;

  for (let attempt = 1; attempt <= maxRequests; attempt++) {
    if (signal?.aborted) throw new Error("Запрос остановлен");
    options.status?.("Запрос к LLM (" + attempt + "/" + maxRequests + ")");
    const photos = catalog.takePhotos();
    if (photos.length) options.diagnostic?.("llm.photos_attached", { attempt, count:photos.length });
    const {definitions:tools,guidance,correction,evidence,recap}=catalog.forRequest(maxRequests-attempt);
    const systemText = buildAgentSystemPrompt({
      ...evidence,hasHistoryEvidence:Boolean(search.historySources?.length),
      profileTexts:options.profileTexts, context:options.context, contextEnabled:options.contextClassificationEnabled,
      tools:guidance,
    }) + correction;
    options.diagnostic?.("agent.prompt", {chars:systemText.length});
    options.diagnostic?.("agent.tools_available", { names: tools.map(t => t.name), canProposeCorrection:tools.some(t=>t.name===CORRECT_NOTE) });
    // Anthropic requires tool results first in the returning user message.
    const last=messages.at(-1);
    const outgoing=!recap ? messages : anthropic && last?.role==="user" && Array.isArray(last.content) ?
      [...messages.slice(0,-1),{...last,content:[...last.content,{type:"text",text:recap}]}] :
      [...messages,{role:"user",content:recap}];
    const payload = anthropic
      ? {
          model, system: systemText, max_tokens: maxTokens,
          messages:outgoing,
          ...(tools.length ? { tools: tools.map(tool => ({
            name: tool.name, description: tool.description, input_schema: tool.parameters,
          })) } : {}),
        }
      : {
          model, messages:[{role:"system",content:systemText}, ...outgoing], max_tokens: maxTokens,
          ...(tools.length ? { tools: tools.map(tool => ({
            type: "function", function: {
              name: tool.name, description: tool.description, parameters: tool.parameters,
            },
          })) } : {}),
        };
    const data = await requestModel({...options,onText:catalog.onText,
      onBudgetFallback: limit => { maxTokens = limit; }}, endpoint, anthropic
      ? { "Content-Type": "application/json", "x-api-key": settings.apiKey, "anthropic-version": "2023-06-01" }
      : { "Content-Type": "application/json", ...(settings.apiKey ? { Authorization: "Bearer " + settings.apiKey } : {}),
          // Yandex AI Studio identifies the cloud folder from the model URI.
          ...(yandexFolder(model) ? { "OpenAI-Project": yandexFolder(model)! } : {}) },
      payload, anthropic ? "anthropic" : "chat", photos) as Record<string, any>;
    if (!data || typeof data !== "object") throw new Error("Неожиданный ответ модели");
    if (data.error) { options.diagnostic?.("llm.provider_error", { protocol: anthropic ? "anthropic" : "chat", attempt });
      throw new Error("Модель не смогла обработать запрос"); }
    if (anthropic) {
      const blocks = Array.isArray(data.content) ? data.content as Array<Record<string, any>> : [];
      const calls = blocks.filter(block => block.type === "tool_use");
      options.diagnostic?.("llm.response", { protocol: "anthropic", attempt, stopReason: data.stop_reason || null,
        contentBlocks: blocks.length, toolCalls: calls.length });
      const raw = blocks.filter(block => block.type === "text").map(block => safe(block.text, MAX_REPLY_CHARS)).join("\n").trim();
      if (!calls.length || malformedToolText(raw)) {
        if (!raw) throw new Error(data.stop_reason === "max_tokens" ? SPENT_REPLY : "Модель не вернула текст ответа");
        const answer=catalog.finalReply(raw);
        if (answer===undefined) continue;
        return { text: answer + (data.stop_reason === "max_tokens" ? TRUNCATED_NOTE : ""), sources, requests: attempt, ...catalog.finish(search.historySources) };
      }
      checkToolBatch(attempt,maxRequests);
      messages.push({ role: "assistant", content: blocks });
      const results: Array<Record<string, unknown>> = [];
      for (const [index, call] of calls.entries()) {
        if (signal?.aborted) throw new Error("Запрос остановлен");
        if (!call.id || typeof call.id !== "string") throw new Error("Некорректный вызов инструмента");
        // Only the last block can be unfinished. Its partial input must never run.
        const cut = data.stop_reason === "max_tokens" && call === blocks.at(-1);
        const toolResult = await batchResult(index, () => catalog.run(call.name, cut ? null : call.input, cut));
        options.diagnostic?.("llm.tool_result", { name: call.name, failed: "error" in toolResult,
          chars: JSON.stringify(toolResult).length }, diagnosticToolResultContent(call.name, toolResult));
        results.push({ type: "tool_result", tool_use_id: call.id,
          content: JSON.stringify(toolResult) });
      }
      messages.push({ role: "user", content: results });
    } else {
      const message = data.choices?.[0]?.message as Record<string, any> | undefined;
      if (!message || message.role !== "assistant") throw new Error("Неожиданный ответ модели");
      const calls = Array.isArray(message.tool_calls) ? message.tool_calls as Array<Record<string, any>> : [];
      options.diagnostic?.("llm.response", { protocol: "chat", attempt,
        finishReason: data.choices?.[0]?.finish_reason || null, toolCalls: calls.length,
        answerChars: typeof message.content === "string" ? message.content.length : 0 });
      const raw = safe(message.content, MAX_REPLY_CHARS).trim();
      if (!calls.length || malformedToolText(raw)) {
        if (!raw) throw new Error(data.choices?.[0]?.finish_reason === "length" ? SPENT_REPLY : "Модель не вернула текст ответа");
        const answer=catalog.finalReply(raw);
        if (answer===undefined) continue;
        return { text: answer + (data.choices?.[0]?.finish_reason === "length" ? TRUNCATED_NOTE : ""), sources, requests: attempt, ...catalog.finish(search.historySources) };
      }
      checkToolBatch(attempt,maxRequests);
      messages.push({ role: "assistant", content: message.content ?? null, tool_calls: calls });
      for (const [index, call] of calls.entries()) {
        if (signal?.aborted) throw new Error("Запрос остановлен");
        if (!call.id || typeof call.function?.name !== "string") throw new Error("Некорректный вызов инструмента");
        // A server can close partial JSON syntactically at the output limit.
        // Chat Completions gives no per-call completion status.
        const cut = data.choices?.[0]?.finish_reason === "length";
        let args: Record<string, unknown> | null = null;
        if (!cut) {
          try { args = toolArguments(call.function.arguments); } catch { /* returned to the model */ }
        }
        const toolResult = await batchResult(index, () => catalog.run(call.function.name, args, cut));
        options.diagnostic?.("llm.tool_result", { name: call.function.name, failed: "error" in toolResult,
          chars: JSON.stringify(toolResult).length }, diagnosticToolResultContent(call.function.name, toolResult));
        messages.push({ role: "tool", tool_call_id: call.id,
          content: JSON.stringify(toolResult) });
      }
    }
    const checked=await catalog.checkedResult(attempt,search.historySources);
    if(checked)return checked;
  }
  throw new Error("Превышен лимит запросов к LLM");
}

import { FALLBACK_REPLY_TOKENS } from "./limits";
import { HistoryAccessError } from "./history-sources";
import { requestEvidence, usageEvidence } from "./diagnostic-evidence";
import { chatContent, type ChatAttachment } from "./chat-attachments";
import type { DirectAgentOptions } from "./engine";
import { postModel, streamingAvailable } from "./stream";
import type { Protocol } from "./stream";
import { DEFAULT_TIMEOUTS, ModelRequestError, fetchWithTimeout, hostOf, httpError, providerDetail } from "./net";

// Some models take the reply budget only as max_completion_tokens. The service
// says so itself, and the answer is remembered until the app restarts.
const renamedBudget = new Set<string>();
const budgetKey = (url: string, model: unknown) => url + "|" + String(model);
export function replyBudget(url: string, model: string, tokens: number) {
  return renamedBudget.has(budgetKey(url, model)) ? { max_completion_tokens: tokens } : { max_tokens: tokens };
}
/** True when the refused request can be repeated with the other parameter. */
export function learnReplyBudget(url: string, payload: Record<string, unknown>, error: unknown): boolean {
  const key = budgetKey(url, payload.model);
  if (!(error instanceof ModelRequestError) || error.status !== 400 || !payload.max_tokens ||
      !/max_completion_tokens/.test(error.message) || renamedBudget.has(key)) return false;
  renamedBudget.add(key);
  return true;
}

/** One model call, never longer than its time limits.
 *
 * In the app every call goes through XMLHttpRequest: it streams when the caller
 * shows live text (`onText`), and it exposes the native network error, so a
 * failure says whether DNS, TLS, the connection or the provider was at fault.
 * Tests pass `transport` (fetch) instead. Both return the provider's
 * non-streaming JSON shape. */
export async function requestModel(options: DirectAgentOptions & { onBudgetFallback?: (limit: number) => void },
  url: string, headers: Record<string, string>,
  payload: Record<string, unknown>, protocol: Protocol, photos: ChatAttachment[] = []): Promise<any> {
  if (photos.length) {
    // Append only to this request. Tool outputs, replay history and diagnostics
    // must not acquire an image or its local filename.
    const content = chatContent("", photos.map((file,i) => ({...file,name:"Фото " + (i+1)})), protocol);
    payload = {...payload, messages: [...payload.messages as unknown[], {role:"user",content}]};
  }
  const budget = Number(payload.max_tokens ?? payload.max_completion_tokens);
  if (protocol === "chat" && budget) {
    const { max_tokens: _a, max_completion_tokens: _b, ...rest } = payload;
    payload = { ...rest, ...replyBudget(url, String(payload.model), budget) };
  }
  const { signal } = options;
  // Do not publish partial text before its sources pass the final check.
  let protectedNotes=Boolean(options.noteSources?.length);
  const timeouts = options.timeouts || DEFAULT_TIMEOUTS;
  const secrets = [options.settings.apiKey, options.settings.webSearchKey, ...Object.values(options.settings.searchKeys || {})].filter((v): v is string => Boolean(v));
  const started = Date.now();
  const host = hostOf(url);
  const streaming = Boolean(options.streamXhr || (!options.transport && streamingAvailable()));
  options.diagnostic?.("llm.request_started", { protocol, host, model: payload.model,
    inputChars: JSON.stringify(payload).length, streaming, maxOutputTokens: budget || null,
    connectTimeoutMs: timeouts.connectMs, idleTimeoutMs: timeouts.idleMs, totalTimeoutMs: timeouts.totalMs });
  // A paused or superseded turn cannot reuse a granted operation even on
  // a transport fallback. A normal text reply may continue in the background.
  // Protected notes and past conversations are rechecked by their own readers.
  const limited = photos.length > 0;
  function checkTransfer() {
    if (limited && options.transferAvailable?.("photo") === false)
      throw new Error("Разрешение на передачу истекло. Повторите запрос.");
  }
  try {
    if (!streaming) options.phase?.("connecting");
    if (options.verifyHistory) await options.verifyHistory();
    if (options.noteSources?.length) await options.verifyNotes!(options.noteSources);
    const catalog=options.verifyCatalog?.();
    if(catalog){
      protectedNotes=true;
      await catalog;
    }
    const onText=protectedNotes ? undefined : options.onText;
    checkTransfer();
    // Transport boundary after reauthorization. This is not a delivery receipt.
    let streamRequested = false;
    const dispatch = (stream: boolean) => {
      streamRequested = stream;
      options.diagnostic?.("llm.dispatch", {
        protocol, transport: streaming ? "xhr" : "fetch", stream, protectedNotes,
        protectedHistory: Boolean(options.verifyHistory), ...requestEvidence(payload),
      });
    };
    let result: any;
    let status: number|undefined;
    if (streaming) {
      const send = (stream: boolean) => {
        dispatch(stream);
        return postModel(url, headers, payload, {
          protocol, stream, onText, onPhase: options.phase, signal, xhr: options.streamXhr, timeouts, secrets,
        });
      };
      try { result = await send(Boolean(onText)); }
      catch (e) {
        // Some compatible servers reject the stream parameter: one retry without it.
        if (!limited && onText && e instanceof ModelRequestError && e.status === 400 && /stream/i.test(e.message)) {
          options.diagnostic?.("llm.stream_fallback", { protocol, host, httpStatus: e.status });
          result = await send(false);
        } else throw e;
      }
    } else {
      dispatch(false);
      const response = await fetchWithTimeout(options.transport || fetch, url,
        { method: "POST", headers, body: JSON.stringify(payload), signal }, timeouts, secrets);
      status=response.status;
      if (!response.ok) {
        const body = typeof response.text === "function" ? await response.text().catch(() => "") : "";
        throw httpError(response.status, host, providerDetail(body, secrets));
      }
      result = await response.json();
    }
    if (options.verifyHistory) await options.verifyHistory();
    if (options.noteSources?.length) await options.verifyNotes!(options.noteSources);
    if(catalog)await options.verifyCatalog!();
    options.diagnostic?.("llm.request_completed", { protocol, host, elapsedMs: Date.now() - started,
      streaming: streamRequested, ...(!streaming ? {httpStatus:status} : {}), ...usageEvidence(result) });
    return result;
  } catch (e) {
    options.diagnostic?.("llm.request_failed", { protocol, host, elapsedMs: Date.now() - started,
      httpStatus: e instanceof ModelRequestError ? e.status || null : null,
      errorType: e instanceof ModelRequestError ? e.kind : (e as Error)?.name || "Error",
      aborted: signal?.aborted || false }, { error: String((e as Error)?.message || e) });
    if (!limited && !signal?.aborted && learnReplyBudget(url, payload, e)) {
      options.diagnostic?.("llm.budget_fallback", { protocol, host, parameter: "max_completion_tokens" });
      return requestModel(options, url, headers, payload, protocol);
    }
    // The provider already received the payload, even on HTTP 400. Never
    // spend a one-shot grant twice. Remember a smaller budget only this turn.
    if (!limited && e instanceof ModelRequestError && e.status === 400 && budget > FALLBACK_REPLY_TOKENS &&
        /max_\w*tokens|output tokens|context (?:length|window)|maximum context/i.test(e.message) && !signal?.aborted) {
      options.diagnostic?.("llm.budget_fallback", { protocol, host, maxOutputTokens: FALLBACK_REPLY_TOKENS });
      options.onBudgetFallback?.(FALLBACK_REPLY_TOKENS);
      return requestModel(options, url, headers, { ...payload, max_tokens: FALLBACK_REPLY_TOKENS }, protocol);
    }
    // A provider error may echo quoted personal data even after revocation.
    if (protectedNotes && e instanceof ModelRequestError && e.status) throw httpError(e.status,host);
    if (options.verifyHistory && !(e instanceof HistoryAccessError)) {
      if (e instanceof ModelRequestError && e.status) throw httpError(e.status,host);
      throw new Error("Не удалось получить ответ модели. Повторите вопрос.");
    }
    throw e;
  }
}

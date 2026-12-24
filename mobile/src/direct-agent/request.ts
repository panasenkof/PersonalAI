import { FALLBACK_REPLY_TOKENS } from "./limits";
import { HistoryAccessError } from "./history-sources";
import { requestEvidence, usageEvidence } from "./diagnostic-evidence";
import { chatContent, type ChatAttachment } from "./chat-attachments";
import type { DirectAgentOptions } from "./engine";
import { postModel, streamingAvailable } from "./stream";
import type { Protocol } from "./stream";
import { DEFAULT_TIMEOUTS, ModelRequestError, REASONING_TIMEOUTS, fetchWithTimeout, hostOf, httpError, providerDetail } from "./net";

/** One model call, never longer than its time limits.
 *
 * In the app every call goes through XMLHttpRequest: it streams when the caller
 * shows live text (`onText`), and it exposes the native network error, so a
 * failure says whether DNS, TLS, the connection or the provider was at fault.
 * Tests pass `transport` (fetch) instead. Both return the provider's
 * non-streaming JSON shape. */
export async function requestModel(options: DirectAgentOptions & { onBudgetFallback?: (limit: number) => void },
  url: string, headers: Record<string, string>,
  payload: Record<string, unknown>, protocol: Protocol, reasoning = false, photos: ChatAttachment[] = []): Promise<any> {
  if (photos.length) {
    // Append only to this request. Tool outputs, replay history and diagnostics
    // must not acquire an image or its local filename.
    const key = protocol === "responses" ? "input" : "messages";
    const content = chatContent("", photos.map((file,i) => ({...file,name:"Фото " + (i+1)})), protocol);
    payload = {...payload, [key]: [...payload[key] as unknown[], {role:"user",content}]};
  }
  const { signal } = options;
  // Do not publish partial text before its sources pass the final check.
  let protectedNotes=Boolean(options.noteSources?.length);
  const timeouts = options.timeouts || (reasoning ? REASONING_TIMEOUTS : DEFAULT_TIMEOUTS);
  const secrets = [options.settings.apiKey, options.settings.webSearchKey, ...Object.values(options.settings.searchKeys || {})].filter((v): v is string => Boolean(v));
  const started = Date.now();
  const host = hostOf(url);
  const streaming = Boolean(options.streamXhr || (!options.transport && streamingAvailable()));
  options.diagnostic?.("llm.request_started", { protocol, host, model: payload.model, reasoning,
    inputChars: JSON.stringify(payload).length, streaming, maxOutputTokens: payload.max_output_tokens || payload.max_tokens || null,
    connectTimeoutMs: timeouts.connectMs, idleTimeoutMs: timeouts.idleMs, totalTimeoutMs: timeouts.totalMs });
  // A paused or superseded turn cannot reuse a granted operation even on
  // a transport fallback. A normal text reply may continue in the background.
  // Protected notes and past conversations are rechecked by their own readers.
  const web = Array.isArray(payload.tools) && payload.tools.some(tool=>tool.type === "web_search");
  const limited = photos.length > 0 || web;
  function checkTransfer() {
    if ((photos.length > 0 && options.transferAvailable?.("photo") === false) ||
        (web && options.transferAvailable?.("web") === false))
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
    // The provider already received the payload, even on HTTP 400. Never
    // spend a one-shot grant twice. Remember a smaller budget only this turn.
    const budget = payload.max_output_tokens ? "max_output_tokens" : "max_tokens";
    if (!limited && e instanceof ModelRequestError && e.status === 400 && Number(payload[budget]) > FALLBACK_REPLY_TOKENS &&
        /max_\w*tokens|output tokens|context (?:length|window)|maximum context/i.test(e.message) && !signal?.aborted) {
      options.diagnostic?.("llm.budget_fallback", { protocol, host, maxOutputTokens: FALLBACK_REPLY_TOKENS });
      options.onBudgetFallback?.(FALLBACK_REPLY_TOKENS);
      return requestModel(options, url, headers, { ...payload, [budget]: FALLBACK_REPLY_TOKENS }, protocol, reasoning);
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

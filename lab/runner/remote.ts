import {estimate} from "./prompt";
import { randomUUID } from "node:crypto";
import { safeText } from "./trace";
import {AI_SCHEMAS} from "@/lib/ai/schema";
import { createAiClient, extractJson, type FetchFn } from "@/lib/ai/client";
import type { RngFn } from "@/lib/game";
import type { Model } from "../core/presets";
import type { TrackedDecision, LlmCall } from "../core/records";

export interface Connection {
  apiKey: string; baseUrl: string; transport?: FetchFn;
  assertSafe: (data: unknown) => void;
}
export interface CallSink {
  reserve(decision: TrackedDecision, call: LlmCall): boolean;
  finish(call: LlmCall): void;
  parsed(decisionId:string, attemptIndex:number, status:NonNullable<LlmCall["parseStatus"]>):void;
}

// Acquire before creating the provider timeout. A permit spans sequential retries.
export class ProviderQueue {
  readonly requests = new Set<Promise<unknown>>();
  private waiters = new Set<() => void>();
  constructor(private available: number) {}
  async use<T>(signal: AbortSignal, fn: () => Promise<T>) {
    signal.throwIfAborted();
    if (this.available) this.available--;
    else await new Promise<void>((resolve, reject) => {
      const wake = () => {
        this.waiters.delete(wake);
        signal.removeEventListener("abort", cancel);
        resolve();
      };
      const cancel = () => { this.waiters.delete(wake); reject(signal.reason); };
      this.waiters.add(wake);
      signal.addEventListener("abort", cancel, {once:true});
    });
    try { signal.throwIfAborted(); return await fn(); }
    finally {
      const next = this.waiters.values().next().value;
      if (next) next();
      else this.available++;
    }
  }
}

const count = (n: unknown) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
function observeBody(call: LlmCall, body: unknown, connection: Connection) {
  if (!body || typeof body !== "object") return;
  if ("model" in body && typeof body.model === "string" && /^[\w./:@+-]{1,200}$/.test(body.model)) {
    try { connection.assertSafe(body.model); call.actualModel = body.model; } catch { /* discard unsafe echoes */ }
  }
  if (!("usage" in body) || !body.usage || typeof body.usage !== "object") return;
  const usage = body.usage as Record<string, unknown>;
  const input = (usage.prompt_tokens_details??usage.input_tokens_details) as Record<string,unknown>|undefined;
  const output = (usage.completion_tokens_details??usage.output_tokens_details) as Record<string,unknown>|undefined;
  call.cachedTokens=count(input?.cached_tokens)??count(usage.cached_tokens);
  call.reasoningTokens=count(output?.reasoning_tokens)??count(output?.thinking_tokens)??count(usage.reasoning_tokens)??count(usage.thinking_tokens);
  call.inputTokens = count(usage.prompt_tokens)??count(usage.input_tokens);
  call.outputTokens = count(usage.completion_tokens)??count(usage.output_tokens);
  call.totalTokens = count(usage.total_tokens);
  if (call.totalTokens === null && call.inputTokens !== null && call.outputTokens !== null) {
    call.totalTokens = count(call.inputTokens + call.outputTokens);
    call.totalDerived = call.totalTokens !== null;
  }
}

export function remoteConfig(model: Model, rng: RngFn, decision: TrackedDecision, connection: Connection,
  signal: AbortSignal, sink: CallSink, stop: (reason: string) => void, pending: Set<Promise<unknown>>, queue:ProviderQueue, prompt?:string) {
  async function send(url: string, init: RequestInit) {
    signal.throwIfAborted();
    init.signal?.throwIfAborted();
    const call: LlmCall = {
      callId: randomUUID(), decisionId: decision.decisionId, providerProfileId: model.providerProfileId,
      requestedModel: model.model, actualModel: null, attemptIndex: decision.attempts ?? 0,
      inputTokens: null, outputTokens: null, totalTokens: null, totalDerived: false, latencyMs: null,
      status: "running", startedAt: new Date().toISOString(), errorCategory: null,
    };
    try {
      if(decision.observation.profile && typeof init.body==="string"){
        const {messages}=JSON.parse(init.body) as {messages:{role:string;content:string;reasoning_content?:string}[]};
        const first=messages[0]?.role==="system"?1:0;
        const system=first?estimate(messages[0]!.content):0;
        if(decision.use)decision.use.systemTokens=system;
        const t=decision.trace;
        if(t){
          const feedback=safeText(messages.slice(first+1).filter(m=>m.role==="user").map(m=>m.content),connection);
          if(!feedback || (t.prompt && messages[first]?.content!==t.prompt.text)){t.redacted=true;t.prompt=null}
          t.requests.push({attemptIndex:call.attemptIndex,feedback:feedback??[],output:null});
        }
        call.retryTokens=messages.slice(first+1).reduce((n,m)=>n+estimate(m.content)+estimate(m.reasoning_content??""),0);
        call.estimatedInput=decision.observation.profile.estimatedInput+system+call.retryTokens;
      }
      if (!sink.reserve(decision, call)) {
        // Allow the last paid requests to finish, including their usage, before stopping the run.
        await Promise.allSettled(Array.from(queue.requests));
        stop("budget_exhausted");
        signal.throwIfAborted();
        throw new Error("Budget exhausted");
      }
    } catch (err) {
      if (!signal.aborted) stop("storage_error");
      throw err;
    }
    decision.attempts = call.attemptIndex + 1;
    const start = performance.now();
    try {
      const response = await (connection.transport ?? fetch)(url, { ...init, redirect: "error" });
      // Consume once under the original timeout, returning the same bytes to the product parser.
      const bytes = await response.arrayBuffer();
      let parsed = false;
      try {
        const body = JSON.parse(new TextDecoder().decode(bytes));
        observeBody(call, body, connection);
        parsed = typeof body?.choices?.[0]?.message?.content === "string";
        const t=decision.trace;
        if(decision.use&&response.ok&&parsed){
          const obj=extractJson(body.choices[0].message.content) as {usedExperienceIds?:unknown}|undefined;
          const ids=obj?.usedExperienceIds;
          decision.use.declared=Array.isArray(ids)?ids.length:ids===undefined?0:1
        }
        if(t&&response.ok&&parsed){
          const data=AI_SCHEMAS[decision.kind].safeParse(extractJson(body.choices[0].message.content));
          if(data.success){
            const output=safeText(data.data,connection);
            if(!output)t.redacted=true;
            t.requests[call.attemptIndex]!.output=output;
          }
        }
      } catch { /* Preserve the original parser's retry behavior. */ }
      call.status = response.ok && parsed ? "completed" : "failed";
      call.errorCategory = !response.ok ? "http_" + response.status : parsed ? null : "invalid_response";
      return new Response(bytes.byteLength ? bytes : null, { status: response.status });
    } catch (err) {
      call.status = signal.aborted ? signal.reason==="interrupted" ? "interrupted" : "cancelled" :
        init.signal?.aborted ? "timeout" : "failed";
      call.errorCategory = signal.aborted ? "aborted" : init.signal?.aborted ? "timeout" : "network";
      throw err;
    } finally {
      decision.errorCategory = call.errorCategory;
      call.finishedAt = new Date().toISOString();
      call.latencyMs = performance.now() - start;
      try { sink.finish(call); } catch (err) { stop("storage_error"); throw err; }
    }
  }
  return {
    renderPrompt:prompt===undefined?undefined:()=>prompt,
    onPayloadParsed(index:number,status:NonNullable<LlmCall['parseStatus']>) {
      try { sink.parsed(decision.decisionId,index,status); }
      catch (error) { stop("storage_error"); throw error; }
    },
    apiKey: connection.apiKey, baseUrl: connection.baseUrl, provider: "qwen", model: model.model,
    temperature: model.temperature, maxTokens: model.maxTokens ?? undefined, timeoutMs: model.timeoutMs,
    extraBody: model.enableThinking === undefined ? undefined : {
      enable_thinking: model.enableThinking,
      ...(model.enableThinking && model.thinkingBudget != null && { thinking_budget: model.thinkingBudget }),
    },
    signal, rng, fetchFn(url:string, init:RequestInit) {
      const request = send(url, init);
      pending.add(request);
      queue.requests.add(request);
      const done = () => { pending.delete(request); queue.requests.delete(request); };
      request.then(done, done);
      return request;
    },
  } satisfies Parameters<typeof createAiClient>[0];
}
export function remoteClient(...args:Parameters<typeof remoteConfig>){
  return createAiClient(remoteConfig(...args))
}

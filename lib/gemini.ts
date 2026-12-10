import {
  buildFallbackReply,
  buildPortfolioSystemInstruction,
  detectMessageLanguage,
  sanitizeAssistantReply,
} from "./assistant-knowledge.ts";
import { checkRateLimit, signSessionToken, verifySessionToken } from "./assistant-session.ts";

const DEFAULT_MODEL = "gemini-3.5-flash-lite";
const DEFAULT_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_TIMEOUT_MS = 20_000;

export type AssistantEnv = {
  GEMINI_API_KEY?: string;
  GEMINI_MODEL?: string;
  GEMINI_BASE_URL?: string;
  GEMINI_TIMEOUT_MS?: string;
  AI_ASSISTANT_ENABLED?: string;
  ASSISTANT_SESSION_SECRET?: string;
};

export type GeminiInteractionResult = {
  statusCode: number;
  id: string | null;
  text: string;
  error: string | null;
};

export type PortfolioChatInput = {
  message: string;
  interaction_id?: string | null;
  session_token?: string | null;
};

export type PortfolioChatReply = {
  reply: string;
  interaction_id: string | null;
  session_token: string | null;
  fallback: boolean;
};

export type PortfolioChatOutcome =
  | { kind: "disabled" }
  | { kind: "ok"; data: PortfolioChatReply };

function candidateItems(body: Record<string, unknown>): Array<Record<string, unknown>> {
  for (const key of ["outputs", "steps"] as const) {
    const raw = body[key];
    if (!Array.isArray(raw)) continue;
    const items = raw.filter(
      (entry): entry is Record<string, unknown> => typeof entry === "object" && entry !== null,
    );
    if (items.length > 0) return items;
  }
  return [];
}

function extractText(body: Record<string, unknown>): string {
  const segments: string[] = [];

  for (const item of candidateItems(body)) {
    if (item.type === "text" && typeof item.text === "string") {
      const trimmed = item.text.trim();
      if (trimmed !== "") segments.push(trimmed);
      continue;
    }

    if (item.type === "model_output" && Array.isArray(item.content)) {
      for (const block of item.content) {
        if (
          typeof block === "object" &&
          block !== null &&
          (block as Record<string, unknown>).type === "text" &&
          typeof (block as Record<string, unknown>).text === "string"
        ) {
          const trimmed = ((block as Record<string, unknown>).text as string).trim();
          if (trimmed !== "") segments.push(trimmed);
        }
      }
    }
  }

  if (segments.length > 0) {
    return segments.join("\n\n");
  }

  if (typeof body.output_text === "string") {
    return body.output_text.trim();
  }

  return "";
}

export async function callGeminiInteraction(params: {
  input: string;
  systemInstruction: string;
  previousInteractionId?: string | null;
  apiKey: string;
  model?: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}): Promise<GeminiInteractionResult> {
  const baseUrl = (params.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const model = (params.model || DEFAULT_MODEL).trim() || DEFAULT_MODEL;
  const timeoutMs = Math.max(5_000, params.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const fetchFn = params.fetchImpl ?? fetch;

  const payload: Record<string, unknown> = {
    model,
    system_instruction: params.systemInstruction,
    input: params.input,
  };

  if (params.previousInteractionId && params.previousInteractionId.trim() !== "") {
    payload.previous_interaction_id = params.previousInteractionId.trim();
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchFn(`${baseUrl}/interactions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "x-goog-api-key": params.apiKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    let body: unknown = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }

    if (!response.ok || typeof body !== "object" || body === null) {
      const errorObj =
        typeof body === "object" && body !== null && "error" in body
          ? (body as { error?: { message?: unknown } }).error
          : undefined;
      const errorMsg =
        typeof errorObj?.message === "string"
          ? errorObj.message
          : "Gemini Interactions API error.";

      return {
        statusCode: response.status,
        id: null,
        text: "",
        error: errorMsg,
      };
    }

    const record = body as Record<string, unknown>;
    const id = typeof record.id === "string" && record.id.trim() !== "" ? record.id.trim() : null;

    return {
      statusCode: response.status,
      id,
      text: extractText(record),
      error: null,
    };
  } catch (error) {
    const isAbort = error instanceof Error && error.name === "AbortError";
    return {
      statusCode: isAbort ? 504 : 502,
      id: null,
      text: "",
      error: isAbort ? "Upstream request timed out." : "Upstream network error.",
    };
  } finally {
    clearTimeout(timer);
  }
}

function sessionSigningSecret(env: AssistantEnv): string {
  const explicit = env.ASSISTANT_SESSION_SECRET?.trim();
  if (explicit) return explicit;
  return `portfolio-ai-session:${env.GEMINI_API_KEY?.trim() ?? ""}`;
}

export async function runPortfolioChat(
  input: PortfolioChatInput,
  env: AssistantEnv,
  fetchImpl: typeof fetch = fetch,
): Promise<PortfolioChatOutcome> {
  if (env.AI_ASSISTANT_ENABLED?.trim().toLowerCase() === "false") {
    return { kind: "disabled" };
  }

  const trimmedMessage = input.message.trim();
  const apiKey = env.GEMINI_API_KEY?.trim() ?? "";

  if (apiKey === "") {
    return {
      kind: "ok",
      data: {
        reply: buildFallbackReply(trimmedMessage),
        interaction_id: null,
        session_token: null,
        fallback: true,
      },
    };
  }

  const secret = sessionSigningSecret(env);
  const candidateInteractionId = input.interaction_id?.trim() || null;
  const verifiedPreviousId =
    candidateInteractionId &&
    (await verifySessionToken(input.session_token, candidateInteractionId, secret))
      ? candidateInteractionId
      : null;

  const systemInstruction = buildPortfolioSystemInstruction();
  const parsedTimeout = Number(env.GEMINI_TIMEOUT_MS);
  const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout >= 5_000 ? parsedTimeout : DEFAULT_TIMEOUT_MS;

  let result = await callGeminiInteraction({
    input: trimmedMessage,
    systemInstruction,
    previousInteractionId: verifiedPreviousId,
    apiKey,
    model: env.GEMINI_MODEL,
    baseUrl: env.GEMINI_BASE_URL,
    timeoutMs,
    fetchImpl,
  });

  // Free-Tier 24h retention recovery: retry fresh once if previous_interaction_id expired/not found
  if (verifiedPreviousId !== null && (result.statusCode === 400 || result.statusCode === 404)) {
    result = await callGeminiInteraction({
      input: trimmedMessage,
      systemInstruction,
      previousInteractionId: null,
      apiKey,
      model: env.GEMINI_MODEL,
      baseUrl: env.GEMINI_BASE_URL,
      timeoutMs,
      fetchImpl,
    });
  }

  if (result.statusCode !== 200 || result.text === "") {
    console.warn(`[portfolio-ai] upstream fallback (status=${result.statusCode})`);
    return {
      kind: "ok",
      data: {
        reply: buildFallbackReply(trimmedMessage),
        interaction_id: null,
        session_token: null,
        fallback: true,
      },
    };
  }

  const nextSessionToken = result.id ? await signSessionToken(result.id, secret) : null;

  return {
    kind: "ok",
    data: {
      reply: sanitizeAssistantReply(result.text),
      interaction_id: result.id,
      session_token: nextSessionToken,
      fallback: false,
    },
  };
}

function jsonResponse(body: unknown, status: number, extraHeaders?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...extraHeaders,
    },
  });
}

function resolveClientIp(request: Request): string {
  const cfIp = request.headers.get("cf-connecting-ip")?.trim();
  if (cfIp) return cfIp;

  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }

  return "unknown";
}

function rateLimitMessage(message: string): string {
  switch (detectMessageLanguage(message)) {
    case "ceb":
      return "Medyo paspas ra ang mga pangutana. Palihug huwat og kadiyot una mo-send og bag-o.";
    case "tl":
      return "Medyo mabilis ang sunod-sunod na tanong. Maghintay muna ng ilang segundo bago mag-send uli.";
    default:
      return "Too many messages in a short time. Please wait a moment before sending another question.";
  }
}

const MAX_BODY_BYTES = 8192;
const MAX_MESSAGE_CHARS = 1800;

async function readBoundedBodyText(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; text: string } | { ok: false }> {
  const contentLength = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    return { ok: false };
  }

  if (!request.body) {
    const text = await request.text();
    if (new TextEncoder().encode(text).byteLength > maxBytes) {
      return { ok: false };
    }
    return { ok: true, text };
  }

  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        return { ok: false };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const merged = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }

  return { ok: true, text: new TextDecoder().decode(merged) };
}

export async function handleAssistantChatRequest(
  request: Request,
  env: AssistantEnv = {},
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  if (env.AI_ASSISTANT_ENABLED?.trim().toLowerCase() === "false") {
    return jsonResponse({ message: "The AI Assistant is currently offline." }, 503);
  }

  const bodyRead = await readBoundedBodyText(request, MAX_BODY_BYTES);
  if (!bodyRead.ok) {
    return jsonResponse({ message: "Request payload is too large." }, 422);
  }

  let parsed: unknown;
  let invalidJson = false;
  try {
    parsed = JSON.parse(bodyRead.text);
  } catch {
    invalidJson = true;
  }

  const peekedMessage =
    !invalidJson &&
    typeof parsed === "object" &&
    parsed !== null &&
    !Array.isArray(parsed) &&
    typeof (parsed as Record<string, unknown>).message === "string"
      ? ((parsed as Record<string, unknown>).message as string)
      : "";

  const ip = resolveClientIp(request);
  const rate = checkRateLimit(ip, { limit: 12, windowMs: 60_000 });
  if (!rate.allowed) {
    return jsonResponse(
      { message: rateLimitMessage(peekedMessage) },
      429,
      { "Retry-After": String(rate.retryAfterSec) },
    );
  }

  if (invalidJson) {
    return jsonResponse({ message: "Invalid JSON request body." }, 400);
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return jsonResponse({ message: "Request body must be a JSON object." }, 422);
  }

  const record = parsed as Record<string, unknown>;
  if (typeof record.message !== "string") {
    return jsonResponse({ message: "A message string is required." }, 422);
  }

  const trimmedMessage = record.message.trim();
  if (trimmedMessage.length === 0 || trimmedMessage.length > MAX_MESSAGE_CHARS) {
    return jsonResponse(
      { message: `Message must be between 1 and ${MAX_MESSAGE_CHARS} characters.` },
      422,
    );
  }

  const interactionId = record.interaction_id;
  if (
    interactionId !== undefined &&
    interactionId !== null &&
    (typeof interactionId !== "string" || interactionId.length > 160)
  ) {
    return jsonResponse({ message: "Invalid interaction_id." }, 422);
  }

  const sessionToken = record.session_token;
  if (
    sessionToken !== undefined &&
    sessionToken !== null &&
    (typeof sessionToken !== "string" || sessionToken.length > 256)
  ) {
    return jsonResponse({ message: "Invalid session_token." }, 422);
  }

  const outcome = await runPortfolioChat(
    {
      message: trimmedMessage,
      interaction_id: interactionId ?? null,
      session_token: sessionToken ?? null,
    },
    env,
    fetchImpl,
  );

  if (outcome.kind === "disabled") {
    return jsonResponse({ message: "The AI Assistant is currently offline." }, 503);
  }

  return jsonResponse({ data: outcome.data }, 200);
}

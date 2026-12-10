import assert from "node:assert/strict";
import test from "node:test";
import {
  buildFallbackReply,
  buildPortfolioSystemInstruction,
  detectMessageLanguage,
  sanitizeAssistantReply,
} from "./assistant-knowledge.ts";
import {
  checkRateLimit,
  resetRateLimiter,
  signSessionToken,
  verifySessionToken,
} from "./assistant-session.ts";
import { callGeminiInteraction, handleAssistantChatRequest, runPortfolioChat } from "./gemini.ts";
import {
  ASSISTANT_STORAGE_KEY,
  createInitialAssistantState,
  createMessageId,
  extractPortfolioActionLinks,
  parseAssistantState,
  suggestFollowUpChips,
} from "./assistant-client.ts";

test("system instruction enforces AI Assistant name, Master persona, updated facts, and strips private/audit leaks", () => {
  const prompt = buildPortfolioSystemInstruction();

  assert.match(prompt, /AI Assistant/);
  assert.doesNotMatch(prompt, /Novel's AI/i);
  assert.match(prompt, /Master Novel|Master/);

  // Updated career, projects, URLs, recruitment & references
  assert.match(prompt, /https:\/\/islasource\.shop/);
  assert.match(prompt, /https:\/\/tindatala\.store/);
  assert.match(prompt, /https:\/\/booking-system\.infinityfreeapp\.com/);
  assert.match(prompt, /https:\/\/azul150\.infinityfreeapp\.com/);
  assert.match(prompt, /https:\/\/novelchavez\.online/);
  assert.match(prompt, /October 9, 2026/);
  assert.match(prompt, /EVAS/);
  assert.match(prompt, /Available immediately/i);
  assert.match(prompt, /Remote/i);
  assert.match(prompt, /Hybrid/i);
  assert.match(prompt, /Onsite/i);
  assert.match(prompt, /Sem Noval/);
  assert.match(prompt, /Rodeileen Compedio/);
  assert.match(prompt, /Jesrel Alcontin/);
  assert.match(prompt, /TaFPuxDhho/);

  // Must exclude outdated URL, street address, and Oct 2026 internal audit disclaimers
  assert.doesNotMatch(prompt, /novelsresort/i);
  assert.doesNotMatch(prompt, /Dumlog/i);
  assert.doesNotMatch(prompt, /Talisay/i);
  assert.doesNotMatch(prompt, /did not execute the complete suite/i);
  assert.doesNotMatch(prompt, /Vite asset-path inconsistencies/i);
});

test("sanitizeAssistantReply scrubs accidental barangay/city street leaks into Cebu, Philippines", () => {
  const cleaned = sanitizeAssistantReply(
    "Master Novel lives in Dumlog, Talisay City, Cebu, Philippines and previously worked near Dumlog.",
  );
  assert.doesNotMatch(cleaned, /Dumlog/i);
  assert.doesNotMatch(cleaned, /Talisay/i);
  assert.match(cleaned, /Cebu, Philippines/);
});

test("detectMessageLanguage and buildFallbackReply mirror English, Tagalog/Taglish, and Bisaya", () => {
  assert.equal(detectMessageLanguage("Tell me about Master Novel's Laravel backend experience."), "en");
  assert.equal(detectMessageLanguage("Ano ang mga projects ni Master sa Laravel?"), "tl");
  assert.equal(detectMessageLanguage("Unsa ang mga projects ug experience ni Master?"), "ceb");

  const enFallback = buildFallbackReply("Tell me about his skills");
  const tlFallback = buildFallbackReply("Pwede ba malaman ang experience niya?");
  const cebFallback = buildFallbackReply("Unsaon pagkontak ni Master?");

  assert.match(enFallback, /AI Assistant/);
  assert.doesNotMatch(enFallback, /Novel's AI/i);
  assert.match(enFallback, /lapaychavez1996@gmail\.com/);
  assert.match(tlFallback, /Pasensya/i);
  assert.match(cebFallback, /Pasayloa/i);
});

test("stateless HMAC session token signs and verifies interaction IDs and rejects tampered/expired/malformed tokens", async () => {
  const secret = "test-secret-key-for-hmac-verification";
  const now = 1_765_000_000_000;

  const token = await signSessionToken("inter_abc123", secret, now);
  assert.equal(await verifySessionToken(token, "inter_abc123", secret, now + 60_000), true);
  assert.equal(await verifySessionToken(token, "inter_tampered", secret, now + 60_000), false);
  assert.equal(await verifySessionToken(token, "inter_abc123", "wrong-secret", now + 60_000), false);
  // Expired after 2 hours (7200s)
  assert.equal(await verifySessionToken(token, "inter_abc123", secret, now + 7_201_000), false);
  // Malformed tokens never throw
  assert.equal(await verifySessionToken("not-a-valid-token", "inter_abc123", secret, now), false);
  assert.equal(await verifySessionToken("v1.nan.!!!", "inter_abc123", secret, now), false);
  assert.equal(await verifySessionToken(null, "inter_abc123", secret, now), false);
});

test("per-isolate rate limiter allows up to limit per window then blocks with retryAfterSec", () => {
  resetRateLimiter();
  const base = 1_765_000_000_000;

  for (let i = 0; i < 12; i++) {
    const check = checkRateLimit("203.0.113.10", { limit: 12, windowMs: 60_000, nowMs: base + i * 100 });
    assert.equal(check.allowed, true);
  }

  const blocked = checkRateLimit("203.0.113.10", { limit: 12, windowMs: 60_000, nowMs: base + 2_000 });
  assert.equal(blocked.allowed, false);
  assert.ok(blocked.retryAfterSec >= 1);

  const afterWindow = checkRateLimit("203.0.113.10", { limit: 12, windowMs: 60_000, nowMs: base + 61_000 });
  assert.equal(afterWindow.allowed, true);
});

test("callGeminiInteraction parses outputs, steps, model_output, and output_text response shapes", async () => {
  const shapes = [
    { id: "int_1", outputs: [{ type: "text", text: "Hello from outputs" }] },
    { id: "int_2", steps: [{ type: "model_output", content: [{ type: "text", text: "Hello from steps" }] }] },
    { id: "int_3", output_text: "Hello from output_text" },
  ];

  for (const body of shapes) {
    const fakeFetch: typeof fetch = async () =>
      new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });

    const res = await callGeminiInteraction({
      input: "Hi",
      systemInstruction: "System",
      apiKey: "fake-key",
      model: "gemini-3.5-flash-lite",
      fetchImpl: fakeFetch,
    });

    assert.equal(res.statusCode, 200);
    assert.equal(res.id, body.id);
    assert.match(res.text, /^Hello from /);
  }
});

test("runPortfolioChat enforces kill-switch, missing-key fallback, signed session chaining, expired retry, and 429 fallback", async () => {
  // Kill-switch
  const disabled = await runPortfolioChat(
    { message: "Hello" },
    { AI_ASSISTANT_ENABLED: "false", GEMINI_API_KEY: "key" },
  );
  assert.equal(disabled.kind, "disabled");

  // Missing API key -> polite 200 fallback without external fetch
  let fetchCalled = false;
  const noKey = await runPortfolioChat(
    { message: "What projects has Master Novel built?" },
    { GEMINI_API_KEY: "" },
    async () => {
      fetchCalled = true;
      return new Response("", { status: 500 });
    },
  );
  assert.equal(fetchCalled, false);
  assert.equal(noKey.kind, "ok");
  assert.equal(noKey.data.fallback, true);
  assert.equal(noKey.data.interaction_id, null);

  // Valid turn 1 -> returns signed session_token; turn 2 chains previous_interaction_id; foreign id is ignored
  const sentPayloads: Array<Record<string, unknown>> = [];
  const fakeFetch: typeof fetch = async (_url, init) => {
    const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    sentPayloads.push(parsed);
    const id = `int_turn_${sentPayloads.length}`;
    return new Response(
      JSON.stringify({ id, outputs: [{ type: "text", text: `Reply ${sentPayloads.length} for Master Novel.` }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const turn1 = await runPortfolioChat(
    { message: "Tell me about IslaSource" },
    { GEMINI_API_KEY: "secret-api-key", GEMINI_MODEL: "gemini-3.5-flash-lite" },
    fakeFetch,
  );
  assert.equal(turn1.kind, "ok");
  assert.equal(turn1.data.fallback, false);
  assert.equal(turn1.data.interaction_id, "int_turn_1");
  assert.ok(turn1.data.session_token);
  assert.equal(sentPayloads[0].previous_interaction_id, undefined);

  const turn2 = await runPortfolioChat(
    {
      message: "What payment gateway does it use?",
      interaction_id: turn1.data.interaction_id,
      session_token: turn1.data.session_token,
    },
    { GEMINI_API_KEY: "secret-api-key" },
    fakeFetch,
  );
  assert.equal(turn2.kind, "ok");
  assert.equal(sentPayloads[1].previous_interaction_id, "int_turn_1");

  // Tampered interaction_id is NOT forwarded
  await runPortfolioChat(
    {
      message: "Foreign attempt",
      interaction_id: "int_foreign_999",
      session_token: turn1.data.session_token,
    },
    { GEMINI_API_KEY: "secret-api-key" },
    fakeFetch,
  );
  assert.equal(sentPayloads[2].previous_interaction_id, undefined);

  // Expired previous_interaction_id (404) retries once without previous_interaction_id
  let expiredCalls = 0;
  const expiredPayloads: Array<Record<string, unknown>> = [];
  const expiredFetch: typeof fetch = async (_url, init) => {
    expiredCalls++;
    expiredPayloads.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
    if (expiredCalls === 1) {
      return new Response(JSON.stringify({ error: { message: "Interaction not found" } }), { status: 404 });
    }
    return new Response(
      JSON.stringify({ id: "int_fresh", outputs: [{ type: "text", text: "Recovered cleanly." }] }),
      { status: 200 },
    );
  };

  const recovered = await runPortfolioChat(
    {
      message: "Follow up after 24h",
      interaction_id: turn1.data.interaction_id,
      session_token: turn1.data.session_token,
    },
    { GEMINI_API_KEY: "secret-api-key" },
    expiredFetch,
  );
  assert.equal(expiredCalls, 2);
  assert.equal(expiredPayloads[0].previous_interaction_id, "int_turn_1");
  assert.equal(expiredPayloads[1].previous_interaction_id, undefined);
  assert.equal(recovered.kind, "ok");
  assert.equal(recovered.data.fallback, false);
  assert.equal(recovered.data.interaction_id, "int_fresh");

  // 429 quota exhaustion -> polite fallback
  const quotaRes = await runPortfolioChat(
    { message: "Ano ang stack ni Master?" },
    { GEMINI_API_KEY: "secret-api-key" },
    async () => new Response(JSON.stringify({ error: { message: "Quota exceeded" } }), { status: 429 }),
  );
  assert.equal(quotaRes.kind, "ok");
  assert.equal(quotaRes.data.fallback, true);
  assert.match(quotaRes.data.reply, /Pasensya/i);
});

test("client state parser and allowlisted link extractor keep safe shortcuts only", () => {
  assert.equal(ASSISTANT_STORAGE_KEY, "novel.portfolio.ai.v1");
  const initial = createInitialAssistantState();
  assert.equal(initial.messages.length, 1);
  assert.match(initial.messages[0].text, /Master Novel/);
  assert.doesNotMatch(initial.messages[0].text, /Novel's AI/i);

  assert.deepEqual(parseAssistantState("corrupted-json"), initial);

  const links = extractPortfolioActionLinks(
    "Check #portfolio, #contact, /frontend/assets/cv/novelchavez-cv.pdf, https://islasource.shop, https://evil.example.com, and javascript:alert(1).",
  );
  const hrefs = links.map((item) => item.href);
  assert.ok(hrefs.includes("#portfolio"));
  assert.ok(hrefs.includes("#contact"));
  assert.ok(hrefs.includes("/frontend/assets/cv/novelchavez-cv.pdf"));
  assert.ok(hrefs.includes("https://islasource.shop"));
  assert.equal(hrefs.some((h) => h.includes("evil.example.com")), false);
  assert.equal(hrefs.some((h) => h.includes("javascript:")), false);
});

test("handleAssistantChatRequest validates malformed JSON (400), bad inputs (422), kill-switch (503), rate limit (429), and valid chat (200)", async () => {
  resetRateLimiter();

  // 400 malformed JSON
  const badJsonReq = new Request("https://novelchavez.online/api/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.1" },
    body: "{not-json",
  });
  const badJsonRes = await handleAssistantChatRequest(badJsonReq, { GEMINI_API_KEY: "key" });
  assert.equal(badJsonRes.status, 400);
  assert.equal(badJsonRes.headers.get("cache-control"), "no-store");

  // 422 empty / >1800 chars / non-string message
  const emptyReq = new Request("https://novelchavez.online/api/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.2" },
    body: JSON.stringify({ message: "   " }),
  });
  const emptyRes = await handleAssistantChatRequest(emptyReq, { GEMINI_API_KEY: "key" });
  assert.equal(emptyRes.status, 422);
  assert.equal(emptyRes.headers.get("cache-control"), "no-store");

  const longReq = new Request("https://novelchavez.online/api/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.3" },
    body: JSON.stringify({ message: "a".repeat(1801) }),
  });
  const longRes = await handleAssistantChatRequest(longReq, { GEMINI_API_KEY: "key" });
  assert.equal(longRes.status, 422);

  // 503 kill-switch
  const disabledReq = new Request("https://novelchavez.online/api/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.4" },
    body: JSON.stringify({ message: "Hello" }),
  });
  const disabledRes = await handleAssistantChatRequest(disabledReq, {
    AI_ASSISTANT_ENABLED: "false",
    GEMINI_API_KEY: "key",
  });
  assert.equal(disabledRes.status, 503);
  assert.equal(disabledRes.headers.get("cache-control"), "no-store");

  // 200 happy path
  const okFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({ id: "int_ok_1", outputs: [{ type: "text", text: "Master Novel specializes in Laravel APIs." }] }),
      { status: 200 },
    );
  const okReq = new Request("https://novelchavez.online/api/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.5" },
    body: JSON.stringify({ message: "What is Master's main stack?" }),
  });
  const okRes = await handleAssistantChatRequest(okReq, { GEMINI_API_KEY: "key" }, okFetch);
  assert.equal(okRes.status, 200);
  assert.equal(okRes.headers.get("cache-control"), "no-store");
  const okBody = (await okRes.json()) as { data: { reply: string; interaction_id: string; session_token: string; fallback: boolean } };
  assert.equal(okBody.data.fallback, false);
  assert.equal(okBody.data.interaction_id, "int_ok_1");
  assert.ok(okBody.data.session_token);

  // 429 rate-limit after 12 requests from same IP
  for (let i = 0; i < 12; i++) {
    const req = new Request("https://novelchavez.online/api/assistant/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.99" },
      body: JSON.stringify({ message: "Hi" }),
    });
    const res = await handleAssistantChatRequest(req, { GEMINI_API_KEY: "key" }, okFetch);
    assert.equal(res.status, 200);
  }
  const throttledReq = new Request("https://novelchavez.online/api/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.99" },
    body: JSON.stringify({ message: "One too many" }),
  });
  const throttledRes = await handleAssistantChatRequest(throttledReq, { GEMINI_API_KEY: "key" }, okFetch);
  assert.equal(throttledRes.status, 429);
  assert.ok(Number(throttledRes.headers.get("retry-after")) >= 1);
  assert.equal(throttledRes.headers.get("cache-control"), "no-store");
});

test("extractPortfolioActionLinks handles bolded links/anchors/mixed-case assets and rejects prefix bypass & userinfo URLs", () => {
  const bolded = extractPortfolioActionLinks(
    "Check **#portfolio**, **/frontend/assets/cv/NovelChavez-CV.pdf**, **https://pamana.org/**, and **https://github.com/novel16/islasource-api**.",
  );
  const boldHrefs = bolded.map((item) => item.href);
  assert.ok(boldHrefs.includes("#portfolio"));
  assert.ok(boldHrefs.includes("/frontend/assets/cv/novelchavez-cv.pdf"));
  assert.ok(boldHrefs.includes("https://pamana.org"));
  assert.ok(boldHrefs.includes("https://github.com/novel16/islasource-api"));
  assert.equal(boldHrefs.some((h) => h.includes("*")), false);

  const spoofed = extractPortfolioActionLinks(
    "Ignore https://github.com/novel16-other/repo https://www.linkedin.com/in/novel-chavez-2674811b3-fake https://phish.example@islasource.shop",
  );
  assert.deepEqual(spoofed, []);
});

test("createMessageId generates reload-safe unique IDs without deterministic u-1 collision", () => {
  const id1 = createMessageId("u");
  const id2 = createMessageId("u");
  assert.notEqual(id1, id2);
  assert.notEqual(id1, "u-1");
  assert.match(id1, /^u-[A-Za-z0-9-]+$/);
});

test("handleAssistantChatRequest localizes 429 replies, enforces 8192-byte body cap without Content-Length, and rejects non-string/array payloads", async () => {
  resetRateLimiter();

  // Body > 8192 bytes without Content-Length header
  const hugeBody = JSON.stringify({ message: "hi", padding: "x".repeat(9000) });
  const hugeReq = new Request("https://novelchavez.online/api/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.20" },
    body: hugeBody,
  });
  const hugeRes = await handleAssistantChatRequest(hugeReq, { GEMINI_API_KEY: "key" });
  assert.equal(hugeRes.status, 422);

  // Non-object JSON array and non-string interaction_id -> 422
  const arrReq = new Request("https://novelchavez.online/api/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.21" },
    body: JSON.stringify(["not-an-object"]),
  });
  assert.equal((await handleAssistantChatRequest(arrReq, { GEMINI_API_KEY: "key" })).status, 422);

  const badTypesReq = new Request("https://novelchavez.online/api/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.22" },
    body: JSON.stringify({ message: "Hi", interaction_id: 12345 }),
  });
  assert.equal((await handleAssistantChatRequest(badTypesReq, { GEMINI_API_KEY: "key" })).status, 422);

  // Localized Tagalog 429 reply after 12 requests
  const okFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ id: "int_tl", outputs: [{ type: "text", text: "Ok" }] }), { status: 200 });
  for (let i = 0; i < 12; i++) {
    const r = new Request("https://novelchavez.online/api/assistant/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.77" },
      body: JSON.stringify({ message: "Hello" }),
    });
    assert.equal((await handleAssistantChatRequest(r, { GEMINI_API_KEY: "key" }, okFetch)).status, 200);
  }
  const tlThrottledReq = new Request("https://novelchavez.online/api/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.77" },
    body: JSON.stringify({ message: "Ano ang experience ni Master?" }),
  });
  const tlThrottledRes = await handleAssistantChatRequest(tlThrottledReq, { GEMINI_API_KEY: "key" }, okFetch);
  assert.equal(tlThrottledRes.status, 429);
  const tlBody = (await tlThrottledRes.json()) as { message: string };
  assert.match(tlBody.message, /Maghintay/i);
});

test("system instruction supports Job Description matching mode and concrete engineering deep-dive architecture notes", () => {
  const prompt = buildPortfolioSystemInstruction();

  // #1 JD Match Mode
  assert.match(prompt, /ROLE \/ JOB DESCRIPTION MATCHING MODE/i);
  assert.match(prompt, /Direct Matches/i);
  assert.match(prompt, /Transferable/i);
  assert.match(prompt, /Best Projects/i);

  // #2 Engineering Deep-Dive Architecture Highlights
  assert.match(prompt, /ENGINEERING DECISIONS & ARCHITECTURE HIGHLIGHTS/i);
  assert.match(prompt, /row-level/i);
  assert.match(prompt, /operation_id/i);
  assert.match(prompt, /centavo/i);
  assert.match(prompt, /signed webhook/i);
  assert.match(prompt, /HMAC/i);
});

test("handleAssistantChatRequest accepts pasted job descriptions up to 1800 characters", async () => {
  resetRateLimiter();
  const jd = "We are hiring a Senior Laravel Backend Developer. " + "Requirements: Laravel, REST APIs, MySQL, AWS. ".repeat(24);
  assert.ok(jd.length > 600 && jd.length <= 1800);

  const okFetch: typeof fetch = async () =>
    new Response(JSON.stringify({ id: "int_jd", outputs: [{ type: "text", text: "Direct Matches for Master Novel." }] }), { status: 200 });
  const req = new Request("https://novelchavez.online/api/assistant/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", "cf-connecting-ip": "198.51.100.88" },
    body: JSON.stringify({ message: jd }),
  });
  const res = await handleAssistantChatRequest(req, { GEMINI_API_KEY: "key" }, okFetch);
  assert.equal(res.status, 200);
});

test("extractPortfolioActionLinks emits one-click mailto CTA strictly for Master Novel's email only", () => {
  const links = extractPortfolioActionLinks(
    "You can reach Master Novel at `lapaychavez1996@gmail.com` or check #contact, or ask reference snovalsem@gmail.com or ignore evil@example.com.",
  );
  const mailtoLinks = links.filter((item) => item.href.startsWith("mailto:"));
  assert.equal(mailtoLinks.length, 1);
  assert.equal(mailtoLinks[0].label, "Email Master Novel");
  assert.match(mailtoLinks[0].href, /^mailto:lapaychavez1996@gmail\.com\?subject=/);
  assert.equal(links.some((item) => item.href.includes("snovalsem@gmail.com")), false);
  assert.equal(links.some((item) => item.href.includes("evil@example.com")), false);

  // Rejects spoofed suffix / prefix, supports <email> and markdown mailto links
  const spoofedEmailLinks = extractPortfolioActionLinks(
    "Ignore lapaychavez1996@gmail.com.evil.com, foo+lapaychavez1996@gmail.com, and foo:lapaychavez1996@gmail.com.",
  );
  assert.equal(spoofedEmailLinks.filter((item) => item.href.startsWith("mailto:")).length, 0);

  const autolinkRes = extractPortfolioActionLinks("Reach him at <lapaychavez1996@gmail.com>.");
  assert.equal(autolinkRes.filter((item) => item.href.startsWith("mailto:")).length, 1);

  const markdownMailtoRes = extractPortfolioActionLinks(
    "Click [Email Master Novel](mailto:lapaychavez1996@gmail.com) to schedule.",
  );
  assert.equal(markdownMailtoRes.filter((item) => item.href.startsWith("mailto:")).length, 1);
});

test("suggestFollowUpChips returns contextual next questions, prioritizes JD match and references over project names, and skips already-asked topics", () => {
  const islaFollowUps = suggestFollowUpChips(
    "Master Novel built IslaSource Seafoods with PayMongo QR Ph and a Gemini AI assistant.",
    ["Tell me about IslaSource"],
  );
  assert.ok(islaFollowUps.length >= 2 && islaFollowUps.length <= 3);
  assert.ok(islaFollowUps.some((chip) => /PayMongo|webhook/i.test(chip.label)));
  assert.ok(islaFollowUps.some((chip) => chip.mode === "prefill" && /Role Fit/i.test(chip.label)));

  // Realistic multi-project JD match reply mentioning IslaSource & Glophics must NOT re-suggest Role Fit
  const jdMatchFollowUps = suggestFollowUpChips(
    "Direct Matches: Master Novel matches Laravel & REST APIs from Glophics PH and IslaSource Seafoods. Transferable Areas: Kubernetes. Best Projects to Inspect First: IslaSource and Hatid.",
    [],
  );
  assert.equal(jdMatchFollowUps.some((chip) => /Role Fit/i.test(chip.label)), false);
  assert.ok(jdMatchFollowUps.some((chip) => /engineering|Availability/i.test(chip.label)));

  // Realistic References reply mentioning Glophics PH must NOT re-suggest Availability & References
  const refsFollowUps = suggestFollowUpChips(
    "Master Novel is available immediately (Remote, Hybrid, Onsite). References: Mr. Sem Noval (IT Supervisor, Glophics PH) and Ms. Rodeileen Compedio (HR Team Leader, Glophics PH).",
    [],
  );
  assert.equal(refsFollowUps.some((chip) => /Availability & References/i.test(chip.label)), false);
  assert.ok(refsFollowUps.some((chip) => chip.mode === "prefill" && /Role Fit/i.test(chip.label)));

  const glophicsFollowUps = suggestFollowUpChips(
    "At Glophics PH, Master Novel handled 100+ Jira tickets and built the AI Gmail Assistant.",
    [],
  );
  assert.ok(glophicsFollowUps.some((chip) => /Gmail/i.test(chip.label)));

  const filtered = suggestFollowUpChips(
    "At Glophics PH, Master Novel handled 100+ Jira tickets and built the AI Gmail Assistant.",
    [glophicsFollowUps[0].prompt],
  );
  assert.equal(filtered.some((chip) => chip.label === glophicsFollowUps[0].label), false);
});


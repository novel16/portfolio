# Portfolio AI Assistant (Gemini Interactions API) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a floating bottom-right **"AI Assistant"** chat widget on `novel16/portfolio` backed by a Next.js App Router Route Handler (`POST /api/assistant/chat`) calling Google's Gemini Interactions API (`/v1beta/interactions`) with live `portfolio-data.ts` + distilled full career/project knowledge, stateless Web Crypto HMAC session binding, and zero new dependencies or Cloudflare config edits.

**Architecture:** `app/api/assistant/chat/route.ts` runs inside the existing Next.js 16 / Cloudflare Workers (`vinext`) bundle using Web Standard APIs only (`fetch`, `crypto.subtle`, `AbortSignal`). `lib/assistant-knowledge.ts` merges live `app/portfolio-data.ts` with Novel's full career history, updated project deep-dives, recruitment details, and references into a single `system_instruction` (1 Gemini call per turn). `lib/assistant-session.ts` signs and verifies `previous_interaction_id` statelessly (2h TTL) and enforces a bounded per-isolate IP rate limit. `app/components/ai-assistant-widget.tsx` mounts in `app/layout.tsx` matching the charcoal/teal portfolio theme.

**Tech Stack:** Next.js 16.4.5, React 19.3.1, TypeScript 5, Tailwind CSS 4, Cloudflare Workers (`vinext` 1.4.5), Node 24 built-in `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-08-portfolio-ai-assistant-design.md`

## Global Constraints

- Zero new npm dependencies; zero changes to `cloudflare.config.ts` (`accountId`, worker `name`, and bindings stay untouched); zero Cloudflare deploy/plugin commands.
- Server modules (`lib/*`, `app/api/assistant/chat/route.ts`) use Web Standard APIs only (`fetch`, `crypto.subtle`, `TextEncoder`, `Request`, `Response`, `AbortController`) for Node + Cloudflare Workers dual compatibility.
- Assistant name is strictly **"AI Assistant"** (never `"Novel's AI"`). Always address/refer to Novel P. Chavez as **"Master"** / **"Master Novel"**.
- Location is strictly **"Cebu, Philippines"** (scrub `"Dumlog"` / `"Talisay"` from both prompt and reply output); strip Oct 2026 PDF internal self-audit notes; never leak `GEMINI_API_KEY` or raw upstream error headers.
- Default `GEMINI_MODEL` to `gemini-3.5-flash-lite`; `AI_ASSISTANT_ENABLED=false` returns `503` and hides the widget; missing key / `429` / `5xx` / timeout returns polite HTTP `200` fallback (`fallback: true`) mirroring English / Tagalog-Taglish / Bisaya.
- `.env.example` committed (never `.env.local`); `README.md` documents `.env.local` locally and warns that **all** Cloudflare Dashboard overrides must be stored as **`Type: Secret`** (never plain-text `Type: Text` Variables).

## Review Focus

- `session_token` paired with a foreign/tampered `interaction_id` or expired timestamp must be ignored (never forwarded as `previous_interaction_id` to Google) and must never throw on malformed base64url segments.
- Gemini Interactions API responses returning `outputs`, `steps`, `model_output.content`, `output_text`, or empty text after HTTP `200` must parse cleanly or fall back gracefully without crashing.
- Reply sanitization must scrub accidental street/barangay leaks (`Dumlog`, `Talisay City`, `Talisay`) without mangling valid text, and knowledge prompt must exclude `novelsresort` and Oct 10 audit notes while including `islasource.shop`, `booking-system.infinityfreeapp.com`, `October 9, 2026`, `EVAS`, and the 3 CV references.
- Malformed JSON request bodies, non-string/whitespace-only/over-600-char messages, or non-string `interaction_id`/`session_token` must return clean `400`/`422` JSON responses with `Cache-Control: no-store`.
- Client link extraction must only produce clickable pills for safe internal anchors/CV path and explicitly allowlisted external domains (never `javascript:` or arbitrary injected URLs).

---

### Task 1: Core Assistant Logic (`lib/`) + Native Node 24 Tests

**Files:**
- Modify: `tsconfig.json` (add `"allowImportingTsExtensions": true`)
- Modify: `package.json` (add `"test": "node --test --test-concurrency=1 lib/assistant.test.ts"`)
- Create: `lib/assistant-knowledge.ts`
- Create: `lib/assistant-session.ts`
- Create: `lib/gemini.ts`
- Create: `lib/assistant-client.ts`
- Test: `lib/assistant.test.ts`

**Interfaces:**
- Produces:
  - `lib/assistant-knowledge.ts`: `buildPortfolioSystemInstruction(): string`, `detectMessageLanguage(message: string): "en" | "tl" | "ceb"`, `buildFallbackReply(message: string): string`, `sanitizeAssistantReply(text: string): string`
  - `lib/assistant-session.ts`: `signSessionToken(interactionId: string, secret: string, nowMs?: number): Promise<string>`, `verifySessionToken(token: string | null | undefined, interactionId: string | null | undefined, secret: string, nowMs?: number): Promise<boolean>`, `checkRateLimit(key: string, options?: { limit?: number; windowMs?: number; nowMs?: number }): { allowed: boolean; retryAfterSec: number }`, `resetRateLimiter(): void`
  - `lib/gemini.ts`: `callGeminiInteraction(params): Promise<GeminiInteractionResult>`, `runPortfolioChat(input: PortfolioChatInput, env: AssistantEnv, fetchImpl?: typeof fetch): Promise<PortfolioChatOutcome>`
  - `lib/assistant-client.ts`: `ASSISTANT_STORAGE_KEY`, `INITIAL_ASSISTANT_MESSAGE`, `createInitialAssistantState()`, `parseAssistantState(raw)`, `extractPortfolioActionLinks(text)`, `sendAssistantMessage(payload, signal?)`

- [ ] **Step 1: Enable `"allowImportingTsExtensions": true` in `tsconfig.json`, add `"test"` script in `package.json`, and write failing tests in `lib/assistant.test.ts`** covering:
  1. Knowledge prompt completeness (calls Novel `"Master"` / `"Master Novel"`, names assistant `"AI Assistant"`, never `"Novel's AI"`, includes `islasource.shop`, `tindatala.store`, `booking-system.infinityfreeapp.com`, `novelchavez.online`, `October 9, 2026`, `EVAS`, `Available immediately`, `Remote`, `Hybrid`, `Onsite`, all 3 references, and excludes `Dumlog`, `Talisay`, `novelsresort`, `did not execute the complete suite`).
  2. Reply sanitization scrubbing `Dumlog, Talisay City, Cebu` / `Dumlog` → `Cebu, Philippines`.
  3. Language detection & localized fallback replies (`en`, `tl`, `ceb`) without leaking `"Novel's AI"`.
  4. Web Crypto HMAC session signing/verifying: valid match, tampered `interaction_id`, expired token (> 2h), malformed token strings without throwing.
  5. Per-isolate rate limiter allowing up to 12 requests/min, blocking the 13th with `retryAfterSec > 0`, resetting after window.
  6. `runPortfolioChat` orchestration: `AI_ASSISTANT_ENABLED=false` → `{ kind: "disabled" }`; empty API key → polite fallback `200`; `outputs` / `steps` / `output_text` parsing; verified `previous_interaction_id` chaining + foreign `interaction_id` ignored; `404`/`400` expired interaction single fresh retry; `429` / network throw / empty text polite fallback.
  7. Client storage parser (`parseAssistantState`) & safe link extractor (`extractPortfolioActionLinks` allowlisting internal `#sections`, CV PDF, verified external domains, rejecting `javascript:` and arbitrary untrusted domains).
- [ ] **Step 2: Run `npm.cmd test` and verify RED failure** (modules missing).
- [ ] **Step 3: Implement `lib/assistant-knowledge.ts`, `lib/assistant-session.ts`, `lib/gemini.ts`, and `lib/assistant-client.ts`.**
- [ ] **Step 4: Run `npm.cmd test` and verify GREEN pass.**

---

### Task 2: Next.js Route Handler (`POST /api/assistant/chat`)

**Files:**
- Create: `app/api/assistant/chat/route.ts`
- Test: `lib/assistant.test.ts` (append route handler tests invoking `handleAssistantChatRequest(request, env, fetchImpl)`)

**Interfaces:**
- Consumes: `runPortfolioChat` (`lib/gemini.ts`), `checkRateLimit` (`lib/assistant-session.ts`), `detectMessageLanguage` (`lib/assistant-knowledge.ts`)
- Produces: `export const dynamic = "force-dynamic"`, `export async function POST(request: Request): Promise<Response>`, plus exported testable helper `handleAssistantChatRequest(request: Request, env?: AssistantEnv, fetchImpl?: typeof fetch): Promise<Response>`

- [ ] **Step 1: Add failing route handler tests in `lib/assistant.test.ts`** covering:
  1. Malformed JSON → HTTP `400` + `Cache-Control: no-store`.
  2. Empty / whitespace / >600-char `message` or non-string fields → HTTP `422` + `Cache-Control: no-store`.
  3. `AI_ASSISTANT_ENABLED=false` → HTTP `503` + `Cache-Control: no-store`.
  4. Rate limit exceeded (13th request from same IP header) → HTTP `429` with `Retry-After` header.
  5. Valid request → HTTP `200` `{ data: { reply, interaction_id, session_token, fallback } }` + `Cache-Control: no-store`.
- [ ] **Step 2: Run `npm.cmd test` and verify RED failure.**
- [ ] **Step 3: Implement `app/api/assistant/chat/route.ts`.**
- [ ] **Step 4: Run `npm.cmd test` and verify GREEN pass.**

---

### Task 3: Floating "AI Assistant" Widget, Styles, `.env.example`, and `README.md`

**Files:**
- Create: `app/components/ai-assistant-widget.tsx`
- Modify: `app/layout.tsx`
- Modify: `app/globals.css`
- Create: `.env.example`
- Modify: `README.md`

**Interfaces:**
- Consumes: `lib/assistant-client.ts` (`ASSISTANT_STORAGE_KEY`, `createInitialAssistantState`, `parseAssistantState`, `extractPortfolioActionLinks`, `sendAssistantMessage`)
- Produces: `<AiAssistantWidget initiallyEnabled={boolean} />` mounted in `app/layout.tsx`

- [ ] **Step 1: Implement `app/components/ai-assistant-widget.tsx`** with:
  - Fixed bottom-right launcher `"AI Assistant"` / `"Hide AI chat"` (`aria-expanded`, unread dot before first open).
  - Drawer header `"AI Assistant"` + `"Gemini AI"` pill + subtitle `"Master Novel’s career & project guide"` + `Reset` + `✕` close (`Escape` key closes).
  - Disclosure bar referencing Master Novel + clickable `#contact` and CV download links.
  - 4 recruiter quick-action chips (*Full Work History*, *IslaSource & AI Projects*, *Backend / Laravel Stack*, *Availability & References*).
  - Multi-line `<textarea>` composer (`rows={3}`, `maxLength={600}`, `Enter` sends, `Shift+Enter` newline), safe rich text (`**bold**`, `` `code` ``, bullet normalization), clickable action link pills, `sessionStorage` persistence (`novel.portfolio.ai.v1`), and `503` auto-hide.
- [ ] **Step 2: Mount `<AiAssistantWidget initiallyEnabled={process.env.AI_ASSISTANT_ENABLED !== "false"} />` in `app/layout.tsx` and add charcoal/teal `.ai-assistant-*` + `@media print` styles in `app/globals.css`.**
- [ ] **Step 3: Create `.env.example` and update `README.md`** with local `.env.local` setup and the Cloudflare Dashboard **`Type: Secret`** (never plain-text `Type: Text` Variable) instructions.

---

### Task 4: Full Verification, Visual Check & Whole-Branch Code Review

- [ ] **Step 1: Run `npm.cmd test`, `npm.cmd run check`, and `npm.cmd run build:vinext` (with `NODE_USE_SYSTEM_CA=1`)** and confirm exit code `0` with zero warnings/errors.
- [ ] **Step 2: Verify `git diff cloudflare.config.ts` is completely empty** (zero Cloudflare config/account changes).
- [ ] **Step 3: Visually inspect `http://localhost:3000` (desktop + mobile) via browser subagent** — open the `"AI Assistant"` drawer, verify theme contrast, click a quick chip to confirm the graceful fallback response (before key is added) and no console errors.
- [ ] **Step 4: Dispatch fresh independent whole-branch code reviewer**, resolve any Critical/Important findings with TDD, re-verify full suite & build, and present summary to Master Novel for review before committing/pushing.

"use client";

import {
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ASSISTANT_STORAGE_KEY,
  AssistantApiError,
  type AssistantMessage,
  type AssistantSessionState,
  type FollowUpChip,
  ROLE_FIT_PREFILL,
  createInitialAssistantState,
  createMessageId,
  extractPortfolioActionLinks,
  parseAssistantState,
  sendAssistantMessage,
  suggestFollowUpChips,
} from "@/lib/assistant-client";

const QUICK_CHIPS: ReadonlyArray<FollowUpChip & { accent?: boolean }> = [
  {
    label: "Check Role Fit",
    prompt: ROLE_FIT_PREFILL,
    mode: "prefill",
    accent: true,
  },
  {
    label: "Full Work History",
    prompt:
      "Give me a detailed overview of Master Novel's full work history, including Glophics PH, Canete Medina, Gaisano Capital, EVAS, and what Master has been building since October 2026.",
    mode: "send",
  },
  {
    label: "IslaSource & AI Projects",
    prompt:
      "Walk me through Master Novel's featured IslaSource Seafoods platform and his AI work, including the Glophics PH Gmail Assistant.",
    mode: "send",
  },
  {
    label: "Backend / Laravel Stack",
    prompt:
      "What is Master Novel's core backend and full-stack technical stack, including Laravel, REST APIs, databases, payments, and cloud deployment?",
    mode: "send",
  },
  {
    label: "Availability & References",
    prompt:
      "Is Master Novel available immediately, what work setups is Master open to, and can you share his professional references and contact details?",
    mode: "send",
  },
];

function renderInlineFormatting(line: string, keyPrefix: string): ReactNode[] {
  const cleaned = line
    .replace(/^#{1,4}\s+/, "")
    .replace(/^[-*]\s+/, "• ")
    .replace(
      /\[([^\]]+)\]\(mailto:([^\s)?]+)(?:\?[^\s)]*)?\)/gi,
      (_, label: string, addr: string) =>
        label.trim().toLowerCase() === addr.trim().toLowerCase() ? addr : `${label} (${addr})`,
    )
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+|\/[^\s)]+|#[a-z0-9-]+)\)/gi, "$1 ($2)");
  const tokens = cleaned.split(/(\*\*[^*]+\*\*|`[^`]+`)/g);
  return tokens.map((part, idx) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return <strong key={`${keyPrefix}-b-${idx}`}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code key={`${keyPrefix}-c-${idx}`} className="ai-inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    return <span key={`${keyPrefix}-t-${idx}`}>{part}</span>;
  });
}

function renderFormattedText(text: string): ReactNode {
  const lines = text.split(/\r?\n/);
  return lines.map((line, index) => (
    <span key={`line-${index}`}>
      {renderInlineFormatting(line, `l-${index}`)}
      {index < lines.length - 1 && <br />}
    </span>
  ));
}

export function AiAssistantWidget({ initiallyEnabled }: { initiallyEnabled: boolean }) {
  const [enabled, setEnabled] = useState(initiallyEnabled);
  const [session, setSession] = useState<AssistantSessionState>(createInitialAssistantState);
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [hasOpenedOnce, setHasOpenedOnce] = useState(false);

  const hydratedRef = useRef(false);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const activeAbort = useRef<AbortController | null>(null);

  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      try {
        const stored = parseAssistantState(window.sessionStorage.getItem(ASSISTANT_STORAGE_KEY));
        setSession(stored);
        if (stored.open || stored.messages.length > 1) {
          setHasOpenedOnce(true);
        }
      } catch {
        // Ignore sessionStorage restrictions
      } finally {
        hydratedRef.current = true;
      }
    });

    return () => {
      cancelled = true;
      activeAbort.current?.abort();
    };
  }, []);

  useEffect(() => {
    if (!enabled || !hydratedRef.current) return;
    try {
      window.sessionStorage.setItem(ASSISTANT_STORAGE_KEY, JSON.stringify(session));
    } catch {
      // Ignore sessionStorage quota issues
    }
  }, [enabled, session]);

  useEffect(() => {
    if (!session.open) return;
    const container = scrollRef.current;
    if (container) {
      container.scrollTop = container.scrollHeight;
    }
  }, [session.messages, session.open, sending]);

  useEffect(() => {
    if (!session.open) return;
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key === "Escape") {
        setSession((prev) => ({ ...prev, open: false }));
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [session.open]);

  if (!enabled) {
    return null;
  }

  function toggleOpen(nextOpen?: boolean) {
    const target = typeof nextOpen === "boolean" ? nextOpen : !session.open;
    setSession((prev) => ({ ...prev, open: target }));
    if (target) {
      setHasOpenedOnce(true);
      window.setTimeout(() => textareaRef.current?.focus(), 60);
    }
  }

  function resetConversation() {
    activeAbort.current?.abort();
    setSending(false);
    setDraft("");
    setSession({
      ...createInitialAssistantState(),
      open: true,
    });
    window.setTimeout(() => textareaRef.current?.focus(), 40);
  }

  async function submitPrompt(rawText: string) {
    const trimmed = rawText.trim();
    if (!trimmed || sending) return;

    const userMsg: AssistantMessage = {
      id: createMessageId("u"),
      role: "user",
      text: trimmed,
    };

    const currentInteractionId = session.interactionId;
    const currentSessionToken = session.sessionToken;

    setDraft("");
    setSending(true);
    setHasOpenedOnce(true);
    setSession((prev) => ({
      ...prev,
      open: true,
      messages: [...prev.messages, userMsg],
    }));

    activeAbort.current?.abort();
    const controller = new AbortController();
    activeAbort.current = controller;

    try {
      const data = await sendAssistantMessage(
        {
          message: trimmed,
          interaction_id: currentInteractionId,
          session_token: currentSessionToken,
        },
        controller.signal,
      );

      if (controller.signal.aborted) return;

      const aiMsg: AssistantMessage = {
        id: createMessageId("a"),
        role: "assistant",
        text: data.reply,
        fallback: data.fallback,
      };

      setSession((prev) => ({
        ...prev,
        interactionId: data.interaction_id ?? prev.interactionId,
        sessionToken: data.session_token ?? prev.sessionToken,
        messages: [...prev.messages, aiMsg],
      }));
    } catch (error) {
      if (controller.signal.aborted) return;

      if (error instanceof AssistantApiError && error.status === 503) {
        setEnabled(false);
        return;
      }

      const fallbackText =
        error instanceof AssistantApiError
          ? error.message
          : "Sorry, the AI Assistant couldn’t be reached right now. You can contact Master Novel directly at #contact.";

      setSession((prev) => ({
        ...prev,
        messages: [
          ...prev.messages,
          {
            id: createMessageId("err"),
            role: "assistant",
            text: fallbackText,
            fallback: true,
          },
        ],
      }));
    } finally {
      if (!controller.signal.aborted) {
        setSending(false);
      }
    }
  }

  function prefillPrompt(template: string) {
    const existing = draft.trim();
    const nextDraft =
      existing === "" || existing.startsWith(template.trim())
        ? existing || template
        : `${template}${existing}`.slice(0, 1800);
    setDraft(nextDraft);
    setSession((prev) => ({ ...prev, open: true }));
    window.setTimeout(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(nextDraft.length, nextDraft.length);
      }
    }, 30);
  }

  function handleChipClick(chip: FollowUpChip) {
    if (chip.mode === "prefill") {
      prefillPrompt(chip.prompt);
      return;
    }
    void submitPrompt(chip.prompt);
  }

  function handleFormSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void submitPrompt(draft);
  }

  function handleTextareaKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      void submitPrompt(draft);
    }
  }

  function handleAnchorClick(href: string) {
    if (href.startsWith("#") && typeof window !== "undefined" && window.innerWidth <= 640) {
      setSession((prev) => ({ ...prev, open: false }));
    }
  }

  const lastMessage = session.messages[session.messages.length - 1];
  const askedUserTexts = session.messages
    .filter((msg) => msg.role === "user")
    .map((msg) => msg.text);
  const followUpChips =
    !sending &&
    session.messages.length > 1 &&
    lastMessage?.role === "assistant" &&
    !lastMessage.fallback
      ? suggestFollowUpChips(lastMessage.text, askedUserTexts)
      : [];

  return (
    <div className="ai-assistant-root">
      {session.open && (
        <section className="ai-chat-drawer" aria-label="AI Assistant for Master Novel">
          <header className="ai-chat-header">
            <div className="ai-chat-header-brand">
              <span className="ai-chat-avatar" aria-hidden="true">
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M12 3l1.9 3.9L18 8.8l-3.9 1.9L12 14.6l-1.9-3.9L6.2 8.8l3.9-1.9L12 3z" />
                  <path d="M19 15l.9 1.9 1.9.9-1.9.9-.9 1.9-.9-1.9-1.9-.9 1.9-.9.9-1.9z" />
                </svg>
              </span>
              <div className="ai-chat-header-titles">
                <div className="ai-chat-title-row">
                  <strong>AI Assistant</strong>
                  <span className="ai-badge-pill">Gemini AI</span>
                </div>
                <p>Master Novel’s career &amp; project guide</p>
              </div>
            </div>

            <div className="ai-chat-header-actions">
              <button
                type="button"
                className="ai-header-btn"
                onClick={resetConversation}
                title="Start a new AI Assistant conversation"
              >
                Reset
              </button>
              <button
                type="button"
                className="ai-header-close"
                aria-label="Minimize AI Assistant"
                onClick={() => toggleOpen(false)}
              >
                ✕
              </button>
            </div>
          </header>

          <div className="ai-disclosure-bar">
            AI Assistant — for interviews or roles with Master Novel, use{" "}
            <a href="#contact" onClick={() => handleAnchorClick("#contact")}>
              Contact
            </a>{" "}
            or{" "}
            <a href="/frontend/assets/cv/novelchavez-cv.pdf" download>
              Download CV
            </a>
            .
          </div>

          <div className="ai-chat-messages" ref={scrollRef} aria-live="polite">
            {session.messages.map((msg, msgIndex) => {
              const shortcuts =
                msg.role === "assistant" ? extractPortfolioActionLinks(msg.text) : [];
              const isLatestAssistant =
                msg.role === "assistant" && msgIndex === session.messages.length - 1;

              return (
                <div
                  key={msg.id}
                  className={`ai-msg-row ${msg.role === "user" ? "is-user" : "is-assistant"}`}
                >
                  <div className="ai-msg-bubble">
                    {msg.role === "assistant" && (
                      <span className="ai-msg-sender">AI Assistant</span>
                    )}
                    <div className="ai-msg-text">{renderFormattedText(msg.text)}</div>
                    {shortcuts.length > 0 && (
                      <div className="ai-msg-links">
                        {shortcuts.map((shortcut) => (
                          <a
                            key={shortcut.href}
                            href={shortcut.href}
                            download={shortcut.download || undefined}
                            target={shortcut.external ? "_blank" : undefined}
                            rel={shortcut.external ? "noopener noreferrer" : undefined}
                            onClick={
                              shortcut.external
                                ? undefined
                                : () => handleAnchorClick(shortcut.href)
                            }
                            className="ai-msg-link-pill"
                          >
                            {shortcut.label} {shortcut.external ? "↗" : "→"}
                          </a>
                        ))}
                      </div>
                    )}
                    {isLatestAssistant && followUpChips.length > 0 && (
                      <div className="ai-followups" aria-label="Suggested follow-up questions">
                        <span className="ai-followups-label">Next questions</span>
                        <div className="ai-followups-list">
                          {followUpChips.map((chip) => (
                            <button
                              key={chip.label}
                              type="button"
                              disabled={sending}
                              className="ai-followup-btn"
                              onClick={() => handleChipClick(chip)}
                            >
                              {chip.label}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              );
            })}

            {sending && (
              <div className="ai-msg-row is-assistant">
                <div className="ai-msg-bubble ai-typing-bubble">
                  <span className="ai-typing-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </span>
                  <span>AI Assistant is thinking…</span>
                </div>
              </div>
            )}
          </div>

          <div className="ai-quick-chips" aria-label="Suggested recruiter questions">
            {QUICK_CHIPS.map((chip) => (
              <button
                key={chip.label}
                type="button"
                disabled={sending}
                className={chip.accent ? "ai-chip-accent" : undefined}
                onClick={() => handleChipClick(chip)}
              >
                {chip.label}
              </button>
            ))}
          </div>

          <form className="ai-chat-composer" onSubmit={handleFormSubmit}>
            <label htmlFor="portfolio-ai-input" className="sr-only">
              Ask AI Assistant about Master Novel
            </label>
            <textarea
              id="portfolio-ai-input"
              ref={textareaRef}
              rows={3}
              maxLength={1800}
              disabled={sending}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleTextareaKeyDown}
              placeholder="Ask about Master Novel, or paste a job description to check role fit… (Enter to send)"
              className="ai-chat-textarea"
            />
            <button
              type="submit"
              disabled={sending || draft.trim() === ""}
              className="ai-chat-send"
            >
              {sending ? "…" : "Send"}
            </button>
          </form>
        </section>
      )}

      <button
        type="button"
        className="ai-launcher-btn"
        aria-label={session.open ? "Hide AI chat" : "AI Assistant"}
        aria-expanded={session.open}
        onClick={() => toggleOpen()}
      >
        <span className="ai-launcher-icon" aria-hidden="true">
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.9"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z" />
          </svg>
          {!hasOpenedOnce && !session.open && <span className="ai-launcher-dot" />}
        </span>
        <span className="ai-launcher-label">
          {session.open ? "Hide AI chat" : "AI Assistant"}
        </span>
      </button>
    </div>
  );
}

export type AssistantMessage = {
  id: string;
  role: "user" | "assistant";
  text: string;
  fallback?: boolean;
};

export type AssistantSessionState = {
  messages: AssistantMessage[];
  interactionId: string | null;
  sessionToken: string | null;
  open: boolean;
};

export type AssistantChatReply = {
  reply: string;
  interaction_id: string | null;
  session_token: string | null;
  fallback: boolean;
};

export type PortfolioActionLink = {
  href: string;
  label: string;
  external: boolean;
  download?: boolean;
};

export class AssistantApiError extends Error {
  status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "AssistantApiError";
    this.status = status;
  }
}

export const ASSISTANT_STORAGE_KEY = "novel.portfolio.ai.v1";

let fallbackMessageSeq = 0;

export function createMessageId(prefix: "u" | "a" | "err"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  fallbackMessageSeq += 1;
  return `${prefix}-${Date.now()}-${fallbackMessageSeq}`;
}

export const INITIAL_ASSISTANT_MESSAGE: AssistantMessage = {
  id: "welcome",
  role: "assistant",
  text: "Hello! I’m the **AI Assistant** for **Master Novel** (Novel P. Chavez). Ask me in **English, Tagalog, or Bisaya** about Master’s full work history, Laravel & full-stack projects, availability, or references.",
};

export function createInitialAssistantState(): AssistantSessionState {
  return {
    messages: [INITIAL_ASSISTANT_MESSAGE],
    interactionId: null,
    sessionToken: null,
    open: false,
  };
}

export function parseAssistantState(raw: string | null): AssistantSessionState {
  if (!raw) return createInitialAssistantState();

  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) {
      return createInitialAssistantState();
    }

    const record = parsed as Record<string, unknown>;
    const rawMessages = Array.isArray(record.messages) ? record.messages : [];
    const messages: AssistantMessage[] = [];

    for (const entry of rawMessages.slice(-40)) {
      if (typeof entry !== "object" || entry === null) continue;
      const item = entry as Record<string, unknown>;
      if (
        typeof item.id === "string" &&
        (item.role === "user" || item.role === "assistant") &&
        typeof item.text === "string" &&
        item.text.trim() !== ""
      ) {
        messages.push({
          id: item.id,
          role: item.role,
          text: item.text,
          fallback: item.fallback === true,
        });
      }
    }

    return {
      messages: messages.length > 0 ? messages : [INITIAL_ASSISTANT_MESSAGE],
      interactionId:
        typeof record.interactionId === "string" && record.interactionId !== ""
          ? record.interactionId
          : null,
      sessionToken:
        typeof record.sessionToken === "string" && record.sessionToken !== ""
          ? record.sessionToken
          : null,
      open: record.open === true,
    };
  } catch {
    return createInitialAssistantState();
  }
}

const ANCHOR_LABELS: Record<string, string> = {
  "#portfolio": "Selected work",
  "#experience": "Experience",
  "#about": "About Master",
  "#skills": "Tech toolkit",
  "#certifications": "Certificates",
  "#contact": "Contact Master",
};

const ASSET_LINKS: Record<string, { label: string; download?: boolean }> = {
  "/frontend/assets/cv/novelchavez-cv.pdf": { label: "Download CV", download: true },
  "/certificates/tesda-aws-cloud-practitioner.pdf": { label: "AWS Certificate PDF" },
};

const ALLOWED_EXTERNAL_HOSTS: Record<string, string> = {
  "islasource.shop": "Visit IslaSource",
  "tindatala.store": "Visit Tindatala",
  "booking-system.infinityfreeapp.com": "Resort Booking demo",
  "azul150.infinityfreeapp.com": "Azul150 demo",
  "hatid-frontend.meawkimeawchavez1996.workers.dev": "Visit Hatid",
  "pamana.org": "Visit Pamana.org",
  "github.com": "View GitHub",
  "www.linkedin.com": "View LinkedIn",
  "novelchavez.online": "Portfolio home",
};

export function extractPortfolioActionLinks(text: string): PortfolioActionLink[] {
  const seen = new Set<string>();
  const links: PortfolioActionLink[] = [];

  const pushLink = (link: PortfolioActionLink) => {
    if (seen.has(link.href) || links.length >= 4) return;
    seen.add(link.href);
    links.push(link);
  };

  // Internal section anchors (#portfolio, #experience, etc.)
  const anchorRegex =
    /(?:^|[\s([`*])(#(?:portfolio|experience|about|skills|certifications|contact))(?=$|[\s.,!?;:)\]`*])/gi;
  let match: RegExpExecArray | null;
  while ((match = anchorRegex.exec(text)) !== null) {
    const href = match[1].toLowerCase();
    const label = ANCHOR_LABELS[href];
    if (label) pushLink({ href, label, external: false });
  }

  // Known local PDF assets
  const assetRegex =
    /(?:^|[\s([`*])(\/(?:frontend\/assets\/cv\/novelchavez-cv\.pdf|certificates\/tesda-aws-cloud-practitioner\.pdf))(?=$|[\s.,!?;:)\]`*])/gi;
  while ((match = assetRegex.exec(text)) !== null) {
    const href = match[1].toLowerCase();
    const meta = ASSET_LINKS[href];
    if (meta) {
      pushLink({ href, label: meta.label, external: !meta.download, download: meta.download });
    }
  }

  // Explicitly allowlisted HTTPS external links
  const urlRegex = /https:\/\/[a-z0-9.-]+(?:\/[a-z0-9._~:/?#[\]@!$&()+,;=%-]*)?/gi;
  while ((match = urlRegex.exec(text)) !== null) {
    const cleaned = match[0].replace(/[.,!?;:)\]`*'"]+$/, "");
    try {
      const parsed = new URL(cleaned);
      if (parsed.protocol !== "https:") continue;
      if (parsed.username !== "" || parsed.password !== "") continue;
      const host = parsed.hostname.toLowerCase();
      const baseLabel = ALLOWED_EXTERNAL_HOSTS[host];
      if (!baseLabel) continue;
      const pathname = parsed.pathname.toLowerCase();
      if (host === "github.com" && pathname !== "/novel16" && !pathname.startsWith("/novel16/")) {
        continue;
      }
      if (
        host === "www.linkedin.com" &&
        pathname !== "/in/novel-chavez-2674811b3" &&
        !pathname.startsWith("/in/novel-chavez-2674811b3/")
      ) {
        continue;
      }
      const normalizedHref =
        parsed.pathname === "/" && !parsed.search && !parsed.hash ? parsed.origin : parsed.href;
      pushLink({ href: normalizedHref, label: baseLabel, external: true });
    } catch {
      // Ignore invalid URL fragments
    }
  }

  return links;
}

export async function sendAssistantMessage(
  payload: {
    message: string;
    interaction_id?: string | null;
    session_token?: string | null;
  },
  signal?: AbortSignal,
): Promise<AssistantChatReply> {
  const response = await fetch("/api/assistant/chat", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      message: payload.message,
      interaction_id: payload.interaction_id ?? null,
      session_token: payload.session_token ?? null,
    }),
    signal,
  });

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  if (!response.ok) {
    const serverMessage =
      typeof body === "object" && body !== null && typeof (body as { message?: unknown }).message === "string"
        ? (body as { message: string }).message
        : "Sorry, the AI Assistant couldn’t be reached right now. Please try again or contact Master Novel via #contact.";
    throw new AssistantApiError(serverMessage, response.status);
  }

  const data =
    typeof body === "object" && body !== null && "data" in body
      ? (body as { data?: AssistantChatReply }).data
      : undefined;

  if (!data || typeof data.reply !== "string") {
    throw new AssistantApiError("Invalid response from AI Assistant.", 502);
  }

  return data;
}

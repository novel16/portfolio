import { handleAssistantChatRequest } from "@/lib/gemini";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<Response> {
  return handleAssistantChatRequest(request, {
    GEMINI_API_KEY: process.env.GEMINI_API_KEY,
    GEMINI_MODEL: process.env.GEMINI_MODEL,
    GEMINI_BASE_URL: process.env.GEMINI_BASE_URL,
    GEMINI_TIMEOUT_MS: process.env.GEMINI_TIMEOUT_MS,
    AI_ASSISTANT_ENABLED: process.env.AI_ASSISTANT_ENABLED,
    ASSISTANT_SESSION_SECRET: process.env.ASSISTANT_SESSION_SECRET,
  });
}

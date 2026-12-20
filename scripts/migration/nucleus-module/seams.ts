// Where the ported logic meets Nucleus. Written for Nucleus; NOT copied from the old tool.
// Copied into src/modules/expenses/lib/ by scripts/migration/port-to-nucleus.mjs in the PR-PO tool repository.
//
// The old tool called its own server routes with fetch('/api/...'). In Nucleus each route becomes a Supabase Edge Function.
// The ported files still say `apiFetch('/api/send-email', { method, headers, body })`; this function sends that call to the
// mapped Edge Function and hands back the small part of a fetch Response the old code reads (ok, status, json()).
//
// None of the three functions below exists in Nucleus yet. Until they do, every call returns { ok: false }, which the
// logic already treats as "best effort, never blocks" (OCR falls back to typing; emails and Slack messages are skipped).
import { supabase } from "./supabase.ts";

const FUNCTION_FOR_ROUTE: Record<string, string> = {
  "/api/send-email": "send-email", // vendor / pr / report / advance emails (mail path still to be decided for Nucleus)
  "/api/notify-slack": "notify-slack", // Slack messages
  "/api/ai/proxy": "ai-proxy", // Gemini (OCR) and Groq (text), keys stay on the server
};

type ApiInit = { method?: string; headers?: Record<string, string>; body?: string };

// The public vendor registration page (/vendor-register/$token) has nobody signed in and may only call vendor-invite.
// While it has a token set, document reads ('/api/ai/proxy') go to vendor-invite instead of ai-proxy. Only that page
// calls this; it sets the token once the link is checked and back to null when the page closes.
let guestInviteToken: string | null = null;
export function setGuestInviteToken(token: string | null) {
  guestInviteToken = token;
}

export async function apiFetch(route: string, init: ApiInit = {}) {
  const functionName = FUNCTION_FOR_ROUTE[route];
  if (!functionName) throw new Error(`No Nucleus function is mapped to ${route}`);
  let body: Record<string, unknown> = {};
  try {
    body = init.body ? JSON.parse(init.body) : {};
  } catch {
    body = {};
  }
  const guest = guestInviteToken && route === "/api/ai/proxy";
  const { data, error } = guest
    ? await supabase.functions.invoke("vendor-invite", {
        body: { action: "ai", token: guestInviteToken, base64Image: body["base64Image"], prompt: body["prompt"], mimeType: body["mimeType"] },
      })
    : await supabase.functions.invoke(functionName, { body });
  const ok = !error;
  return {
    ok,
    status: ok ? 200 : 500,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    json: async (): Promise<any> =>
      ok ? (data ?? {}) : { error: error?.message ?? "request failed" },
  };
}

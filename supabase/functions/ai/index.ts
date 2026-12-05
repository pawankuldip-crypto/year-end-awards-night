// Supabase Edge Function: "ai"
// Writes award citations and suggests award categories with Claude.
// Only the host of an event can call it (checked against the event's host key),
// so nobody else can spend your Anthropic credits.
//
// Secrets it needs (set with `supabase secrets set ANTHROPIC_API_KEY=...`):
//   ANTHROPIC_API_KEY  - your Claude API key
// Provided automatically by Supabase:
//   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
//
// Deploy with:  supabase functions deploy ai --no-verify-jwt

import Anthropic from "npm:@anthropic-ai/sdk";
import { createClient } from "npm:@supabase/supabase-js@2";

const MODEL = "claude-opus-5-5";

const corsHeaders: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

interface Award {
  cat: string;
  award: string;
  winners: string[];
  reasons: string[];
}

interface CategoriesRequest {
  task: "categories";
  eventId: string;
  hostKey: string;
  team: string;
  existing: string[];
}

interface CitationsRequest {
  task: "citations";
  eventId: string;
  hostKey: string;
  eventName: string;
  awards: Award[];
}

type AiRequest = CategoriesRequest | CitationsRequest;

interface Category {
  name: string;
  blurb: string;
}

interface Citation {
  cat: string;
  text: string;
}

const anthropic = new Anthropic(); // reads ANTHROPIC_API_KEY
const supabase = createClient(
  Deno.env.get("SUPABASE_URL") ?? "",
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "",
);

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

const str = (v: unknown, max: number): string => (typeof v === "string" ? v.trim().slice(0, max) : "");
const strList = (v: unknown, maxItems: number, maxLen: number): string[] =>
  Array.isArray(v) ? v.map((x) => str(x, maxLen)).filter((x) => x.length > 0).slice(0, maxItems) : [];

function parseRequest(raw: unknown): AiRequest | null {
  if (typeof raw !== "object" || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const eventId = str(r.eventId, 64);
  const hostKey = str(r.hostKey, 128);
  if (!eventId || !hostKey) return null;
  if (r.task === "categories") {
    return { task: "categories", eventId, hostKey, team: str(r.team, 200), existing: strList(r.existing, 20, 80) };
  }
  if (r.task === "citations" && Array.isArray(r.awards)) {
    const awards: Award[] = r.awards.slice(0, 12).flatMap((a: unknown): Award[] => {
      if (typeof a !== "object" || a === null) return [];
      const o = a as Record<string, unknown>;
      const award: Award = {
        cat: str(o.cat, 40),
        award: str(o.award, 80),
        winners: strList(o.winners, 6, 60),
        reasons: strList(o.reasons, 8, 160),
      };
      return award.cat && award.award && award.winners.length ? [award] : [];
    });
    return { task: "citations", eventId, hostKey, eventName: str(r.eventName, 100), awards };
  }
  return null;
}

/** Sends one prompt to Claude and returns the first JSON object in its reply. */
async function askClaudeForJson(prompt: string): Promise<Record<string, unknown>> {
  const response = await anthropic.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    // Short, light creative writing: low effort keeps the live reveal snappy.
    output_config: { effort: "low" },
    // If a safety classifier declines, the API retries on a fallback model in the same call.
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    messages: [{ role: "user", content: prompt }],
  });
  if (response.stop_reason === "refusal") {
    throw new Error("The model declined this request");
  }
  let text = "";
  for (const block of response.content) {
    if (block.type === "text") text += block.text;
  }
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The model did not return JSON");
  const parsed: unknown = JSON.parse(text.slice(start, end + 1));
  if (typeof parsed !== "object" || parsed === null) throw new Error("The model did not return a JSON object");
  return parsed as Record<string, unknown>;
}

const KINDNESS =
  "Humour must be gentle and kind: tease the habit, never the person. Never mention appearance, age, gender, " +
  "health, family, religion, money or anything personal.";

async function suggestCategories(req: CategoriesRequest): Promise<Category[]> {
  const out = await askClaudeForJson(
    `Suggest 5 funny, kind award categories for a workplace year-end awards night.
Team: "${req.team || "a friendly office team"}".
Existing categories (do not repeat them): ${JSON.stringify(req.existing)}.
${KINDNESS}
Names at most 5 words, blurbs at most 10 words.
Reply with only JSON: {"categories":[{"name":"...","blurb":"..."}]}`,
  );
  const list = Array.isArray(out.categories) ? out.categories : [];
  return list.flatMap((c: unknown): Category[] => {
    if (typeof c !== "object" || c === null) return [];
    const o = c as Record<string, unknown>;
    const name = str(o.name, 60);
    return name ? [{ name, blurb: str(o.blurb, 90) }] : [];
  }).slice(0, 6);
}

async function writeCitations(req: CitationsRequest): Promise<Citation[]> {
  if (!req.awards.length) return [];
  const out = await askClaudeForJson(
    `You write award citations for a friendly workplace year-end awards night called "${req.eventName}".
For each award below, write a warm, funny two-line citation (two short sentences, at most 32 words in total)
celebrating the winner or co-winners, drawing on the category and the colleagues' nomination reasons.
${KINDNESS} Use first names.
Reply with only JSON: {"citations":[{"cat":"<cat id>","text":"<line one>\\n<line two>"}]}
Awards: ${JSON.stringify(req.awards)}`,
  );
  const list = Array.isArray(out.citations) ? out.citations : [];
  const known = new Set(req.awards.map((a) => a.cat));
  return list.flatMap((c: unknown): Citation[] => {
    if (typeof c !== "object" || c === null) return [];
    const o = c as Record<string, unknown>;
    const cat = str(o.cat, 40);
    const text = str(o.text, 320);
    return known.has(cat) && text ? [{ cat, text }] : [];
  });
}

Deno.serve(async (req: Request): Promise<Response> => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  let body: AiRequest | null;
  try {
    body = parseRequest(await req.json());
  } catch {
    body = null;
  }
  if (!body) return json({ error: "Invalid request" }, 400);

  const { data: isHost, error: hostError } = await supabase.rpc("is_host", {
    p_id: body.eventId,
    p_key: body.hostKey,
  });
  if (hostError || isHost !== true) return json({ error: "Only the host can use the AI" }, 403);

  try {
    if (body.task === "categories") return json({ categories: await suggestCategories(body) });
    return json({ citations: await writeCitations(body) });
  } catch (err) {
    console.error(err);
    if (err instanceof Anthropic.RateLimitError) return json({ error: "The AI is busy. Try again in a minute." }, 429);
    if (err instanceof Anthropic.AuthenticationError) return json({ error: "The AI key is missing or wrong" }, 500);
    if (err instanceof Anthropic.APIError) return json({ error: "The AI service returned an error" }, 502);
    return json({ error: err instanceof Error ? err.message : "Unknown error" }, 500);
  }
});

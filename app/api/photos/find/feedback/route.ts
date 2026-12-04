import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import { faceSearchEnabled, parseScope } from "@/lib/faceSearch";

const RATINGS = ["found_all", "missed_some", "wrong_people"] as const;

// "How did we do?" after a photo search. Login required; one short note at most.
export async function POST(request: Request) {
  if (!faceSearchEnabled()) return NextResponse.json({ error: "Not available." }, { status: 503 });
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please log in." }, { status: 401 });

  const body = await request.json().catch(() => null);
  const scope = parseScope(body?.type, body?.id);
  const rating = RATINGS.find((r) => r === body?.rating);
  const comment = typeof body?.comment === "string" ? body.comment.trim().slice(0, 500) : "";
  const results = Number.isInteger(body?.results) ? Math.max(0, Math.min(body.results, 1000)) : 0;
  if (!scope || !rating) return NextResponse.json({ error: "Invalid request." }, { status: 400 });

  const sb = createServiceClient();
  // Light abuse guard: 20 feedback notes per user per day.
  const since = new Date(Date.now() - 86_400_000).toISOString();
  const { count } = await sb
    .from("face_feedback")
    .select("id", { count: "exact", head: true })
    .eq("profile_id", user.id)
    .gte("created_at", since);
  if ((count ?? 0) >= 20) return NextResponse.json({ error: "Thank you, we have your feedback." }, { status: 429 });

  const { error } = await sb.from("face_feedback").insert({
    profile_id: user.id,
    scope_type: scope.type,
    scope_id: scope.id,
    rating,
    comment: comment || null,
    results,
  });
  if (error) return NextResponse.json({ error: "Could not save feedback." }, { status: 500 });
  return NextResponse.json({ ok: true });
}

import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import {
  audit,
  embeddingsForFaces,
  faceSearchAllowedFor,
  faceSearchEnabled,
  overRateLimit,
  parseScope,
  searchPhotos,
  signToken,
  verifyToken,
} from "@/lib/faceSearch";

// "That's me" taps: search again from faces the athlete confirmed (already in the index), so no selfie
// is needed. Only face ids that came out of this user's own earlier search are accepted.
export async function POST(request: Request) {
  if (!faceSearchEnabled()) return NextResponse.json({ error: "Photo search is not available yet." }, { status: 503 });

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please log in." }, { status: 401 });
  if (!faceSearchAllowedFor(user.email)) return NextResponse.json({ error: "Photo search is not available yet." }, { status: 503 });

  const body = await request.json().catch(() => null);
  const scope = parseScope(body?.type, body?.id);
  if (!scope || !Array.isArray(body?.faceIds)) return NextResponse.json({ error: "Invalid request." }, { status: 400 });

  const allowed = verifyToken(body.token, user.id, scope);
  const faceIds = [...new Set(body.faceIds as unknown[])].filter((n): n is number => typeof n === "number").slice(0, 10);
  if (!allowed || !faceIds.length || faceIds.some((id) => !allowed.includes(id)))
    return NextResponse.json({ error: "Please search again with a selfie." }, { status: 403 });

  const sb = createServiceClient();
  if (await overRateLimit(sb, user.id))
    return NextResponse.json({ error: "That is a lot of searches. Please try again in an hour." }, { status: 429 });

  try {
    const photos = await searchPhotos(sb, scope, await embeddingsForFaces(sb, faceIds));
    await audit(sb, user.id, scope, "refine", 0, photos.length);
    return NextResponse.json({ photos, token: signToken(user.id, scope, photos.map((p) => p.faceId)) });
  } catch (e) {
    console.error("face refine failed", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Photo search is taking a break. Please try again soon." }, { status: 503 });
  }
}

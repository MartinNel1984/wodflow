import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createServiceClient } from "@/lib/supabase/service";
import {
  MAX_SELFIES,
  MAX_SELFIE_BYTES,
  audit,
  detectFaces,
  faceSearchAllowedFor,
  faceSearchEnabled,
  overRateLimit,
  parseScope,
  pickSelfieFace,
  searchPhotos,
  signToken,
} from "@/lib/faceSearch";

// "Find my photos": selfie(s) in, matching photos out. The selfie is embedded by the GPU face API
// and dropped; only a count is audited. Login required (athlete area), rate limited per user.
export async function POST(request: Request) {
  if (!faceSearchEnabled()) return NextResponse.json({ error: "Photo search is not available yet." }, { status: 503 });

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return NextResponse.json({ error: "Please log in." }, { status: 401 });
  if (!faceSearchAllowedFor(user.email)) return NextResponse.json({ error: "Photo search is not available yet." }, { status: 503 });

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }
  const scope = parseScope(form.get("type"), form.get("id"));
  const files = form.getAll("selfie").filter((f): f is File => f instanceof File);
  if (!scope || files.length < 1 || files.length > MAX_SELFIES || files.some((f) => f.size < 1 || f.size > MAX_SELFIE_BYTES))
    return NextResponse.json({ error: "Please add one to three selfies." }, { status: 400 });

  const sb = createServiceClient();
  if (await overRateLimit(sb, user.id))
    return NextResponse.json({ error: "That is a lot of searches. Please try again in an hour." }, { status: 429 });

  try {
    const embeddings: number[][] = [];
    for (const [i, file] of files.entries()) {
      const { face, problem } = pickSelfieFace(await detectFaces(file));
      if (!face) return NextResponse.json({ error: files.length > 1 ? `Selfie ${i + 1}: ${problem}` : problem }, { status: 422 });
      embeddings.push(face.embedding);
    }
    const photos = await searchPhotos(sb, scope, embeddings);
    await audit(sb, user.id, scope, "selfie", files.length, photos.length);
    return NextResponse.json({ photos, token: signToken(user.id, scope, photos.map((p) => p.faceId)) });
  } catch (e) {
    console.error("face search failed", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Photo search is taking a break. Please try again soon." }, { status: 503 });
  }
}

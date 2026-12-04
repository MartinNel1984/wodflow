import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";

// "Find my photos" — shared helpers for the two search routes.
// The GPU face API (CT 118) turns an image into face fingerprints; photo fingerprints were
// stored ahead of time by scripts/build-face-index.mjs. Selfies are only ever held in memory.

export const STRONG_MIN = 0.35; // "Looks like you"
export const MAYBE_MIN = 0.25; // "Might be you"
export const MAX_MAYBE = 40;
export const MAX_SELFIES = 3;
export const MAX_SELFIE_BYTES = 8 * 1024 * 1024;
export const SEARCHES_PER_HOUR = 40;
const TOKEN_TTL_MS = 2 * 60 * 60 * 1000;

export type Scope = { type: "event" | "historical"; id: string };
export type FoundPhoto = {
  id: string;
  image_url: string;
  caption: string | null;
  score: number;
  tier: "strong" | "maybe";
  faceId: number;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseScope(type: unknown, id: unknown): Scope | null {
  if ((type !== "event" && type !== "historical") || typeof id !== "string" || !UUID.test(id)) return null;
  return { type, id };
}

export function faceSearchEnabled() {
  return process.env.FACE_SEARCH_ENABLED === "1" && !!process.env.FACE_API_URL && !!process.env.FACE_API_KEY;
}

// While FACE_SEARCH_PREVIEW_EMAILS is set, only those logins can see or use photo search (testing phase).
// Remove the variable to open it to every athlete.
export function faceSearchAllowedFor(email: string | undefined | null) {
  const list = (process.env.FACE_SEARCH_PREVIEW_EMAILS ?? "")
    .split(",")
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
  return list.length === 0 || (!!email && list.includes(email.toLowerCase()));
}

export type DetectedFace = { bbox: number[]; score: number; embedding: number[] };

export async function detectFaces(image: Blob): Promise<DetectedFace[]> {
  const form = new FormData();
  form.append("file", image, "selfie.jpg");
  form.append("kind", "selfie"); // selfie mode: the face fills the frame, so detect on a smaller canvas
  const res = await fetch(`${process.env.FACE_API_URL}/v1/face/detect`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.FACE_API_KEY}` },
    body: form,
    signal: AbortSignal.timeout(25_000),
  });
  if (!res.ok) throw new Error(`face api ${res.status}`);
  return (await res.json()).faces as DetectedFace[];
}

const area = (f: DetectedFace) => (f.bbox[2] - f.bbox[0]) * (f.bbox[3] - f.bbox[1]);

// A selfie must clearly be of one person: pick the biggest face, refuse when someone else is nearly as big.
export function pickSelfieFace(faces: DetectedFace[]): { face?: DetectedFace; problem?: string } {
  const good = faces.filter((f) => f.score >= 0.6).sort((a, b) => area(b) - area(a));
  if (!good.length) return { problem: "We could not see a face in that photo. Try again in good light, facing the camera." };
  if (good.length > 1 && area(good[1]) > 0.35 * area(good[0]))
    return { problem: "There is more than one face in that photo. Please use a selfie with only you in it." };
  return { face: good[0] };
}

function centroid(vs: number[][]): number[] {
  const out = new Array(vs[0].length).fill(0);
  for (const v of vs) for (let i = 0; i < v.length; i++) out[i] += v[i];
  const norm = Math.sqrt(out.reduce((s, x) => s + x * x, 0)) || 1;
  return out.map((x) => x / norm);
}

const vecText = (v: number[]) => `[${v.join(",")}]`;

// Best similarity per photo across all query fingerprints.
export async function searchPhotos(sb: SupabaseClient, scope: Scope, queries: number[][]): Promise<FoundPhoto[]> {
  const qs = queries.length > 1 ? [...queries, centroid(queries)] : queries;
  const best = new Map<string, { sim: number; faceId: number }>();
  const results = await Promise.all(
    qs.map((q) =>
      sb.rpc("match_photo_faces", {
        q: vecText(q),
        p_event: scope.type === "event" ? scope.id : null,
        p_hist: scope.type === "historical" ? scope.id : null,
        p_min: MAYBE_MIN,
      })
    )
  );
  for (const { data, error } of results) {
    if (error) throw new Error(error.message);
    for (const r of data as { photo_id: string; face_id: number; sim: number }[]) {
      const cur = best.get(r.photo_id);
      if (!cur || r.sim > cur.sim) best.set(r.photo_id, { sim: r.sim, faceId: r.face_id });
    }
  }
  const ranked = [...best.entries()].sort((a, b) => b[1].sim - a[1].sim);
  const strong = ranked.filter(([, v]) => v.sim >= STRONG_MIN);
  const maybe = ranked.filter(([, v]) => v.sim < STRONG_MIN).slice(0, MAX_MAYBE);
  const keep = [...strong, ...maybe];
  if (!keep.length) return [];

  const meta = new Map<string, { image_url: string; caption: string | null }>();
  for (let i = 0; i < keep.length; i += 100) {
    const ids = keep.slice(i, i + 100).map(([id]) => id);
    const { data, error } = await sb.from("hub_photos").select("id, image_url, caption").in("id", ids);
    if (error) throw new Error(error.message);
    for (const p of data ?? []) meta.set(p.id, p);
  }
  return keep.flatMap(([id, v]) => {
    const m = meta.get(id);
    return m
      ? [
          {
            id,
            image_url: m.image_url,
            caption: m.caption,
            score: Math.round(v.sim * 100) / 100,
            tier: v.sim >= STRONG_MIN ? ("strong" as const) : ("maybe" as const),
            faceId: v.faceId,
          },
        ]
      : [];
  });
}

export async function embeddingsForFaces(sb: SupabaseClient, faceIds: number[]): Promise<number[][]> {
  const { data, error } = await sb.from("photo_faces").select("id, embedding").in("id", faceIds);
  if (error) throw new Error(error.message);
  return (data ?? []).map((r) => JSON.parse(r.embedding as string) as number[]);
}

// ---- refine token ---------------------------------------------------------------------
// "That's me" taps re-search from faces already in the index. The token proves the face ids
// came out of THIS user's own search, so the endpoint cannot be used to look people up by
// picking arbitrary faces.
function mac(payload: string) {
  return createHmac("sha256", `face-refine:${process.env.SUPABASE_SERVICE_ROLE_KEY}`).update(payload).digest("base64url");
}

export function signToken(userId: string, scope: Scope, faceIds: number[]) {
  const payload = Buffer.from(
    JSON.stringify({ u: userId, t: scope.type, s: scope.id, f: faceIds, e: Date.now() + TOKEN_TTL_MS })
  ).toString("base64url");
  return `${payload}.${mac(payload)}`;
}

export function verifyToken(token: unknown, userId: string, scope: Scope): number[] | null {
  if (typeof token !== "string") return null;
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const want = Buffer.from(mac(payload));
  const got = Buffer.from(sig);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  try {
    const t = JSON.parse(Buffer.from(payload, "base64url").toString());
    if (t.u !== userId || t.t !== scope.type || t.s !== scope.id || t.e < Date.now()) return null;
    return t.f as number[];
  } catch {
    return null;
  }
}

// ---- rate limit + audit ----------------------------------------------------------------
export async function overRateLimit(sb: SupabaseClient, userId: string) {
  const since = new Date(Date.now() - 3600_000).toISOString();
  const { count } = await sb
    .from("face_searches")
    .select("id", { count: "exact", head: true })
    .eq("profile_id", userId)
    .gte("created_at", since);
  return (count ?? 0) >= SEARCHES_PER_HOUR;
}

export async function audit(
  sb: SupabaseClient,
  userId: string,
  scope: Scope,
  kind: "selfie" | "refine",
  selfies: number,
  results: number
) {
  await sb
    .from("face_searches")
    .insert({ profile_id: userId, scope_type: scope.type, scope_id: scope.id, kind, selfies, results });
}

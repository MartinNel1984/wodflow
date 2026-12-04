// Builds / refreshes the face index behind "Find my photos".
//
// For every hub_photos row that is not yet in photo_face_index: download the image, ask the GPU
// face API (CT 118, RTX 3060) for its faces + fingerprints, store them in photo_faces. Safe to
// rerun any time (incremental), and photos that share one stored image (same image_url, e.g. an
// event linked to a photo uploaded for another) are processed once and fanned out.
//
// Runs on LXC 114 next to the app (systemd timer, see deploy/face-index.*), env from
// /opt/wodflow/.env.production:
//   NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, FACE_API_URL, FACE_API_KEY
// Usage: node --env-file=.env.production scripts/build-face-index.mjs [--limit N] [--reindex]
import { createClient } from "@supabase/supabase-js";

const MODEL = "buffalo_l-v1";
const MIN_SCORE = 0.5; // detector confidence
const MIN_FACE_PX = 28; // ignore specks in the crowd, they only add noise
const CONCURRENCY = 3;

const args = process.argv.slice(2);
const limit = args.includes("--limit") ? Number(args[args.indexOf("--limit") + 1]) : Infinity;
const reindex = args.includes("--reindex");

for (const k of ["NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "FACE_API_URL", "FACE_API_KEY"]) {
  if (!process.env[k]) {
    console.error(`Missing env ${k}`);
    process.exit(1);
  }
}
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false },
});

async function all(table, select, filter) {
  const rows = [];
  for (let from = 0; ; from += 1000) {
    let q = sb.from(table).select(select).range(from, from + 999);
    if (filter) q = filter(q);
    const { data, error } = await q;
    if (error) throw new Error(`${table}: ${error.message}`);
    rows.push(...data);
    if (data.length < 1000) break;
  }
  return rows;
}

async function detect(url) {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const img = await fetch(url);
      if (!img.ok) throw new Error(`image ${img.status}`);
      const blob = await img.blob();
      const form = new FormData();
      form.append("file", blob, "photo.jpg");
      const r = await fetch(`${process.env.FACE_API_URL}/v1/face/detect`, {
        method: "POST",
        headers: { Authorization: `Bearer ${process.env.FACE_API_KEY}` },
        body: form,
      });
      if (!r.ok) throw new Error(`face api ${r.status}`);
      return await r.json();
    } catch (e) {
      if (attempt === 3) throw e;
      await new Promise((res) => setTimeout(res, 1500 * attempt));
    }
  }
}

const photos = await all("hub_photos", "id, image_url");
const done = reindex ? new Set() : new Set((await all("photo_face_index", "photo_id")).map((r) => r.photo_id));
const byUrl = new Map();
for (const p of photos) {
  if (done.has(p.id)) continue;
  if (!byUrl.has(p.image_url)) byUrl.set(p.image_url, []);
  byUrl.get(p.image_url).push(p.id);
}
const todo = [...byUrl.entries()].slice(0, limit);
console.log(`${photos.length} photos, ${done.size} already indexed, ${todo.length} images to process`);

let n = 0, faces = 0, failed = 0;
const t0 = Date.now();

async function work([url, ids]) {
  try {
    const res = await detect(url);
    const keep = res.faces.filter(
      (f) => f.score >= MIN_SCORE && Math.min(f.bbox[2] - f.bbox[0], f.bbox[3] - f.bbox[1]) >= MIN_FACE_PX
    );
    if (reindex) await sb.from("photo_faces").delete().in("photo_id", ids);
    if (keep.length) {
      const rows = ids.flatMap((photo_id) =>
        keep.map((f) => ({
          photo_id,
          embedding: `[${f.embedding.join(",")}]`,
          bbox: f.bbox,
          det_score: f.score,
        }))
      );
      const { error } = await sb.from("photo_faces").insert(rows);
      if (error) throw new Error(error.message);
    }
    const { error } = await sb
      .from("photo_face_index")
      .upsert(ids.map((photo_id) => ({ photo_id, face_count: keep.length, model: MODEL })));
    if (error) throw new Error(error.message);
    faces += keep.length;
  } catch (e) {
    failed++;
    console.error(`FAILED ${url}: ${e.message}`);
  }
  if (++n % 100 === 0 || n === todo.length) {
    const s = ((Date.now() - t0) / 1000).toFixed(0);
    console.log(`${n}/${todo.length} images, ${faces} faces, ${failed} failed, ${s}s`);
  }
}

const queue = [...todo];
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    while (queue.length) await work(queue.shift());
  })
);
console.log(`Done: ${n - failed} ok, ${failed} failed, ${faces} faces, ${((Date.now() - t0) / 1000).toFixed(0)}s`);
process.exit(failed ? 2 : 0);

import { requireOrganizer } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/service";

const LABEL: Record<string, string> = {
  found_all: "Found all my photos",
  missed_some: "Missed some",
  wrong_people: "Showed wrong people",
};

export default async function PhotoFeedbackPage() {
  await requireOrganizer();
  const svc = createServiceClient();

  const [{ data: feedback }, { count: searches }, { data: events }, { data: hist }] = await Promise.all([
    svc
      .from("face_feedback")
      .select("id, profile_id, scope_type, scope_id, rating, comment, results, created_at")
      .order("created_at", { ascending: false })
      .limit(200),
    svc.from("face_searches").select("id", { count: "exact", head: true }).eq("kind", "selfie"),
    svc.from("events").select("id, name"),
    svc.from("historical_events").select("id, name"),
  ]);

  const names = new Map<string, string>([...(events ?? []), ...(hist ?? [])].map((e) => [e.id, e.name]));
  const ids = [...new Set((feedback ?? []).map((f) => f.profile_id).filter(Boolean))] as string[];
  const { data: profiles } = ids.length ? await svc.from("profiles").select("id, full_name").in("id", ids) : { data: [] };
  const who = new Map((profiles ?? []).map((p) => [p.id, p.full_name]));

  const rows = feedback ?? [];
  const count = (r: string) => rows.filter((f) => f.rating === r).length;

  return (
    <div className="max-w-4xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-semibold">Photo search feedback</h1>
        <p className="text-ink/60 text-sm mt-1">
          What athletes and coaches said after using Find my photos. {searches ?? 0} selfie searches so far.
        </p>
      </div>

      <div className="grid grid-cols-3 gap-3">
        {Object.keys(LABEL).map((r) => (
          <div key={r} className="bg-white border-2 border-ink rounded-xl p-4 text-center">
            <p className="font-data text-3xl font-bold">{count(r)}</p>
            <p className="text-sm text-ink/70 mt-1">{LABEL[r]}</p>
          </div>
        ))}
      </div>

      {rows.length === 0 ? (
        <p className="text-ink/60 text-sm">No feedback yet.</p>
      ) : (
        <ul className="space-y-2">
          {rows.map((f) => (
            <li key={f.id} className="bg-white border border-ink/15 rounded-xl p-3 text-sm">
              <div className="flex flex-wrap justify-between gap-2">
                <span className="font-semibold">{LABEL[f.rating]}</span>
                <span className="text-ink/50">
                  {who.get(f.profile_id ?? "") ?? "Unknown"} · {names.get(f.scope_id) ?? "Event"} · {f.results} photos shown ·{" "}
                  {new Date(f.created_at).toLocaleString("en-ZA", { dateStyle: "medium", timeStyle: "short" })}
                </span>
              </div>
              {f.comment && <p className="mt-1 text-ink/80">{f.comment}</p>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

"use client";

import { useEffect, useRef, useState } from "react";
import { Camera, Plus, X, Check } from "lucide-react";

// Phones: the native camera (front) opens straight from the file input. Laptops: live webcam preview in the page.
const isTouchDevice = () => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches;

type Found = {
  id: string;
  image_url: string;
  caption: string | null;
  score: number;
  tier: "strong" | "maybe";
  faceId: number;
};
type Verdict = "yes" | "no";
type Step = "closed" | "selfie" | "searching" | "results";

const STEPS = [
  ["Reading your face…", "Your selfie is only used for this search."],
  ["Searching the photos…", "Looking at every face in the event."],
  ["Almost there…", "Deleting your selfie."],
];

// Shrinks the selfie in the browser before upload (phone cameras produce 5-10 MB files).
async function shrink(file: File): Promise<Blob> {
  const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
  const scale = Math.min(1, 1280 / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  return await new Promise((res, rej) => canvas.toBlob((b) => (b ? res(b) : rej(new Error("encode"))), "image/jpeg", 0.88));
}

export function FindMyPhotos({ type, id, eventName, total }: { type: "event" | "historical"; id: string; eventName: string; total: number }) {
  const [step, setStep] = useState<Step>("closed");
  const [selfies, setSelfies] = useState<{ blob: Blob; url: string }[]>([]);
  const [consent, setConsent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [phase, setPhase] = useState(0);
  const [photos, setPhotos] = useState<Found[]>([]);
  const [token, setToken] = useState("");
  const [verdicts, setVerdicts] = useState<Record<string, Verdict>>({});
  const [refining, setRefining] = useState(false);
  const [viewing, setViewing] = useState<Found | null>(null);
  const [zipping, setZipping] = useState(false);
  const [rating, setRating] = useState<"found_all" | "missed_some" | "wrong_people" | null>(null);
  const [note, setNote] = useState("");
  const [feedbackSent, setFeedbackSent] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const galleryRef = useRef<HTMLInputElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [webcam, setWebcam] = useState(false);
  const refineTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Lock page scroll behind the full-screen panel.
  useEffect(() => {
    if (step === "closed") return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prev;
    };
  }, [step]);

  useEffect(() => () => streamRef.current?.getTracks().forEach((t) => t.stop()), []);

  async function sendFeedback() {
    if (!rating) return;
    setFeedbackSent(true); // optimistic: feedback is never worth blocking the athlete on
    await fetch("/api/photos/find/feedback", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, id, rating, comment: note, results: photos.length }),
    }).catch(() => {});
  }

  function close() {
    stopWebcam();
    setRating(null);
    setNote("");
    setFeedbackSent(false);
    selfies.forEach((s) => URL.revokeObjectURL(s.url));
    setSelfies([]);
    setConsent(false);
    setError(null);
    setPhotos([]);
    setVerdicts({});
    setStep("closed");
  }

  function stopWebcam() {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setWebcam(false);
  }

  async function takeSelfie() {
    if (isTouchDevice() || !navigator.mediaDevices?.getUserMedia) {
      fileRef.current?.click();
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "user", width: { ideal: 1280 } }, audio: false });
      streamRef.current = stream;
      setWebcam(true);
      requestAnimationFrame(() => {
        if (videoRef.current) videoRef.current.srcObject = stream;
      });
    } catch {
      setError("We could not open the camera. Allow camera access, or choose a photo instead.");
      galleryRef.current?.click();
    }
  }

  function snap() {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return;
    const canvas = document.createElement("canvas");
    canvas.width = v.videoWidth;
    canvas.height = v.videoHeight;
    const ctx = canvas.getContext("2d")!;
    ctx.translate(canvas.width, 0);
    ctx.scale(-1, 1); // preview is mirrored; save it the right way round
    ctx.drawImage(v, 0, 0);
    canvas.toBlob(
      (b) => {
        if (b) setSelfies((cur) => [...cur, { blob: b, url: URL.createObjectURL(b) }].slice(0, 3));
        stopWebcam();
      },
      "image/jpeg",
      0.9
    );
  }

  async function addSelfie(file: File | undefined) {
    if (!file) return;
    try {
      const blob = await shrink(file);
      setSelfies((cur) => [...cur, { blob, url: URL.createObjectURL(blob) }].slice(0, 3));
      setError(null);
    } catch {
      setError("We could not read that photo. Try another one.");
    }
  }

  async function search() {
    setStep("searching");
    setPhase(0);
    const timers = [setTimeout(() => setPhase(1), 1100), setTimeout(() => setPhase(2), 2400)];
    const form = new FormData();
    form.set("type", type);
    form.set("id", id);
    selfies.forEach((s, i) => form.append("selfie", s.blob, `selfie-${i}.jpg`));
    try {
      const res = await fetch("/api/photos/find", { method: "POST", body: form });
      const data = await res.json().catch(() => ({}));
      await new Promise((r) => setTimeout(r, 1500)); // let the progress lines be read
      if (!res.ok) {
        setError(data.error ?? "Something went wrong. Please try again.");
        setStep("selfie");
        return;
      }
      selfies.forEach((s) => URL.revokeObjectURL(s.url));
      setSelfies([]);
      setPhotos(data.photos);
      setToken(data.token);
      setVerdicts({});
      setRating(null);
      setNote("");
      setFeedbackSent(false);
      setStep("results");
    } catch {
      setError("Photo search is taking a break. Please try again soon.");
      setStep("selfie");
    } finally {
      timers.forEach(clearTimeout);
    }
  }

  function setVerdict(photo: Found, v: Verdict) {
    const next = { ...verdicts };
    if (next[photo.id] === v) delete next[photo.id];
    else next[photo.id] = v;
    setVerdicts(next);
    if (v === "yes" && next[photo.id] === "yes") scheduleRefine(next);
  }

  // After a few "that's me" taps, search again from the confirmed faces (no selfie needed).
  function scheduleRefine(v: Record<string, Verdict>) {
    if (refineTimer.current) clearTimeout(refineTimer.current);
    refineTimer.current = setTimeout(async () => {
      const faceIds = photos.filter((p) => v[p.id] === "yes").map((p) => p.faceId).slice(0, 10);
      if (!faceIds.length) return;
      setRefining(true);
      try {
        const res = await fetch("/api/photos/find/refine", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type, id, token, faceIds }),
        });
        if (res.ok) {
          const data = await res.json();
          const rejected = new Set(Object.entries(v).filter(([, x]) => x === "no").map(([k]) => k));
          setPhotos((data.photos as Found[]).filter((p) => !rejected.has(p.id)));
          setToken(data.token);
        }
      } finally {
        setRefining(false);
      }
    }, 700);
  }

  async function downloadAll() {
    const mine = photos.filter((p) => p.tier === "strong" && verdicts[p.id] !== "no" || verdicts[p.id] === "yes");
    if (!mine.length) return;
    setZipping(true);
    try {
      const { zipSync } = await import("fflate");
      const files: Record<string, Uint8Array> = {};
      for (const [i, p] of mine.entries()) {
        const r = await fetch(`/api/photos/${p.id}/download`);
        if (r.ok) files[`${eventName.replace(/[^a-z0-9]+/gi, "-")}-${String(i + 1).padStart(2, "0")}.jpg`] = new Uint8Array(await r.arrayBuffer());
      }
      const zip = zipSync(files, { level: 0 });
      const url = URL.createObjectURL(new Blob([zip.buffer as ArrayBuffer], { type: "application/zip" }));
      const a = document.createElement("a");
      a.href = url;
      a.download = `my-${eventName.replace(/[^a-z0-9]+/gi, "-")}-photos.zip`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } finally {
      setZipping(false);
    }
  }

  const visible = photos.filter((p) => verdicts[p.id] !== "no");
  const strong = visible.filter((p) => p.tier === "strong" || verdicts[p.id] === "yes");
  const maybe = visible.filter((p) => !(p.tier === "strong" || verdicts[p.id] === "yes"));

  return (
    <>
      <button
        type="button"
        onClick={() => setStep("selfie")}
        className="flex w-full items-center gap-4 rounded-2xl border border-[#00aeef]/50 bg-gradient-to-br from-[#3552a4] to-[#2e3192] px-5 py-4 text-left text-white shadow-lg hover-lift"
      >
        <span className="grid h-11 w-11 flex-none place-items-center rounded-full bg-[#00aeef] text-[#0a0b10]">
          <Camera size={22} />
        </span>
        <span>
          <span className="rumble-display block text-xl uppercase tracking-wide">Find my photos</span>
          <span className="text-sm text-white/90">Take a selfie and we will search all {total.toLocaleString()} photos</span>
        </span>
      </button>

      {step !== "closed" && (
        <div className="fixed inset-0 z-50 overflow-y-auto bg-[#14161f] text-paper">
          <div className="mx-auto max-w-md px-4 pb-24 pt-5">
            <button type="button" onClick={close} className="mb-4 text-sm font-semibold text-paper/60">
              ← Back to photos
            </button>

            {step === "selfie" && (
              <div>
                <h1 className="text-3xl text-paper">Find my photos</h1>
                <p className="mt-2 text-sm text-paper/60">
                  {eventName} · {total.toLocaleString()} photos. Add a selfie and we will find you.
                </p>

                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  capture="user"
                  className="hidden"
                  onChange={(e) => {
                    addSelfie(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                <input
                  ref={galleryRef}
                  type="file"
                  accept="image/*"
                  className="hidden"
                  onChange={(e) => {
                    addSelfie(e.target.files?.[0]);
                    e.target.value = "";
                  }}
                />
                {webcam && (
                  <div className="mb-4 overflow-hidden rounded-2xl border border-paper/15">
                    <video ref={videoRef} autoPlay playsInline muted className="aspect-[4/3] w-full -scale-x-100 bg-black object-cover" />
                    <div className="flex gap-2 p-2">
                      <button type="button" onClick={snap} className="flex-1 rounded-xl bg-accent py-3 font-bold text-[#0a0b10]">
                        Take photo
                      </button>
                      <button type="button" onClick={stopWebcam} className="rounded-xl border border-paper/20 px-4 font-bold">
                        Cancel
                      </button>
                    </div>
                  </div>
                )}
                <div className="my-4 grid grid-cols-3 gap-2.5">
                  {[0, 1, 2].map((i) =>
                    selfies[i] ? (
                      <div key={i} className="relative aspect-[3/4] overflow-hidden rounded-2xl">
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={selfies[i].url} alt="" className="h-full w-full object-cover" />
                        <button
                          type="button"
                          aria-label="Remove selfie"
                          onClick={() => {
                            URL.revokeObjectURL(selfies[i].url);
                            setSelfies((c) => c.filter((_, j) => j !== i));
                          }}
                          className="absolute right-1.5 top-1.5 grid h-6 w-6 place-items-center rounded-full bg-black/65"
                        >
                          <X size={14} />
                        </button>
                      </div>
                    ) : (
                      <button
                        key={i}
                        type="button"
                        disabled={i !== selfies.length}
                        onClick={takeSelfie}
                        className={`grid aspect-[3/4] place-items-center rounded-2xl border-2 border-dashed px-1 text-center text-xs ${
                          i === selfies.length ? "border-accent text-paper" : "border-paper/25 text-paper/40"
                        }`}
                      >
                        <span>
                          <span className="mb-1 flex justify-center">{i === 0 ? <Camera size={24} /> : <Plus size={22} />}</span>
                          {i === 0 ? "Take selfie" : i === 1 ? "Add another (optional)" : "One more (optional)"}
                        </span>
                      </button>
                    )
                  )}
                </div>
                <button type="button" onClick={() => galleryRef.current?.click()} className="mb-3 text-xs font-semibold text-paper/60 underline">
                  Choose a photo from my gallery instead
                </button>
                <p className="text-xs leading-relaxed text-paper/60">
                  Face the camera in good light, no sunglasses or cap, and only you in the photo. Add a second and third from a
                  different angle and we will find a lot more of you.
                </p>

                <label className="my-4 flex cursor-pointer items-start gap-3 rounded-2xl border border-paper/15 bg-paper/5 p-3.5 text-sm leading-snug">
                  <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} className="sr-only" />
                  <span
                    className={`mt-0.5 grid h-5 w-5 flex-none place-items-center rounded-md border-2 ${
                      consent ? "border-accent bg-accent text-[#0a0b10]" : "border-paper/50"
                    }`}
                  >
                    {consent && <Check size={14} strokeWidth={3.5} />}
                  </span>
                  <span>
                    I agree that Wodflow may use my selfie only to find my photos. It is deleted as soon as the search is done and
                    is never stored.
                  </span>
                </label>

                {error && <p role="alert" className="mb-3 rounded-xl bg-accent/15 p-3 text-sm text-paper">{error}</p>}

                <button
                  type="button"
                  disabled={!selfies.length || !consent}
                  onClick={search}
                  className="w-full rounded-2xl bg-accent py-3.5 font-bold text-[#0a0b10] transition-opacity disabled:opacity-35"
                >
                  Find my photos
                </button>
                <p className="mt-4 text-center text-xs text-paper/50">
                  Do not want to show up in photo search? Tell the event organizer and we will take your photos out.
                </p>
              </div>
            )}

            {step === "searching" && (
              <div className="pt-16 text-center">
                {selfies[0] && (
                  <div className="scan-ring mx-auto mb-7 h-48 w-48 overflow-hidden rounded-full border-2 border-accent">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={selfies[0].url} alt="" className="h-full w-full object-cover" />
                  </div>
                )}
                <h2 className="text-paper">{STEPS[phase][0]}</h2>
                <p className="mt-2 text-sm text-paper/60">{STEPS[phase][1]}</p>
              </div>
            )}

            {step === "results" && (
              <div>
                <div className="text-xs uppercase tracking-[0.14em] text-paper/60">{eventName}</div>
                <h1 className="mt-1 text-3xl text-paper">
                  {strong.length + maybe.length === 0 ? (
                    "No photos found"
                  ) : (
                    <>
                      We found <span className="text-accent">{strong.length + maybe.length}</span> photos of you
                    </>
                  )}
                </h1>
                {strong.length + maybe.length === 0 ? (
                  <p className="mt-3 text-sm text-paper/70">
                    Try again with a clearer selfie (face the camera, good light), or add a second selfie from another angle.
                  </p>
                ) : (
                  <p className="mt-2 text-sm text-paper/60">
                    Tap ✓ on the ones that are you and ✕ on the ones that are not. {refining && "Finding more like them…"}
                  </p>
                )}

                {strong.length > 0 && (
                  <Section title="Looks like you" count={strong.length}>
                    {strong.map((p) => (
                      <Card key={p.id} p={p} v={verdicts[p.id]} onVerdict={setVerdict} onOpen={setViewing} label="STRONG" />
                    ))}
                  </Section>
                )}
                {maybe.length > 0 && (
                  <Section title="Might be you" count={maybe.length} muted>
                    {maybe.map((p) => (
                      <Card key={p.id} p={p} v={verdicts[p.id]} onVerdict={setVerdict} onOpen={setViewing} label="POSSIBLE" />
                    ))}
                  </Section>
                )}

                <div className="mt-8 rounded-2xl border border-paper/15 bg-paper/5 p-4">
                  {feedbackSent ? (
                    <p className="text-sm text-paper/80">Thank you! Your feedback helps us make photo search better.</p>
                  ) : (
                    <>
                      <p className="mb-2.5 text-sm font-semibold">How did we do?</p>
                      <div className="flex flex-col gap-2">
                        {(
                          [
                            ["found_all", "Found all my photos"],
                            ["missed_some", "Missed some of my photos"],
                            ["wrong_people", "Showed photos of other people"],
                          ] as const
                        ).map(([key, label]) => (
                          <button
                            key={key}
                            type="button"
                            onClick={() => setRating(key)}
                            className={`rounded-xl border px-3 py-2.5 text-left text-sm font-semibold ${
                              rating === key ? "border-accent bg-accent text-[#0a0b10]" : "border-paper/20"
                            }`}
                          >
                            {label}
                          </button>
                        ))}
                      </div>
                      {rating && (
                        <>
                          <textarea
                            value={note}
                            onChange={(e) => setNote(e.target.value.slice(0, 500))}
                            rows={2}
                            placeholder="Anything else? (optional)"
                            className="mt-2.5 w-full rounded-xl border border-paper/20 bg-transparent p-2.5 text-sm placeholder:text-paper/40"
                          />
                          <button type="button" onClick={sendFeedback} className="mt-2 w-full rounded-xl bg-accent py-2.5 text-sm font-bold text-[#0a0b10]">
                            Send feedback
                          </button>
                        </>
                      )}
                    </>
                  )}
                </div>

                <div className="mt-6 space-y-2.5">
                  {strong.length > 0 && (
                    <button
                      type="button"
                      onClick={downloadAll}
                      disabled={zipping}
                      className="w-full rounded-2xl bg-accent py-3.5 font-bold text-[#0a0b10] disabled:opacity-60"
                    >
                      {zipping ? "Preparing your zip…" : `Download all ${strong.length} as a zip`}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setPhotos([]);
                      setStep("selfie");
                    }}
                    className="w-full rounded-2xl border border-paper/20 py-3.5 font-bold"
                  >
                    Search with a different selfie
                  </button>
                </div>
              </div>
            )}
          </div>

          {viewing && (
            <div
              className="fixed inset-0 z-[60] flex flex-col items-center justify-center bg-black/92 p-5"
              onClick={() => setViewing(null)}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={viewing.image_url} alt={viewing.caption ?? ""} className="max-h-[72vh] max-w-full rounded-lg" />
              <div className="mt-4 flex gap-2.5" onClick={(e) => e.stopPropagation()}>
                <a href={`/api/photos/${viewing.id}/download`} className="rounded-2xl bg-accent px-5 py-3 font-bold text-[#0a0b10]">
                  Download
                </a>
                <button type="button" onClick={() => setViewing(null)} className="rounded-2xl border border-paper/25 px-5 py-3 font-bold">
                  Close
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function Section({ title, count, muted, children }: { title: string; count: number; muted?: boolean; children: React.ReactNode }) {
  return (
    <section className="mt-6">
      <div className="mb-2.5 flex items-baseline justify-between">
        <h2 className="text-paper">{title}</h2>
        <span className={`rounded-full px-2 py-1 text-[11px] uppercase tracking-wider ${muted ? "bg-paper/10 text-paper/60" : "bg-accent/15 text-accent"}`}>
          {count} photos
        </span>
      </div>
      <div className="grid grid-cols-2 gap-2">{children}</div>
    </section>
  );
}

function Card({
  p,
  v,
  onVerdict,
  onOpen,
  label,
}: {
  p: Found;
  v: Verdict | undefined;
  onVerdict: (p: Found, v: Verdict) => void;
  onOpen: (p: Found) => void;
  label: string;
}) {
  return (
    <div className="relative aspect-[4/5] overflow-hidden rounded-xl bg-paper/10">
      <button type="button" onClick={() => onOpen(p)} className="absolute inset-0" aria-label="Open photo">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={p.image_url} alt={p.caption ?? ""} loading="lazy" className="h-full w-full object-cover" />
      </button>
      <span className="font-data absolute left-2 top-2 rounded bg-black/65 px-1.5 py-0.5 text-[10px] font-bold tracking-wide">{label}</span>
      <div className="absolute inset-x-0 bottom-0 flex gap-1.5 bg-gradient-to-t from-black/80 to-transparent p-1.5 pt-6">
        <button
          type="button"
          onClick={() => onVerdict(p, "yes")}
          className={`flex-1 rounded-lg py-2 text-xs font-bold backdrop-blur ${v === "yes" ? "bg-accent text-[#0a0b10]" : "bg-white/20 text-white"}`}
        >
          ✓ Me
        </button>
        <button
          type="button"
          onClick={() => onVerdict(p, "no")}
          className="flex-1 rounded-lg bg-white/20 py-2 text-xs font-bold text-white backdrop-blur"
        >
          ✕ Not me
        </button>
      </div>
    </div>
  );
}

# Find my photos (selfie photo search)

Athletes open Photos, tap **Find my photos**, add 1-3 selfies, tick the consent box, and get their photos from the event.

How it works
- **GPU face API** (`gpu-server/face_api.py`) runs on CT 118 (Optimus, RTX 3060): `POST /v1/face/detect` returns faces + 512-d ArcFace fingerprints. Systemd `gpu-face`, port 8004, key name `wodflow` (service `face`), venv `/opt/face`, model dropped from VRAM after 30 s idle. LAN only (CT 118 IP allow-list; LXC 114 is on it).
- **Index**: `scripts/build-face-index.mjs` (LXC 114 timer `wodflow-face-index.timer`, every 15 min, incremental) stores fingerprints in `photo_faces` (pgvector). Tables are service-role only (migration-094). `hub_photos.hide_from_face_search` removes a photo from results.
- **Search**: `POST /api/photos/find` (selfies in memory only, login + 40/hour per user, audited in `face_searches`) and `/api/photos/find/refine` ("That's me" taps; signed token so only faces from the user's own results can be used).
- Thresholds in `lib/faceSearch.ts`: 0.35 = "Looks like you", 0.25-0.35 = "Might be you".
- Env on LXC 114 (`/opt/wodflow/.env.production`): `FACE_API_URL`, `FACE_API_KEY`, `FACE_SEARCH_ENABLED=1` (the button only shows for events with >=80% of photos indexed).
- Not available on the Cloudflare Worker fallback (needs the GPU).

Reindex everything: `node --env-file=.env.production scripts/build-face-index.mjs --reindex` on LXC 114.

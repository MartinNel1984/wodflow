-- Find-my-photos: face fingerprints for event photos + search audit.
-- Fingerprints are produced offline by the GPU face API (scripts/build-face-index.mjs).
-- Selfies are NEVER stored: the search route embeds them in memory and discards them.
-- Every table here is service-role only (RLS on, no policies, grants revoked): athletes
-- can only reach it through /api/photos/find, which is login-gated, rate-limited and audited.

create extension if not exists vector with schema extensions;

alter table public.hub_photos
  add column if not exists hide_from_face_search boolean not null default false;

create table if not exists public.photo_faces (
  id bigint generated always as identity primary key,
  photo_id uuid not null references public.hub_photos(id) on delete cascade,
  embedding extensions.vector(512) not null,
  bbox real[] not null,
  det_score real not null,
  created_at timestamptz not null default now()
);
create index if not exists photo_faces_photo_idx on public.photo_faces (photo_id);
create index if not exists photo_faces_embedding_idx
  on public.photo_faces using hnsw (embedding extensions.vector_cosine_ops);

-- One row per photo the indexer has processed (including photos with no faces), so reruns
-- only touch new photos.
create table if not exists public.photo_face_index (
  photo_id uuid primary key references public.hub_photos(id) on delete cascade,
  face_count int not null,
  model text not null,
  indexed_at timestamptz not null default now()
);

-- Audit + rate-limit source. Holds no biometric data, only that a search happened.
create table if not exists public.face_searches (
  id bigint generated always as identity primary key,
  profile_id uuid references auth.users(id) on delete set null,
  scope_type text not null check (scope_type in ('event', 'historical')),
  scope_id uuid not null,
  kind text not null check (kind in ('selfie', 'refine')),
  selfies int not null default 0,
  results int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists face_searches_profile_time_idx on public.face_searches (profile_id, created_at desc);

alter table public.photo_faces enable row level security;
alter table public.photo_face_index enable row level security;
alter table public.face_searches enable row level security;
revoke all on public.photo_faces, public.photo_face_index, public.face_searches from anon, authenticated;

-- Best-matching face per photo for one query fingerprint, within one event.
create or replace function public.match_photo_faces(
  q extensions.vector(512), p_event uuid, p_hist uuid, p_min real
) returns table (photo_id uuid, face_id bigint, sim real)
language sql stable
set search_path = public, extensions
as $$
  select distinct on (pf.photo_id) pf.photo_id, pf.id, (1 - (pf.embedding <=> q))::real as sim
  from public.photo_faces pf
  join public.hub_photos hp on hp.id = pf.photo_id
  where not hp.hide_from_face_search
    and ((p_event is not null and hp.event_id = p_event)
      or (p_hist is not null and hp.historical_event_id = p_hist))
    and (1 - (pf.embedding <=> q)) >= p_min
  order by pf.photo_id, pf.embedding <=> q;
$$;
revoke all on function public.match_photo_faces(extensions.vector, uuid, uuid, real) from public, anon, authenticated;
grant execute on function public.match_photo_faces(extensions.vector, uuid, uuid, real) to service_role;

-- Find-my-photos feedback from athletes/coaches ("How did we do?"). Service-role only; written by
-- /api/photos/find/feedback, read on the organizer page /photo-feedback. No biometric data.
create table if not exists public.face_feedback (
  id bigint generated always as identity primary key,
  profile_id uuid references auth.users(id) on delete set null,
  scope_type text not null check (scope_type in ('event', 'historical')),
  scope_id uuid not null,
  rating text not null check (rating in ('found_all', 'missed_some', 'wrong_people')),
  comment text check (comment is null or char_length(comment) <= 500),
  results int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists face_feedback_created_idx on public.face_feedback (created_at desc);
alter table public.face_feedback enable row level security;
revoke all on public.face_feedback from anon, authenticated;

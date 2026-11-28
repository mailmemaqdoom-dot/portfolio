-- 0009_publishing.sql  (PREPARED - NOT APPLIED. Requires separate approval before running in production.)
-- Publishing history for the portfolio CMS.
--
-- Each row is one step in the publishing workflow for one exact content version:
--   requested -> committed -> verified        (normal path)
--   requested -> failed                       (commit refused, or the live page did not match in time)
--   verified  -> rolled_back                  (a later rollback restored an earlier verified version)
-- Only the publish Edge Function (service role) writes rows. Admins can read history; nobody else can see it.
--
-- Content states, kept distinct on purpose:
--   saved     = the CMS rows (hero, sections, site_settings, career_roles) as last edited
--   approved  = a publish request whose content_sha256 and html_sha256 the admin confirmed
--   published = a row that reached 'verified' (the live page matched the expected HTML)

create table if not exists public.publish_events (
  id bigint generated always as identity primary key,
  action text not null check (action in ('publish', 'rollback')),
  status text not null check (status in ('requested', 'committed', 'verified', 'failed', 'rolled_back')),
  content_sha256 text not null check (content_sha256 ~ '^[a-f0-9]{64}$'),
  html_sha256 text not null check (html_sha256 ~ '^[a-f0-9]{64}$'),
  -- Repository path -> sha256 of every image copied with this version. Empty when the version has no images.
  assets_sha256 jsonb not null default '{}'::jsonb,
  commit_sha text check (commit_sha is null or commit_sha ~ '^[a-f0-9]{40}$'),
  previous_commit_sha text check (previous_commit_sha is null or previous_commit_sha ~ '^[a-f0-9]{40}$'),
  -- Admin who confirmed the request. Null only for rows created by the service role itself.
  approved_by uuid,
  message text check (message is null or char_length(message) <= 300),
  error text check (error is null or char_length(error) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create index if not exists publish_events_created_idx on public.publish_events (created_at desc);
create index if not exists publish_events_verified_idx on public.publish_events (status, created_at desc) where status = 'verified';

alter table public.publish_events enable row level security;

drop policy if exists publish_events_admin_read on public.publish_events;
create policy publish_events_admin_read on public.publish_events
  for select to authenticated
  using ((select public.is_admin()));

-- No insert, update or delete policy for anyone except the service role (which bypasses RLS).
revoke all on public.publish_events from anon, authenticated;
grant select on public.publish_events to authenticated;

comment on table public.publish_events is 'Publishing history. Written only by the publish Edge Function.';

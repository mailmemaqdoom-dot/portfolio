-- 0008_analytics_geo.sql  (PREPARED - NOT APPLIED. Requires separate approval before running in production.)
-- Purpose: store a two-letter country code with each analytics event, and add a report for
-- Geographic Insights. No IP address, no city, no coordinates are stored.
--
-- Changes:
--   1. analytics_events.country: ISO 3166-1 alpha-2 code from Cloudflare, or NULL when unknown.
--      Existing rows keep NULL and are reported as "Unknown". Nothing is back-filled or invented.
--   2. analytics_geo(from, to): admin-only report (security invoker, so the existing admin-only
--      RLS on analytics_events applies). Same range rules and definitions as analytics_summary:
--      visits = page views; unique visitors = distinct (day, daily visitor hash).
--
-- Not changed: RLS policies, grants on existing functions, retention job, single-admin rules.

alter table public.analytics_events
  add column if not exists country char(2)
  check (country is null or country ~ '^[A-Z]{2}$');

create index if not exists analytics_events_occurred_country_idx
  on public.analytics_events (occurred_at, country);

create or replace function public.analytics_geo(p_from date, p_to date)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  result jsonb;
begin
  if not (select public.is_admin()) then
    raise exception 'not authorised' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or (p_to - p_from) > 732 then
    raise exception 'invalid date range' using errcode = '22023';
  end if;

  with cur as (
    select e.*,
      (e.occurred_at at time zone 'UTC')::date as d,
      coalesce(e.country, 'Unknown') as code
    from public.analytics_events e
    where e.event_type = 'pageview'
      and (e.occurred_at at time zone 'UTC')::date between p_from and p_to
  ),
  totals as (
    select count(*) as visits,
      count(distinct (d, visitor_hash)) as uniques,
      count(distinct country) filter (where country is not null) as countries
    from cur
  )
  select jsonb_build_object(
    'range', jsonb_build_object('from', p_from, 'to', p_to),
    'totals', (select jsonb_build_object('visits', visits, 'uniques', uniques, 'countries_reached', countries) from totals),
    'by_country', (select coalesce(jsonb_agg(x order by x.visits desc, x.code), '[]'::jsonb) from (
        select code, count(*) as visits, count(distinct (d, visitor_hash)) as uniques
        from cur group by code) x),
    'top_pages_by_country', (select coalesce(jsonb_agg(x), '[]'::jsonb) from (
        select code, path, visits from (
          select code, path, count(*) as visits,
            row_number() over (partition by code order by count(*) desc, path) as rn
          from cur group by code, path) r
        where rn <= 3) x),
    'daily_by_country', (select coalesce(jsonb_agg(x order by x.d, x.code), '[]'::jsonb) from (
        select d, code, count(*) as visits
        from cur
        where code in (select code from cur group by code order by count(*) desc, code limit 8)
        group by d, code) x)
  ) into result;
  return result;
end;
$$;

revoke all on function public.analytics_geo(date, date) from public, anon;
grant execute on function public.analytics_geo(date, date) to authenticated;

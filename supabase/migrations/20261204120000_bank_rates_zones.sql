-- bank-rates dispatch follows each bank's own overnight window (ADR-020, scheduler), not Denver's.
-- A slot dispatches while some scraped bank has its 22:00–06:00 local window open and no request
-- in that window yet. Slots run 03–16 UTC: Eastern opens at 02/03, Hawaii closes at 16.
-- Zones and pilot ids mirror STATE_ZONE (scrape/registry.ts) and PILOT_IDS (scrape/banks/pilot.ts);
-- scheduler-zones.test.ts keeps them equal.

-- 22:00 local of the window that contains `at` in `zone`, or null outside 22:00–06:00 local.
create or replace function public.overnight_window_start(at timestamptz, zone text)
returns timestamptz
language sql
stable
set search_path = ''
as $$
  select case
    when extract(hour from at at time zone zone) in (22, 23, 0, 1, 2, 3, 4, 5)
    then ((((at at time zone zone) + interval '2 hours')::date - 1) + time '22:00')
         at time zone zone
  end
$$;

-- IANA zone of a bank's head-office state; null for a territory without one (PR, GU).
create or replace function public.state_time_zone(state text)
returns text
language sql
immutable
set search_path = ''
as $$
  select z.zone from (values
    ('AL', 'America/Chicago'), ('AK', 'America/Anchorage'), ('AZ', 'America/Phoenix'),
    ('AR', 'America/Chicago'), ('CA', 'America/Los_Angeles'), ('CO', 'America/Denver'),
    ('CT', 'America/New_York'), ('DE', 'America/New_York'), ('DC', 'America/New_York'),
    ('FL', 'America/New_York'), ('GA', 'America/New_York'), ('HI', 'Pacific/Honolulu'),
    ('ID', 'America/Boise'), ('IL', 'America/Chicago'), ('IN', 'America/Indiana/Indianapolis'),
    ('IA', 'America/Chicago'), ('KS', 'America/Chicago'), ('KY', 'America/New_York'),
    ('LA', 'America/Chicago'), ('ME', 'America/New_York'), ('MD', 'America/New_York'),
    ('MA', 'America/New_York'), ('MI', 'America/Detroit'), ('MN', 'America/Chicago'),
    ('MS', 'America/Chicago'), ('MO', 'America/Chicago'), ('MT', 'America/Denver'),
    ('NE', 'America/Chicago'), ('NV', 'America/Los_Angeles'), ('NH', 'America/New_York'),
    ('NJ', 'America/New_York'), ('NM', 'America/Denver'), ('NY', 'America/New_York'),
    ('NC', 'America/New_York'), ('ND', 'America/Chicago'), ('OH', 'America/New_York'),
    ('OK', 'America/Chicago'), ('OR', 'America/Los_Angeles'), ('PA', 'America/New_York'),
    ('RI', 'America/New_York'), ('SC', 'America/New_York'), ('SD', 'America/Chicago'),
    ('TN', 'America/Chicago'), ('TX', 'America/Chicago'), ('UT', 'America/Denver'),
    ('VT', 'America/New_York'), ('VA', 'America/New_York'), ('WA', 'America/Los_Angeles'),
    ('WV', 'America/New_York'), ('WI', 'America/Chicago'), ('WY', 'America/Denver')
  ) as z(state, zone)
  where z.state = $1
$$;

create or replace function public.dispatch_bank_rates(file text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- A bank the nightly job scrapes: a pilot code adapter or an approved config. Onboarding writes
  -- `sources` before review, so a proposed bank must not count: it would re-dispatch all night.
  if not exists (
    select 1
    from public.sources s
    join public.institutions i on 'bank:' || i.id = s.id
    join public.dataset_versions v
      on v.id = i.version_id and v.domain = 'institutions' and v.is_current
    cross join lateral (
      select public.overnight_window_start(now(), public.state_time_zone(i.hq_state)) as win
    ) w
    where s.status = 'active' and s.excluded is not true
      and (s.id in ('bank:fdic:57803', 'bank:fdic:27471', 'bank:fdic:58177')
           or exists (select 1 from public.adapter_configs a
                       where 'bank:' || a.institution_id = s.id and a.status = 'active'))
      and w.win is not null
      and not exists (
        select 1 from public.job_runs r
         where r.source_id = s.id and r.started_at >= w.win and r.request_count > 0
      )
  ) then
    return null;
  end if;
  return public.dispatch_workflow(file);
end;
$$;

revoke all on function public.overnight_window_start(timestamptz, text)
  from public, anon, authenticated;
revoke all on function public.state_time_zone(text) from public, anon, authenticated;
revoke all on function public.dispatch_bank_rates(text) from public, anon, authenticated, service_role;

-- Same job name: cron.schedule replaces the 04–12 schedule.
select cron.schedule(
  'dispatch-bank-rates',
  '5,35 3-16 * * *',
  'select public.dispatch_bank_rates(''ingest-bank-rates.yml'')'
);

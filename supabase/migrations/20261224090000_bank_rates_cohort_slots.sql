-- Use the same source zone for dispatch as the runner. The three built-in
-- pilot adapters use Denver. Proposed configs do not schedule requests.
create or replace function public.dispatch_bank_rates(file text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not exists (
    select 1
    from public.sources s
    join public.institutions i on 'bank:' || i.id = s.id
    join public.dataset_versions v
      on v.id = i.version_id and v.domain = 'institutions' and v.is_current
    left join public.adapter_configs a on a.institution_id = i.id and a.status = 'active'
    join pg_catalog.pg_timezone_names tz on tz.name = case
      when s.id in ('bank:fdic:57803', 'bank:fdic:27471', 'bank:fdic:58177')
        then 'America/Denver'
      else a.config ->> 'timeZone'
    end
    cross join lateral (
      select public.overnight_window_start(now(), tz.name) as win
    ) w
    where s.status = 'active' and s.excluded is not true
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

revoke all on function public.dispatch_bank_rates(text) from public, anon, authenticated, service_role;

select cron.schedule(
  'dispatch-bank-rates',
  '5,35 2-15 * * *',
  'select public.dispatch_bank_rates(''ingest-bank-rates.yml'')'
);

-- The source moved to a new repository (not a rename). pg_cron still calls
-- dispatch_workflow, so the GitHub URL has to follow. Token stays in Vault.

create or replace function public.dispatch_workflow(file text)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  token text;
  request bigint;
begin
  if file !~ '^[a-z0-9-]+\.yml$' then
    raise exception 'dispatch_workflow: bad workflow file';
  end if;
  select decrypted_secret into token
    from vault.decrypted_secrets
   where name = 'github_dispatch_token';
  if token is null or token = '' then
    raise exception 'dispatch_workflow: github_dispatch_token is not in vault';
  end if;
  select net.http_post(
    url := 'https://api.github.com/repos/ViperClaw1/yield-wise/actions/workflows/' || file || '/dispatches',
    body := '{"ref":"main"}'::jsonb,
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || token,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'fa-dispatch',
      'Content-Type', 'application/json'
    ),
    timeout_milliseconds := 10000
  ) into request;
  insert into public.dispatch_log (request_id, workflow) values (request, file);
  return request;
end;
$$;

revoke all on function public.dispatch_workflow(text) from public, anon, authenticated, service_role;

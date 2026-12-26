# Access tokens: Review age and pg_cron dispatch

Checked 2026-12-26 (Yerevan). Tokens are never printed. Scheduler details stay in [scheduler.md](scheduler.md).

## What failed

| Check | Result |
| --- | --- |
| Last scheduled Review age, [51779097756](https://github.com/ViperClaw1/yield-wise/actions/runs/51779097756) (2026-12-25 11:38 UTC) | `GitHub issue failed: 404` |
| Manual Review age, [51848585810](https://github.com/ViperClaw1/yield-wise/actions/runs/51848585810) (2026-12-25 21:11 UTC) | same `404`; `open 26`, `overdue 7` |
| Local `REVIEW_REPO_TOKEN` `GET /repos/ViperClaw1/fin-aggr-review` | `200`, but `X-Accepted-GitHub-Permissions: metadata=read` |
| Same token `GET .../issues` | `200`, `issues=read` (no write) |
| `dispatch_workflow` URL | `repos/ViperClaw1/yield-wise/` |
| Live `select public.dispatch_workflow('review-age.yml')` then harvest | `dispatch_log` request 461, `status_code = 403` |
| Vault `github_dispatch_token` | last updated 2026-12-21 19:55 UTC |
| Actions `REVIEW_REPO_TOKEN` | last updated 2026-12-21 19:38 UTC |
| Actions `GEMINI_API_KEY` | set 2026-12-25 16:14 UTC |
| Local `GEMINI_API_KEY` replay of the EverBank snapshot, model `gemini-4-carbon` | `429`: `limit: 0 input tokens per minute on Free Tier` |
| Nightly GitHub `schedule` runs | still start; they are the backup cron, not `workflow_dispatch` |

`GET` `200` is not enough. Review age posts issue comments. A fine-grained token with Issues read and without Issues write gets `404` on `POST /repos/.../issues/{n}/comments`. The local token in `.env.local` is read-only for issues.

`403` on dispatch means the Vault PAT `fa-dispatch` can see the repository and is refused Actions write. The workflow file name and the live function URL are already `yield-wise`.

## Gemini

The onboard model is `gemini-helium` (ADR-027, 2026-12-26). `gemini-4-carbon` and `gemini-4-neon` are paid-tier only: a key without billing returns `429` and `limit: 0 input tokens per minute on Free Tier`. Helium input and output are free of charge on that tier. Live RPM, TPM and RPD are on the project's AI Studio rate-limit page. Official docs: [Pricing](https://ai.google.dev/gemini-api/docs/pricing), [Rate limits](https://ai.google.dev/gemini-api/docs/rate-limits).

The onboard workflow reads `GEMINI_API_KEY` only. `ANTHROPIC_API_KEY` is unused.

A production onboard of EverBank also needs the bank window 22:00–06:00 America/New_York (07:00–15:00 Yerevan in winter). Outside that window the job fails before writing.

## Fix (owner)

### 1. Review bot token

1. GitHub → Settings → Developer settings → Fine-grained tokens.
2. Token name `fa-review-bot`. Resource owner `ViperClaw1`. Only select repositories → `fin-aggr-review`.
3. Repository permissions: **Issues — Read and write**. Metadata read is added by GitHub.
4. Put the new value in three places:
   - Actions secret `REVIEW_REPO_TOKEN` on `ViperClaw1/yield-wise`
   - local `.env.local` as `REVIEW_REPO_TOKEN` (CLI approve/reject)
   - Vault, if review issues are also opened from the database role:

```sql
select vault.update_secret(id, '<new token>')
from vault.secrets
where name = 'review_repo_token';
```

5. Confirm write, not only read. `GET` `200` with `issues=read` still fails Review age.

```bash
# After export REVIEW_REPO_TOKEN=...
curl -s -D - -o /dev/null -H "Authorization: Bearer $REVIEW_REPO_TOKEN" \
  -H "Accept: application/vnd.github+json" \
  -H "X-GitHub-Api-Version: 2022-11-28" \
  https://api.github.com/repos/ViperClaw1/fin-aggr-review/issues?per_page=1
```

Expect `200` and `X-Accepted-GitHub-Permissions` containing `issues=write`. Then:

```bash
gh workflow run review-age.yml --ref main
```

Expect a green run. `comment_failed` must not appear. Until the token is replaced, a code change can keep `reportScheduleHealth` running after a comment error; it cannot make GitHub accept the comment.

### 2. Dispatch token

1. Fine-grained PAT `fa-dispatch`. Only select repositories → `yield-wise`.
2. Repository permissions: **Actions — Read and write**.
3. If the token value changed, store it in Vault (rotation statement in [scheduler.md](scheduler.md) section 5). Do not put the token in git or in a migration.
4. In the SQL editor as `postgres`:

```sql
select public.dispatch_workflow('review-age.yml');
select public.harvest_dispatches();
select workflow, requested_at, status_code, failed
from dispatch_log
order by requested_at desc
limit 3;
```

Expect `status_code = 204`. Then Actions shows Review age with event `workflow_dispatch`. A later `204` for the same workflow clears `dispatch_failed` on the next Review age run.

| `status_code` | Meaning |
| --- | --- |
| `204` | accepted |
| `401` | token expired, revoked, or wrong |
| `403` | PAT has no Actions write on `yield-wise` |
| `404` | wrong repository URL, missing workflow file, or PAT cannot see the repository |

## Done when

- Review age is green.
- A night of `dispatch_log` rows shows `204`.
- Actions lists scheduled workflows with event `workflow_dispatch`, not only `schedule`.

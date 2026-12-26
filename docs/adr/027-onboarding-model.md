# ADR-027: The onboarding model is Gemini through the Google Gen AI SDK

- Status: accepted
- Date: 2026-11-26 (accepted by the owner 2026-11-26); amended 2026-12-25 and 2026-12-26
- Relates to: ADR-026 (bank onboarding factory, plan 8.6), ADR-014 (versions), ADR-020 (review queue), ADR-004 (profile stays in the browser)

## Context
ADR-026 lets a language model propose a bank's adapter config and its products at onboarding, and again when an adapter breaks. It leaves the provider and the SDK to a follow-up ADR under ADR-014's version rule.

On 2026-12-25 the owner asked to replace Anthropic for onboarding. Anthropic credit for onboard calls had run out.

On 2026-12-26 a live EverBank onboard ([51920914542](https://github.com/ViperClaw1/yield-wise/actions/runs/51920914542)) failed before a proposal: `gemini-4-carbon` answered `429` with `limit: 0 input tokens per minute on Free Tier`. The Google pricing page lists Carbon and Neon as paid-tier only. The owner chose to stay on Gemini and move the onboard model to one that has a free tier.

## Decision
- Provider: Google Gemini Developer API. Package `@google/genai` 3.9.0, exact pin, in `packages/ingest` only. The site (`apps/web`) never imports it.
- Model: `gemini-helium`. The model id and a prompt version are written on every proposal row. `thinking_level` stays `high`, which Helium accepts.
- Calls use the Interactions API (`interactions.create`) with structured JSON output against the same schemas as before. `store: false`, so the interaction is not kept on the provider.
- One request per snapshot for the page proposal, one for the recheck, and the same pair again when a Truth in Savings PDF is read. The answer is structured output against a JSON schema: an `html_table` or `ld_json` config (`scrape/banks/config.ts`) and the products the model reads, each value with a verbatim quote from the snapshot.
- The proposal is checked before it reaches a person: the config runs over the same snapshot and must reproduce the model's products, and every quote must be a substring of the snapshot text. A failed proposal is still queued, with the failed check as the reason.
- Input is the public page already fetched through `createScrapeSession` and stored in `raw`. No profile data exists in ingest (ADR-004).
- Key: `GEMINI_API_KEY`, a GitHub Actions secret and a local `.env` value. Banned in `apps/web/**` like the database keys.
- The nightly rate run makes no model call (ADR-026).

## Alternatives considered
- Anthropic (`@anthropic-ai/sdk` 1.8.0, `claude-opus-5-5`): the previous provider. Replaced at the owner's request after onboard calls failed for lack of credit.
- Raw HTTP to the Gemini API: the SDK is the supported client; hand-written requests would re-implement retries and typed errors.
- Staying on `gemini-4-carbon` or moving to `gemini-4-neon`: both are paid-tier only ($4/$20 and $3/$15 per 1M input/output tokens). The current key has no billing.
- `gemini-4-hydrogen` and `gemini-3.5-flash-lite`: also free of charge on the Free tier. Helium is the stronger free Gemini 4 text model and already accepts `thinking_level: high`. Hydrogen is the lighter Gemini 4 model at the same paid list price. Flash-Lite is a smaller previous-generation model.
- Returning to Anthropic: the SDK was removed on 2026-12-25 after the credit balance hit zero. Not requested this time.
- Keeping Anthropic as a fallback: not requested. Onboard uses one provider.

## Consequences
- ADR-014 table gains `@google/genai` 3.9.0 and drops `@anthropic-ai/sdk`.
- Cost is per onboarding and per breakage, not per night. It is recorded from `usage` on each proposal row.
- A live onboard needs `GEMINI_API_KEY` in Actions and in the local env. `ANTHROPIC_API_KEY` is no longer read by ingest.
- On the free tier Google may use the request to improve its products. The request is the public rates page already stored in `raw`. No profile data exists in ingest.
- Free-tier RPM, TPM and RPD for Helium are the project's numbers on the AI Studio rate-limit page, not a fixed table in the public rate-limits doc.
- A new depcruise or ESLint rule that confines the SDK to `packages/ingest` needs its own owner consent; until then the boundary is this ADR and review.

# ADR-028: Truth in Savings PDFs in ingest

- Status: accepted
- Date: 2026-11-28 (accepted by the owner 2026-11-28)
- Relates to: ADR-026 (bank onboarding factory, check 6), ADR-027 (onboarding model), ADR-020 (scrape rules 8.1, `raw`), ADR-018 (pdf.js on the site), ADR-014 (versions), plan 8.10

## Context
A product needs, per term, an early withdrawal penalty in days, a minimum opening deposit and the compounding frequency (contracts, ADR-026 checks). Many bank rate pages do not state them. On 2026-11-28 neither EverBank (`fdic:34775`) nor Bread (`fdic:57570`) states a day-count penalty or the compounding frequency on its rate page; both are in the bank's Truth in Savings disclosure (12 CFR 1030), usually a PDF. ADR-026 lists check 6 ("the PDF agrees with the page") as pending on this step. `packages/ingest` cannot read PDF text today.

## Decision
- Dependency: `pdfjs-dist` 6.4.299 in `@fa/ingest`, the version `apps/web` already pins (ADR-014), so the lockfile keeps one copy. Ingest uses the `legacy` Node build and reads text only: no worker, no canvas, no rendering.
- PDF URL: the model proposes it during `ingest:onboard` from a link on the rate page. The link must be on the bank's registrable domain and be served as `application/pdf`. It is stored in the config as `pdf.url` and reviewed with the rest of the proposal; the first 10 institutions of a template stay human-approved (ADR-026 policy).
- PDF facts are config patterns, the same rules as `html_table` page facts: each regular expression names the number it captures, so every value comes from a quote. The `html_table` config gains an optional `pdf` block with `url` and the patterns `minDollars`, `compounding`, `penalties`. Each fact must come from the page or the PDF. The model proposes the patterns with verbatim quotes, and ADR-026 checks 1–4 run on the PDF text as they do on the page.
- Check 6: a fact read from both the page and the PDF must have the same value. A mismatch reads no products for the bank and sends it to review.
- Storage: every new PDF hash is a snapshot in the private `raw` bucket and a `documents` row.
- Fetch: only through `createScrapeSession` with the 8.1 rules: robots.txt, 10 s per registrable domain, the overnight window, conditional headers. On `304` the text and hash come from the last stored snapshot. The nightly run makes no model call.

## Alternatives considered
- Owner types the PDF URL (`--pdf`): every bank costs a person's search; the model already reads the page, and review catches a wrong link.
- The model reads the PDF every night: a model call per bank per night, non-deterministic, against ADR-026 ("the nightly run makes no model call").
- `pdf-parse` or another PDF library: a second PDF stack next to pdf.js, which the site already uses for citations (ADR-018); character positions from pdf.js also serve the highlight debt.
- A data license instead of PDFs: still open with the owner (8.10); it covers the tail, not banks where a quote from the bank's own document is the point.

## Consequences
- `@fa/ingest` gains `pdfjs-dist`; the lockfile changes. depcruise: the site still never imports `packages/ingest`.
- `html_table` configs and `adapter_configs` rows may carry `pdf`; `asHtmlTableConfig` validates it. A bank whose page states every fact keeps working without it.
- Each bank with a PDF costs one more request per night, paced like any other on its domain; on `304` it costs no download.
- The onboarding prompt and schema change (new prompt version on every proposal).
- New review reasons: `pdf_differs_from_page:<fact>`, and the existing quote checks on PDF quotes.
- `bank-pdf-hashes` becomes ready when the nightly run stores PDF hashes.

## `ld_json` (2026-11-29)
The `pdf` block and check 6 are shared by every config kind. An `ld_json` config (plan 8.5) reads the offers from the page's JSON-LD and takes the same page and PDF facts, so EverBank and Bread can carry their penalty and compounding from the PDF.

## Nightly path (2026-11-29)
- `bank-rates` fetches `pdf.url` after the page, in the same session. The request carries the `ETag` / `Last-Modified` of the bank's last PDF snapshot (`raw_snapshots.etag`, `last_modified`, migration `20261129120000_snapshot_validators.sql`); `304` reads the text from that snapshot.
- A new hash is a `.pdf` snapshot in `raw`; the same hash stores nothing.
- A PDF failure holds the bank with `source <id> held reason=pdf_<code>` and commits nothing; a block also sets manual mode through the session (8.1). The prior version stays.
- Check 6 at night: a mismatch reads no products and queues the bank with `pdf_differs_from_page:<fact>`.
- Approve: the bank's PDF snapshot at or before the review row's page snapshot is read with it.
- Not yet: a `documents` row per PDF. `documents` is a versioned domain (title, pages, publication), so it comes with showing the PDF on the site. `bank-pdf-hashes` stays `pending` until the owner decides to remove it; `bank-rates` now stores the hashes.

## Unstated compounding (2026-12-07)

Accepted by the owner 2026-12-07. Amends the rule above that every fact must come from the page or the PDF, and the contract field `Product.compounding`.

A survey of rate pages found a Truth in Savings link on a handful of banks, and few pages state how often interest compounds. `engine` does not use the frequency: APY is already the effective rate. The frequency is for ADR-026 check 5 (APY against the stated interest rate) and for display.

- `Product.compounding` is nullable. `null` means the bank did not state a frequency. The reader does not guess `daily` or `monthly`.
- `readFacts` no longer requires a compounding pattern. `minDollars` is still required, from the page or the PDF. A bank that states no minimum still yields no products. A missing day-count penalty is covered by the 2026-12-22 amendment below.
- Check 5 already returns no failures when compounding is null. Check 6 still compares the frequency when both the page and the PDF state one.
- The product page and the compare row show "Not stated" when the value is null. A stated frequency stays a fact with the page provenance.
- `products.compounding` drops `not null` (`20261207120000_product_compounding_nullable.sql`). The value check stays; NULL passes it.
- Finding the disclosure one link away from the rate page, including a large booklet, stays a later step. It can fill a real frequency and the penalty table. It does not block a product whose page states rates, a rate date, a minimum and a day-count penalty.

Rejected: invent a frequency so the old required field stays filled. That would publish a number the bank did not state.

## Unstated penalty (2026-12-22)

Accepted by the owner 2026-12-22 as the EverBank onboarding fix. Amends the 2026-12-07 sentence that a day-count penalty is still required.

EverBank's CD page (`/banking/cd`) lists 13 terms and says "Early withdrawal penalties apply" with no day count. The prompt allowed `page.penalties` to be empty and `penaltyDays` 0. The reader then dropped every row, so the proposal failed `config_reads_nothing`. `{ kind: 'none' }` is wrong: that means the bank states there is no penalty.

- `EarlyWithdrawal` gains `{ kind: 'unstated' }`: the bank states that a penalty applies and does not state its size.
- A config with no penalty pattern, or with `penalties: []`, keeps each rate row and records `unstated`. A declared penalty pattern that does not match still reads no products.
- The model writes `penaltyDays` 0 and an empty `penaltyQuote` for that case. Check 3 treats that pair as `unstated`. A PDF that later states a day count still fills the days.
- The site shows "Amount not stated by the bank" under Early withdrawal penalty.
- The engine deducts no penalty amount, because no size was stated, and says so in an assumption and, when the CD is closed early, in a warning. It does not invent a day count.
- A term cell may carry a renewal note after the month count (`7 monthAutomatically renews…`). The reader takes the leading month count. A span (`6–8 months`) stays a span.
- If the page states several rate dates, the prompt asks for the date nearest the rate table.

Rejected: map an unstated size to `{ kind: 'none' }`. That would publish "no penalty" for a bank that says a penalty applies. Rejected: drop the row until a day count appears. That hid every EverBank CD, including the 13-month offer.

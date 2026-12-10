# Static OS roadmap

Date: 2026-12-09. Follows `docs/AUDIT.md`. Nothing here is built yet.

## What changed since the audit

Two answers reshape the plan:

1. Documents are not being filed.
2. No counts were taken at the end of P10 or P11.

So the audit's headline was half right. The Drive sync is broken, but fixing it would have synced an empty folder. The bottleneck is the human loop, and the app has no way to notice or say that the loop stopped. Software that waits politely for input from someone who is not sending it is a dashboard, which is the thing this project is trying to stop being.

Design principle for Phase 1: **two jobs, one tap each, and silence is never neutral.**

- The on-site operator has exactly two recurring jobs: get every invoice into the app, and count at period end.
- Each job is one screen on a phone with no filing, naming, folders or periods to think about.
- The app knows what it expects (a period is ending, a vendor has gone quiet while sales continue) and says so, first to the operator, then to you, on a fixed clock.

## The honest state of P9 through P12

No close of P10, P11 or P12 can produce an actual COGS figure. There is no closing count for P10, no counts or invoices for P11, and P12 has no opening count. No software fixes that after the fact.

Proposal:

| Period        | Treatment                                                                                                                                                           |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P9            | Leave closed, no COGS. Already the case.                                                                                                                            |
| P10, P11, P12 | Close as **estimated**: sales and theoretical cost only, labeled as such everywhere they appear. No actual COGS, no variance.                                       |
| P1 FY27       | **First real period.** Opening count Sunday Jan 3, every invoice captured Jan 4 to Jan 31, closing count Sunday Jan 31, closed in the app by a manager with no SQL. |

That makes Jan 3 the date Phase 1 has to be live by, and Jan 31 the test of whether it worked. About three and a half weeks, with the holidays in the middle. It is tight but the scope below is sized for it. If it slips, the fallback is the same plan starting P2 (Feb 1).

One optional addition: backfilling P12 invoices from vendor statements and LOOP order history so the cost basis is fresh on Jan 4. Worth doing for the top 30 items by usage, not for everything.

## Phase 1: one real period (target live Jan 3, proven Jan 31)

Ordered by dependency. Each item ships on its own.

### 1.1 Capture: make filing impossible to get wrong

| Item             | What                                                                                                                                                                                                                                                  | Why this and not more                                                                         |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Snap an invoice  | Staff home gets one button. Camera or file picker, upload, done. Goes straight to the existing `extract-invoice` function. No vendor, date or period asked; extraction fills them and the manager fixes what is wrong.                                | Uses what exists. The staff shell, storage bucket and extractor are already built.            |
| One Drive folder | Point the Drive source at a single permanent "Invoices" folder. Period is derived from the invoice date, never from the folder.                                                                                                                       | Keeps Drive working for anyone who prefers it, removes the per-period rollover that broke it. |
| Not building     | Email forwarding. The enum value exists (`email_forward`), and it is the right next channel, but it needs inbound mail handling and sender allowlisting. Phone capture covers paper invoices, which is most of what a bar receives. Revisit after P1. |                                                                                               |

Exit: an invoice photographed on a phone shows up in the manager's review queue with no other action.

### 1.2 Nudges: silence is never neutral

The app computes what it expects each morning, inside the existing daily cron (no new job):

| Expectation                 | Rule (defaults, all configurable per location)                                                    |
| --------------------------- | ------------------------------------------------------------------------------------------------- |
| Count due                   | Period ends within 2 days and no full count is started; or period ended and no count is approved. |
| Invoices gone quiet         | Sales posted on 5 or more of the last 7 days and no invoice received in 7 days.                   |
| A regular vendor is missing | A vendor with 3 or more invoices in the prior 8 weeks has none in twice its usual gap.            |
| Review waiting              | Invoices extracted and unapproved for more than 3 days.                                           |
| Job failed or stale         | Any cron run failed, or no successful run in 36 hours.                                            |

Then it escalates on a clock:

| Day | Who      | How                                                                                                |
| --- | -------- | -------------------------------------------------------------------------------------------------- |
| 0   | Operator | Full-width banner on the staff home screen. Not dismissable. One button that goes to the fix.      |
| 1   | Operator | Text message with one link. Repeats daily while open.                                              |
| 3   | You      | Text and email: what is overdue, for how long, and the dollar exposure (sales since last invoice). |
| 7   | Owner    | Sees it on the in-app scorecard. No messages.                                                      |

Weekly scorecard, a page in the app refreshed Monday morning, open to you and the owner: days since last invoice, invoices this week vs a typical week, count on time or not, open review items, and last period's result. Four lines. This is the part that makes it hard to ignore, because it turns a private lapse into a visible number.

Services: text through Twilio and email through Resend. Justification: both are accounts you already have, a text is the only channel a bar operator reliably sees mid-shift, and email alone is what is being ignored now. No new vendors.

Every cron run writes a row to one `job_runs` table (job, started, finished, status, rows, error). Today gets a small "Data health" block: last run per job, days since last invoice, days to next count.

Exit: stop feeding the staging app for a week and confirm the banner, the texts, the day 3 escalation and the scorecard all fire on schedule with no one prompting.

Risk: nagging gets muted. Mitigations: one message a day at most, every message has exactly one link that resolves it, and messages stop the moment the thing is done.

### 1.3 Invoice approval that does not throw

- Null-safe pack size guard in `post_vendor_invoice` and `record_invoice_costs`. Unknown pack size becomes an inline prompt on the review screen and is remembered on the vendor item.
- Date sanity: reject dates more than 60 days ahead. Stops the two 2202 invoices from recurring. No lower bound beyond the existing year-2000 check: an old date only records prices and cannot overwrite a newer one, and a rolling cutoff would make the tests expire.
- Store the match score that matching already implies (code 1.0, alias 0.9, name by token overlap). Lines at or above the threshold with a known pack size are pre-accepted; the rest are the review queue.
- Landed cost: freight and fees allocated across lines by extended value. Tax expensed, not capitalized (assumption A4).
- An invoice dated in a closed period posts stock and cost to the open period as a labeled prior-period adjustment (assumption A2).

Exit: failing tests written first for the NULL pack size and the 2202 date; both pass. A manager approves a mixed invoice (one unknown pack, one freight line, one late date) with no error and no SQL.

### 1.4 Close that tells the truth

- Fix the four broken queries (two in close readiness, one each in Today and Exceptions) so a failed check reads as failed.
- First-period rule: a period with no prior closed-with-COGS period accepts an opening count dated up to its first day.
- Every blocker names itself and links to the screen that clears it.
- Two close types: **actual** (needs both counts) and **estimated** (sales and theoretical only, labeled).
- Triggers on the ledger and on COGS results reject writes dated inside a closed period. Reopen stays possible, logged with a reason, manager only.

Exit: P10 to P12 closed as estimated in staging through the UI. A scripted period with two counts and five invoices closes as actual and matches a hand calculation. A direct insert into a closed period fails.

### 1.5 Recipes and cost: get theoretical off 6%

- Unmapped sales queue built from **posted** sales, ranked by dollars for the open period, with "map to recipe", "create recipe" and "no recipe expected" (event space, catering) on each row.
- Mapping backfills sales and theoretical usage for open periods only.
- Zero-cost queue ranked by usage: purchased items needing a price, produced items needing a batch recipe.
- Restatement: a new or backfilled cost recomputes theoretical cost for open periods only, from the period start (assumption A5). Closed periods never change.

Exit: in staging, unmapped share of P12 sales under 5% and zero-cost usage rows under 2%, done through the UI. Theoretical cost percent lands in a believable range. Tests prove a closed period's numbers are byte-identical before and after a restatement.

The four top unmapped items are half the gap, so most of this is an afternoon of data entry once the queue exists. That entry is yours or Jared's, not mine: I do not have the Espresso Martini spec.

### 1.6 Housekeeping that Phase 1 depends on

- Add the prod-only `count_units_by_storage` migration to the repo and repair the six mismatched migration versions, so tests run against prod's real schema.
- Revoke EXECUTE on the four trigger functions flagged in the audit.
- Fix the two files failing `format:check`.

## Phase 2: hygiene and trust (February)

- Item merge with ledger history preserved, loser kept as an alias, duplicate guard on create. Moved out of Phase 1: it does not block a close, and 21 duplicate groups can ride one more period.
- Count sheet vs in-app precedence rule and recount threshold (assumption A3).
- Source tracing: every figure on the P&L and close screen links to its documents.
- Actual vs theoretical by category on the close screen.
- Split the 27 `FOR ALL` policies, revoke anon table grants, index the hot foreign keys.
- Email forwarding as a second capture channel, if P1 shows phone capture is not enough.

Exit: P2 FY27 closes as actual, on time, with fewer manual touches than P1.

## Phase 3: decide what Static OS becomes (March)

One clean period is a demo. Two is a product. After P2, decide whether this becomes the Clopen baseline and what Emilia needs first. Nothing to build until then.

## Cut or freeze

| Thing                                                      | Action                                                                                           |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Recipe extraction pipeline (9 tables, 0 rows)              | Freeze. Hide from navigation. Keep the schema.                                                   |
| Invoice intelligence engine beyond code match plus a score | Freeze.                                                                                          |
| Purchase orders, order guides, suggested order             | Freeze. Hide. Nobody will place orders through an app they do not yet file invoices in.          |
| Staff receiving against POs                                | Freeze. Receipts come from invoices.                                                             |
| Production batches                                         | Freeze. Cost preps by batch recipe; do not ask staff to log every batch.                         |
| `/mapping` legacy queue, 29 stale imports, 82 queue items  | Retire. A SQL file for you to run clears the stale rows.                                         |
| PLCB document review                                       | Freeze until LOOP data has a path in.                                                            |
| Waste                                                      | Keep the stub. A one-tap "log a loss" is a good Phase 2 candidate; not needed for a first close. |

Freezing is hiding, not deleting. `pack_definitions` and friends stay for the full-service step.

## Assumptions I am making where you have not answered

Say so if any is wrong; otherwise I build to these.

| #   | Assumption                                                                                                                                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A1  | P10 to P12 close as estimated; P1 FY27 is the first real period.                                                                                                                                    |
| A2  | Late invoices post to the open period as a labeled prior-period adjustment on its own P&L line.                                                                                                     |
| A3  | Count conflicts: the later entry wins; a difference over 10% or $25 goes to recount.                                                                                                                |
| A4  | Cost precedence: latest invoice landed cost, then period weighted average, then manual standard, then recipe rollup. Never shelf price. Freight and fees allocated by extended value; tax expensed. |
| A5  | Restatement covers open periods from the period start.                                                                                                                                              |
| A6  | Blocking: missing count for an actual close, unapproved invoices dated in the period, negative on-hand. Everything else warns with a dollar figure.                                                 |
| A7  | Exact vendor code match with a known pack size is pre-accepted; name matches wait for review.                                                                                                       |
| A8  | Texts go to the operator's phone and yours only. The weekly scorecard is a page in the app; the owner reads it there and gets no messages. (Confirmed Dec 10.)                                      |

## Risks

| Risk                                                       | Likelihood | Response                                                                                                                                                                                                                                |
| ---------------------------------------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The nudges work on the app and not on the person           | Real       | The scorecard and day 3 escalation exist for this. If two weeks of visible red numbers change nothing, the problem is staffing, and no feature will fix it. Better to learn that in January for the cost of Phase 1 than after Phase 2. |
| Jan 3 count does not happen (weekend after New Year's Eve) | Medium     | Count-due nudges start Jan 1. Fallback is P2.                                                                                                                                                                                           |
| Three and a half weeks is not enough                       | Medium     | Order above is the cut order from the bottom: 1.5 can trail by a week without blocking the Jan 3 count or January invoice capture.                                                                                                      |
| Staging unverified                                         | Certain    | I still cannot see staging. I need connector access or pasted output before any migration is proposed for it.                                                                                                                           |
| Extraction quality on phone photos                         | Unknown    | Low-confidence extractions land in review with the photo beside them. Test with ten real invoices before Jan 3.                                                                                                                         |

## What I need from you to start Stage 3

1. A yes on the plan and the assumptions, or corrections.
2. Staging access, or pasted migration list and advisor output.
3. The operator's mobile number and yours for nudges, entered by you in the app's settings once that screen exists. I should not handle them in chat or SQL.

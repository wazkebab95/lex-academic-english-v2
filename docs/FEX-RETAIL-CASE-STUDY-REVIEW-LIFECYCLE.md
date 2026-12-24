# Fex Practice — Retail Case Study review lifecycle

## Purpose

Define the boundary between a learner completing the Retail Case Study activity and a teacher reviewing the submitted writing. Submission must never be represented as teacher approval, a passing mark or a fully reviewed programme outcome.

This is an implementation contract for the Retail Business English programme. It does not claim that the review lifecycle is already implemented.

## Verified current behaviour

The current Retail learning-path page:
- requires the learner to tick a self-review checklist before submission;
- labels the learner action as self-review;
- describes the written work as tutor-reviewed and not automatically marked;
- currently uses the self-review flag when calculating the five-module completion message.

The student progress API stores the case-study text in `student_submissions` and writes `module_progress.status='completed'` after the self-review checklist is accepted. The progress API returns the latest case-study submission to the authenticated learner.

This creates a semantic gap: the learner's activity can be complete while the tutor's review is still outstanding. Those are separate facts and must be represented separately.

## Required learner-facing states

Use distinct states for the activity and the teacher review:

| State | Meaning | Learner-facing wording |
|---|---|---|
| `not_started` | No case-study work saved | Not started |
| `in_progress` | Draft work saved, not submitted | In progress |
| `pending_review` | Learner submitted work; tutor has not completed review | Submitted — awaiting tutor review |
| `revision_requested` | Tutor reviewed and requested changes | Revisions requested |
| `reviewed` | Tutor completed review and recorded feedback/decision | Tutor review complete |

A learner self-review checklist is a submission-readiness check only. It must not set `reviewed`, award a teacher decision or imply that a tutor has seen the work.

## Separate progress dimensions

Do not overload `module_progress.status` to represent teacher review.

Track and display at least:
1. **Activity status** — whether the learner has started, saved or submitted the case study.
2. **Review status** — whether the teacher review is pending, requests revision or is complete.
3. **Objective assessment status** — scored quiz completion and results, independent of the written case study.

The module may show “Submitted” as the learner's activity milestone while the programme summary continues to show “Awaiting tutor review”. A submitted case study must not silently become a teacher-approved outcome.

## Submission and review invariants

- Submission identity comes exclusively from the verified student access token; never accept a browser-supplied learner ID as authority.
- Every read and write is scoped to the authenticated learner and `retail-business-english` course.
- Submitting or resubmitting written work creates a traceable submission attempt; preserve prior attempts rather than overwriting history.
- A new submission enters `pending_review`.
- Only an authenticated, authorised teacher action may move a submission to `revision_requested` or `reviewed`.
- A teacher decision records reviewer identity, decision time and feedback; do not expose reviewer credentials or internal metadata to learners.
- Learners may read only their own submission state and feedback.
- A student-side self-review action must never be able to write teacher review fields.
- Written work remains human-reviewed. Speaking tasks, if added, remain teacher-supervised and must follow the same separation between submission and approval.

## Programme completion and results

- Objective quiz scores remain server-calculated and displayed separately.
- The Retail Case Study may count as “submitted” for learner activity reporting, but not as “teacher-reviewed”.
- The programme must not display an overall fully reviewed/completed outcome while a required productive-work review is pending or revision is requested.
- If a combined completion indicator is retained, label its meaning precisely (for example, “learning activities submitted” versus “tutor review complete”).
- Printable results must distinguish objective scores, learner submissions and teacher-reviewed outcomes. Do not print written response contents by default.

## Data and migration requirements

Before changing D1:
1. Inspect the current schema and all existing migrations, including the submission and feedback tables.
2. Reuse an existing status/review representation only if its meaning and constraints match this contract.
3. Otherwise design an additive migration for explicit review state and review history. Do not repurpose unrelated columns or rewrite existing submissions.
4. Define safe defaults for existing records; historical learner submissions must not be labelled teacher-reviewed without an authenticated teacher decision.
5. Add indexes only after checking query patterns and existing indexes.
6. Test the migration against a disposable SQLite/D1-compatible database and synthetic records.

No production migration, database mutation or Cloudflare configuration change is authorised by this document.

## Required regression tests

- A learner submission creates or updates a learner-owned activity record and enters `pending_review`.
- A learner cannot submit a teacher review decision, reviewer identity or reviewed timestamp.
- A learner cannot read another learner's submission or review.
- A teacher without valid teacher authorisation cannot change review state.
- An authorised teacher can record `revision_requested` or `reviewed` with feedback.
- A subsequent learner resubmission preserves the prior submission/review history and returns the current attempt to `pending_review`.
- A self-review checklist alone never changes review state to `reviewed`.
- Programme completion remains pending while a required teacher review is outstanding.
- Objective quiz scoring and previous assessment attempts remain unchanged.
- Review and submission responses use `Cache-Control: no-store`.

## Release gates

- [ ] Current D1 schema and migrations reviewed.
- [ ] Additive migration reviewed and tested on synthetic data.
- [ ] Student and teacher authorisation tests pass.
- [ ] Submission history and resubmission tests pass.
- [ ] Learner-facing status labels accurately distinguish submission from review.
- [ ] Teacher dashboard exposes only the minimum information needed to review assigned work.
- [ ] Mobile, keyboard and print behaviour checked.
- [ ] Restricted preview verification completed before any production approval.

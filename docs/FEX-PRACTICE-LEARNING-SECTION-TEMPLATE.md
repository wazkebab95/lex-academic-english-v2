# Fex Practice — reusable learning-section template

This document defines the minimum content and behaviour contract for a learning section in Fex Practice. It is an authoring and implementation specification, not a claim that every item below is already implemented.

## Section metadata

- **Section ID:** stable, lowercase identifier
- **Title:** learner-facing title
- **Module:** one of the five Retail Business English modules
- **Audience settings:** optional learner-selected level, role and learning priorities; never infer or hard-code these
- **Estimated duration:** editorial estimate, not a completion requirement
- **Prerequisites:** explicit section IDs, or none
- **Version:** increment when assessed content or answer keys change

## Learning outcomes

Write 2–5 observable outcomes using measurable verbs (for example: identify, distinguish, select, explain, produce). Each outcome must map to at least one learning activity and one assessment item. Avoid vague outcomes such as “understand retail”.

## Lesson sequence

1. **Context:** a short, realistic retail situation that explains why the skill matters.
2. **Teach:** concise explanation, examples and any relevant vocabulary or language patterns.
3. **Model:** a worked example with reasoning, not just the correct answer.
4. **Practise:** low-stakes activities with immediate, specific feedback.
5. **Apply:** a new situation that requires transfer rather than copying the model.
6. **Review:** a short recap linked back to the stated outcomes.

## Exercise contract

Every objective exercise item must define:

- stable item ID and item type;
- prompt and learner-visible instructions;
- answer options or accepted answer rules;
- correct answer/key held in trusted server-side content or scoring code;
- explanation shown after submission;
- outcome tag and maximum score;
- accessible text alternative for any visual information.

Supported objective formats may include single/multiple choice, matching, ordering and constrained gap-fill. Do not trust a score or correctness flag supplied by the browser. Validate the submitted item IDs and answers on the server, calculate the score there, and return only the feedback needed by the learner.

## Productive work and teacher review

Writing and speaking tasks are submissions, not automatically passed exercises. Store them with a pending-review state. A teacher must review them using a published rubric and explicitly record feedback and a decision. Do not award completion or a proficiency claim solely because a learner submitted text or audio.

Suggested review states: `not_submitted`, `pending_review`, `reviewed`, `revision_requested`. Preserve the submission and review history.

## Progress and results

Persist progress against the authenticated learner, course, module, section and section version. Never accept a learner ID from the browser as proof of identity.

Record, at minimum:

- section version and attempt identifier;
- started, last-activity and completion timestamps;
- objective score and maximum score;
- completion state;
- productive-work review state where applicable.

Keep attempts distinguishable; a new attempt must not silently overwrite an earlier result. Define completion rules explicitly for each section. Display objective scores separately from teacher-reviewed outcomes. Provide a print-friendly summary without exposing other learners' data.

## Accessibility and responsive behaviour

- Keyboard-operable controls with visible focus.
- Programmatic labels and clear error messages.
- Feedback announced to assistive technology without unexpectedly moving focus.
- No colour-only correctness indicators.
- Usable at narrow mobile widths and with enlarged text.
- Respect reduced-motion preferences.

## Release checklist

- [ ] Outcomes map to lesson activities and assessment items.
- [ ] Content and answer keys are versioned.
- [ ] Server performs objective scoring and input validation.
- [ ] Invalid, duplicate and out-of-order submissions are handled safely.
- [ ] Progress is scoped to the authenticated learner.
- [ ] Writing/speaking remain pending until teacher review.
- [ ] Retry, resume and completion behaviour are tested.
- [ ] Keyboard, screen-reader and mobile checks are completed.
- [ ] Print output excludes private information belonging to other learners.
- [ ] Synthetic tests pass before preview review.

## Retail Business English mapping

Use the same template for the five programme modules:

1. Retail Vocabulary
2. Business Grammar in Retail Contexts
3. Professional Communication
4. Retail Business Case Study
5. Comprehensive Assessment

The Comprehensive Assessment should combine objectively scored items with separately identified teacher-reviewed work. A single aggregate score must not disguise work awaiting review.

# Fex Studio — Model United Nations integration

## Routes

- Student page: /students/mun/
- Registration endpoint: POST /students/api/mun-registration
- Pages Function source: functions/students/api/mun-registration.js
- D1 migration: migrations/0006_mun_registrations.sql

The student dashboard links to the MUN page from its desktop navigation, mobile navigation, footer and programme cards.

## Data boundaries

- MUN registrations are stored in mun_registrations, separate from learner assessment and homework tables.
- The only registration fields are name, email, optional school/year group/experience and a consent timestamp.
- Duplicate registrations are idempotent by email address.
- A hashed, daily IP counter limits an address to five registration attempts per day. Raw IP addresses are not stored.
- A honeypot and same-origin / Fetch Metadata checks reduce automated and cross-site submissions.
- Quiz answers are held only in page memory. They are not posted to the teacher dashboard or stored in D1.
- The instructor email is sent through the existing Resend integration using RESEND_API_KEY and INSTRUCTOR_EMAIL.
- Notification state is recorded. If the provider fails, a subsequent registration request for that email can retry the notification; an already-sent notification is not sent twice.

## Required deployment configuration

The existing wrangler.toml already defines the FEX_DB binding to fex-practice-db. The Pages Function uses that binding.

Before deploying the new page and endpoint, apply the additive migration to the existing remote database:

    npx wrangler d1 migrations apply fex-practice-db --remote

The command applies any pending migrations in the repository's migrations directory. Review the migration list first if the remote database is managed outside this repository.

The email function reuses the same RESEND_API_KEY and INSTRUCTOR_EMAIL environment bindings already referenced by the existing student-submission function. Confirm that both are present in the Cloudflare Pages production and preview environments. Do not place either value in source code.

Cloudflare Pages must continue to use lexacademicenglish_multipage as its build output directory and the repository-root functions/ directory for Pages Functions. The expected function URL is /students/api/mun-registration.

## Automated checks

Run locally from the repository root:

    node scripts/verify-mun-integration.mjs
    node scripts/test-mun-registration.mjs

GitHub Actions runs both checks on pull requests and relevant branch pushes. The tests exercise the registration handler with a mocked D1 database and mocked email provider; they do not send real emails or alter the production database.

## Release gate

A successful code test does not apply the D1 migration or confirm Cloudflare secrets, Access policies, Pages routing or a real Resend delivery. Keep the changes on a preview until the migration is applied and the preview registration is tested end-to-end. Do not merge or deploy to production until the preview route, database write and instructor notification have been confirmed.

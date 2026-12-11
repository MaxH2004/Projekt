# 0006 – Lightweight PDF rendering and event-driven job queue

Date: 2026-12-11

## Context

Two platform items from stage 1 remained open in `docs/BACKLOG.md`:

1. Operating cost statements and payment reminders existed only as printable
   HTML pages, requiring the user to print to PDF from the browser. Adding a
   headless browser (Chromium/Playwright) to the API or web container would add
   hundreds of megabytes to runtime images, require sandbox privileges and
   increase supply-chain and vulnerability surface.
2. ADR 0003 deferred an event-driven job queue until tasks triggered by events
   (document rendering, outgoing e-mails, asynchronous maintenance) appear.
   ADR 0001 originally considered `pg-boss`, which would add another runtime
   dependency and schema to maintain.

## Decisions

- **Pure TypeScript PDF 1.4 rendering in `packages/pdf-templates`.**
  - `packages/pdf-templates` gains a zero-dependency PDF 1.4 layout and writer
    (`renderTemplatePdf`) alongside the existing HTML `renderTemplate`.
  - It uses PDF built-in standard Type1 fonts (`Helvetica` and
    `Helvetica-Bold`) with `WinAnsiEncoding` (CP1252), covering the complete
    German, French and Spanish character sets including umlauts, accents, `§`,
    `²`, and `€`.
  - Multi-page A4 pagination, automatic table header repetition, wrapped text,
    right-aligned currency columns and page numbers (`Seite X von Y`) are
    computed deterministically in milliseconds with no native binaries and no
    impact on Docker image size or `pnpm audit --prod`.
  - Existing HTML endpoints stay available for direct browser printing; passing
    `?format=pdf` returns `application/pdf` as an attachment.

- **PostgreSQL-backed event job queue (`job_queue`) in `@hv/db` and `@hv/worker`.**
  - Migration `0025_job_queue.sql` adds a `job_queue` table claimed atomically
    across worker instances with `SELECT ... FOR UPDATE SKIP LOCKED`.
  - Jobs support scheduled execution (`run_at`), optional deduplication
    (`dedup_key` while pending or running), bounded retries with exponential
    backoff, dead-lettering (`status = 'failed'`), and stale-lock reclamation if
    a worker process crashes mid-job.
  - Row-level security is enabled and forced: `hv_app` can enqueue and inspect
    only jobs of its own tenant, `hv_auth` (the worker) claims and updates jobs
    across organizations, and `hv_dump` can read for backups. No additional
    database roles or external brokers are needed.
  - `apps/worker` polls the queue on a short interval (`WORKER_QUEUE_POLL_MS`,
    default 5 seconds) in addition to running its hourly periodic jobs.

## Consequences

- PDF generation works identically in development, CI and slim production
  containers without Chromium.
- Typography is limited to standard PDF Type1 fonts and `WinAnsiEncoding`;
  if custom brand fonts or non-Latin scripts are ever required, font embedding
  can be added behind the same `renderTemplatePdf` signature.
- Future integrations (outgoing e-mail delivery, background PDF archiving to
  object storage) can enqueue jobs via `enqueueJob` in `@hv/db` without
  changing infrastructure.

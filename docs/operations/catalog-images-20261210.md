# Catalog image release gate, 2026-12-10

Backend base: fbd94b072971ca623aa52013d5e7948949a9915b.
Frontend base: a36b0ee69c978eb0e60aeb510269941f4d430196.
No schema migration is required. The DDL fixture contains structure only.

## Evidence

- MySQL 9.7.4 with production DDL: deployed static Drizzle INSERT succeeds.
- Ten synthetic images (five per color) persist and retain IDs/metadata after reordering and partial payloads.
- Controlled MySQL trigger failure (errno 1644, SQLSTATE 45000) rolls back product update, image deletion and insertion.
- Historical production 500 is NOT reproduced. Do not describe this release as fixing its root cause.
- The new diagnostic logs only name, driver code, errno and SQLSTATE through nested causes. It excludes SQL, parameters, driver message and credentials.

## Storage

Production project 5937dcf3-18ae-4df8-83f0-5bb60ec9b8db, environment 7d065409-7cc2-44ba-9fff-5524653b0484, backend service 743f3f4e-af1b-44f7-95c8-bb152e3c2f4b.

A dedicated 1000 MB volume named l4ckos-commercial-images (88dd8e4d-451c-40f8-a33b-22164f246466) is LIVE at /app/uploads. Backend deployment 00861628-dfaa-4953-88d2-61d7da29406e applies patch 0cab03fe-c099-4dde-bf41-e75d7a8a7c69 and pins the source to the existing active SHA fbd94b072971ca623aa52013d5e7948949a9915b.

The external backup has 20 files (1473921 bytes); all names, sizes and SHA-256 hashes were verified before transfer. After mounting, all files were restored into the volume root; all 20 were served by the production app with HTTP 200 and matching SHA-256. The original files remained available through a second Railway redeploy (7a5adbe7-1825-44fa-bb5a-b5e6ea2b88c7, SUCCESS). Preserve all DB references, including broken references. The mount hides the old container directory.

Confirmed after deployment and redeploy: exact /app/uploads mountinfo entry on ext4, 1000 MB live volume metadata, root directory writable, all original files intact. Four synthetic files generated with the production sharp version were served with HTTP 200 and matching hashes and survived redeploy; only these four test artifacts were removed afterward. A production authenticated POST /upload was not performed because no admin browser session was available. No authentication bypass was attempted.

The upload implementation verifies a real mount before publishing production files. It stages all four outputs, fsyncs their contents and removes only files created by its own failed batch. Production without mounted storage returns 503. Remote provider URLs are no longer overwritten by an ephemeral local mirror.

## Release gates still open

1. Exercise authenticated synthetic POST /upload and catalog update; reload and compare IDs, colors, alt and all URLs.
2. Capture an original production driver failure via the sanitized diagnostic during an authorized admin operation if it still occurs. Investigate that specific code and payload shape without logging values.
3. Publish frontend only after backend functional acceptance; keep existing production variables and all financial gates.

The 500-specific backend patch remains draft and is not deployed. Production used the previous backend SHA during this verification. No productUpdate request could be made; recent filtered HTTP logs contained no 500 in the selected window. This does not establish that the historical 500 is fixed. No catalog-operational verdict is permitted while steps 1-2 remain open.

## Local reproduction

Use an isolated MySQL 9.7.4 instance on loopback. The test requires CATALOG_MYSQL_TEST=1, DATABASE_URL targeting exactly 127.0.0.1/l4ckos_test_catalog, and the existing local-test environment guard. It creates structure and synthetic rows in an empty disposable database; it never seeds production. Run server/catalogPersistence.mysql.test.ts. Repeated runs need a fresh disposable schema. Stop the local container after collecting evidence.

## Rollback

Frontend: restore the existing deployment at a36b0ee69c978eb0e60aeb510269941f4d430196.
Backend: restore the existing code at fbd94b072971ca623aa52013d5e7948949a9915b while KEEPING /app/uploads mounted and its files intact. Never delete/detach the volume as code rollback. This old code lacks the mount guard, so independently verify the mount after rollback.
No database rollback/migration is involved. If restoration detects conflicts or deployment health fails, stop and preserve the volume, external backup, catalog references and diagnostic evidence.

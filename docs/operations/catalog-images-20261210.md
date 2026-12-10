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

A dedicated 1000 MB volume named l4ckos-commercial-images (88dd8e4d-451c-40f8-a33b-22164f246466) is STAGED, not mounted/provisioned. Patch 0cab03fe-c099-4dde-bf41-e75d7a8a7c69 also pins source to the existing active backend SHA, avoiding the old config SHA. accept-deploy was rejected by automatic approval review; no bypass was attempted.

Before applying, recheck the whole environment patch for unrelated changes and refresh the inventory if uploads have changed. The externally recovered 20 files (1473921 bytes) and SHA-256 manifest are in the owner's catalog-evidence-20261210 directory, outside all worktrees. Preserve all DB references, including broken references. A volume mount hides the old directory.

After an approved mount, require exact /app/uploads in mountinfo, Railway volume metadata, write permission and available capacity. Restore every backup file with exclusive create; existing same-name files must match SHA-256, otherwise STOP. Verify names, sizes and hashes against the manifest and each public URL. Do not delete orphan files/references.

The upload implementation verifies a real mount before publishing production files. It stages all four outputs, fsyncs their contents and removes only files created by its own failed batch. Production without mounted storage returns 503. Remote provider URLs are no longer overwritten by an ephemeral local mirror.

## Release gates still open

1. Apply the approved storage patch, restore and verify the commercial files.
2. Exercise authenticated synthetic upload and catalog update; reload and compare IDs, colors, alt and all URLs.
3. Capture an original production driver failure via the sanitized diagnostic during an authorized admin operation if it still occurs. Investigate that specific code and payload shape without logging values.
4. Redeploy only the backend, then verify the synthetic and restored file hashes/URLs, health, Coming Soon and closed checkout.
5. Publish frontend only after backend functional acceptance; keep existing production variables and all financial gates.

No catalog-operational verdict is permitted while steps 1-4 remain open.

## Local reproduction

Use an isolated MySQL 9.7.4 instance on loopback. The test requires CATALOG_MYSQL_TEST=1, DATABASE_URL targeting exactly 127.0.0.1/l4ckos_test_catalog, and the existing local-test environment guard. It creates structure and synthetic rows in an empty disposable database; it never seeds production. Run server/catalogPersistence.mysql.test.ts. Repeated runs need a fresh disposable schema. Stop the local container after collecting evidence.

## Rollback

Frontend: restore the existing deployment at a36b0ee69c978eb0e60aeb510269941f4d430196.
Backend: restore the existing code at fbd94b072971ca623aa52013d5e7948949a9915b while KEEPING /app/uploads mounted and its files intact. Never delete/detach the volume as code rollback. This old code lacks the mount guard, so independently verify the mount after rollback.
No database rollback/migration is involved. If restoration detects conflicts or deployment health fails, stop and preserve the volume, external backup, catalog references and diagnostic evidence.

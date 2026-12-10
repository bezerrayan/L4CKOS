# Catalog image release gate, 2026-12-10

Backend base: fbd94b072971ca623aa52013d5e7948949a9915b.
Frontend base: a36b0ee69c978eb0e60aeb510269941f4d430196.
No schema migration is required. The DDL fixture contains structure only.

## Evidence

- MySQL 9.7.4 with production DDL: deployed static Drizzle INSERT succeeds.
- Ten synthetic images (five per color) persist and retain IDs/metadata after reordering and partial payloads.
- Controlled MySQL trigger failure (errno 1644, SQLSTATE 45000) rolls back product update, image deletion and insertion.
- Production DDL matches the Drizzle schema; no migration is indicated.
- The historical production `admin.productUpdate` 500 was reproduced three times on the old backend SHA `fbd94b072971ca623aa52013d5e7948949a9915b` for product 51. Each failure was in the `productImages` INSERT. Its original MySQL driver code was not available in those old-backend logs, so the root cause remains unconfirmed.
- The new diagnostic logs only name, driver code, errno and SQLSTATE through nested causes. It excludes SQL, parameters, driver message and credentials.

## Storage

Production project 5937dcf3-18ae-4df8-83f0-5bb60ec9b8db, environment 7d065409-7cc2-44ba-9fff-5524653b0484, backend service 743f3f4e-af1b-44f7-95c8-bb152e3c2f4b.

A dedicated 1000 MB volume named l4ckos-commercial-images (88dd8e4d-451c-40f8-a33b-22164f246466) is LIVE at /app/uploads. Backend deployment 00861628-dfaa-4953-88d2-61d7da29406e applies patch 0cab03fe-c099-4dde-bf41-e75d7a8a7c69 and pins the source to the existing active SHA fbd94b072971ca623aa52013d5e7948949a9915b.

The external backup has 20 files (1473921 bytes); all names, sizes and SHA-256 hashes were verified before transfer. After mounting, all files were restored into the volume root; all 20 were served by the production app with HTTP 200 and matching SHA-256. The original files remained available through a second Railway redeploy (7a5adbe7-1825-44fa-bb5a-b5e6ea2b88c7, SUCCESS). Preserve all DB references, including broken references. The mount hides the old container directory.

Confirmed after deployment and redeploy: exact /app/uploads mountinfo entry on ext4, 1000 MB live volume metadata, root directory writable, all original files intact. Four synthetic files generated with the production sharp version were served with HTTP 200 and matching hashes and survived redeploy; only these four test artifacts were removed afterward. A production authenticated POST /upload was not performed because no admin browser session was available. No authentication bypass was attempted.

The candidate upload implementation uses the volume first in production, verifies the real mount before publishing files, stages all four outputs, fsyncs their contents and removes only files created by its own failed batch. Production without mounted storage returns 503. Remote provider storage is not required when the volume is operational.

Seven authenticated production uploads returned HTTP 200 on the old backend. The associated product save failed three times; those uploads did not establish catalog persistence. Local copies of the seven originals were processed for visual review without modifying the volume. Neutral backdrops are removed only when the edge model is confident and does not cut into the garment core; ambiguous images are preserved and the API reports `backgroundProcessing: "preserved"` so the admin can tell the operator to use a transparent PNG.

## Release gates still open

1. Publish the backend candidate to the confirmed production project/environment/service, retaining deployment `7a5adbe7-1825-44fa-bb5a-b5e6ea2b88c7` / SHA `fbd94b072971ca623aa52013d5e7948949a9915b` as rollback and keeping `/app/uploads` mounted.
2. Ask the owner to retry the product 51 save once. If it fails, correlate the sanitized MySQL code, errno and SQLSTATE with that request and diagnose the specific cause. If it succeeds, record that the old failure did not recur after publication; do not invent a historical root cause.
3. Publish the frontend only after the real product save and reopen succeed. Keep production variables and all financial gates unchanged.

Until the new backend and the owner retry are complete, the catalog is not declared operational. The frontend PR remains separate so the backend diagnostic can be exercised before the admin UI release.

## Local reproduction

Use an isolated MySQL 9.7.4 instance on loopback. The test requires CATALOG_MYSQL_TEST=1, DATABASE_URL targeting exactly 127.0.0.1/l4ckos_test_catalog, and the existing local-test environment guard. It creates structure and synthetic rows in an empty disposable database; it never seeds production. Run server/catalogPersistence.mysql.test.ts. Repeated runs need a fresh disposable schema. Stop the local container after collecting evidence.

## Rollback

Frontend: restore the existing deployment at a36b0ee69c978eb0e60aeb510269941f4d430196.
Backend: restore the existing code at fbd94b072971ca623aa52013d5e7948949a9915b while KEEPING /app/uploads mounted and its files intact. Never delete/detach the volume as code rollback. This old code lacks the mount guard, so independently verify the mount after rollback.
No database rollback/migration is involved. If restoration detects conflicts or deployment health fails, stop and preserve the volume, external backup, catalog references and diagnostic evidence.

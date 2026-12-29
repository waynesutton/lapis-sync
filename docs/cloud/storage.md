# File storage options

Lapis Sync saves your files in Convex file storage. Cloudflare R2 and Amazon S3 are options if you want them in your own bucket. We haven’t built or tested either one with Lapis Sync.

## Compare the options

| Storage | Status in Lapis Sync | Component |
| --- | --- | --- |
| Convex file storage | Built in, no extra setup | None needed |
| Cloudflare R2 | Not tested, needs code changes | [Cloudflare R2](https://www.convex.dev/components/cloudflare-r2) |
| Amazon S3 | Not tested, needs code changes | [Convex S3](https://www.convex.dev/components/hasoo/convex-s3) by H4S0 |

The S3 component also accepts other S3-compatible services, such as MinIO, through a custom endpoint. For R2, start with the R2 component.

Only file contents would move. Chats, settings, search and the file list stay in your Convex database.

## When to consider a bucket

Stay with Convex file storage unless you have a reason to move. A bucket makes sense if you already pay for R2 or S3, or want the files in an account you manage separately. Compare current prices first.

Moving files doesn’t raise the 10 MB limit per file. That limit is set by the backup script and by `MAX_FILE_BYTES`.

## What you would need to change

Installing a component isn’t enough. Lapis Sync calls Convex file storage directly in these places.

- **Uploads:** `convex/http.ts` gives the Lapis an upload address and checks each file’s size. `device/backup.py` sends the file and expects a Convex storage ID back.
- **File records:** `convex/schema.ts` and `convex/ingest.ts` save that ID. A bucket uses an object key.
- **Downloads and restore:** `convex/files.ts` and `convex/http.ts` read files by storage ID.
- **Deletes:** `convex/deletions.ts`, `convex/ingest.ts` and `convex/admin.ts` remove the stored file. The S3 component deletes only from a Convex action, so that code would need to move.

Files you already backed up stay in Convex until you copy them or upload them again.

## Settings each component needs

Set these on your Convex deployment. Never put them in the repo, a `VITE_` variable or a Lapis chat.

| Component | Variables |
| --- | --- |
| Cloudflare R2 | `R2_BUCKET`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` |
| Convex S3 | `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` |

Lapis Sync doesn’t read these today. Setting them changes nothing until you make the code changes.

## Keep the files private

- Keep the bucket private and use links that expire. Don’t save or share the S3 component’s public URL.
- Limit the access key to the one bucket.
- Back up the bucket separately. `npx convex export --include-file-storage` covers Convex file storage only.

Test on a development deployment with sample files. Upload, download, delete and restore one before you trust it with a real backup.

[Host your own copy](/docs/hosting)

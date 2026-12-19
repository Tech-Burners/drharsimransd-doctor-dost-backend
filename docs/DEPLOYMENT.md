# Deployment notes

Operational settings that live outside the code. The application itself is configured through
env (see `env.example`) and `PlatformSetting` (admin-editable).

## Processes

```bash
npm run build
npm run start:prod      # API (one or more instances behind the load balancer)
npm run start:worker    # worker, its own process; scheduled jobs run here only
```

Set `TRUST_PROXY` to the number of proxies in front of the API (1 behind a single load
balancer), or `false` with none, so the per-IP rate limit sees the real client address.

## Sign in with Google / Apple

Each provider is off (503) until its client IDs are set. Comma separated, every client a token
may be issued for:

- `GOOGLE_CLIENT_IDS`: the OAuth client IDs of the Android app, the iOS app and the web client.
- `APPLE_CLIENT_IDS`: the iOS bundle ID(s) and, for web sign-in, the Services ID.

The server fetches the providers' public keys over HTTPS (googleapis.com, appleid.apple.com), so
outbound HTTPS to them must be open. For Apple private relay addresses to receive mail, register
the sending domain / address in the Apple Developer account (Sign in with Apple, email relay).

## Object storage

One **private** bucket (`S3_BUCKET`). Nothing in it is public; the apps get short-lived signed
URLs. (`STORAGE_DRIVER=local`, the on-disk development driver, refuses to start in production: leave
`STORAGE_DRIVER` unset or `s3` on every server.) Key prefixes written by the backend (`src/shared/storage.ts`):

| Prefix | Content | Deleted by |
|---|---|---|
| `call-photos/<patientId>/<photoId>/` | Patient call photos (JPEG + thumbnail) and PDFs | Media retention job: unattached after 24 h, attached after `photoRetentionYears` (3); DPDP erasure |
| `recordings/` | Call recordings (when recording storage is built; it must use this prefix) | Retention (3 years, decision 36) |
| `prescriptions/` | Prescription PDFs | Retention (3 years, decision 36) |
| `doctor-documents/<userId>/`, `doctor-documents/legacy/` | Doctor registration certificates and signature images (private; admins and the doctor read them by 5-minute signed URL) | Never automatically: a verification attempt and its prescriptions keep pointing at them |

### Moving old doctor documents out of `public/` (once per environment)

Uploads made before 2026-12-19 left certificates and signatures in `public/uploads/profile`. The API
refuses those paths already (`middleware/legacyDocumentGuard.ts`), but the files should move to the
bucket. With the S3 settings in place, on the server that holds `public/`:

```
npm run migrate:doctor-documents -- --dry-run   # lists what would move
npm run migrate:doctor-documents
```

Idempotent. Each file is copied to `doctor-documents/legacy/`, every record that points at it
(doctor profile, verification attempt, prescription signature snapshot) is rewritten to the new
key, then the public copy is deleted. A recorded file missing on disk is listed and left alone.

### Lifecycle: Standard-IA after 90 days (client decision 2026-12-17)

Recordings and call photos are read mostly in the first weeks (prescription window, follow-ups,
complaints). After 90 days they move to S3 Standard-Infrequent Access, which costs less to store
and more to read.

The rule is in [`infra/s3/lifecycle.json`](../infra/s3/lifecycle.json). Apply it once per bucket
(AWS S3):

```bash
aws s3api put-bucket-lifecycle-configuration \
  --bucket "$S3_BUCKET" \
  --lifecycle-configuration file://infra/s3/lifecycle.json

aws s3api get-bucket-lifecycle-configuration --bucket "$S3_BUCKET"   # check
```

`put-bucket-lifecycle-configuration` **replaces** the bucket's whole lifecycle configuration.
If the bucket already has other rules, merge them into the file first.

What the rule does and does not do:

- **Transition only, no expiration.** Deleting is the application's job, driven by admin
  settings (`photoRetentionYears`) and DPDP erasure. A lifecycle expiration would bypass both,
  so do not add one here. `src/shared/storageLifecycle.test.ts` fails if one appears.
- **Objects of 128 KB or less stay in Standard.** Standard-IA bills every object as at least
  128 KB and for at least 30 days, so moving thumbnails would cost more, not less.
- Signed URLs keep working after the transition; reads cost a retrieval fee per GB.
- Prescriptions are not in the rule (not requested). Add a rule for `prescriptions/` if wanted.

Other providers: the file is the AWS S3 format. Cloudflare R2, DigitalOcean Spaces and MinIO
support lifecycle rules differently (not every provider has an infrequent-access class).
Configure the equivalent in that provider's console and keep the same prefixes and the
no-expiration rule.

The test `src/shared/storageLifecycle.test.ts` keeps the rule's prefixes in step with the
prefixes in `src/shared/storage.ts`.

# 🦖 DinoDrop

DinoDrop is a lightweight text and file-sharing web app. Share text snippets with a short code, or upload documents and images up to **50 MiB** and share them with a custom or automatically generated file code.

## Architecture

- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, and React Router.
- **Backend APIs:** Vercel Serverless Functions (`api/`) with shared server helpers (`server/`).
- **Database:** Neon PostgreSQL (`@neondatabase/serverless`) storing snippet records (`snippets`), file metadata (`shared_files`), and IP rate-limit counters (`rate_limits`).
- **File Storage:** Private Neon Object Storage bucket (`shared-files`) accessed via AWS SDK v3 (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`) with path-style addressing (`forcePathStyle: true`). Files transfer directly between the browser and Object Storage using short-lived presigned URLs so file payloads never pass through Vercel Functions.

## Features

### Text sharing
- Create a text snippet and edit it at `/e/:code`.
- Editing is protected by a private edit token generated on creation and stored as a SHA-256 hash in PostgreSQL.
- Use **Copy Editor Link** to copy `/e/:code#token=...`; opening the link on another device verifies the token against the backend, stores it locally, and strips the `#token=` fragment from the URL.
- Share the public read-only clipboard page at `/c/:code` (never includes the edit token). Click the dinosaur on `/c/:code` to copy the saved text.
- Text codes are 6 uppercase alphanumeric characters (`A–Z`, `0–9`).

### File sharing
- Upload supported documents and images up to **50 MiB (52,428,800 bytes) per file** via drag-and-drop or file picker.
- Choose a custom code containing 6–12 letters or digits, or leave the field blank to generate a 6-character code automatically.
- File codes use a `$` prefix to distinguish them from text codes (example: `$DBMS2026`). Duplicate active codes are rejected.
- Files are uploaded to a staging key (`pending/...`), verified server-side for exact byte size and file header/magic bytes, and promoted to an immutable `uploads/...` key in the private `shared-files` Neon Object Storage bucket.
- Supported extensions: `.pdf`, `.doc`, `.docx`, `.txt`, `.ppt`, `.pptx`, `.xls`, `.xlsx`, `.mdj`, `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`.
- Raster images (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`) render an inline preview; all files (including `.svg`) download with `Content-Disposition: attachment`.
- Uploaded files expire automatically after **24 hours** and are deleted from both PostgreSQL and Neon Object Storage (lazily on API access and via `/api/cron/cleanup`).

## Routes

| Route | Purpose |
|---|---|
| `/` | Create a text snippet, upload a file, or open an existing code. |
| `/e/:code` | Edit the text snippet associated with a code (or view read-only without a valid edit token). |
| `/c/:code` | Public clipboard page for a text snippet or shared file link. |
| `/f` | File upload / file access page. |
| `/f/$CODE` | File-sharing link. The `$` is part of the file code. |
| `/f/#CODE` | Upload result / file access URL format used by the app. |

## Tech stack

- React 18
- TypeScript
- Vite
- Tailwind CSS
- React Router 7
- Vercel Serverless Functions
- Neon PostgreSQL (`@neondatabase/serverless`)
- Neon Object Storage (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`)
- Lucide React icons

## Run locally

### Requirements

- Node.js (v20.19+ or v22+) and npm
- A Neon project with PostgreSQL and Neon Object Storage enabled (private bucket named `shared-files`)

### 1. Clone the repository

```bash
git clone https://github.com/brithvik8/dino-drop.git
cd dino-drop
```

### 2. Install dependencies

```bash
npm install
```

### 3. Configure environment variables

Copy the example environment file:

```bash
cp .env.example .env.local
```

Add your Neon PostgreSQL, Neon Object Storage, and cron credentials to `.env.local`:

```env
DATABASE_URL=
AWS_ENDPOINT_URL_S3=
AWS_ACCESS_KEY_ID=
AWS_SECRET_ACCESS_KEY=
AWS_REGION=
NEON_STORAGE_BUCKET=shared-files
CRON_SECRET=
```

All credentials are server-only and loaded by `api/` routes (and Vite's local `/api/*` dev middleware). Never prefix database or storage credentials with `VITE_`, as `VITE_` variables are bundled into browser code.

### 4. Set up the database and storage

Apply the SQL migrations in `db/migrations/` to your Neon PostgreSQL database (using a direct/unpooled connection string):

1. `db/migrations/000_initial_schema.sql` — creates `public.snippets`, `public.shared_files`, constraints, indexes, and the `updated_at` trigger.
2. `db/migrations/001_rate_limits.sql` — creates `public.rate_limits` for serverless IP rate limiting.

In Neon Object Storage, create a private bucket matching `NEON_STORAGE_BUCKET` (default `shared-files`) and ensure its S3 CORS policy allows `GET`, `PUT`, and `HEAD` from your production, preview, and local development origins.

### 5. Start the development server

```bash
npm run dev
```

Vite serves both the React frontend and the `/api/*` endpoints locally using `.env.local`.

### 6. Check the project

```bash
npm run typecheck
npm run lint
npm run build
```

To preview the built static frontend locally:

```bash
npm run preview
```

## Deploy to Vercel

1. Push the repository to GitHub and import it into Vercel (Vite framework preset).
2. In **Project Settings → Environment Variables**, add the following server-side variables for **Production** and **Preview**:
   - `DATABASE_URL`
   - `AWS_ENDPOINT_URL_S3`
   - `AWS_ACCESS_KEY_ID`
   - `AWS_SECRET_ACCESS_KEY`
   - `AWS_REGION`
   - `NEON_STORAGE_BUCKET`
   - `CRON_SECRET`
3. Deploy or redeploy after configuring environment variables.
4. `vercel.json` configures SPA routing for non-API routes (`/((?!api/).*)` → `/index.html`) and schedules a daily cleanup job at `/api/cron/cleanup` (`0 0 * * *`), authenticated via `CRON_SECRET`.

## Security and privacy notes

DinoDrop has no user accounts; sharing is based on knowing a code.

- **Text snippets:** `/c/:code` and `GET /api/snippets/:code` allow anyone who knows a code to read the snippet text. Editing (`PUT /api/snippets/:code`) requires the private edit token created with the snippet (`X-Edit-Token`), which is hashed with SHA-256 on the server and compared with `crypto.timingSafeEqual`. Do not store passwords or sensitive secrets in DinoDrop.
- **File sharing:** Files reside in a private Neon Object Storage bucket and are accessed only through short-lived presigned URLs. Uploads are verified server-side for byte size (≤ 50 MiB), `Content-Length` binding, and file magic bytes/headers before promotion from `pending/` to `uploads/`. Inline previews are enabled only for raster images (not `.svg`).
- **Quotas & abuse prevention:** Endpoints enforce Postgres-backed per-IP rate limiting, serialized global storage quota checks (`3.5 GiB` default cap), and automatic 24-hour expiration plus 15-minute abandoned staging cleanup.

## Repository

https://github.com/brithvik8/dino-drop

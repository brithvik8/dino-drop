# 🦖 DinoDrop

DinoDrop is a lightweight text and file-sharing web application built for fast, frictionless cross-device sharing without user accounts. Share text notes using a short 6-character code, or upload documents and images up to **50 MiB** using `#`-prefixed file codes backed by Neon PostgreSQL and private Neon Object Storage.

## Live Demo

- **Production:** https://dinodrop.vercel.app/
- **Repository:** https://github.com/brithvik8/dino-drop

---

## Features

### Text Sharing
- Create text snippets up to **512,000 characters** with either an automatically generated or custom 6-character code (`A–Z`, `0–9`).
- Edit snippets at `/e/:code`. Write access is authorized by a private edit token generated on creation and stored in `localStorage`.
- Share editing access across devices with **Copy Editor Link** (`/e/:code#token=...`). Opening the link verifies the token against the backend, persists it locally, and strips the `#token=` fragment from the browser URL.
- Share read-only text on `/c/:code` (without any edit token) and click the dinosaur icon to copy the saved text to your clipboard.

### File Sharing
- Upload documents and images via drag-and-drop or file picker from `/` (modal uploader) or `/f` (dedicated file page).
- Download shared files directly via short-lived presigned URLs from `/f/#CODE`.
- Raster images (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`) display an inline preview on `/f/#CODE`; all supported file types download as attachments (`Content-Disposition: attachment`).

### Custom and Automatically Generated Codes
- **Text codes:** Exactly 6 uppercase alphanumeric characters (`A–Z`, `0–9`) without a prefix.
- **File codes:** Start with `#` followed by 6 to 12 uppercase alphanumeric characters (`#` + `A–Z`, `0–9`). Leave the custom code input blank during upload to automatically generate a `#` + 6-character code.
- Duplicate active codes are rejected so existing snippets and active file shares cannot be overwritten.

### File Upload and Download Flow
- **Direct browser-to-storage transfers:** Vercel Serverless Functions issue short-lived presigned URLs (`PUT` for upload, `GET` for download/preview) so file bytes never pass through serverless function request or response bodies.
- **Two-phase verified upload:** Files are uploaded first to a staging key (`pending/...`), verified server-side for exact byte size and file header/magic bytes in `/api/files/complete`, and copied to an immutable `uploads/...` key before deleting the staging object and marking the database row `ready`.

### Supported File Formats
- **Maximum file size:** **50 MiB** (`52,428,800` bytes) per file.
- **Documents:** `.pdf`, `.doc`, `.docx`, `.txt`, `.ppt`, `.pptx`, `.xls`, `.xlsx`, `.mdj`
- **Images:** `.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`, `.svg`

### File Expiration
- Choose an expiration window at upload time:
  - **Never expire** *(default)* — stored with `expires_at = NULL`
  - **24 hours**
  - **7 days**
  - **30 days**
- Finite TTLs are initialized when the upload session starts and recalculated from the completion timestamp in `/api/files/complete`.
- Expired files are purged from both PostgreSQL and Neon Object Storage opportunistically on file API access and via scheduled daily cleanup (`/api/cron/cleanup`).
- Abandoned `pending` staging uploads older than **15 minutes** are automatically cleaned up regardless of the selected expiration option.

---

## How Code Sharing Works

DinoDrop strictly separates text codes and file codes by prefix:

| Input / Code | Kind | Format Rule | Target Route | Behavior |
|---|---|---|---|---|
| `CNLAB1` | Text snippet | Unprefixed, 6 chars (`^[A-Z0-9]{6}$`) | `/e/CNLAB1` (edit) / `/c/CNLAB1` (copy) | Resolves **only** to text snippets; never falls back to files. |
| `#CNLAB1` | Shared file | `#` prefix + 6–12 chars (`^#[A-Z0-9]{6,12}$`) | `/f/#CNLAB1` | Resolves **only** to shared files. |
| `$CNLAB1` | Unsupported | `$` prefix | Rejected | `$`-prefixed file codes are invalid and unsupported across UI and API routes. |

### Application Routes

| Route | Purpose |
|---|---|
| `/` | Homepage to create a snippet, upload a file, or navigate to an existing text (`CODE`) or file (`#CODE`) code. |
| `/e/:code` | Text snippet editor (or read-only view when no valid edit token is present). |
| `/c/:code` | Public clipboard page for copying a text snippet (`CNLAB1`) or opening a shared file link (`#CNLAB1`). |
| `/f` | File upload and access landing page (`src/App.tsx` routes both `/f` and `/f/:code`). |
| `/f/#CODE` | Canonical file-sharing and download URL (the `#` is part of the file code stored in PostgreSQL). |

> **How `/f/#CODE` works in the browser:** Browsers treat `#CODE` as a URL fragment (`location.hash`) and do not send it in the HTTP path. React Router loads `/f`, `extractFileCode` (`src/lib/code.ts`) extracts `#CODE` from `location.hash` (or `:code` on `/f/:code`), and API calls percent-encode `#` as `%23CODE` (for example `/api/files/%23CNLAB1`).

---

## Technology Stack

- **Frontend:** React 18, TypeScript, Vite, Tailwind CSS, React Router 7, Lucide React
- **Backend APIs:** Vercel Serverless Functions (`api/`) + shared Node.js TypeScript utilities (`server/`)
- **Database:** Neon PostgreSQL (`@neondatabase/serverless`)
- **Object Storage:** Neon Object Storage via AWS SDK v3 (`@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner`)
- **Hosting & Cron:** Vercel Hosting and Vercel Cron Jobs (`vercel.json`)

---

## Architecture

- **React Frontend (Vercel Hosting):** Single-page application served statically by Vercel with SPA rewrites (`/((?!api/).*)` → `/index.html`).
- **Vercel Serverless Functions (`api/`):** Stateless API endpoints handling snippet CRUD, token hashing/verification, upload initialization, upload completion verification, presigned download/preview URL generation, IP rate limiting, and cron cleanup.
- **Neon PostgreSQL:** Stores text snippets (`public.snippets`), file metadata (`public.shared_files`), and fixed-window IP rate-limit counters (`public.rate_limits`).
- **Neon Object Storage:** Private S3-compatible bucket (`shared-files`) accessed via AWS SDK v3 with path-style addressing (`forcePathStyle: true`). Browsers upload and download file bytes directly against Neon Object Storage using short-lived presigned URLs.

```text
Browser (React + Vite SPA on Vercel)
  ├── /api/snippets/* & /api/files/* ──▶ Vercel Serverless Functions ──▶ Neon PostgreSQL
  │                                            │                         (snippets, shared_files, rate_limits)
  │                                            │ issues short-lived presigned URLs
  └── Direct PUT / GET ────────────────────────┴──────────────────────▶ Neon Object Storage
                                                                         (private bucket: pending/ & uploads/)
```

---

## Project Structure

```text
dino-drop/
├── api/
│   ├── cron/
│   │   └── cleanup.ts          # Authenticated scheduled cleanup endpoint
│   ├── files/
│   │   ├── [code].ts           # Fetch file metadata & presigned GET URLs
│   │   ├── complete.ts         # Verify staged upload & promote pending/ -> uploads/
│   │   └── init.ts             # Validate metadata, enforce 4 GiB quota, issue presigned PUT URL
│   └── snippets/
│       ├── [code].ts           # Fetch / update text snippets & verify X-Edit-Token
│       └── index.ts            # Create text snippets & return private edit token
├── db/
│   └── migrations/
│       ├── 000_initial_schema.sql
│       ├── 001_rate_limits.sql
│       └── 002_nullable_expires_at.sql
├── public/
│   └── animal.png              # Spinosaurus logo asset
├── server/
│   ├── cleanup.ts              # Expired file, stale staging upload, and rate-limit cleanup
│   ├── db.ts                   # Neon PostgreSQL serverless client
│   ├── expiration.ts           # Expiration option allowlist & TTL helpers
│   ├── fileValidation.ts       # Extension, MIME, size, and magic-byte verification
│   ├── http.ts                 # Code regexes, token hashing, JSON parsing, IP rate limiting
│   └── storage.ts              # Neon Object Storage S3 client & presigned URL helpers
├── src/
│   ├── components/             # Dino clipboard SVG & SpinosaurusLogo components
│   ├── lib/
│   │   ├── api.ts              # Frontend API client & direct-to-storage upload helper
│   │   └── code.ts             # Text/file code validation, normalization, & URL helpers
│   ├── pages/
│   │   ├── DinoClipboard.tsx   # /c/:code public clipboard view
│   │   ├── Editor.tsx          # /e/:code snippet editor
│   │   ├── FileDownload.tsx    # /f & /f/#CODE upload/download view
│   │   └── Home.tsx            # Homepage & upload modal
│   ├── App.tsx                 # Route definitions
│   └── main.tsx                # Application entry point
├── .env.example                # Environment variable template (names only)
├── package.json
├── vercel.json                 # SPA rewrites & daily cron configuration
└── vite.config.ts              # Vite config + local /api/* dev middleware
```

---

## Local Installation and Setup

### Prerequisites

- **Node.js** (v20.19+ or v22+ recommended) and **npm**
- A **Neon** project with **PostgreSQL** and **Neon Object Storage** enabled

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

Copy `.env.example` to `.env.local` and populate it with your server-side credentials (never commit `.env.local`):

```bash
cp .env.example .env.local
```

### 4. Apply database migrations & configure Object Storage CORS

Run the SQL files in `db/migrations/` against your Neon PostgreSQL database (see [Database Setup and Migrations](#database-setup-and-migrations)), create a private Neon Object Storage bucket matching `NEON_STORAGE_BUCKET`, and configure bucket CORS to allow `GET`, `PUT`, and `HEAD` from your local origin (e.g., `http://localhost:5173`) and deployment origins.

### 5. Start the development server

```bash
npm run dev
```

Vite serves the React frontend and wires `/api/*` requests directly to `api/*.ts` handlers locally using `.env.local`.

### 6. Run verification checks

```bash
npm run typecheck
npm run lint
npm run build
```

---

## Environment Variables

Defined in [`.env.example`](.env.example):

| Variable | Required | Scope | Description |
|---|---|---|---|
| `DATABASE_URL` | Yes | Server-only | Neon PostgreSQL connection string for `snippets`, `shared_files`, and `rate_limits`. |
| `AWS_ENDPOINT_URL_S3` | Yes | Server-only | Neon Object Storage S3-compatible endpoint URL. |
| `AWS_ACCESS_KEY_ID` | Yes | Server-only | Neon Object Storage access key ID. |
| `AWS_SECRET_ACCESS_KEY` | Yes | Server-only | Neon Object Storage secret access key. |
| `AWS_REGION` | Yes | Server-only | Region configured for your Neon Object Storage endpoint. |
| `NEON_STORAGE_BUCKET` | Yes | Server-only | Private Neon Object Storage bucket name (e.g. `shared-files`). |
| `CRON_SECRET` | Production / Preview | Server-only | Bearer secret authenticating `/api/cron/cleanup` (`Authorization: Bearer <CRON_SECRET>`). Optional locally; required in hosted environments. |

> Never prefix database, storage, or cron secrets with `VITE_`. Variables without `VITE_` are excluded from Vite's client bundle and remain server-only.

---

## Database Setup and Migrations

Execute the versioned SQL migrations in `db/migrations/` in order using the Neon SQL Editor or `psql` with your database connection string:

1. [`db/migrations/000_initial_schema.sql`](db/migrations/000_initial_schema.sql) — Creates `public.snippets`, `public.shared_files`, constraints (`file_size` 1–52,428,800 bytes, `status` `pending`/`ready`), indexes, and the `snippets_updated_at` trigger.
2. [`db/migrations/001_rate_limits.sql`](db/migrations/001_rate_limits.sql) — Creates `public.rate_limits` and its expiration index for serverless IP rate limiting.
3. [`db/migrations/002_nullable_expires_at.sql`](db/migrations/002_nullable_expires_at.sql) — Drops the `NOT NULL` constraint and 24-hour default on `public.shared_files.expires_at` so permanent files can store `NULL`, and adds a partial index on non-null expiration timestamps.

---

## Deployment Instructions (Vercel)

1. Push the repository to GitHub and import the project into **Vercel** using the **Vite** framework preset.
2. In **Project Settings → Environment Variables**, configure all 7 variables from `.env.example` (`DATABASE_URL`, `AWS_ENDPOINT_URL_S3`, `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_REGION`, `NEON_STORAGE_BUCKET`, `CRON_SECRET`) for **Production** and **Preview**.
3. Ensure your Neon Object Storage bucket CORS policy allows `GET`, `PUT`, and `HEAD` from your production domain (`https://dinodrop.vercel.app`) and Vercel preview origins.
4. Deploy to Vercel. [`vercel.json`](vercel.json) automatically applies SPA rewrites for all non-`/api/*` routes and schedules a daily cleanup cron job (`0 0 * * *`) against `/api/cron/cleanup`.

---

## Security and Privacy

- **Edit authorization:** Snippets require a randomly generated 32-byte private edit token (`X-Edit-Token`) for updates. Tokens are stored in PostgreSQL as SHA-256 hashes and verified with `crypto.timingSafeEqual`. Public `/c/:code` links never include the edit token.
- **Private file storage:** Files are stored in a private Neon Object Storage bucket and accessed exclusively via short-lived presigned URLs: **5 minutes** (`300`s) for `PUT` uploads, up to **5 minutes** (`300`s) for `GET` downloads, and up to **1 hour** (`3600`s) for inline previews (download and preview TTLs are clamped so signed URLs never outlive a file's remaining expiration time).
- **Server-side upload verification:** Presigned `PUT` URLs bind exact `Content-Length` and target a temporary `pending/` key. Before promotion, `/api/files/complete` inspects the uploaded object's byte size and magic bytes/file headers (`HEAD` + ranged `GET`) and rejects tampered or disallowed payloads.
- **XSS-safe previews:** Inline previews are enabled only for raster images (`.png`, `.jpg`, `.jpeg`, `.gif`, `.webp`). SVG files and all documents are always served with `Content-Disposition: attachment` and never rendered inline.
- **Abuse & quota controls:** Serverless endpoints enforce PostgreSQL-backed per-IP rate limiting, parameterized SQL queries, and transaction-locked global storage quota enforcement (default **4 GiB**, optionally overridable via `MAX_TOTAL_STORAGE_BYTES`).
- **No account isolation:** Anyone who knows an unprefixed snippet code or `#`-prefixed file code can read/download its shared content. Avoid uploading passwords, secrets, or sensitive personal data.

---

## Future Improvements & Contributing

### Potential Future Enhancements
- Optional password protection or one-time download ("burn after reading") links for files and snippets.
- Upload progress bar for large files up to 50 MiB.
- Automated integration test suite wired into CI (`GitHub Actions`).

### Contributing
1. Fork the repository and create a feature branch from `main`.
2. Make focused changes and verify locally with `npm run typecheck`, `npm run lint`, and `npm run build`.
3. Ensure no `.env*` secrets or unrelated files are included, then open a pull request describing your changes.

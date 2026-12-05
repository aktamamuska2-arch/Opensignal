# OpenSignal Migration Plan (Phase 1–6)

## Prinsip Migrasi

Migrasi dilakukan secara inkremental di atas fondasi aplikasi yang ada: mempertahankan 3 agen Groq (`qwen/qwen3.8-27b`), 16 konektor keyless pada `CONNECTOR_REGISTRY`, skema epistemik, dan antarmuka React/Tailwind tanpa membangun ulang dari nol.

## Tahapan Migrasi

### Fase 1 — Kontrak Tipe, Validasi Blueprint, & Hardening Keamanan Dasar
- **Tipe Domain (`lib/opensignal/types.ts`)**: Menambahkan `WorkflowVersionRecord`, `InvestigationRunRecord`, `RuntimeTaskRecord`, `ExecutionEventRecord` (`seq` monotonik), `BranchProposalRecord`, `ApprovalRecord`, `WorkflowTemplateRecord`, `AuditLogRecord`, `AutonomyMode`, `RunGuardrails`, serta status `AWAITING_APPROVAL` dan `SKIPPED`.
- **Validasi Skema (`lib/opensignal/workflow-validation.ts`)**: Validasi Zod untuk blueprint DAG (`WorkflowBlueprintSchema`), batas guardrail (`RunGuardrailsSchema`), mode otonomi, dan impor/ekspor template.
- **Keamanan (`lib/opensignal/security.ts`)**: Parsing IPv6 128-bit `BigInt` + IPv4-mapped + CIDR privat lengkap, blokir host terobfuskasi, pembungkus `<UNTRUSTED_EVIDENCE>`, fungsi `redactSecrets()`, serta enkripsi AES-256-GCM at-rest (`encryptSecretAtRest`/`decryptSecretAtRest`) dengan pembacaan `OPENSIGNAL_ENCRYPTION_KEY` secara dinamis.

### Fase 2 — Lapisan Database, Migrasi, Autentikasi, & Konektor Tahan SSRF
- **Migrasi & Repositori (`lib/db/migrations.ts`, `sqlite.ts`, `postgres.ts`, `repository.ts`)**:
  - Migrasi SQLite berversi (`schema_migrations`), path default `.data/opensignal.sqlite` (override `OPENSIGNAL_DB_PATH`, fallback `/tmp/opensignal.sqlite`).
  - Adaptor PostgreSQL terparameterisasi (`pg` + `$1..$N`) bila `OPENSIGNAL_PG_URL`/`DATABASE_URL` aktif.
  - Enkripsi `runtime_api_key`, jaminan immutability `WorkflowVersion`, *atomic sequence allocation* (`BEGIN IMMEDIATE`) untuk `execution_events`, dan tabel `audit_logs`.
- **Autentikasi & Otorisasi (`lib/auth/session.ts`, `app/api/auth/*`)**:
  - Dukungan `OPENSIGNAL_ACCESS_TOKEN` atau klaim passcode awal (`scryptSync`), token sesi HMAC-SHA256 `os1.<payload>.<sig>` disimpan hanya di memori React (bukan `localStorage`/`sessionStorage`).
  - Penegakan kepemilikan investigasi (`owner_id`) serta audit akses.
- **Konektor (`lib/connectors/engine.ts`)**:
  - Resolusi DNS *fail-closed*, pemeriksaan redirect manual hingga 5 lompatan, pembacaan stream berbatas byte, *sliding-window* rate limit 60 detik, dan `AbortSignal` kooperatif.

### Fase 3 — Orkestrasi LangGraph.js & API Endpoints Baru
- **LangGraph Runtime (`lib/orchestration/*`)**:
  - `StateGraph` dengan `Send()` parallel dispatch per tahap, `SqliteCheckpointSaver` & `PostgresCheckpointSaver` dengan proteksi prototype-pollution.
  - Node `await_approval` terpisah untuk `interrupt()` agar resume tidak menduplikasi proposal.
  - Branch proposal dengan keputusan `APPROVED_RUN_ONLY`, `PROMOTED_TO_WORKFLOW` (membuat versi blueprint v2 tanpa mengubah v1), dan `REJECTED`.
  - Mendukung `pause`, `resume`, `cancel` (`AbortController`), *idempotent task retry*, dan *fork run* dari checkpoint/event.
- **API Routes**: Proteksi seluruh endpoint lama + penambahan `/api/auth/*`, `/api/templates`, `/api/investigations/[id]/{versions,runs}`, `/api/investigations/[id]/runs/[runId]/{events,retry,fork}`, `/api/investigations/[id]/proposals/[proposalId]/resolve`.

### Fase 4 — Analitik Deterministik & Disambiguasi Entitas
- Pemisahan `mediaTone`, `expressedOpinions`, dan `publicSentimentAssessment` (`isGeneralizableToPopulation: false`) di `analytics.ts`.
- Normalisasi kanonis `normalizeEntityCanonical()` dan ringkasan `entityDisambiguation`, serta integrasi ke Laporan Bagian 10 (`report-builder.ts`).

### Fase 5 — UI Dual Canvas, Replay Kronologis, & Gerbang Autentikasi
- **Dual Canvas (`WorkflowWorkspace.tsx`)**:
  - **Kanvas Desain (`DesignCanvas.tsx`)**: Mengedit draf, validasi skema, pustaka templat, menerbitkan versi blueprint immutable (`WorkflowVersion`).
  - **Kanvas Investigasi Langsung (`LiveInvestigationCanvas.tsx`)**: Read-only graph runtime, pemilih Autonomy Mode & Guardrails, streaming SSE dengan reconnect `Last-Event-ID`, panel Branch Proposals & Approval, retry per-task, dan fork run.
  - **Replay Investigasi (`ReplayView.tsx`)**: Rekonstruksi status task langkah demi langkah dari `execution_events` + fitur *"Fork dari Titik Ini"*.
- **Auth UI (`AuthContext.tsx`)**: Gerbang setup passcode awal / login di memori React dan tombol unduh laporan terautentikasi.

### Fase 6 — Pengujian Otomatis, Build, Lint, & Verifikasi Browser
- Suite pengujian unit (`lib/opensignal/core.test.ts` + `lib/opensignal/architecture.test.ts`) menggunakan `node:test`.
- Kompilasi, linting, dan audit end-to-end di Chromium headless (`playwright-cli`).

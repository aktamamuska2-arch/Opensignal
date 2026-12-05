# OpenSignal Architecture Review (Phase 0 Audit)

## 1. Ringkasan Audit Kode Aktual

Audit ini dilakukan terhadap kode aktual OpenSignal di workspace (Next.js 15, React 19, TypeScript, `@xyflow/react`, Groq SDK, Zod, SQLite `node:sqlite`, Tailwind CSS 4, Recharts, Motion).

### Temuan Arsitektural Utama

1. **Orkestrasi Eksekusi Masih Berurutan & Monolitik (`lib/agents/orchestrator.ts`)**
   - `runWorkflowDAG()` mengeksekusi simpul satu per satu menggunakan `computeExecutionOrder()` tanpa paralelisme cabang, tanpa *state checkpointing*, tanpa `interrupt()/resume` untuk *human-in-the-loop*, dan kontrol jeda/batal hanya memakai `activeControls` di memori proses.
   - `runSevenPhaseOrchestration()` sudah memiliki *bounded loop*, namun belum memakai graph state persisten sehingga tidak mendukung *resume*, *retry* per-task yang idempoten, atau *fork* eksekusi dari *checkpoint*.

2. **Pencampuran Blueprint Alur Kerja dengan State Eksekusi (`WorkflowWorkspace.tsx` & `orchestrator.ts`)**
   - Status runtime (`RUNNING`, `COMPLETED`, `FAILED`, `executionMs`, `lastOutputPreview`, `lastError`) ditulis langsung kembali ke kolom `workflow_nodes_json` milik investigasi.
   - Belum ada tabel terpisah untuk versi blueprint yang *immutable* (`WorkflowVersion`), entitas eksekusi (`InvestigationRun` & `RuntimeTask`), maupun log event *append-only* (`ExecutionEvent`).

3. **Keamanan & Proteksi Kredensial (`lib/opensignal/security.ts`, `lib/connectors/engine.ts`, `app/api/**`)**
   - `isPrivateOrLocalIp()` belum melakukan parsing IPv6 128-bit (`BigInt`) untuk seluruh rentang privat/loopback/IPv4-mapped/NAT64 maupun alamat angka terobfuskasi.
   - `fetchWithPolicy()` di `engine.ts` menggunakan `redirect: 'follow'` yang berisiko *redirect-based SSRF* ke host internal sebelum pengecekan kedua, serta membaca seluruh `arrayBuffer()` sebelum memeriksa `MAX_RESPONSE_BYTES`.
   - `agent_settings.runtime_api_key` disimpan sebagai *plaintext* di SQLite.
   - Rute API `/api/**` belum dilindungi autentikasi *Bearer token*, kepemilikan investigasi (`owner_id`), maupun jejak audit akses (`audit_logs`).

4. **Analitik & Resolusi Entitas (`lib/opensignal/analytics.ts`)**
   - `computeDeterministicAnalytics()` belum memisahkan secara eksplisit antara *Media Tone* (nada teks artikel/dokumen) dengan *Expressed Opinions* (kutipan/klaim opini eksplisit) serta batas inferensi populasi (`isGeneralizableToPopulation: false`).
   - Ekstraksi entitas belum memiliki normalisasi kanonis terpusat (`normalizeEntityCanonical`) untuk mengurangi duplikasi entitas variasi penulisan domain/IP/ASN/CVE/organisasi.

5. **Persistensi Database (`lib/db/sqlite.ts`)**
   - Skema tabel dibuat langsung di constructor tanpa pencatatan `schema_migrations`, default path mengarah ke `/tmp/opensignal.sqlite` alih-alih `.data/opensignal.sqlite`, dan belum tersedia adaptor `PostgreSQL` terparameterisasi (`$1..$N`).

## 2. Daftar Fitur & Aset yang Dipertahankan

- Tiga agen Groq independen (`recon`, `analyst`, `auditor`) beserta pemisahan tanggung jawab, konfigurasi kunci per-agen, dan model default `qwen/qwen3.8-27b`.
- Seluruh 16 konektor OSINT bebas-daftar pada `CONNECTOR_REGISTRY` (`lib/connectors/registry.ts`) beserta metadata ToS, batas laju, dan cache TTL.
- Skema epistemik `FACT`, `SOURCE_REPORTED_CLAIM`, `ANALYTICAL_INTERPRETATION`, `HYPOTHESIS`, `UNVERIFIED` dan `Report Builder` 12 bagian.
- Tema gelap grafit (`#090D12`), bahasa Indonesia konsisten, dan tata letak ruang kerja modular.

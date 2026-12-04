import { Pool, types, type PoolClient, type QueryResultRow } from "pg";
import { hashPassword } from "./password";
import { SOP_SEED } from "./sop-seed";
import { PENERIMA_SEED } from "./distribusi-seed";

// Kembalikan kolom DATE (OID 1082) sebagai string "YYYY-MM-DD" apa adanya,
// bukan objek Date (yang akan terserialisasi jadi ISO timestamp dengan TZ).
types.setTypeParser(types.builtins.DATE, (v) => v);

// Versi skema. Migrasi (82 statement DDL) dilewati saat versi tersimpan sama,
// sehingga cold start jauh lebih cepat (cukup 1 SELECT, bukan puluhan round-trip).
// WAJIB dinaikkan setiap ada perubahan skema (tabel/kolom/index/seed) baru.
const SCHEMA_VERSION = "2026-12-04.wrapped-prompt";

/**
 * Single shared connection pool. Cached on `globalThis` so it survives
 * hot-reload in dev and is reused across serverless invocations on Vercel.
 */
declare global {
  // eslint-disable-next-line no-var
  var __absensiPool: Pool | undefined;
  // eslint-disable-next-line no-var
  var __absensiSchemaReady: Promise<void> | undefined;
}

function connectionString(): string {
  const url =
    process.env.DATABASE_URL ||
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    "";
  if (!url) {
    throw new Error(
      "DATABASE_URL belum diset. Hubungkan Postgres (Vercel Postgres / Neon / Supabase) atau isi .env.local.",
    );
  }
  return url;
}

function needsSsl(url: string): boolean {
  if (/sslmode=disable/.test(url)) return false;
  if (/localhost|127\.0\.0\.1|::1/.test(url)) return false;
  return true;
}

export function getPool(): Pool {
  if (!global.__absensiPool) {
    const url = connectionString();
    global.__absensiPool = new Pool({
      connectionString: url,
      ssl: needsSsl(url) ? { rejectUnauthorized: false } : false,
      // Kecil agar aman di lingkungan serverless (banyak instance) dan tidak
      // menghabiskan kuota koneksi Postgres (Neon/Supabase free tier).
      max: 3,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 10_000,
      allowExitOnIdle: true,
      // Jaga koneksi TCP tetap hidup → hindari handshake ulang (lebih cepat saat
      // ada jeda antar-request pada instance yang sama).
      keepAlive: true,
      keepAliveInitialDelayMillis: 5_000,
      // Batas aman agar query yang macet tidak menahan koneksi & menumpuk.
      statement_timeout: 20_000,
      query_timeout: 20_000,
    });
    global.__absensiPool.on("error", (err) => {
      console.error("[absensi] pool error:", err.message);
    });
  }
  return global.__absensiPool;
}

export async function query<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  await ensureSchema();
  const res = await getPool().query<T>(text, params as never[]);
  return res.rows;
}

export async function queryRaw<T extends QueryResultRow = QueryResultRow>(
  text: string,
  params: unknown[] = [],
): Promise<T[]> {
  const res = await getPool().query<T>(text, params as never[]);
  return res.rows;
}

export async function withClient<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    return await fn(client);
  } finally {
    client.release();
  }
}

/**
 * Idempotently create the schema, run lightweight migrations and seed defaults.
 * Cached per-instance so it runs only once. A transaction-level advisory lock
 * prevents two concurrent cold starts from racing each other.
 */
export function ensureSchema(): Promise<void> {
  if (!global.__absensiSchemaReady) {
    global.__absensiSchemaReady = doEnsureSchema().catch((err) => {
      global.__absensiSchemaReady = undefined;
      throw err;
    });
  }
  return global.__absensiSchemaReady;
}

async function doEnsureSchema(): Promise<void> {
  // Fast-path lock-free: cukup 1 SELECT tanpa transaksi/advisory lock. Pada
  // kondisi normal (skema sudah versi terkini) inilah satu-satunya round-trip
  // sebelum query pertama, sehingga cold start serverless jauh lebih cepat —
  // tak perlu BEGIN + pg_advisory_xact_lock + CREATE TABLE + COMMIT (±5 round-
  // trip ke Postgres). Jika app_meta belum ada (deploy pertama), SELECT gagal
  // dan kita lanjut ke migrasi penuh berkunci di bawah.
  try {
    const verFast = (
      await getPool().query<{ v: string }>(
        `SELECT v FROM app_meta WHERE k = 'schema_version'`,
      )
    ).rows[0]?.v;
    if (verFast === SCHEMA_VERSION) return;
  } catch {
    // app_meta belum ada — jalankan migrasi penuh (berkunci) di bawah.
  }

  const client = await getPool().connect();
  try {
    await client.query("BEGIN");
    // Bebaskan transaksi migrasi dari statement_timeout pool (20s). Backfill
    // UPDATE table-scan pada data produksi yang sudah besar bisa >20s; bila
    // kena timeout, transaksi migrasi throw dan SEMUA query gagal (ensureSchema
    // dipanggil sebelum tiap query). SET LOCAL hanya berlaku di transaksi ini.
    await client.query("SET LOCAL statement_timeout = 0");
    await client.query("SELECT pg_advisory_xact_lock(7263011)");
    // Migrasi tak boleh dibunuh oleh statement_timeout aplikasi (20 dtk):
    // sebagian backfill (UPDATE seluruh tabel) bisa >20 dtk saat data besar,
    // dan bila timeout → transaksi rollback → seluruh query gagal (situs down).
    // Nolkan timeout khusus transaksi migrasi ini saja (SET LOCAL).
    await client.query("SET LOCAL statement_timeout = 0");
    await client.query("SET LOCAL lock_timeout = 0");

    // Fast-path: lewati seluruh migrasi bila skema sudah pada versi terkini.
    await client.query(`CREATE TABLE IF NOT EXISTS app_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
    const verNow = (
      await client.query<{ v: string }>(`SELECT v FROM app_meta WHERE k = 'schema_version'`)
    ).rows[0]?.v;
    if (verNow === SCHEMA_VERSION) {
      await client.query("COMMIT");
      return;
    }

    if (verNow === "2026-10-20b.tte-peran" && SCHEMA_VERSION === "2026-12-04.wrapped-prompt") {
      await client.query("ALTER TABLE users ADD COLUMN IF NOT EXISTS wrapped_prompt_seen_at TIMESTAMPTZ");
      await client.query("UPDATE app_meta SET v = $1 WHERE k = 'schema_version'", [SCHEMA_VERSION]);
      await client.query("COMMIT");
      return;
    }

    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id            SERIAL PRIMARY KEY,
        nama          TEXT NOT NULL,
        username      TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role          TEXT NOT NULL DEFAULT 'staff',
        jabatan       TEXT,
        nip           TEXT,
        aktif         BOOLEAN NOT NULL DEFAULT TRUE,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    // --- Laporan keuangan pribadi karyawan (privat per akun) ---
    // Disimpan sebagai satu baris per user; angka disimpan di kolom JSONB `data`.
    // Sinkron lintas perangkat saat login. Tidak ditampilkan di panel admin.
    await client.query(`
      CREATE TABLE IF NOT EXISTS finansial_pribadi (
        user_id     INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        data        JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    await client.query(`
      CREATE TABLE IF NOT EXISTS settings (
        id              INTEGER PRIMARY KEY DEFAULT 1,
        nama_dapur      TEXT NOT NULL DEFAULT 'Dapur MBG',
        alamat          TEXT NOT NULL DEFAULT '',
        lat             DOUBLE PRECISION NOT NULL DEFAULT -7.8657,
        lng             DOUBLE PRECISION NOT NULL DEFAULT 111.4625,
        radius_m        INTEGER NOT NULL DEFAULT 150,
        geofence_aktif  BOOLEAN NOT NULL DEFAULT TRUE,
        selfie_wajib    BOOLEAN NOT NULL DEFAULT TRUE,
        jam_masuk       TEXT NOT NULL DEFAULT '07:00',
        jam_pulang      TEXT NOT NULL DEFAULT '15:00',
        tz              TEXT NOT NULL DEFAULT 'Asia/Jakarta',
        updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
        CONSTRAINT settings_singleton CHECK (id = 1)
      );
    `);

    // --- Divisi: jam kerja/shift per divisi (mendukung shift lintas hari) ---
    await client.query(`
      CREATE TABLE IF NOT EXISTS divisi (
        id              SERIAL PRIMARY KEY,
        nama            TEXT NOT NULL UNIQUE,
        jam_masuk       TEXT NOT NULL DEFAULT '07:00',
        jam_pulang      TEXT NOT NULL DEFAULT '15:00',
        toleransi_menit INTEGER NOT NULL DEFAULT 10,
        warna           TEXT,
        aktif           BOOLEAN NOT NULL DEFAULT TRUE,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);

    // users -> divisi
    await client.query(
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS divisi_id INTEGER REFERENCES divisi(id) ON DELETE SET NULL`,
    );

    // divisi -> jobdesk (uraian tugas yang diisi admin)
    await client.query(
      `ALTER TABLE divisi ADD COLUMN IF NOT EXISTS jobdesk TEXT`,
    );

    // users -> foto profil & bio/status (untuk kartu pegawai)
    await client.query(
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS foto_profil TEXT`,
    );
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS bio TEXT`);

    // users -> penyesuaian foto kartu (zoom & posisi) agar wajah tidak ke-crop
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS foto_zoom REAL NOT NULL DEFAULT 1`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS foto_pos_x REAL NOT NULL DEFAULT 50`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS foto_pos_y REAL NOT NULL DEFAULT 50`);

    // users -> tempat & tanggal lahir (untuk weton / laporan)
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS tempat_lahir TEXT`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS tanggal_lahir DATE`);

    // users -> jenis kelamin ('L'/'P') untuk analisa Shio & Fengshui (Angka Kua)
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS jenis_kelamin TEXT`);

    await client.query(`
      CREATE TABLE IF NOT EXISTS attendance (
        id              SERIAL PRIMARY KEY,
        user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tanggal         DATE NOT NULL,
        check_in        TIMESTAMPTZ,
        check_out       TIMESTAMPTZ,
        status_masuk    TEXT,
        check_in_lat    DOUBLE PRECISION,
        check_in_lng    DOUBLE PRECISION,
        check_in_jarak  DOUBLE PRECISION,
        check_out_lat   DOUBLE PRECISION,
        check_out_lng   DOUBLE PRECISION,
        check_out_jarak DOUBLE PRECISION,
        selfie_in       TEXT,
        selfie_out      TEXT,
        catatan         TEXT,
        UNIQUE (user_id, tanggal)
      );
    `);

    // --- Migrasi attendance: dari "per hari" ke "per shift/jam" ---
    // Kolom shift baru (snapshot jadwal + tanggal kerja shift).
    await client.query(
      `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS shift_tanggal DATE`,
    );
    await client.query(
      `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS divisi_id INTEGER`,
    );
    await client.query(
      `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS shift_masuk TEXT`,
    );
    await client.query(
      `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS shift_pulang TEXT`,
    );
    // Suasana hati (mood) yang dilaporkan pegawai saat absen masuk (opsional).
    await client.query(
      `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS mood TEXT`,
    );
    // Deteksi emosi wajah oleh AI (face-api) saat absen — dipakai untuk grafik
    // emosi di laman karyawan. `emosi` = kunci ekspresi dominan (happy/sad/…),
    // `bahagia` = probabilitas ekspresi "happy" (0..1) untuk tren kebahagiaan.
    await client.query(
      `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS emosi TEXT`,
    );
    await client.query(
      `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS bahagia DOUBLE PRECISION`,
    );
    // Backfill tanggal kerja shift untuk baris lama.
    await client.query(
      `UPDATE attendance SET shift_tanggal = tanggal WHERE shift_tanggal IS NULL`,
    );
    // Lepas batasan unik per-hari & izinkan tanggal kosong (shift berbasis jam).
    await client.query(
      `ALTER TABLE attendance DROP CONSTRAINT IF EXISTS attendance_user_id_tanggal_key`,
    );
    await client.query(
      `ALTER TABLE attendance ALTER COLUMN tanggal DROP NOT NULL`,
    );

    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_attendance_tanggal ON attendance (tanggal)`,
    );
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_attendance_shift ON attendance (shift_tanggal)`,
    );
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_attendance_user ON attendance (user_id)`,
    );
    // Rekap/peringkat: gabung presensi per pegawai pada rentang tanggal shift.
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_attendance_user_shift ON attendance (user_id, shift_tanggal)`,
    );

    // --- Sub-shift per divisi (mis. Keamanan: pagi/siang/malam) ---
    await client.query(`
      CREATE TABLE IF NOT EXISTS divisi_shift (
        id              SERIAL PRIMARY KEY,
        divisi_id       INTEGER NOT NULL REFERENCES divisi(id) ON DELETE CASCADE,
        nama            TEXT NOT NULL,
        jam_masuk       TEXT NOT NULL,
        jam_pulang      TEXT NOT NULL,
        toleransi_menit INTEGER NOT NULL DEFAULT 10,
        urutan          INTEGER NOT NULL DEFAULT 0,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_divisi_shift_divisi ON divisi_shift (divisi_id)`,
    );

    // --- Event absensi (mis. "General Cleaning" — semua serentak, hari tertentu) ---
    await client.query(`
      CREATE TABLE IF NOT EXISTS event_absensi (
        id              SERIAL PRIMARY KEY,
        nama            TEXT NOT NULL,
        tanggal         DATE NOT NULL,
        jam_masuk       TEXT NOT NULL,
        jam_pulang      TEXT NOT NULL,
        toleransi_menit INTEGER NOT NULL DEFAULT 15,
        aktif           BOOLEAN NOT NULL DEFAULT TRUE,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_event_tanggal ON event_absensi (tanggal)`,
    );
    // Titik GPS opsional per event — kalau diisi, peserta event absen di
    // koordinat ini; penjaga dapur tetap absen di titik dapur.
    await client.query(`ALTER TABLE event_absensi ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION`);
    await client.query(`ALTER TABLE event_absensi ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION`);
    await client.query(`ALTER TABLE event_absensi ADD COLUMN IF NOT EXISTS radius_m INTEGER`);
    await client.query(`ALTER TABLE attendance ADD COLUMN IF NOT EXISTS lokasi TEXT`);
    // Peserta event: bila terisi, event hanya berlaku untuk mereka.
    await client.query(`
      CREATE TABLE IF NOT EXISTS event_peserta (
        event_id INTEGER NOT NULL REFERENCES event_absensi(id) ON DELETE CASCADE,
        user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        PRIMARY KEY (event_id, user_id)
      );
    `);

    // Jejak shift/event yang dipakai saat absen (untuk rekap).
    await client.query(
      `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS divisi_shift_id INTEGER`,
    );
    await client.query(
      `ALTER TABLE attendance ADD COLUMN IF NOT EXISTS event_id INTEGER`,
    );
    // Self-healing: versi lawas pernah membuat FK event_id -> tabel "events"
    // (sudah tidak dipakai). Arahkan ulang ke event_absensi agar insert tidak
    // gagal foreign key.
    await client.query(`
      DO $mig$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          JOIN pg_class ft ON ft.oid = c.confrelid
          WHERE t.relname = 'attendance'
            AND c.conname = 'attendance_event_id_fkey'
            AND ft.relname <> 'event_absensi'
        ) THEN
          ALTER TABLE attendance DROP CONSTRAINT attendance_event_id_fkey;
          UPDATE attendance SET event_id = NULL
           WHERE event_id IS NOT NULL
             AND event_id NOT IN (SELECT id FROM event_absensi);
          ALTER TABLE attendance ADD CONSTRAINT attendance_event_id_fkey
            FOREIGN KEY (event_id) REFERENCES event_absensi(id) ON DELETE SET NULL;
        END IF;
      END
      $mig$;
    `);

    // Seed singleton settings row.
    await client.query(
      `INSERT INTO settings (id) VALUES (1) ON CONFLICT (id) DO NOTHING`,
    );

    // ================= MULTI-DAPUR (SPPG) =================
    // Tiap SPPG/dapur punya konfigurasi (lokasi, geofence, jam, zona waktu)
    // sendiri. Semua akun/divisi/event/absensi terikat ke satu sppg_id.
    await client.query(`
      CREATE TABLE IF NOT EXISTS sppg (
        id              SERIAL PRIMARY KEY,
        nama            TEXT NOT NULL,
        alamat          TEXT NOT NULL DEFAULT '',
        lat             DOUBLE PRECISION NOT NULL DEFAULT -7.8657,
        lng             DOUBLE PRECISION NOT NULL DEFAULT 111.4625,
        radius_m        INTEGER NOT NULL DEFAULT 150,
        geofence_aktif  BOOLEAN NOT NULL DEFAULT TRUE,
        selfie_wajib    BOOLEAN NOT NULL DEFAULT TRUE,
        jam_masuk       TEXT NOT NULL DEFAULT '07:00',
        jam_pulang      TEXT NOT NULL DEFAULT '15:00',
        tz              TEXT NOT NULL DEFAULT 'Asia/Jakarta',
        aktif           BOOLEAN NOT NULL DEFAULT TRUE,
        -- Jenis unit: 'dapur' (SPPG/catering, fitur lengkap) atau 'perusahaan'
        -- (kantor/usaha — hanya absensi & kepegawaian, fitur dapur disembunyikan).
        -- Satu database, satu skema; pembeda cukup kolom ini + tema tampilan.
        jenis           TEXT NOT NULL DEFAULT 'dapur',
        -- Logo unit (data URL / URL). Kosong = pakai lambang default (BGN untuk
        -- dapur, atau inisial korporat untuk perusahaan).
        logo_url        TEXT NOT NULL DEFAULT '',
        created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    // Kolom untuk basis data lama (tabel sppg sudah ada sebelum fitur ini).
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS jenis TEXT NOT NULL DEFAULT 'dapur'`);
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS logo_url TEXT NOT NULL DEFAULT ''`);
    // --- SOP (Standar Operasional Prosedur) per dapur --- (butuh tabel sppg)
    await client.query(`
      CREATE TABLE IF NOT EXISTS sop (
        id               SERIAL PRIMARY KEY,
        sppg_id          INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        kode             TEXT NOT NULL DEFAULT '',
        judul            TEXT NOT NULL,
        kategori         TEXT NOT NULL DEFAULT 'Umum',
        tujuan           TEXT NOT NULL DEFAULT '',
        ruang_lingkup    TEXT NOT NULL DEFAULT '',
        penanggung_jawab TEXT NOT NULL DEFAULT '',
        prosedur         TEXT NOT NULL DEFAULT '',
        referensi        TEXT NOT NULL DEFAULT '',
        urutan           INTEGER NOT NULL DEFAULT 0,
        aktif            BOOLEAN NOT NULL DEFAULT TRUE,
        created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_sop_sppg ON sop (sppg_id)`);

    // --- Distribusi: kepala SPPG & harga pagu per porsi ---
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS kepala_sppg TEXT NOT NULL DEFAULT ''`);
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS harga_besar INTEGER NOT NULL DEFAULT 10000`);
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS harga_kecil INTEGER NOT NULL DEFAULT 8000`);
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS harga_b3 INTEGER NOT NULL DEFAULT 8000`);
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS ahli_gizi TEXT NOT NULL DEFAULT 'Dyah Paramita Ratna Muda'`);
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS koordinator TEXT NOT NULL DEFAULT 'Panji Vatorrohman'`);
    // Paket langganan + masa aktif (monetisasi). Dapur lama default 'pro' (penuh).
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS paket TEXT NOT NULL DEFAULT 'pro'`);
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS paket_until DATE`);
    // Periode papan peringkat yang ditampilkan ke karyawan (2 minggu, Minggu–Sabtu).
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS leaderboard_from DATE`);
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS leaderboard_to DATE`);

    // Master penerima (sekolah/SERDIK & kelompok B3 posyandu).
    await client.query(`
      CREATE TABLE IF NOT EXISTS penerima (
        id        SERIAL PRIMARY KEY,
        sppg_id   INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        jenis     TEXT NOT NULL DEFAULT 'serdik',
        nama      TEXT NOT NULL,
        jenjang   TEXT NOT NULL DEFAULT '',
        besar     INTEGER NOT NULL DEFAULT 0,
        kecil     INTEGER NOT NULL DEFAULT 0,
        b3        INTEGER NOT NULL DEFAULT 0,
        pj        INTEGER NOT NULL DEFAULT 0,
        jam_kirim TEXT NOT NULL DEFAULT '07:00',
        urutan    INTEGER NOT NULL DEFAULT 0,
        aktif     BOOLEAN NOT NULL DEFAULT TRUE
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_penerima_sppg ON penerima (sppg_id)`);
    // Sub-kategori B3: "balita" / "bumil" / "busui" agar porsi tidak tercampur.
    await client.query(`ALTER TABLE penerima ADD COLUMN IF NOT EXISTS kategori TEXT NOT NULL DEFAULT ''`);
    // Sinkronkan kategori B3 dari NAMA (tanpa syarat) — data lama bisa terlanjur
    // salah kategori (mis. semua 'bumil'/'b2'), jadi selalu perbaiki dari nama.
    // Urutan penting: MENYUSUI/BUSUI dulu agar tidak tertimpa aturan lain.
    await client.query(
      `UPDATE penerima SET kategori = 'busui'
         WHERE jenis = 'b3' AND (UPPER(nama) LIKE '%MENYUSUI%' OR UPPER(nama) LIKE '%BUSUI%')
           AND kategori <> 'busui'`,
    );
    await client.query(
      `UPDATE penerima SET kategori = 'balita'
         WHERE jenis = 'b3' AND UPPER(nama) LIKE '%BALITA%' AND kategori <> 'balita'`,
    );
    await client.query(
      `UPDATE penerima SET kategori = 'bumil'
         WHERE jenis = 'b3' AND UPPER(nama) LIKE '%HAMIL%' AND kategori <> 'bumil'`,
    );
    // Sisanya (b3 tanpa pola nama yang jelas) default ke bumil.
    await client.query(
      `UPDATE penerima SET kategori = 'bumil'
         WHERE jenis = 'b3' AND kategori NOT IN ('balita','bumil','busui')`,
    );

    // Satu hari distribusi + baris penerima (angka bisa di-adjust harian).
    await client.query(`
      CREATE TABLE IF NOT EXISTS distribusi (
        id         SERIAL PRIMARY KEY,
        sppg_id    INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        tanggal    DATE NOT NULL,
        driver     TEXT NOT NULL DEFAULT '',
        menu       TEXT NOT NULL DEFAULT '',
        catatan    TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (sppg_id, tanggal)
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS distribusi_item (
        id            SERIAL PRIMARY KEY,
        distribusi_id INTEGER NOT NULL REFERENCES distribusi(id) ON DELETE CASCADE,
        penerima_id   INTEGER NOT NULL REFERENCES penerima(id) ON DELETE CASCADE,
        besar         INTEGER NOT NULL DEFAULT 0,
        kecil         INTEGER NOT NULL DEFAULT 0,
        b3            INTEGER NOT NULL DEFAULT 0,
        ikut          BOOLEAN NOT NULL DEFAULT TRUE,
        UNIQUE (distribusi_id, penerima_id)
      );
    `);
    // Menu terstruktur untuk form Uji Organoleptik (grup + item), per jenis penerima.
    await client.query(`ALTER TABLE distribusi ADD COLUMN IF NOT EXISTS menu_sekolah JSONB NOT NULL DEFAULT '[]'::jsonb`);
    await client.query(`ALTER TABLE distribusi ADD COLUMN IF NOT EXISTS menu_posyandu JSONB NOT NULL DEFAULT '[]'::jsonb`);
    // Menu Posyandu dipisah: Balita vs B2 (Bumil & Busui) — form organoleptik beda menu.
    await client.query(`ALTER TABLE distribusi ADD COLUMN IF NOT EXISTS menu_balita JSONB NOT NULL DEFAULT '[]'::jsonb`);
    await client.query(`ALTER TABLE distribusi ADD COLUMN IF NOT EXISTS menu_b2 JSONB NOT NULL DEFAULT '[]'::jsonb`);
    // Migrasi sekali: menu_posyandu lama dianggap menu Balita bila Balita masih kosong.
    await client.query(
      `UPDATE distribusi SET menu_balita = menu_posyandu
         WHERE menu_balita = '[]'::jsonb AND menu_posyandu <> '[]'::jsonb`,
    );

    // Laporan Kegiatan Harian (isi terstruktur + foto dokumentasi), per tanggal.
    await client.query(`
      CREATE TABLE IF NOT EXISTS laporan (
        id         SERIAL PRIMARY KEY,
        sppg_id    INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        tanggal    DATE NOT NULL,
        isi        JSONB NOT NULL DEFAULT '{}'::jsonb,
        foto       JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (sppg_id, tanggal)
      );
    `);

    // Berita Acara Akuntan tersimpan (arsip per tanggal). Menyimpan konten HTML
    // dokumen yang sudah diisi supaya bisa dibuka/cetak ulang & terdokumentasi.
    await client.query(`
      CREATE TABLE IF NOT EXISTS berita_acara (
        id          SERIAL PRIMARY KEY,
        sppg_id     INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        slug        TEXT NOT NULL DEFAULT '',
        judul       TEXT NOT NULL DEFAULT '',
        nomor       TEXT NOT NULL DEFAULT '',
        tanggal     DATE NOT NULL,
        konten_html TEXT NOT NULL DEFAULT '',
        dibuat_oleh TEXT NOT NULL DEFAULT '',
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_ba_sppg_tanggal ON berita_acara (sppg_id, tanggal DESC, id DESC)`,
    );

    // Laporan & Checklist Ahli Gizi tersimpan (arsip per tanggal). Struktur sama
    // dengan berita_acara namun tabel terpisah agar arsip gizi & akuntan tidak
    // bercampur — menyimpan konten HTML dokumen yang sudah diisi supaya bisa
    // dibuka/cetak ulang & terdokumentasi (laporan harian/mingguan, monitoring
    // suhu, checklist kebersihan, food waste, rekap PO, HACCP).
    await client.query(`
      CREATE TABLE IF NOT EXISTS laporan_gizi (
        id          SERIAL PRIMARY KEY,
        sppg_id     INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        slug        TEXT NOT NULL DEFAULT '',
        judul       TEXT NOT NULL DEFAULT '',
        nomor       TEXT NOT NULL DEFAULT '',
        tanggal     DATE NOT NULL,
        konten_html TEXT NOT NULL DEFAULT '',
        dibuat_oleh TEXT NOT NULL DEFAULT '',
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_gizi_sppg_tanggal ON laporan_gizi (sppg_id, tanggal DESC, id DESC)`,
    );

    // Dokumentasi Foto Kegiatan (9 foto per kegiatan), per tanggal + nama kegiatan.
    await client.query(`
      CREATE TABLE IF NOT EXISTS dokumentasi (
        id         SERIAL PRIMARY KEY,
        sppg_id    INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        tanggal    DATE NOT NULL,
        kegiatan   TEXT NOT NULL DEFAULT '',
        foto       JSONB NOT NULL DEFAULT '[]'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (sppg_id, tanggal, kegiatan)
      );
    `);

    // Data Kilometer Kendaraan: master kendaraan + entri KM harian (foto + angka).
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_driver BOOLEAN NOT NULL DEFAULT FALSE`);
    // Sub-admin scoped: akses khusus Distribusi / Laporan Harian (mirip driver).
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS akses_distribusi BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS akses_laporan BOOLEAN NOT NULL DEFAULT FALSE`);
    // Sub-admin scoped: akses Keuangan (Akuntan/Berita Acara) & Gizi (Ahli Gizi + Menu/Jadwal Menu).
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS akses_keuangan BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS akses_gizi BOOLEAN NOT NULL DEFAULT FALSE`);
    // Sub-admin scoped: akses modul Audit Dapur (auditor mutu). Hanya user yang
    // diberi akses ini (atau admin penuh) yang boleh membuka fitur audit.
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS akses_audit BOOLEAN NOT NULL DEFAULT FALSE`);
    // Petugas gudang keluar (persiapan/pengolahan/pemorsian): hanya boleh barang keluar.
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS akses_gudang_keluar BOOLEAN NOT NULL DEFAULT FALSE`);
    // Peringkat: sembunyikan pegawai berjadwal khusus (keamanan/admin) dari papan.
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS leaderboard_hidden BOOLEAN NOT NULL DEFAULT FALSE`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS wrapped_prompt_seen_at TIMESTAMPTZ`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS kendaraan (
        id        SERIAL PRIMARY KEY,
        sppg_id   INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        nopol     TEXT NOT NULL DEFAULT '',
        nama      TEXT NOT NULL DEFAULT '',
        konsumsi  NUMERIC NOT NULL DEFAULT 0,
        aktif     BOOLEAN NOT NULL DEFAULT TRUE,
        urutan    INTEGER NOT NULL DEFAULT 0
      );
    `);
    await client.query(`
      CREATE TABLE IF NOT EXISTS kilometer (
        id             SERIAL PRIMARY KEY,
        sppg_id        INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        kendaraan_id   INTEGER NOT NULL REFERENCES kendaraan(id) ON DELETE CASCADE,
        tanggal        DATE NOT NULL,
        km_berangkat   INTEGER NOT NULL DEFAULT 0,
        km_pulang      INTEGER NOT NULL DEFAULT 0,
        foto_berangkat TEXT NOT NULL DEFAULT '',
        foto_pulang    TEXT NOT NULL DEFAULT '',
        updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (kendaraan_id, tanggal)
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_kilometer_sppg_tgl ON kilometer (sppg_id, tanggal)`);

    // Gudang / Stok Opname: master barang + riwayat mutasi (masuk/keluar/opname).
    await client.query(`
      CREATE TABLE IF NOT EXISTS barang (
        id        SERIAL PRIMARY KEY,
        sppg_id   INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        nama      TEXT NOT NULL DEFAULT '',
        kategori  TEXT NOT NULL DEFAULT 'operasional',
        satuan    TEXT NOT NULL DEFAULT 'pcs',
        stok      NUMERIC NOT NULL DEFAULT 0,
        stok_min  NUMERIC NOT NULL DEFAULT 0,
        harga     NUMERIC NOT NULL DEFAULT 0,
        kode_akun TEXT NOT NULL DEFAULT '',
        catatan   TEXT NOT NULL DEFAULT '',
        aktif     BOOLEAN NOT NULL DEFAULT TRUE,
        urutan    INTEGER NOT NULL DEFAULT 0
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_barang_sppg ON barang (sppg_id)`);
    // Harga satuan & kode akun untuk Kartu Stok (nilai persediaan).
    await client.query(`ALTER TABLE barang ADD COLUMN IF NOT EXISTS harga NUMERIC NOT NULL DEFAULT 0`);
    await client.query(`ALTER TABLE barang ADD COLUMN IF NOT EXISTS kode_akun TEXT NOT NULL DEFAULT ''`);
    // Tanggal kadaluarsa terdekat (opsional) untuk peringatan keamanan pangan (FEFO).
    await client.query(`ALTER TABLE barang ADD COLUMN IF NOT EXISTS tanggal_kadaluarsa DATE`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS stok_mutasi (
        id           SERIAL PRIMARY KEY,
        sppg_id      INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        barang_id    INTEGER NOT NULL REFERENCES barang(id) ON DELETE CASCADE,
        tanggal      DATE NOT NULL,
        tipe         TEXT NOT NULL DEFAULT 'masuk',
        jumlah       NUMERIC NOT NULL DEFAULT 0,
        stok_sesudah NUMERIC NOT NULL DEFAULT 0,
        keterangan   TEXT NOT NULL DEFAULT '',
        oleh         TEXT NOT NULL DEFAULT '',
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_mutasi_barang ON stok_mutasi (barang_id, created_at DESC)`);

    // Bank Menu: resep menu + daftar bahan (jumlah dikunci pada porsi_dasar,
    // diskalakan linear ke porsi berapa pun). barang_id nullable = bahan ketik bebas.
    await client.query(`
      CREATE TABLE IF NOT EXISTS menu (
        id          SERIAL PRIMARY KEY,
        sppg_id     INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        nama        TEXT NOT NULL DEFAULT '',
        kategori    TEXT NOT NULL DEFAULT 'makan_siang',
        porsi_dasar INTEGER NOT NULL DEFAULT 1000,
        keterangan  TEXT NOT NULL DEFAULT '',
        aktif       BOOLEAN NOT NULL DEFAULT TRUE,
        urutan      INTEGER NOT NULL DEFAULT 0,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_menu_sppg ON menu (sppg_id)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS menu_bahan (
        id           SERIAL PRIMARY KEY,
        menu_id      INTEGER NOT NULL REFERENCES menu(id) ON DELETE CASCADE,
        barang_id    INTEGER REFERENCES barang(id) ON DELETE SET NULL,
        nama         TEXT NOT NULL DEFAULT '',
        satuan       TEXT NOT NULL DEFAULT 'kg',
        jumlah_dasar NUMERIC NOT NULL DEFAULT 0,
        pembulatan   TEXT NOT NULL DEFAULT 'desimal',
        komponen     TEXT NOT NULL DEFAULT 'lainnya',
        urutan       INTEGER NOT NULL DEFAULT 0
      );
    `);
    // Komponen gizi "Isi Piringku" per bahan (untuk cek kelengkapan gizi oleh ahli gizi).
    await client.query(`ALTER TABLE menu_bahan ADD COLUMN IF NOT EXISTS komponen TEXT NOT NULL DEFAULT 'lainnya'`);
    // HPP / food cost: harga satuan bahan + referensi harga yang tersimpan.
    await client.query(`ALTER TABLE menu_bahan ADD COLUMN IF NOT EXISTS harga NUMERIC NOT NULL DEFAULT 0`);
    await client.query(`ALTER TABLE menu_bahan ADD COLUMN IF NOT EXISTS pasar_ref TEXT NOT NULL DEFAULT ''`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_menu_bahan_menu ON menu_bahan (menu_id)`);

    // Jadwal menu per tanggal (siklus/periode): tempel menu Bank Menu ke tanggal,
    // dipisah sasaran 'reguler' (Besar+Kecil) vs 'b3' (Balita/Bumil/Busui).
    await client.query(`
      CREATE TABLE IF NOT EXISTS jadwal_menu (
        id        SERIAL PRIMARY KEY,
        sppg_id   INTEGER NOT NULL REFERENCES sppg(id) ON DELETE CASCADE,
        tanggal   DATE NOT NULL,
        sasaran   TEXT NOT NULL DEFAULT 'reguler',
        menu_id   INTEGER NOT NULL REFERENCES menu(id) ON DELETE CASCADE,
        urutan    INTEGER NOT NULL DEFAULT 0,
        UNIQUE (sppg_id, tanggal, sasaran, menu_id)
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_jadwal_menu_sppg_tgl ON jadwal_menu (sppg_id, tanggal)`);
    // Override jumlah porsi per tanggal (default = SUM penerima terdaftar bila baris tak ada).
    await client.query(`
      CREATE TABLE IF NOT EXISTS jadwal_porsi (
        id        SERIAL PRIMARY KEY,
        sppg_id   INTEGER NOT NULL REFERENCES sppg(id) ON DELETE CASCADE,
        tanggal   DATE NOT NULL,
        besar     INTEGER NOT NULL DEFAULT 0,
        kecil     INTEGER NOT NULL DEFAULT 0,
        b3        INTEGER NOT NULL DEFAULT 0,
        UNIQUE (sppg_id, tanggal)
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_jadwal_porsi_sppg_tgl ON jadwal_porsi (sppg_id, tanggal)`);

    // Realisasi harga beli aktual (HARGA AK) per bahan, per periode belanja
    // (dikunci oleh tanggal mulai + jumlah hari). Patokan (SP) sudah ada di menu_bahan.harga.
    await client.query(`
      CREATE TABLE IF NOT EXISTS belanja_ak (
        id         SERIAL PRIMARY KEY,
        sppg_id    INTEGER NOT NULL REFERENCES sppg(id) ON DELETE CASCADE,
        mulai      DATE NOT NULL,
        hari       INTEGER NOT NULL,
        bahan_key  TEXT NOT NULL,
        harga_ak   NUMERIC NOT NULL DEFAULT 0,
        UNIQUE (sppg_id, mulai, hari, bahan_key)
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_belanja_ak ON belanja_ak (sppg_id, mulai, hari)`);

    // === Fitur HR profesional: Izin/Cuti, Pengumuman, Jadwal, komponen gaji ===

    // Izin & Cuti: pengajuan karyawan → persetujuan admin.
    await client.query(`
      CREATE TABLE IF NOT EXISTS izin (
        id              SERIAL PRIMARY KEY,
        sppg_id         INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        jenis           TEXT NOT NULL DEFAULT 'izin',
        tanggal_mulai   DATE NOT NULL,
        tanggal_selesai DATE NOT NULL,
        alasan          TEXT NOT NULL DEFAULT '',
        lampiran        TEXT,
        status          TEXT NOT NULL DEFAULT 'pending',
        catatan_admin   TEXT,
        reviewed_by     INTEGER REFERENCES users(id) ON DELETE SET NULL,
        reviewed_at     TIMESTAMPTZ,
        created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_izin_sppg ON izin (sppg_id, status)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_izin_user ON izin (user_id, tanggal_mulai)`);

    // Pengumuman ke karyawan + jejak "sudah dibaca".
    await client.query(`
      CREATE TABLE IF NOT EXISTS pengumuman (
        id          SERIAL PRIMARY KEY,
        sppg_id     INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        judul       TEXT NOT NULL,
        isi         TEXT NOT NULL DEFAULT '',
        gambar      TEXT NOT NULL DEFAULT '',
        pinned      BOOLEAN NOT NULL DEFAULT FALSE,
        aktif       BOOLEAN NOT NULL DEFAULT TRUE,
        created_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pengumuman_sppg ON pengumuman (sppg_id, aktif)`);
    await client.query(`ALTER TABLE pengumuman ADD COLUMN IF NOT EXISTS gambar TEXT NOT NULL DEFAULT ''`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS pengumuman_baca (
        pengumuman_id INTEGER NOT NULL REFERENCES pengumuman(id) ON DELETE CASCADE,
        user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        read_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (pengumuman_id, user_id)
      );
    `);

    // Jadwal kerja/shift per karyawan per tanggal (roster).
    await client.query(`
      CREATE TABLE IF NOT EXISTS jadwal_kerja (
        id          SERIAL PRIMARY KEY,
        sppg_id     INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tanggal     DATE NOT NULL,
        jam_masuk   TEXT,
        jam_pulang  TEXT,
        keterangan  TEXT,
        libur       BOOLEAN NOT NULL DEFAULT FALSE,
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (user_id, tanggal)
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_jadwal_sppg ON jadwal_kerja (sppg_id, tanggal)`);

    // Komponen gaji per karyawan (untuk slip gaji otomatis).
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS gaji_harian INTEGER NOT NULL DEFAULT 0`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS tunjangan INTEGER NOT NULL DEFAULT 0`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS lembur_per_jam INTEGER NOT NULL DEFAULT 0`);
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS potongan_per_telat INTEGER NOT NULL DEFAULT 0`);
    // Peran HR: satu-satunya yang boleh mengisi data gaji & mengatur slip.
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS is_hr BOOLEAN NOT NULL DEFAULT FALSE`);
    // Lembur kini per HARI (bukan per jam); salin tarif lama sekali.
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS lembur_per_hari INTEGER NOT NULL DEFAULT 0`);
    await client.query(`UPDATE users SET lembur_per_hari = lembur_per_jam WHERE lembur_per_hari = 0 AND lembur_per_jam > 0`);
    // BPJS Ketenagakerjaan: ditampilkan sebagai status "Terbayar" (bukan nominal).
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS bpjs_tk BOOLEAN NOT NULL DEFAULT TRUE`);
    // Slip ditampilkan ke karyawan ini? (HR bisa mematikan per pegawai.)
    await client.query(`ALTER TABLE users ADD COLUMN IF NOT EXISTS slip_show BOOLEAN NOT NULL DEFAULT TRUE`);
    // Ambang lembur per divisi (jam kerja > nilai ini dihitung lembur). Default 10 jam.
    await client.query(`ALTER TABLE divisi ADD COLUMN IF NOT EXISTS lembur_min_jam INTEGER NOT NULL DEFAULT 10`);

    // Pengaturan slip gaji per dapur (dikelola HR): periode & jendela tampil.
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS slip_period_from DATE`);
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS slip_period_to DATE`);
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS slip_show_from TEXT`);
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS slip_show_until TEXT`);
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS slip_aktif BOOLEAN NOT NULL DEFAULT FALSE`);
    // Catatan (NB) tingkat dapur — tampil di bawah SEMUA slip karyawan.
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS slip_nb TEXT NOT NULL DEFAULT ''`);
    // Mode tanda tangan elektronik slip: 'dua' (penerima+penyetuju) | 'satu'
    // (penerima, HR bisa mewakili) | 'terima' (hanya status "sudah diterima").
    await client.query(`ALTER TABLE sppg ADD COLUMN IF NOT EXISTS slip_ttd_mode TEXT NOT NULL DEFAULT 'dua'`);

    // Tanda tangan elektronik slip per periode:
    //  - confirmed_at  : "diterima" oleh KARYAWAN (penerima).
    //  - hr_signed_*   : "disahkan" oleh ADMIN HR (penyetuju).
    // Kedua pihak bisa menandatangani; keaslian slip diverifikasi via QR bertanda
    // tangan (HMAC) pada halaman /verifikasi-slip.
    await client.query(`
      CREATE TABLE IF NOT EXISTS slip_konfirmasi (
        user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        periode_from  DATE NOT NULL,
        periode_to    DATE NOT NULL,
        confirmed_at  TIMESTAMPTZ,
        hr_signed_at  TIMESTAMPTZ,
        hr_signed_by  INTEGER REFERENCES users(id) ON DELETE SET NULL,
        hr_signed_nama TEXT,
        PRIMARY KEY (user_id, periode_from, periode_to)
      );
    `);
    // Kolom tanda tangan HR untuk basis data lama + izinkan confirmed_at kosong
    // (baris bisa dibuat HR lebih dulu sebelum karyawan mengonfirmasi).
    await client.query(`ALTER TABLE slip_konfirmasi ADD COLUMN IF NOT EXISTS hr_signed_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE slip_konfirmasi ADD COLUMN IF NOT EXISTS hr_signed_by INTEGER`);
    await client.query(`ALTER TABLE slip_konfirmasi ADD COLUMN IF NOT EXISTS hr_signed_nama TEXT`);
    await client.query(`ALTER TABLE slip_konfirmasi ALTER COLUMN confirmed_at DROP NOT NULL`);
    await client.query(`ALTER TABLE slip_konfirmasi ALTER COLUMN confirmed_at DROP DEFAULT`);

    // Dokumen cetak yang ditandatangani elektronik (self-hosted). Menyimpan isi
    // dokumen agar QR bisa menampilkan konten berkas saat diverifikasi.
    await client.query(`
      CREATE TABLE IF NOT EXISTS tte_dokumen (
        id          TEXT PRIMARY KEY,
        sppg_id     INTEGER,
        signer_uid  INTEGER,
        signer_nama TEXT,
        unit        TEXT NOT NULL DEFAULT '',
        jenis       TEXT NOT NULL DEFAULT 'Dokumen',
        waktu       TIMESTAMPTZ,
        peran       TEXT NOT NULL DEFAULT '',
        konten      TEXT NOT NULL DEFAULT '',
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`ALTER TABLE tte_dokumen ADD COLUMN IF NOT EXISTS peran TEXT NOT NULL DEFAULT ''`);

    // Penyesuaian slip per HARI (HR menimpa hasil absensi otomatis).
    // status: penuh | setengah | sakit | izin | alpha | libur. upah = nominal efektif hari itu.
    await client.query(`
      CREATE TABLE IF NOT EXISTS slip_adjust (
        id       SERIAL PRIMARY KEY,
        sppg_id  INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        user_id  INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tanggal  DATE NOT NULL,
        status   TEXT NOT NULL DEFAULT 'penuh',
        upah     NUMERIC NOT NULL DEFAULT 0,
        lembur   BOOLEAN NOT NULL DEFAULT FALSE,
        catatan  TEXT NOT NULL DEFAULT '',
        UNIQUE (user_id, tanggal)
      );
    `);

    // Hari khusus (kalender kerja) tingkat DAPUR — berlaku ke semua pegawai.
    // Mis. libur nasional / hari kegiatan (lomba HUT RI): pegawai tetap absen
    // tapi hari itu tidak dihitung upah bila `digaji` = FALSE. `slip_adjust`
    // per-pegawai tetap menang bila HR ingin pengecualian.
    await client.query(`
      CREATE TABLE IF NOT EXISTS hari_khusus (
        id         SERIAL PRIMARY KEY,
        sppg_id    INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        tanggal    DATE NOT NULL,
        keterangan TEXT NOT NULL DEFAULT '',
        digaji     BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (sppg_id, tanggal)
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_hari_khusus_sppg ON hari_khusus (sppg_id, tanggal)`);

    // Koreksi admin untuk Bank Menu / Generator Purchase. Data dasar (resep per
    // paket) berasal dari file JSON seed (RAB nyata). Tabel ini hanya menyimpan
    // PERUBAHAN per dapur: perbaiki qty/nama/harga sebuah bahan, atau sembunyikan
    // baris yang salah — tanpa mengubah seed. Generator = seed + override.
    await client.query(`
      CREATE TABLE IF NOT EXISTS bank_menu_override (
        id         SERIAL PRIMARY KEY,
        sppg_id    INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        paket_id   TEXT NOT NULL,
        bahan      TEXT NOT NULL,
        nama       TEXT,
        satuan     TEXT,
        per_porsi  NUMERIC,
        harga      NUMERIC,
        hidden     BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (sppg_id, paket_id, bahan)
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_bmo_sppg_paket ON bank_menu_override (sppg_id, paket_id)`);

    // KOREKSI KATALOG per dapur untuk Generator Menu (komposer): perbaiki nilai
    // default sebuah bahan (nama/satuan/per-porsi/harga) atau sembunyikan dari
    // pilihan — tanpa mengubah katalog seed. Berlaku untuk semua komposisi.
    await client.query(`
      CREATE TABLE IF NOT EXISTS bahan_catalog_override (
        id         SERIAL PRIMARY KEY,
        sppg_id    INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        bahan      TEXT NOT NULL,
        nama       TEXT,
        satuan     TEXT,
        per_porsi  NUMERIC,
        harga      NUMERIC,
        hidden     BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (sppg_id, bahan)
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_bco_sppg ON bahan_catalog_override (sppg_id)`);

    // RESEP CUSTOM per dapur untuk Generator Resep: admin membuat resep sendiri
    // (mis. "Sayur asem Jakarta") dengan jumlah bahan+bumbu total untuk `porsi_basis`
    // porsi. Saat generate, diskalakan linear (target / basis). items = JSONB
    // array {n:nama, s:satuan, q:jumlah utk basis, h:harga/satuan}.
    await client.query(`
      CREATE TABLE IF NOT EXISTS resep_custom (
        id          SERIAL PRIMARY KEY,
        sppg_id     INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        kategori    TEXT NOT NULL,
        nama        TEXT NOT NULL,
        porsi_basis NUMERIC NOT NULL DEFAULT 1000,
        items       JSONB NOT NULL DEFAULT '[]'::jsonb,
        catatan     TEXT NOT NULL DEFAULT '',
        oleh        TEXT NOT NULL DEFAULT '',
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_resep_custom_sppg ON resep_custom (sppg_id)`);

    // PEOPLE & CULTURE — survey penilaian kerja/employee voice. HR membuat survey,
    // mencentang karyawan sasaran, lalu "Tampilkan" → status aktif → muncul sbagai
    // popup WAJIB di laman karyawan terpilih; karyawan hanya bisa lanjut setelah
    // semua pertanyaan wajib terisi. `pertanyaan` = JSONB [{code,kategori,teks,tipe,wajib}].
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_survey (
        id          SERIAL PRIMARY KEY,
        sppg_id     INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        judul       TEXT NOT NULL,
        deskripsi   TEXT NOT NULL DEFAULT '',
        pertanyaan  JSONB NOT NULL DEFAULT '[]'::jsonb,
        anonim      BOOLEAN NOT NULL DEFAULT TRUE,
        min_responden INTEGER NOT NULL DEFAULT 5,
        status      TEXT NOT NULL DEFAULT 'aktif',
        dibuat_oleh TEXT NOT NULL DEFAULT '',
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        closed_at   TIMESTAMPTZ
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pc_survey_sppg ON pc_survey (sppg_id, status)`);
    // Sasaran karyawan (checklist HR) + status pengisian.
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_target (
        id         SERIAL PRIMARY KEY,
        survey_id  INTEGER NOT NULL REFERENCES pc_survey(id) ON DELETE CASCADE,
        user_id    INTEGER NOT NULL,
        status     TEXT NOT NULL DEFAULT 'pending',
        selesai_at TIMESTAMPTZ,
        UNIQUE (survey_id, user_id)
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pc_target_user ON pc_target (user_id, status)`);
    // Jawaban (1 per karyawan per survey). Identitas tetap disimpan untuk melacak
    // penyelesaian, tetapi tampilan HR hanya agregat (lihat API hasil) bila anonim.
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_jawaban (
        id         SERIAL PRIMARY KEY,
        survey_id  INTEGER NOT NULL REFERENCES pc_survey(id) ON DELETE CASCADE,
        user_id    INTEGER NOT NULL,
        jawaban    JSONB NOT NULL DEFAULT '{}'::jsonb,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (survey_id, user_id)
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pc_jawaban_survey ON pc_jawaban (survey_id)`);

    // ---- People & Culture lanjutan: peer/leadership, apresiasi, insiden, action plan, 1-on-1 ----
    // Penunjukan pimpinan/koordinator (untuk Feedback Pimpinan). Tak mengubah tabel users.
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_leader (
        sppg_id INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL,
        PRIMARY KEY (sppg_id, user_id)
      );
    `);
    // Siklus feedback rekan (peer) / pimpinan (leadership). raters & subjek = array user id (JSONB).
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_peer_cycle (
        id            SERIAL PRIMARY KEY,
        sppg_id       INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        judul         TEXT NOT NULL,
        tipe          TEXT NOT NULL DEFAULT 'peer',
        pertanyaan    JSONB NOT NULL DEFAULT '[]'::jsonb,
        raters        JSONB NOT NULL DEFAULT '[]'::jsonb,
        subjek        JSONB NOT NULL DEFAULT '[]'::jsonb,
        min_responden INTEGER NOT NULL DEFAULT 3,
        status        TEXT NOT NULL DEFAULT 'aktif',
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        closed_at     TIMESTAMPTZ
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pc_peer_cycle_sppg ON pc_peer_cycle (sppg_id, status)`);
    // Jawaban peer: 1 baris per (siklus, penilai, subjek). na=true bila "tidak cukup menilai".
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_peer_resp (
        id          SERIAL PRIMARY KEY,
        cycle_id    INTEGER NOT NULL REFERENCES pc_peer_cycle(id) ON DELETE CASCADE,
        reviewer_id INTEGER NOT NULL,
        subjek_id   INTEGER NOT NULL,
        jawaban     JSONB NOT NULL DEFAULT '{}'::jsonb,
        na          BOOLEAN NOT NULL DEFAULT FALSE,
        catatan     TEXT NOT NULL DEFAULT '',
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (cycle_id, reviewer_id, subjek_id)
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pc_peer_resp ON pc_peer_resp (cycle_id, subjek_id)`);
    // Apresiasi antarkaryawan (perilaku, bukan kompetisi).
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_recognition (
        id         SERIAL PRIMARY KEY,
        sppg_id    INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        dari_id    INTEGER NOT NULL,
        ke_id      INTEGER NOT NULL,
        kategori   TEXT NOT NULL,
        catatan    TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pc_recognition_sppg ON pc_recognition (sppg_id, created_at)`);
    // Lapor masalah / insiden & keluhan (laporan ≠ pelanggaran terbukti).
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_incident (
        id         SERIAL PRIMARY KEY,
        sppg_id    INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        pelapor_id INTEGER,
        kategori   TEXT NOT NULL,
        deskripsi  TEXT NOT NULL,
        tanggal    DATE,
        lokasi     TEXT NOT NULL DEFAULT '',
        pihak      TEXT NOT NULL DEFAULT '',
        saksi      TEXT NOT NULL DEFAULT '',
        berulang   BOOLEAN NOT NULL DEFAULT FALSE,
        dampak     TEXT NOT NULL DEFAULT '',
        urgensi    TEXT NOT NULL DEFAULT 'sedang',
        rahasia    BOOLEAN NOT NULL DEFAULT FALSE,
        status     TEXT NOT NULL DEFAULT 'SUBMITTED',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pc_incident_sppg ON pc_incident (sppg_id, status)`);
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_incident_update (
        id          SERIAL PRIMARY KEY,
        incident_id INTEGER NOT NULL REFERENCES pc_incident(id) ON DELETE CASCADE,
        status      TEXT NOT NULL,
        catatan     TEXT NOT NULL DEFAULT '',
        oleh        TEXT NOT NULL DEFAULT '',
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    // Action plan (dari masalah → PIC → deadline → review).
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_action (
        id             SERIAL PRIMARY KEY,
        sppg_id        INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        judul          TEXT NOT NULL,
        sumber         TEXT NOT NULL DEFAULT '',
        masalah        TEXT NOT NULL DEFAULT '',
        akar           TEXT NOT NULL DEFAULT '',
        tindakan       TEXT NOT NULL DEFAULT '',
        pic_user_id    INTEGER,
        prioritas      TEXT NOT NULL DEFAULT 'sedang',
        deadline       DATE,
        status         TEXT NOT NULL DEFAULT 'OPEN',
        hasil          TEXT NOT NULL DEFAULT '',
        review_date    DATE,
        expected_outcome TEXT NOT NULL DEFAULT '',
        created_by     TEXT NOT NULL DEFAULT '',
        created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pc_action_sppg ON pc_action (sppg_id, status)`);
    // Catatan 1-on-1 (akses khusus HR).
    await client.query(`
      CREATE TABLE IF NOT EXISTS pc_oneonone (
        id           SERIAL PRIMARY KEY,
        sppg_id      INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        user_id      INTEGER NOT NULL,
        tanggal      DATE NOT NULL,
        catatan      TEXT NOT NULL DEFAULT '',
        tindak_lanjut TEXT NOT NULL DEFAULT '',
        oleh         TEXT NOT NULL DEFAULT '',
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pc_oneonone ON pc_oneonone (sppg_id, user_id)`);

    // INFO GIZI PUBLIK: satu baris per (dapur, tanggal) berisi "poster" harian
    // yang dibuka publik tanpa login lewat scan QR (/info-gizi/<id-dapur>).
    // isi = JSONB InfoGiziIsi (menu per kategori, gizi porsi kecil/besar,
    // batas akhir konsumsi, peringatan). Lihat src/lib/info-gizi.ts.
    await client.query(`
      CREATE TABLE IF NOT EXISTS info_gizi (
        id         SERIAL PRIMARY KEY,
        sppg_id    INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        tanggal    DATE NOT NULL,
        isi        JSONB NOT NULL DEFAULT '{}'::jsonb,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (sppg_id, tanggal)
      );
    `);

    // Kasbon / hutang gaji per pegawai (ditampilkan di slip hanya bila ada yang belum lunas).
    await client.query(`
      CREATE TABLE IF NOT EXISTS kasbon (
        id         SERIAL PRIMARY KEY,
        sppg_id    INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        tanggal    DATE NOT NULL DEFAULT CURRENT_DATE,
        jumlah     NUMERIC NOT NULL DEFAULT 0,
        keterangan TEXT NOT NULL DEFAULT '',
        lunas      BOOLEAN NOT NULL DEFAULT FALSE,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_kasbon_user ON kasbon (user_id)`);

    // Pengaduan/aspirasi pegawai → manajemen (keluh kesah, penilaian, masalah).
    // user_id NULL = dikirim anonim. status: baru | dibaca | selesai.
    await client.query(`
      CREATE TABLE IF NOT EXISTS pengaduan (
        id           SERIAL PRIMARY KEY,
        sppg_id      INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
        anonim       BOOLEAN NOT NULL DEFAULT FALSE,
        kategori     TEXT NOT NULL DEFAULT 'lainnya',
        isi          TEXT NOT NULL,
        status       TEXT NOT NULL DEFAULT 'baru',
        balasan      TEXT,
        dibalas_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
        dibalas_at   TIMESTAMPTZ,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pengaduan_sppg ON pengaduan (sppg_id, status, created_at DESC)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pengaduan_user ON pengaduan (user_id, created_at DESC)`);

    // Balasan berantai (chat 2 arah) untuk tiap pengaduan. from_admin=TRUE bila
    // ditulis manajemen. Pesan awal pengaduan tetap disimpan di pengaduan.isi.
    await client.query(`
      CREATE TABLE IF NOT EXISTS pengaduan_pesan (
        id           SERIAL PRIMARY KEY,
        pengaduan_id INTEGER NOT NULL REFERENCES pengaduan(id) ON DELETE CASCADE,
        sppg_id      INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        from_admin   BOOLEAN NOT NULL DEFAULT FALSE,
        user_id      INTEGER REFERENCES users(id) ON DELETE SET NULL,
        isi          TEXT NOT NULL,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_pengaduan_pesan_thread ON pengaduan_pesan (pengaduan_id, created_at)`);

    await client.query(
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS sppg_id INTEGER REFERENCES sppg(id) ON DELETE SET NULL`,
    );
    // Hampir setiap query admin memfilter users per dapur (sppg_id).
    await client.query(`CREATE INDEX IF NOT EXISTS idx_users_sppg ON users (sppg_id)`);
    await client.query(
      `ALTER TABLE users ADD COLUMN IF NOT EXISTS is_super BOOLEAN NOT NULL DEFAULT FALSE`,
    );
    await client.query(
      `ALTER TABLE divisi ADD COLUMN IF NOT EXISTS sppg_id INTEGER REFERENCES sppg(id) ON DELETE CASCADE`,
    );
    await client.query(
      `ALTER TABLE event_absensi ADD COLUMN IF NOT EXISTS sppg_id INTEGER REFERENCES sppg(id) ON DELETE CASCADE`,
    );
    // Nama divisi cukup unik PER dapur (bukan global lagi).
    await client.query(`ALTER TABLE divisi DROP CONSTRAINT IF EXISTS divisi_nama_key`);

    // Dapur #1 = data lama. Ambil konfigurasi dari settings singleton.
    await client.query(`
      INSERT INTO sppg (id, nama, alamat, lat, lng, radius_m, geofence_aktif,
                        selfie_wajib, jam_masuk, jam_pulang, tz)
      SELECT 1, nama_dapur, alamat, lat, lng, radius_m, geofence_aktif,
             selfie_wajib, jam_masuk, jam_pulang, tz
        FROM settings WHERE id = 1
      ON CONFLICT (id) DO NOTHING;
    `);
    await client.query(
      `SELECT setval(pg_get_serial_sequence('sppg','id'),
              GREATEST((SELECT COALESCE(MAX(id),1) FROM sppg), 1), true)`,
    );
    // Backfill data lama ke Dapur #1.
    await client.query(`UPDATE users SET sppg_id = 1 WHERE sppg_id IS NULL`);
    await client.query(`UPDATE divisi SET sppg_id = 1 WHERE sppg_id IS NULL`);
    await client.query(`UPDATE event_absensi SET sppg_id = 1 WHERE sppg_id IS NULL`);
    // Unik nama divisi per dapur.
    await client.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uniq_divisi_sppg_nama ON divisi (sppg_id, lower(nama))`,
    );
    // Jadikan admin pertama sebagai Super Admin bila belum ada super admin.
    await client.query(`
      UPDATE users SET is_super = TRUE
       WHERE id = (SELECT id FROM users WHERE role = 'admin' ORDER BY id ASC LIMIT 1)
         AND NOT EXISTS (SELECT 1 FROM users WHERE is_super = TRUE);
    `);

    // Seed 3 shift untuk divisi keamanan (bila tabel shift masih kosong) agar
    // petugas keamanan bisa memilih shift sendiri & tidak terhitung terlambat.
    const shiftCount = await client.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM divisi_shift`,
    );
    if (Number(shiftCount.rows[0].c) === 0) {
      const keamanan = await client.query<{ id: number }>(
        `SELECT id FROM divisi WHERE nama ILIKE '%keamanan%' ORDER BY id LIMIT 1`,
      );
      if (keamanan.rows[0]) {
        const kid = keamanan.rows[0].id;
        const shifts: Array<[string, string, string, number, number]> = [
          ["Shift 1 (Pagi)", "07:00", "15:00", 10, 1],
          ["Shift 2 (Siang)", "15:00", "23:00", 10, 2],
          ["Shift 3 (Malam)", "23:00", "07:00", 10, 3],
        ];
        for (const [nama, jm, jp, tol, urut] of shifts) {
          await client.query(
            `INSERT INTO divisi_shift (divisi_id, nama, jam_masuk, jam_pulang, toleransi_menit, urutan)
             VALUES ($1, $2, $3, $4, $5, $6)`,
            [kid, nama, jm, jp, tol, urut],
          );
        }
      }
    }

    // Seed contoh divisi (hanya bila tabel divisi masih kosong). Termasuk
    // satu shift malam lintas hari sebagai contoh (22:00 -> 08:00).
    const divCount = await client.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM divisi`,
    );
    if (Number(divCount.rows[0].c) === 0) {
      // [nama, jam_masuk, jam_pulang, toleransi, jobdesk]
      const sampleDiv: Array<[string, string, string, number, string]> = [
        [
          "Persiapan Bahan",
          "05:00",
          "13:00",
          10,
          "Menerima & memeriksa bahan baku; mencuci, mengupas, dan memotong bahan; menimbang porsi sesuai menu; menjaga kebersihan area persiapan.",
        ],
        [
          "Dapur / Masak",
          "06:00",
          "14:00",
          10,
          "Memasak menu sesuai standar gizi & resep; mengontrol rasa dan kematangan; menjaga higiene saat memasak; merapikan peralatan masak.",
        ],
        [
          "Distribusi",
          "09:00",
          "17:00",
          10,
          "Mengemas makanan per porsi; mengecek jumlah paket; mengantar ke titik distribusi; mencatat serah-terima paket makanan.",
        ],
        [
          "Kebersihan",
          "13:00",
          "21:00",
          10,
          "Mencuci peralatan masak & makan; membersihkan lantai dan area dapur; mengelola sampah; sanitasi akhir sebelum tutup.",
        ],
        [
          "Keamanan Malam",
          "22:00",
          "08:00",
          15,
          "Menjaga keamanan area dapur pada malam hari; memeriksa pintu, gas, dan listrik; mencatat kejadian; serah-terima dengan shift pagi.",
        ],
      ];
      for (const [nama, jm, jp, tol, jobdesk] of sampleDiv) {
        await client.query(
          `INSERT INTO divisi (nama, jam_masuk, jam_pulang, toleransi_menit, jobdesk, sppg_id)
           VALUES ($1, $2, $3, $4, $5, 1) ON CONFLICT DO NOTHING`,
          [nama, jm, jp, tol, jobdesk],
        );
      }
    }

    // Seed initial admin + sample kitchen staff only when the table is empty.
    const { rows } = await client.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM users`,
    );
    if (Number(rows[0].c) === 0) {
      const adminUser = process.env.SEED_ADMIN_USERNAME || "admin";
      const adminPass = process.env.SEED_ADMIN_PASSWORD || "admin123";
      const adminNama = process.env.SEED_ADMIN_NAMA || "Administrator Dapur";
      const adminHash = await hashPassword(adminPass);

      await client.query(
        `INSERT INTO users (nama, username, password_hash, role, jabatan, sppg_id, is_super)
         VALUES ($1, $2, $3, 'admin', 'Kepala Dapur', 1, TRUE)`,
        [adminNama, adminUser, adminHash],
      );

      const staffPass = await hashPassword("dapur123");
      // [nama, username, jabatan, nip, nama_divisi, tempat_lahir, tanggal_lahir]
      const sampleStaff: Array<
        [string, string, string, string, string, string, string]
      > = [
        ["Siti Aminah", "siti", "Juru Masak", "DPR-001", "Dapur / Masak", "Ponorogo", "1980-09-08"],
        ["Budi Santoso", "budi", "Asisten Juru Masak", "DPR-002", "Dapur / Masak", "Ponorogo", "1990-05-11"],
        ["Rina Wulandari", "rina", "Staf Persiapan Bahan", "DPR-003", "Persiapan Bahan", "Ponorogo", "1995-12-02"],
        ["Joko Prasetyo", "joko", "Staf Distribusi", "DPR-004", "Distribusi", "Ponorogo", "1988-07-19"],
        ["Dewi Lestari", "dewi", "Staf Kebersihan", "DPR-005", "Kebersihan", "Ponorogo", "1992-03-25"],
      ];
      for (const [nama, username, jabatan, nip, divNama, tl, tgl] of sampleStaff) {
        await client.query(
          `INSERT INTO users (nama, username, password_hash, role, jabatan, nip, divisi_id, tempat_lahir, tanggal_lahir, sppg_id)
           VALUES ($1, $2, $3, 'staff', $4, $5,
                   (SELECT id FROM divisi WHERE nama = $6 AND sppg_id = 1), $7, $8, 1)`,
          [nama, username, staffPass, jabatan, nip, divNama, tl, tgl],
        );
      }
    }

    // Seed SOP awal (dari dokumen SOP SPPG) untuk dapur pertama, bila kosong.
    const sopCount = await client.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM sop`,
    );
    if (Number(sopCount.rows[0].c) === 0 && SOP_SEED.length > 0) {
      const firstSppg = await client.query<{ id: number }>(
        `SELECT id FROM sppg ORDER BY id ASC LIMIT 1`,
      );
      const sppgId = firstSppg.rows[0]?.id ?? 1;
      let urut = 1;
      for (const s of SOP_SEED) {
        await client.query(
          `INSERT INTO sop (sppg_id, kode, judul, kategori, tujuan, ruang_lingkup,
                            penanggung_jawab, prosedur, referensi, urutan)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
          [
            sppgId,
            s.kode,
            s.judul,
            s.kategori,
            s.tujuan,
            s.ruang_lingkup,
            s.penanggung_jawab,
            s.prosedur,
            s.referensi,
            urut++,
          ],
        );
      }
    }

    // Kepala SPPG default untuk dapur #1 (dari dokumen).
    await client.query(
      `UPDATE sppg SET kepala_sppg = 'Abdullah Indriawan' WHERE id = 1 AND (kepala_sppg IS NULL OR kepala_sppg = '')`,
    );

    // Seed master penerima (dari RAB) untuk dapur pertama, bila kosong.
    const penerimaCount = await client.query<{ c: string }>(
      `SELECT COUNT(*)::text AS c FROM penerima`,
    );
    if (Number(penerimaCount.rows[0].c) === 0 && PENERIMA_SEED.length > 0) {
      const firstSppg2 = await client.query<{ id: number }>(
        `SELECT id FROM sppg ORDER BY id ASC LIMIT 1`,
      );
      const sppgId2 = firstSppg2.rows[0]?.id ?? 1;
      let urut2 = 1;
      for (const p of PENERIMA_SEED) {
        await client.query(
          `INSERT INTO penerima (sppg_id, jenis, nama, jenjang, kategori, besar, kecil, b3, pj, jam_kirim, urutan)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [sppgId2, p.jenis, p.nama, p.jenjang, p.kategori, p.besar, p.kecil, p.b3, p.pj, p.jam_kirim, urut2++],
        );
      }
    }

    // Seed contoh barang gudang (operasional & bahan baku) bila kosong.
    const barangCount = await client.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM barang`);
    if (Number(barangCount.rows[0].c) === 0) {
      const firstSppgB = await client.query<{ id: number }>(`SELECT id FROM sppg ORDER BY id ASC LIMIT 1`);
      const sppgIdB = firstSppgB.rows[0]?.id ?? 1;
      const seed: [string, string, string, number][] = [
        // nama, kategori, satuan, stok_min
        ["Plastik Klip", "operasional", "pack", 5],
        ["Plastik Ompreng", "operasional", "pack", 5],
        ["Hair Net", "operasional", "pack", 3],
        ["Sarung Tangan Plastik", "operasional", "pack", 5],
        ["Masker", "operasional", "box", 3],
        ["Celemek", "operasional", "pcs", 2],
        ["Tisu", "operasional", "pack", 3],
        ["Sabun Cuci Piring", "operasional", "botol", 3],
        ["Label Menu", "operasional", "pack", 3],
        // Bahan Kering
        ["Beras", "bahan_kering", "kg", 25],
        ["Tepung Terigu", "bahan_kering", "kg", 10],
        ["Tepung Maizena", "bahan_kering", "kg", 3],
        ["Minyak Goreng", "bahan_kering", "liter", 10],
        ["Gula Pasir", "bahan_kering", "kg", 5],
        // Bumbu & Rempah
        ["Garam", "bumbu_rempah", "kg", 3],
        ["Kunyit Bubuk", "bumbu_rempah", "pack", 2],
        ["Bawang Merah", "bumbu_rempah", "kg", 5],
        ["Bawang Putih", "bumbu_rempah", "kg", 5],
        ["Kecap Manis", "bumbu_rempah", "botol", 5],
        ["Saus Tiram", "bumbu_rempah", "botol", 3],
        // Produk Olahan Dasar
        ["Pasta Tomat", "olahan_dasar", "botol", 2],
        ["Agar-agar", "olahan_dasar", "pack", 3],
        ["Perisa Makanan", "olahan_dasar", "botol", 2],
        ["Pewarna Makanan", "olahan_dasar", "botol", 2],
        // Bahan Fermentasi/Pelengkap
        ["Baking Powder", "fermentasi", "pack", 2],
        ["Terasi", "fermentasi", "pack", 2],
        ["SP / Pengembang", "fermentasi", "pack", 2],
        // Protein Hewani
        ["Telur", "protein_hewani", "kg", 10],
        // Susu & Olahannya
        ["Susu Kental Manis (SKM)", "susu_olahan", "kaleng", 5],
        ["Keju", "susu_olahan", "pack", 3],
        ["Margarin", "susu_olahan", "kg", 3],
        ["Ompreng / Food Tray", "packaging", "pcs", 50],
        ["Kotak Nasi", "packaging", "pack", 10],
        ["Kertas Nasi", "packaging", "pack", 10],
        ["Sendok Plastik", "packaging", "pack", 10],
        ["Kantong Plastik", "packaging", "pack", 10],
      ];
      let urutB = 1;
      for (const [nama, kategori, satuan, stokMin] of seed) {
        await client.query(
          `INSERT INTO barang (sppg_id, nama, kategori, satuan, stok, stok_min, aktif, urutan)
           VALUES ($1,$2,$3,$4,0,$5,TRUE,$6)`,
          [sppgIdB, nama, kategori, satuan, stokMin, urutB++],
        );
      }
    }

    // === Audit log: jejak aktivitas admin (siapa mengubah apa & kapan) ===
    await client.query(`
      CREATE TABLE IF NOT EXISTS audit_log (
        id         BIGSERIAL PRIMARY KEY,
        sppg_id    INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        user_nama  TEXT NOT NULL DEFAULT '',
        aksi       TEXT NOT NULL DEFAULT '',
        entitas    TEXT NOT NULL DEFAULT '',
        ringkasan  TEXT NOT NULL DEFAULT '',
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_audit_sppg ON audit_log (sppg_id, created_at DESC)`,
    );

    // === Modul Audit Dapur (FITUR-AUDIT-DAPUR.md) ===
    // Kolom peran auditor (users.akses_audit) sudah di-ALTER di atas.
    // Sesi audit harian (1 auditor × 1 tanggal × 1 sppg).
    await client.query(`
      CREATE TABLE IF NOT EXISTS audit_sesi (
        id           SERIAL PRIMARY KEY,
        sppg_id      INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        auditor_id   INTEGER REFERENCES users(id) ON DELETE SET NULL,
        tanggal      DATE NOT NULL,
        mode         TEXT NOT NULL DEFAULT 'lapangan',
        ringkasan    TEXT NOT NULL DEFAULT '',
        dikirim_at   TIMESTAMPTZ,
        created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (sppg_id, auditor_id, tanggal)
      );
    `);
    // Observasi per area (10 area, JSONB checklist supaya fleksibel).
    await client.query(`
      CREATE TABLE IF NOT EXISTS audit_observasi (
        id            SERIAL PRIMARY KEY,
        sesi_id       INTEGER NOT NULL REFERENCES audit_sesi(id) ON DELETE CASCADE,
        area          TEXT NOT NULL,
        checklist     JSONB NOT NULL DEFAULT '[]'::jsonb,
        catatan       TEXT NOT NULL DEFAULT '',
        foto          JSONB NOT NULL DEFAULT '[]'::jsonb,
        updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        UNIQUE (sesi_id, area)
      );
    `);
    // Timeline motion study (durasi_menit di-generate dari selisih waktu).
    await client.query(`
      CREATE TABLE IF NOT EXISTS audit_timeline (
        id           SERIAL PRIMARY KEY,
        sesi_id      INTEGER NOT NULL REFERENCES audit_sesi(id) ON DELETE CASCADE,
        proses       TEXT NOT NULL,
        mulai        TIME,
        selesai      TIME,
        durasi_menit INTEGER GENERATED ALWAYS AS (
          CASE WHEN mulai IS NULL OR selesai IS NULL THEN NULL
               ELSE EXTRACT(EPOCH FROM (selesai::interval - mulai::interval))/60
          END
        ) STORED,
        status       TEXT NOT NULL DEFAULT 'normal',
        catatan      TEXT NOT NULL DEFAULT '',
        urutan       INTEGER NOT NULL DEFAULT 0
      );
    `);
    // Temuan (audit finding log) — inti fitur. risk_score = kemungkinan × dampak.
    await client.query(`
      CREATE TABLE IF NOT EXISTS audit_temuan (
        id            SERIAL PRIMARY KEY,
        sppg_id       INTEGER REFERENCES sppg(id) ON DELETE CASCADE,
        sesi_id       INTEGER REFERENCES audit_sesi(id) ON DELETE SET NULL,
        auditor_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        waktu         TIMESTAMPTZ NOT NULL DEFAULT now(),
        area          TEXT NOT NULL,
        kategori      TEXT NOT NULL DEFAULT 'sop',
        observasi     TEXT NOT NULL DEFAULT '',
        statement_    TEXT NOT NULL DEFAULT '',
        bukti         TEXT NOT NULL DEFAULT '',
        foto          JSONB NOT NULL DEFAULT '[]'::jsonb,
        standar_sop   TEXT NOT NULL DEFAULT '',
        gap           TEXT NOT NULL DEFAULT '',
        kemungkinan   SMALLINT NOT NULL DEFAULT 1 CHECK (kemungkinan BETWEEN 1 AND 5),
        dampak        SMALLINT NOT NULL DEFAULT 1 CHECK (dampak BETWEEN 1 AND 5),
        risk_score    INTEGER GENERATED ALWAYS AS (kemungkinan * dampak) STORED,
        tingkat       TEXT NOT NULL DEFAULT 'minor',
        status        TEXT NOT NULL DEFAULT 'open',
        rekomendasi   TEXT NOT NULL DEFAULT '',
        created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
        updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_temuan_sppg_status ON audit_temuan (sppg_id, status)`,
    );
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_temuan_risk ON audit_temuan (risk_score DESC)`,
    );
    // Follow-up mingguan per temuan.
    await client.query(`
      CREATE TABLE IF NOT EXISTS audit_temuan_followup (
        id          SERIAL PRIMARY KEY,
        temuan_id   INTEGER NOT NULL REFERENCES audit_temuan(id) ON DELETE CASCADE,
        minggu_ke   INTEGER NOT NULL,
        tanggal_cek DATE NOT NULL,
        status      TEXT NOT NULL,
        catatan     TEXT NOT NULL DEFAULT '',
        created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
    // Food waste log harian.
    await client.query(`
      CREATE TABLE IF NOT EXISTS audit_food_waste (
        id          SERIAL PRIMARY KEY,
        sesi_id     INTEGER NOT NULL REFERENCES audit_sesi(id) ON DELETE CASCADE,
        jenis       TEXT NOT NULL,
        penyebab    TEXT NOT NULL,
        jumlah      NUMERIC(10,2) NOT NULL DEFAULT 0,
        satuan      TEXT NOT NULL DEFAULT 'kg',
        catatan     TEXT NOT NULL DEFAULT '',
        foto        JSONB NOT NULL DEFAULT '[]'::jsonb
      );
    `);
    // Cross-check dokumen (PO → Receiving → Storage → Production → Waste → Output).
    await client.query(`
      CREATE TABLE IF NOT EXISTS audit_cross_check (
        id            SERIAL PRIMARY KEY,
        sesi_id       INTEGER NOT NULL REFERENCES audit_sesi(id) ON DELETE CASCADE,
        bahan         TEXT NOT NULL,
        satuan        TEXT NOT NULL DEFAULT 'kg',
        po            NUMERIC(10,2) DEFAULT 0,
        receiving     NUMERIC(10,2) DEFAULT 0,
        storage       NUMERIC(10,2) DEFAULT 0,
        production    NUMERIC(10,2) DEFAULT 0,
        waste         NUMERIC(10,2) DEFAULT 0,
        output_porsi  INTEGER DEFAULT 0,
        gap_catatan   TEXT NOT NULL DEFAULT ''
      );
    `);

    // Tandai skema sudah pada versi terkini agar cold start berikutnya cepat.
    await client.query(
      `INSERT INTO app_meta (k, v) VALUES ('schema_version', $1)
       ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v`,
      [SCHEMA_VERSION],
    );

    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

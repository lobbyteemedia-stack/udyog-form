// Storage with two backends behind the same async API:
//  - PostgreSQL when DATABASE_URL is set (use this on Render: data survives restarts/deploys)
//  - JSON files in DATA_DIR (default ./data) otherwise, for local development
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const validId = (id) => /^[a-f0-9]{16}$/.test(String(id));
const sortKey = (a) => a.payment.submittedAt || a.updatedAt;
const byNewest = (a, b) => sortKey(b).localeCompare(sortKey(a));

function newApp(data) {
  const now = new Date().toISOString();
  return { id: crypto.randomBytes(8).toString('hex'), token: crypto.randomBytes(24).toString('hex'),
    data, payment: { status: 'unpaid' }, createdAt: now, updatedAt: now };
}

// ---------------------------------------------------------------- PostgreSQL
function pgBackend() {
  const { Pool } = require('pg');
  const url = process.env.DATABASE_URL;
  const local = /@(localhost|127\.0\.0\.1)[:/]/.test(url);
  const pool = new Pool({
    connectionString: url,
    max: 5,
    ssl: local || process.env.DATABASE_SSL === 'false' ? false : { rejectUnauthorized: false },
  });
  pool.on('error', (e) => console.error('DB pool error:', e.message));

  const ready = pool.query(`
    CREATE TABLE IF NOT EXISTS apps (
      id TEXT PRIMARY KEY,
      doc JSONB NOT NULL,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
    );
    CREATE TABLE IF NOT EXISTS settings (
      id INT PRIMARY KEY,
      v JSONB NOT NULL
    );`);

  return {
    ready,
    async create(data) { const a = newApp(data); await this.save(a); return a; },
    async get(id) {
      if (!validId(id)) return null;
      const r = await pool.query('SELECT doc FROM apps WHERE id = $1', [id]);
      return r.rows[0] ? r.rows[0].doc : null;
    },
    async save(app) {
      app.updatedAt = new Date().toISOString();
      await pool.query(
        `INSERT INTO apps (id, doc, updated_at) VALUES ($1, $2, now())
         ON CONFLICT (id) DO UPDATE SET doc = EXCLUDED.doc, updated_at = now()`,
        [app.id, JSON.stringify(app)]);
    },
    async list() {
      const r = await pool.query('SELECT doc FROM apps');
      return r.rows.map((x) => x.doc).sort(byNewest);
    },
    async trxUsed(trxId, exceptId) {
      const norm = String(trxId).trim().toUpperCase();
      const r = await pool.query(
        `SELECT 1 FROM apps WHERE id <> $1 AND upper(doc->'payment'->>'trxId') = $2
           AND doc->'payment'->>'status' <> 'rejected' LIMIT 1`, [exceptId || '', norm]);
      return r.rowCount > 0;
    },
    async purgeOlderThan(days) {
      await pool.query(`DELETE FROM apps WHERE updated_at < now() - ($1::int * interval '1 day')`, [days]);
    },
    async getSettings() {
      const r = await pool.query('SELECT v FROM settings WHERE id = 1');
      return r.rows[0] ? r.rows[0].v : {};
    },
    async saveSettings(s) {
      await pool.query(
        `INSERT INTO settings (id, v) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET v = EXCLUDED.v`,
        [JSON.stringify(s)]);
    },
  };
}

// ---------------------------------------------------------------- JSON files
function fileBackend() {
  const DATA = process.env.DATA_DIR || path.join(__dirname, '..', 'data');
  const DIR = path.join(DATA, 'apps');
  const SETTINGS = path.join(DATA, 'settings.json');
  fs.mkdirSync(DIR, { recursive: true });
  const file = (id) => path.join(DIR, `${id}.json`);
  const all = () => fs.readdirSync(DIR).filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')));

  return {
    ready: Promise.resolve(),
    async create(data) { const a = newApp(data); await this.save(a); return a; },
    async get(id) {
      if (!validId(id) || !fs.existsSync(file(id))) return null;
      return JSON.parse(fs.readFileSync(file(id), 'utf8'));
    },
    async save(app) {
      app.updatedAt = new Date().toISOString();
      const tmp = file(app.id) + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(app));
      fs.renameSync(tmp, file(app.id));
    },
    async list() { return all().sort(byNewest); },
    async trxUsed(trxId, exceptId) {
      const norm = String(trxId).trim().toUpperCase();
      return all().some((a) => a.id !== exceptId && a.payment.trxId && a.payment.trxId.toUpperCase() === norm && a.payment.status !== 'rejected');
    },
    async purgeOlderThan(days) {
      const cutoff = Date.now() - days * 864e5;
      for (const a of all()) if (Date.parse(a.updatedAt) < cutoff) fs.unlinkSync(file(a.id));
    },
    async getSettings() { try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { return {}; } },
    async saveSettings(s) {
      const tmp = SETTINGS + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(s));
      fs.renameSync(tmp, SETTINGS);
    },
  };
}

const backend = process.env.DATABASE_URL ? pgBackend() : fileBackend();
console.log(process.env.DATABASE_URL ? 'ডাটা সংরক্ষণ: PostgreSQL' : '⚠️  DATABASE_URL নেই — ডাটা ফাইলে সেভ হচ্ছে (Render-এ রিস্টার্টে মুছে যাবে)');

const checkToken = (app, token) =>
  app && token && app.token.length === String(token).length &&
  crypto.timingSafeEqual(Buffer.from(app.token), Buffer.from(String(token)));

module.exports = Object.assign(backend, { checkToken });

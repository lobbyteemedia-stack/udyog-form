// Minimal file-based storage: one JSON file per application in data/apps/.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = path.join(__dirname, '..', 'data', 'apps');

// If MONGODB_URI is set, data lives in MongoDB (survives restarts on Render free plan).
// Everything is cached in memory so the rest of the app stays synchronous.
const MONGO = process.env.MONGODB_URI;
const mem = { apps: new Map(), settings: {} };
let apps_col = null, set_col = null;
const logErr = (what) => (e) => console.error('MongoDB ' + what + ' ব্যর্থ:', e.message);

async function init() {
  if (!MONGO) { fs.mkdirSync(DIR, { recursive: true }); return; }
  let MongoClient;
  try { ({ MongoClient } = require('mongodb')); } catch {
    // Not in package-lock.json, so install it on first start (needs no manual npm/Dockerfile change).
    console.log('mongodb প্যাকেজ ইনস্টল হচ্ছে...');
    require('child_process').execSync('npm install mongodb@6 --no-save --no-audit --no-fund', { stdio: 'inherit', cwd: path.join(__dirname, '..') });
    ({ MongoClient } = require('mongodb'));
  }
  const client = new MongoClient(MONGO);
  await client.connect();
  const db = client.db(process.env.MONGODB_DB || 'udyog');
  apps_col = db.collection('apps');
  set_col = db.collection('settings');
  for (const d of await apps_col.find({}).toArray()) { const { _id, ...a } = d; mem.apps.set(_id, a); }
  const st = await set_col.findOne({ _id: 'main' });
  if (st) { const { _id, ...rest } = st; mem.settings = rest; }
  console.log('MongoDB সংযুক্ত, আবেদন লোড হয়েছে:', mem.apps.size);
}

const SETTINGS = path.join(__dirname, '..', 'data', 'settings.json');
function getSettings() {
  if (MONGO) return mem.settings;
  try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { return {}; }
}
function saveSettings(s) {
  if (MONGO) {
    mem.settings = s;
    set_col.replaceOne({ _id: 'main' }, s, { upsert: true }).catch(logErr('settings সেভ'));
    return;
  }
  const tmp = SETTINGS + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s));
  fs.renameSync(tmp, SETTINGS);
}

const file = (id) => path.join(DIR, `${id}.json`);
const validId = (id) => /^[a-f0-9]{16}$/.test(String(id));

function create(data) {
  const id = crypto.randomBytes(8).toString('hex');
  const token = crypto.randomBytes(24).toString('hex');
  const now = new Date().toISOString();
  const app = { id, token, data, payment: { status: 'unpaid' }, createdAt: now, updatedAt: now };
  save(app);
  return app;
}

function get(id) {
  if (MONGO) return validId(id) ? (mem.apps.get(id) || null) : null;
  if (!validId(id) || !fs.existsSync(file(id))) return null;
  return JSON.parse(fs.readFileSync(file(id), 'utf8'));
}

function save(app) {
  app.updatedAt = new Date().toISOString();
  if (MONGO) {
    mem.apps.set(app.id, app);
    apps_col.replaceOne({ _id: app.id }, { ...app }, { upsert: true }).catch(logErr('আবেদন সেভ'));
    return;
  }
  const tmp = file(app.id) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(app));
  fs.renameSync(tmp, file(app.id));
}

function list() {
  if (MONGO) return [...mem.apps.values()].sort((a, b) => (b.payment.submittedAt || b.updatedAt).localeCompare(a.payment.submittedAt || a.updatedAt));
  return fs.readdirSync(DIR).filter((f) => f.endsWith('.json'))
    .map((f) => JSON.parse(fs.readFileSync(path.join(DIR, f), 'utf8')))
    .sort((a, b) => (b.payment.submittedAt || b.updatedAt).localeCompare(a.payment.submittedAt || a.updatedAt));
}

function trxUsed(trxId, exceptId) {
  const norm = String(trxId).trim().toUpperCase();
  return list().some((a) => a.id !== exceptId && a.payment.trxId && a.payment.trxId.toUpperCase() === norm && a.payment.status !== 'rejected');
}

// Deletes applications older than N days (personal data shouldn't be kept forever).
function purgeOlderThan(days) {
  const cutoff = Date.now() - days * 864e5;
  for (const a of list()) {
    if (Date.parse(a.updatedAt) >= cutoff) continue;
    if (MONGO) { mem.apps.delete(a.id); apps_col.deleteOne({ _id: a.id }).catch(logErr('মুছা')); }
    else fs.unlinkSync(file(a.id));
  }
}

const checkToken = (app, token) =>
  app && token && app.token.length === String(token).length &&
  crypto.timingSafeEqual(Buffer.from(app.token), Buffer.from(String(token)));

module.exports = { init, getSettings, saveSettings, create, get, save, list, trxUsed, purgeOlderThan, checkToken };

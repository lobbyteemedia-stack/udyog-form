// Minimal file-based storage: one JSON file per application in data/apps/.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DIR = path.join(__dirname, '..', 'data', 'apps');
fs.mkdirSync(DIR, { recursive: true });

const SETTINGS = path.join(__dirname, '..', 'data', 'settings.json');
function getSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS, 'utf8')); } catch { return {}; }
}
function saveSettings(s) {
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
  if (!validId(id) || !fs.existsSync(file(id))) return null;
  return JSON.parse(fs.readFileSync(file(id), 'utf8'));
}

function save(app) {
  app.updatedAt = new Date().toISOString();
  const tmp = file(app.id) + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(app));
  fs.renameSync(tmp, file(app.id));
}

function list() {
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
  for (const a of list()) if (Date.parse(a.updatedAt) < cutoff) fs.unlinkSync(file(a.id));
}

const checkToken = (app, token) =>
  app && token && app.token.length === String(token).length &&
  crypto.timingSafeEqual(Buffer.from(app.token), Buffer.from(String(token)));

module.exports = { getSettings, saveSettings, create, get, save, list, trxUsed, purgeOlderThan, checkToken };

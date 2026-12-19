'use strict';

/**
 * Settings Sync (Upload/Download setting klien) lokal + cloud.
 * Berkas IDENTIK di server-patch & server-minimal-gm.
 *
 * Protokol klien 1.70 yang terbukti ada (endpoint_map + proto):
 *   QueryOrUploadSettingsInfo   cmd 0x43
 *     CSPlayerSettingsReq { settings:bytes, version, transfer_status }
 *     -> CSSettingsTransferRes { transfer_status }
 *     (caller UIModelSetting.CheckUploadSetting /
 *      RequestUploadSetting)
 *   QueryOrDownloadSettingsInfo cmd 0x44
 *     CSDownloadPlayerSettingsReq { version, transfer_status }
 *     -> CSPlayerSettingsRes { settings:bytes, version,
 *        transfer_status, is_compressed }
 *     (caller UIModelSetting.CheckDownloadSetting /
 *      DownloadSetting)
 * SettingsTransferStatus: NONE=0, NOTFOUNDBYACCOUNT=1,
 * NOTEXISTSAMEVERSION=2, FOUNDSAMEVERSION=3.
 *
 * Isi settings adalah bytes opaque milik klien (sensitivitas/
 * HUD/kontrol di dalamnya tidak diurai server); server menyimpan
 * verbatim di state akun (account.settings_sync) dan mencerminkan
 * ke cloud POST /v1/settings/upload {settings:{version,data_b64,
 * updated_at}}; Download mengambil GET /v1/settings/download,
 * menerapkan ke state akun bila lebih baru, lalu klien membaca
 * bytes-nya dari respons. Offline: Upload tetap tersimpan lokal
 * + antre; Download menjawab dari simpanan lokal. Tidak pernah
 * memblokir lobby.
 */

const fs = require('fs');
const path = require('path');

const STATUS = { NONE: 0, NOT_FOUND: 1, NOT_SAME_VERSION: 2, FOUND_SAME_VERSION: 3 };
const MAX_BYTES = 1024 * 1024;

function socialCloud() {
  try { return require('./socialCloud'); } catch (_) { return null; }
}
function uidOf(account) {
  if (!account || typeof account !== 'object') return 0;
  return Number(account.uid || account.account_id || 0) || 0;
}
function logInfo(msg) {
  try { require('../logger').info(msg); } catch (_) { /* diam */ }
}
function dataDir() {
  return process.env.FF22_DATA_DIR || path.join(process.cwd(), 'data');
}
function queueFile() { return path.join(dataDir(), 'settings-sync-queue.json'); }
function loadQueue() {
  try {
    const q = JSON.parse(fs.readFileSync(queueFile(), 'utf8'));
    return Array.isArray(q) ? q : [];
  } catch (_) { return []; }
}
function saveQueue(queue) {
  try {
    const file = queueFile();
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(queue));
    fs.renameSync(file + '.tmp', file);
  } catch (_) { /* antrean gagal simpan != game gagal */ }
}

function storedOf(account) {
  const s = account && account.settings_sync;
  if (!s || typeof s !== 'object' || !s.data_b64) return null;
  return {
    version: String(s.version || ''),
    data_b64: String(s.data_b64),
    updated_at: Number(s.updated_at) || 0
  };
}
function statusFor(stored, reqVersion) {
  if (!stored) return STATUS.NOT_FOUND;
  return stored.version === String(reqVersion || '')
    ? STATUS.FOUND_SAME_VERSION : STATUS.NOT_SAME_VERSION;
}

async function cloudCall(account, method, pathname, body) {
  const sc = socialCloud();
  if (!sc || !sc.enabled() || !uidOf(account)) {
    return { ok: false, offline: true, status: 0, data: null };
  }
  const res = await sc.apiRaw(account, method, pathname, body).catch(() => null);
  if (!res) return { ok: false, offline: true, status: 0, data: null };
  return {
    ok: res.status >= 200 && res.status < 300,
    offline: res.status >= 500,
    status: res.status,
    data: res.data
  };
}

async function pushToCloud(account, stored) {
  const res = await cloudCall(account, 'POST', '/v1/settings/upload', {
    settings: {
      version: stored.version,
      data_b64: stored.data_b64,
      updated_at: stored.updated_at,
      source: 'ff22lan'
    }
  });
  return res;
}

/** Kirim ulang antrean upload uid ini (dipanggil saat login/operasi). */
async function flushQueue(account) {
  const uid = uidOf(account);
  if (!uid) return 0;
  const queue = loadQueue();
  const mine = queue.filter((q) => Number(q.uid) === uid);
  if (!mine.length) return 0;
  let sent = 0;
  const keep = queue.filter((q) => Number(q.uid) !== uid);
  for (const item of mine) {
    const res = await pushToCloud(account, item.settings);
    if (res.ok) { sent += 1; continue; }
    if (!res.offline) {
      logInfo(`[settings-sync] antrean uid=${uid} ditolak cloud status=${res.status}`);
      continue;
    }
    keep.push(item, ...mine.slice(mine.indexOf(item) + 1));
    break;
  }
  saveQueue(keep);
  if (sent) logInfo(`[settings-sync] antrean terkirim uid=${uid} n=${sent}`);
  return sent;
}

/**
 * Upload/check dari klien. settings bytes kosong = check saja
 * (CheckUploadSetting): jawab status versi tersimpan.
 * Balikan { transfer_status, stored, queued }.
 */
async function upload(account, reqObj) {
  const uid = uidOf(account);
  const raw = reqObj && reqObj.settings;
  const bytes = Buffer.isBuffer(raw) ? raw
    : (raw instanceof Uint8Array ? Buffer.from(raw)
      : (typeof raw === 'string' && raw ? Buffer.from(raw, 'base64') : null));
  const version = String((reqObj && reqObj.version) || '');
  if (!bytes || !bytes.length) {
    await flushQueue(account).catch(() => 0);
    const stored = storedOf(account);
    return { transfer_status: statusFor(stored, version), stored, queued: false };
  }
  if (bytes.length > MAX_BYTES) {
    logInfo(`[settings-sync] upload uid=${uid} ditolak: ${bytes.length} byte > batas`);
    return { transfer_status: STATUS.NONE, stored: storedOf(account), queued: false };
  }
  const stored = {
    version,
    data_b64: bytes.toString('base64'),
    updated_at: Math.floor(Date.now() / 1000)
  };
  account.settings_sync = stored;
  const res = await pushToCloud(account, stored);
  let queued = false;
  if (!res.ok && res.offline) {
    const queue = loadQueue().filter((q) => Number(q.uid) !== uid);
    queue.push({ uid, settings: stored });
    saveQueue(queue);
    queued = true;
  } else if (!res.ok) {
    logInfo(`[settings-sync] upload uid=${uid} ditolak cloud status=${res.status} (tetap tersimpan lokal)`);
  }
  logInfo(`[settings-sync] upload uid=${uid} version="${version}" bytes=${bytes.length} cloud=${res.ok} antre=${queued}`);
  return { transfer_status: STATUS.FOUND_SAME_VERSION, stored, queued };
}

function cloudSettingsOf(data) {
  if (!data || typeof data !== 'object') return null;
  const s = data.settings || data.data || data;
  if (!s || typeof s !== 'object') return null;
  const dataB64 = s.data_b64 || s.settings_b64
    || (typeof s.data === 'string' ? s.data : null);
  if (!dataB64) return null;
  return {
    version: String(s.version || ''),
    data_b64: String(dataB64),
    updated_at: Number(s.updated_at) || 0
  };
}

/**
 * Download/check dari klien: ambil cloud dulu (terapkan bila
 * lebih baru dari lokal), lalu jawab bytes tersimpan.
 * Balikan { settings:Buffer|null, version, transfer_status }.
 */
async function download(account, reqObj) {
  const uid = uidOf(account);
  const reqVersion = String((reqObj && reqObj.version) || '');
  await flushQueue(account).catch(() => 0);
  const res = await cloudCall(account, 'GET', '/v1/settings/download');
  if (res.ok) {
    const remote = cloudSettingsOf(res.data);
    const local = storedOf(account);
    if (remote && (!local || remote.updated_at >= local.updated_at)) {
      account.settings_sync = remote;
      logInfo(`[settings-sync] download uid=${uid} dari cloud version="${remote.version}"`);
    }
  }
  const stored = storedOf(account);
  if (!stored) {
    return { settings: null, version: '', transfer_status: STATUS.NOT_FOUND };
  }
  return {
    settings: Buffer.from(stored.data_b64, 'base64'),
    version: stored.version,
    transfer_status: statusFor(stored, reqVersion)
  };
}

module.exports = { STATUS, upload, download, flushQueue, storedOf };

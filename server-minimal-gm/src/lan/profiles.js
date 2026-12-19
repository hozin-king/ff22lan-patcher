'use strict';

const crypto = require('node:crypto');
const { db } = require('../db/accounts');
const player = require('../db/player');

// UID tampil boleh 8 digit (Kas: 12345678). Alokasi acak tetap
// 9 digit supaya tidak menabrak ID pilihan pengguna.
const UID_MIN = 10000000;
const UID_ALLOC_MIN = 100000000;
const UID_LIMIT = 1000000000;
const NONCE_LIFETIME_MS = 30000;
const NONCE_LIMIT = 256;
const ADMISSION_LIFETIME_MS = 5 * 60 * 1000;
const MAX_SNAPSHOT_BYTES = 512 * 1024;
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const BEARER = /^[a-f0-9]{64}$/;
const challenges = new Map();

db.exec(`
  CREATE TABLE IF NOT EXISTS lan_profiles (
    profile_id TEXT PRIMARY KEY,
    public_key TEXT NOT NULL,
    permanent_uid INTEGER NOT NULL,
    local_uid INTEGER NOT NULL UNIQUE,
    revision INTEGER NOT NULL,
    state_hash TEXT NOT NULL,
    admission_hash TEXT,
    expires_at INTEGER
  );
`);

const findProfile = db.prepare('SELECT * FROM lan_profiles WHERE profile_id = ?');
const findLocal = db.prepare('SELECT 1 FROM accounts WHERE account_id = ?');
const insertProfile = db.prepare(`
  INSERT INTO lan_profiles (profile_id, public_key, permanent_uid, local_uid, revision, state_hash)
  VALUES (?, ?, ?, ?, ?, ?)
`);
const saveRevision = db.prepare(`
  UPDATE lan_profiles SET revision = ?, state_hash = ? WHERE profile_id = ?
`);
const saveAdmission = db.prepare(`
  UPDATE lan_profiles SET admission_hash = ?, expires_at = ? WHERE profile_id = ?
`);

function validUid(uid) {
  return Number.isSafeInteger(uid) && uid >= UID_MIN && uid < UID_LIMIT;
}

function allocateUid(preferred) {
  if (validUid(preferred) && !findLocal.get(preferred)) return preferred;
  for (let attempt = 0; attempt < 32; attempt++) {
    const uid = crypto.randomInt(UID_ALLOC_MIN, UID_LIMIT);
    if (!findLocal.get(uid)) return uid;
  }
  throw new Error('Could not allocate a LAN UID');
}

function transaction(work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function openId(profileId) {
  return `lan:${profileId}`;
}

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function challenge() {
  const now = Date.now();
  for (const [nonce, expiry] of challenges) {
    if (expiry > now) break;
    challenges.delete(nonce);
  }
  if (challenges.size >= NONCE_LIMIT) return null;
  const nonce = crypto.randomBytes(32).toString('hex');
  challenges.set(nonce, now + NONCE_LIFETIME_MS);
  return nonce;
}

function publicKeyFromEncoded(encoded) {
  if (typeof encoded !== 'string' || encoded.length > 256) return null;
  try {
    const key = crypto.createPublicKey({
      key: Buffer.from(encoded, 'base64'), type: 'spki', format: 'der'
    });
    if (key.asymmetricKeyType === 'ed25519') return key;
    return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails.namedCurve === 'prime256v1' ? key : null;
  } catch {
    return null;
  }
}

function publicProfile(account) {
  // Account snapshots carry game data. Host-specific login data and pending
  // transport state are recreated by the receiving server.
  const {
    open_id: _openId, open_id_type: _openIdType, device_id: _deviceId,
    client_version: _clientVersion, token: _token, token_created_at: _tokenTime,
    uid: _uid, account_id: _accountId, raw_login: _raw, banned: _banned,
    authorized: _authorized, last_login_at: _lastLoginAt,
    // Social milik server host asal, bukan profil yang berpindah:
    // daftar teman/permintaan/virtual/alias tidak ikut snapshot,
    // supaya tidak bocor/bertabrakan antar host-guest.
    friends: _friends, friend_ids: _friendIds, requests: _requests,
    virtual_friends: _virtualFriends, ff22_friend_alias: _friendAlias,
    ...state
  } = account;
  return state;
}

function writeSnapshot(profile, state, revision) {
  const hash = digest(JSON.stringify(state));
  saveRevision.run(revision, hash, profile.profile_id);
}

function verifyClaim({ nonce, payload, signature }) {
  const expiry = challenges.get(nonce);
  if (expiry === undefined) return null;
  challenges.delete(nonce);
  if (expiry <= Date.now() || typeof payload !== 'string' ||
      Buffer.byteLength(payload) > MAX_SNAPSHOT_BYTES ||
      typeof signature !== 'string' || signature.length > 100) return null;

  let request;
  try { request = JSON.parse(payload); } catch { return null; }
  if (!isRecord(request) || !UUID.test(request.profileId) || !validUid(request.uid) ||
      !Number.isSafeInteger(request.revision) || request.revision < 0 ||
      request.revision >= Number.MAX_SAFE_INTEGER || !isRecord(request.state)) return null;
  const key = publicKeyFromEncoded(request.publicKey);
  if (!key) return null;
  const algorithm = key.asymmetricKeyType === 'ed25519' ? null : 'sha256';
  if (!crypto.verify(algorithm, Buffer.from(`ff22-lan-v1\n${nonce}\n${payload}`),
    key, Buffer.from(signature, 'base64'))) return null;
  const canonicalKey = key.export({ type: 'spki', format: 'der' }).toString('base64');
  return { request, canonicalKey };
}

function admit(claim) {
  const verified = verifyClaim(claim);
  if (!verified) return null;
  const { request, canonicalKey } = verified;

  return transaction(() => {
    let profile = findProfile.get(request.profileId);
    if (profile && (canonicalKey !== profile.public_key || request.uid !== profile.permanent_uid)) {
      return null;
    }
    if (!profile) {
      const uid = allocateUid(request.uid);
      const account = player.createFromLogin({ open_id: openId(request.profileId) }, uid);
      const state = publicProfile(request.state);
      const imported = player.save({ ...account, ...state, uid, account_id: uid });
      insertProfile.run(request.profileId, canonicalKey, request.uid, uid,
        request.revision, digest(JSON.stringify(publicProfile(imported))));
      profile = findProfile.get(request.profileId);
    } else if (request.revision > profile.revision) {
      const account = player.getById(profile.local_uid);
      if (!account || digest(JSON.stringify(publicProfile(account))) !== profile.state_hash) {
        // This host still holds changes the phone hasn't collected. Leave the
        // copy intact instead of replacing inventory or awarding rewards twice.
        return { conflict: true };
      }
      const imported = player.save({ ...account, ...publicProfile(request.state) });
      writeSnapshot(profile, publicProfile(imported), request.revision);
    }
    const token = crypto.randomBytes(32).toString('hex');
    saveAdmission.run(digest(token), Date.now() + ADMISSION_LIFETIME_MS, request.profileId);
    return { openId: openId(request.profileId), token, uid: profile.local_uid, permanentUid: profile.permanent_uid };
  });
}

function authorize(id, token) {
  if (typeof id !== 'string' || !id.startsWith('lan:') ||
      typeof token !== 'string' || !BEARER.test(token)) return false;
  const profile = findProfile.get(id.slice(4));
  if (!profile || profile.expires_at <= Date.now() || !profile.admission_hash) return false;
  return crypto.timingSafeEqual(Buffer.from(profile.admission_hash, 'hex'), Buffer.from(digest(token), 'hex'));
}

function currentSnapshot(profile, account) {
  const state = publicProfile(account);
  const updated = digest(JSON.stringify(state)) !== profile.state_hash;
  const revision = profile.revision + (updated ? 1 : 0);
  if (updated) writeSnapshot(profile, state, revision);
  return { profileId: profile.profile_id, uid: profile.permanent_uid, revision, state };
}

function snapshot(id, token) {
  if (typeof id !== 'string' || !id.startsWith('lan:') || typeof token !== 'string') return null;
  return transaction(() => {
    const profile = findProfile.get(id.slice(4));
    if (!profile) return null;
    const account = authorize(id, token) ? player.getById(profile.local_uid) : player.getByToken(token);
    if (!account || account.uid !== profile.local_uid) return null;
    return currentSnapshot(profile, account);
  });
}

function sync(claim) {
  const verified = verifyClaim(claim);
  if (!verified) return null;
  const { request, canonicalKey } = verified;
  return transaction(() => {
    const profile = findProfile.get(request.profileId);
    if (!profile || profile.public_key !== canonicalKey || profile.permanent_uid !== request.uid) return null;
    const account = player.getById(profile.local_uid);
    return account && currentSnapshot(profile, account);
  });
}

module.exports = { admit, allocateUid, authorize, challenge, snapshot, sync };

// Tes Cloud Sync v2.49.2: replay metadata, status map, dan
// backsound per akun di D1 — hanya pemilik sesi, uid body diabaikan.
// D1 palsu SQLite, semua migrasi, auth Ed25519 asli (pola settings).
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';

function makeEnv() {
  const db = new DatabaseSync(':memory:');
  for (const f of fs.readdirSync(new URL('../migrations/', import.meta.url))
      .filter((n) => n.endsWith('.sql')).sort()) {
    db.exec(fs.readFileSync(new URL('../migrations/' + f, import.meta.url), 'utf8'));
  }
  const wrap = (sql, binds = []) => ({
    bind: (...b) => wrap(sql, b),
    first: async () => db.prepare(sql).get(...binds) || null,
    all: async () => ({ results: db.prepare(sql).all(...binds) }),
    run: async () => {
      const r = db.prepare(sql).run(...binds);
      return { meta: { last_row_id: Number(r.lastInsertRowid) } };
    },
    _sql: sql, _binds: binds
  });
  const env = {
    FF22_SOCIAL_SYNC_SECRET: 'test-secret',
    DB: {
      prepare: (sql) => wrap(sql),
      batch: async (stmts) => { for (const s of stmts) await s.run(); }
    }
  };
  return { env, db };
}

async function callRaw(env, method, path, rawBody, headers = {}) {
  const req = new Request('https://social.test' + path, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    body: rawBody == null ? undefined : rawBody
  });
  const res = await worker.fetch(req, env);
  const text = await res.text();
  return { status: res.status, text, json: text ? JSON.parse(text) : null };
}
const call = (env, method, path, body, headers) =>
  callRaw(env, method, path, body == null ? null : JSON.stringify(body), headers);

async function authAs(env, identity, uid) {
  const ch = await call(env, 'POST', '/v1/auth/challenge',
    { profile_id: identity.profileId, uid, public_key: identity.publicKey });
  assert.equal(ch.status, 200, JSON.stringify(ch.json));
  const sig = await crypto.subtle.sign('Ed25519', identity.pair.privateKey,
    new TextEncoder().encode(ch.json.sign));
  const v = await call(env, 'POST', '/v1/auth/verify',
    { profile_id: identity.profileId, uid, nonce: ch.json.nonce,
      signature: Buffer.from(sig).toString('base64') });
  assert.equal(v.status, 200, JSON.stringify(v.json));
  return { authorization: 'Bearer ' + v.json.token };
}

async function makeUser(env, uid, nickname) {
  const profileId = crypto.randomUUID();
  const pair = await crypto.subtle.generateKey(
    { name: 'Ed25519' }, true, ['sign', 'verify']);
  const spki = await crypto.subtle.exportKey('spki', pair.publicKey);
  const identity = { profileId, pair,
    publicKey: Buffer.from(spki).toString('base64') };
  const auth = await authAs(env, identity, uid);
  const up = await call(env, 'POST', '/v1/profile',
    { uid, nickname, bio: 'bio ' + nickname, level: 30 }, auth);
  assert.equal(up.status, 200, JSON.stringify(up.json));
  return { uid, nickname, auth, ...identity };
}

test('replay: upload/list/get, upsert match sama, id numerik ternormalisasi', async () => {
  const { env } = makeEnv();
  const health = await call(env, 'GET', '/v1/health');
  assert.equal(health.json.version, '2.49.2');
  const kas = await makeUser(env, 100000501, 'Kas');

  const meta = { map: 'bermuda', mode: 'br', kills: 7,
    players: [{ uid: 100000501, rank: 1 }], duration_s: 812.5 };
  const up = await call(env, 'POST', '/v1/replay/upload',
    { match_id: 'match-2026.12.19_1', metadata: meta }, kas.auth);
  assert.equal(up.status, 200, JSON.stringify(up.json));
  assert.equal(up.json.match_id, 'match-2026.12.19_1');
  assert.ok(up.json.created_at > 0 && up.json.size_bytes > 0);

  // match_id numerik dinormalisasi ke teks; GET pakai bentuk teks.
  const upNum = await call(env, 'POST', '/v1/replay/upload',
    { match_id: 424242, metadata: { map: 'purgatory' } }, kas.auth);
  assert.equal(upNum.json.match_id, '424242');
  const gotNum = await call(env, 'GET', '/v1/replay/424242', null, kas.auth);
  assert.deepEqual(gotNum.json.metadata, { map: 'purgatory' });

  // Upload ulang match sama menimpa metadata, bukan baris baru.
  const meta2 = { ...meta, kills: 9 };
  const up2 = await call(env, 'POST', '/v1/replay/upload',
    { match_id: 'match-2026.12.19_1', metadata: meta2 }, kas.auth);
  assert.equal(up2.status, 200);
  assert.equal(up2.json.created_at, up.json.created_at);
  const got = await call(env, 'GET',
    '/v1/replay/match-2026.12.19_1', null, kas.auth);
  assert.deepEqual(got.json.metadata, meta2);

  const list = await call(env, 'GET', '/v1/replay/list', null, kas.auth);
  assert.equal(list.json.total, 2);
  assert.equal(list.json.replays.length, 2);
  assert.equal(list.json.replays[0].metadata, undefined);
  const listMeta = await call(env, 'GET',
    '/v1/replay/list?metadata=1&limit=1', null, kas.auth);
  assert.equal(listMeta.json.replays.length, 1);
  assert.equal(listMeta.json.total, 2);
  assert.ok(listMeta.json.replays[0].metadata);

  const missing = await call(env, 'GET', '/v1/replay/tidak-ada', null, kas.auth);
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error, 'replay_not_found');
});

test('maps + backsound: sync upsert, pilihan tunggal, kosongkan pilihan', async () => {
  const { env } = makeEnv();
  const kas = await makeUser(env, 100000502, 'Kas');

  const sync = await call(env, 'POST', '/v1/maps/sync', { maps: [
    { map_id: 'bermuda', downloaded: true },
    { map_id: 'purgatory', downloaded: 1 },
    { map_id: 'kalahari', downloaded: false },
    { map_id: 'bermuda', downloaded: true } // dedupe
  ] }, kas.auth);
  assert.equal(sync.status, 200, JSON.stringify(sync.json));
  assert.equal(sync.json.synced, 3);
  assert.equal(sync.json.downloaded_count, 2);

  // Upsert berikutnya hanya mengubah yang disebut.
  await call(env, 'POST', '/v1/maps/sync',
    { maps: [{ map_id: 'kalahari', downloaded: true }] }, kas.auth);
  const maps = await call(env, 'GET', '/v1/maps', null, kas.auth);
  assert.equal(maps.json.total, 3);
  assert.equal(maps.json.downloaded_count, 3);
  assert.deepEqual(maps.json.maps.map((m) => [m.map_id, m.downloaded]),
    [['bermuda', true], ['kalahari', true], ['purgatory', true]]);

  const bs = await call(env, 'POST', '/v1/backsound/sync', {
    items: [{ item_id: 'lobby-1', owned: true },
      { item_id: 'lobby-2', owned: 1 },
      { item_id: 'lobby-3', owned: false }],
    selected_id: 'lobby-2'
  }, kas.auth);
  assert.equal(bs.status, 200, JSON.stringify(bs.json));
  assert.equal(bs.json.selected_id, 'lobby-2');
  assert.equal(bs.json.owned_count, 2);

  // Sync tanpa selected_id mempertahankan pilihan lama.
  const bs2 = await call(env, 'POST', '/v1/backsound/sync',
    { items: [{ item_id: 'lobby-3', owned: true }] }, kas.auth);
  assert.equal(bs2.json.selected_id, 'lobby-2');

  // Memilih item berarti memilikinya (walau items bilang owned 0),
  // dan hanya satu yang terpilih.
  const bs3 = await call(env, 'POST', '/v1/backsound/sync', {
    items: [{ item_id: 'lobby-9', owned: false }], selected_id: 'lobby-9'
  }, kas.auth);
  assert.equal(bs3.json.selected_id, 'lobby-9');
  let got = await call(env, 'GET', '/v1/backsound', null, kas.auth);
  assert.equal(got.json.items.filter((i) => i.selected).length, 1);
  assert.equal(got.json.items.find((i) => i.item_id === 'lobby-9').owned, true);

  // Item terpilih yang jadi tidak dimiliki kehilangan pilihan.
  const bs4 = await call(env, 'POST', '/v1/backsound/sync',
    { items: [{ item_id: 'lobby-9', owned: false }] }, kas.auth);
  assert.equal(bs4.json.selected_id, null);

  // selected_id null mengosongkan pilihan secara eksplisit.
  await call(env, 'POST', '/v1/backsound/sync',
    { items: [], selected_id: 'lobby-1' }, kas.auth);
  const bs5 = await call(env, 'POST', '/v1/backsound/sync',
    { items: [], selected_id: null }, kas.auth);
  assert.equal(bs5.json.selected_id, null);
  got = await call(env, 'GET', '/v1/backsound', null, kas.auth);
  assert.equal(got.json.selected_id, null);
});

test('anti-spoof + isolasi akun + tanpa sesi 401 di semua endpoint', async () => {
  const { env, db } = makeEnv();
  const kas = await makeUser(env, 100000503, 'Kas');
  const lain = await makeUser(env, 100000504, 'Lain');

  for (const [method, path, body] of [
    ['POST', '/v1/replay/upload', { match_id: 'm1', metadata: {} }],
    ['GET', '/v1/replay/list', null],
    ['GET', '/v1/replay/m1', null],
    ['POST', '/v1/maps/sync', { maps: [] }],
    ['GET', '/v1/maps', null],
    ['POST', '/v1/backsound/sync', { items: [] }],
    ['GET', '/v1/backsound', null]
  ]) {
    assert.equal((await call(env, method, path, body)).status, 401, path);
  }

  // uid body mengaku Lain: tetap tersimpan atas nama Kas.
  await call(env, 'POST', '/v1/replay/upload',
    { uid: lain.uid, match_id: 'm-kas', metadata: { rahasia: 1 } }, kas.auth);
  await call(env, 'POST', '/v1/maps/sync',
    { uid: lain.uid, maps: [{ map_id: 'bermuda', downloaded: true }] }, kas.auth);
  await call(env, 'POST', '/v1/backsound/sync',
    { uid: lain.uid, items: [{ item_id: 's1', owned: true }],
      selected_id: 's1' }, kas.auth);
  for (const t of ['account_replays', 'account_maps', 'account_backsound']) {
    const rows = db.prepare(`SELECT DISTINCT uid FROM ${t}`).all();
    assert.deepEqual(rows.map((r) => Number(r.uid)), [kas.uid], t);
  }

  // Lain tidak melihat apa pun milik Kas.
  assert.equal((await call(env, 'GET', '/v1/replay/m-kas', null, lain.auth)).status, 404);
  assert.equal((await call(env, 'GET', '/v1/replay/list', null, lain.auth)).json.total, 0);
  assert.equal((await call(env, 'GET', '/v1/maps', null, lain.auth)).json.total, 0);
  assert.equal((await call(env, 'GET', '/v1/backsound', null, lain.auth)).json.total, 0);
});

test('validasi ketat: id/flag/metadata/batas; batch invalid tidak menulis apa pun', async () => {
  const { env } = makeEnv();
  const kas = await makeUser(env, 100000505, 'Kas');

  for (const bad of [
    { match_id: '', metadata: {} },
    { match_id: 'ada spasi', metadata: {} },
    { match_id: '../etc', metadata: {} },
    { match_id: 'x'.repeat(129), metadata: {} },
    { match_id: -1, metadata: {} },
    { match_id: 'm1', metadata: [1] },
    { match_id: 'm1', metadata: 'teks' },
    { match_id: 'm1' },
    { match_id: 'list', metadata: {} },
    { metadata: {} }
  ]) {
    const r = await call(env, 'POST', '/v1/replay/upload', bad, kas.auth);
    assert.equal(r.status, 400, JSON.stringify(bad));
    assert.equal(r.json.error, 'invalid_replay');
  }
  const proto = await callRaw(env, 'POST', '/v1/replay/upload',
    '{"match_id":"m1","metadata":{"__proto__":{"polluted":1}}}', kas.auth);
  assert.equal(proto.status, 400);
  assert.equal({}.polluted, undefined);
  const besar = await call(env, 'POST', '/v1/replay/upload',
    { match_id: 'm-besar', metadata: { blob: 'x'.repeat(70 * 1024) } }, kas.auth);
  assert.equal(besar.status, 413);
  assert.equal((await call(env, 'GET', '/v1/replay/list', null, kas.auth)).json.total, 0);
  assert.equal((await call(env, 'GET', '/v1/replay/ada%20spasi', null, kas.auth)).status, 400);

  for (const bad of [
    { maps: 'bukan-array' },
    { maps: [{ map_id: 'ok', downloaded: 'ya' }] },
    { maps: [{ map_id: 'ada spasi', downloaded: true }] },
    { maps: [{ downloaded: true }] },
    { maps: Array.from({ length: 201 },
      (_, i) => ({ map_id: 'm' + i, downloaded: true })) },
    {}
  ]) {
    const r = await call(env, 'POST', '/v1/maps/sync', bad, kas.auth);
    assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 80));
    assert.equal(r.json.error, 'invalid_maps');
  }
  // Satu entri buruk menggagalkan seluruh batch (tidak ada tulisan parsial).
  const parsial = await call(env, 'POST', '/v1/maps/sync', { maps: [
    { map_id: 'bagus', downloaded: true },
    { map_id: 'jelek!', downloaded: true }] }, kas.auth);
  assert.equal(parsial.status, 400);
  assert.equal((await call(env, 'GET', '/v1/maps', null, kas.auth)).json.total, 0);

  for (const bad of [
    { items: [{ item_id: 's1', owned: 'ya' }] },
    { items: [{ item_id: '', owned: true }] },
    { items: [], selected_id: 'ada spasi' },
    { items: Array.from({ length: 201 },
      (_, i) => ({ item_id: 's' + i, owned: true })) },
    {}
  ]) {
    const r = await call(env, 'POST', '/v1/backsound/sync', bad, kas.auth);
    assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 80));
    assert.equal(r.json.error, 'invalid_backsound');
  }
  assert.equal((await call(env, 'GET', '/v1/backsound', null, kas.auth)).json.total, 0);
});

test('batas 200 replay/akun: yang terlama dibuang saat upload baru', async () => {
  const { env, db } = makeEnv();
  const kas = await makeUser(env, 100000506, 'Kas');
  const ins = db.prepare('INSERT INTO account_replays'
    + '(uid, match_id, metadata_json, created_at, updated_at) VALUES(?,?,?,?,?)');
  for (let i = 0; i < 205; i++) {
    ins.run(kas.uid, 'lama-' + i, '{}', 1000 + i, 1000 + i);
  }
  const up = await call(env, 'POST', '/v1/replay/upload',
    { match_id: 'baru', metadata: { x: 1 } }, kas.auth);
  assert.equal(up.status, 200);
  const list = await call(env, 'GET', '/v1/replay/list?limit=200', null, kas.auth);
  assert.equal(list.json.total, 200);
  assert.equal(list.json.replays[0].match_id, 'baru');
  assert.equal((await call(env, 'GET', '/v1/replay/lama-0', null, kas.auth)).status, 404);
  assert.equal((await call(env, 'GET', '/v1/replay/lama-204', null, kas.auth)).status, 200);
});

test('migrasi UID ikut memindahkan replay/map/backsound; yatim uid baru dibuang', async () => {
  const { env, db } = makeEnv();
  const OLD = 100000507;
  const NEW = 12345680;
  const kas = await makeUser(env, OLD, 'Kas');
  await call(env, 'POST', '/v1/replay/upload',
    { match_id: 'm-pindah', metadata: { map: 'bermuda' } }, kas.auth);
  await call(env, 'POST', '/v1/maps/sync',
    { maps: [{ map_id: 'bermuda', downloaded: true }] }, kas.auth);
  await call(env, 'POST', '/v1/backsound/sync',
    { items: [{ item_id: 's1', owned: true }], selected_id: 's1' }, kas.auth);

  // Baris yatim menunjuk uid tujuan tidak boleh diwarisi.
  db.prepare('INSERT INTO account_replays(uid, match_id, metadata_json, '
    + 'created_at, updated_at) VALUES(?,?,?,?,?)')
    .run(NEW, 'yatim', '{"yatim":true}', Date.now(), Date.now());
  db.prepare('INSERT INTO account_maps(uid, map_id, downloaded, updated_at) '
    + 'VALUES(?,?,?,?)').run(NEW, 'yatim-map', 1, Date.now());
  db.prepare('INSERT INTO account_backsound(uid, item_id, owned, selected, '
    + 'updated_at) VALUES(?,?,?,?,?)').run(NEW, 'yatim-suara', 1, 1, Date.now());

  const authBaru = await authAs(env, kas, NEW);
  const replay = await call(env, 'GET', '/v1/replay/m-pindah', null, authBaru);
  assert.equal(replay.status, 200, JSON.stringify(replay.json));
  assert.deepEqual(replay.json.metadata, { map: 'bermuda' });
  assert.equal((await call(env, 'GET', '/v1/replay/list', null, authBaru)).json.total, 1);
  const maps = await call(env, 'GET', '/v1/maps', null, authBaru);
  assert.deepEqual(maps.json.maps.map((m) => m.map_id), ['bermuda']);
  const bs = await call(env, 'GET', '/v1/backsound', null, authBaru);
  assert.deepEqual(bs.json.items.map((i) => i.item_id), ['s1']);
  assert.equal(bs.json.selected_id, 's1');
  for (const t of ['account_replays', 'account_maps', 'account_backsound']) {
    const rows = db.prepare(`SELECT DISTINCT uid FROM ${t}`).all();
    assert.deepEqual(rows.map((r) => Number(r.uid)), [NEW], t);
  }
});

test('dashboard akun menyertakan jumlah replay/map/backsound', async () => {
  const { env } = makeEnv();
  const kas = await makeUser(env, 100000508, 'KasCloud');
  await call(env, 'POST', '/v1/replay/upload',
    { match_id: 'm1', metadata: {} }, kas.auth);
  await call(env, 'POST', '/v1/replay/upload',
    { match_id: 'm2', metadata: {} }, kas.auth);
  await call(env, 'POST', '/v1/maps/sync', { maps: [
    { map_id: 'bermuda', downloaded: true },
    { map_id: 'purgatory', downloaded: true },
    { map_id: 'kalahari', downloaded: false }] }, kas.auth);
  await call(env, 'POST', '/v1/backsound/sync', { items: [
    { item_id: 's1', owned: true }, { item_id: 's2', owned: false }],
    selected_id: 's1' }, kas.auth);

  const stats = await call(env, 'GET', '/v1/public/stats');
  assert.equal(stats.status, 200, stats.text);
  const akun = stats.json.accounts.find((a) => a.uid === kas.uid);
  assert.ok(akun, JSON.stringify(stats.json.accounts));
  assert.equal(akun.replay_count, 2);
  assert.equal(akun.maps_downloaded, 2);
  assert.equal(akun.backsound_owned, 1);
});

test('rate limit upload replay + sync map/backsound per akun', async () => {
  const { env } = makeEnv();
  const kas = await makeUser(env, 100000509, 'Kas');
  let last = null;
  for (let i = 0; i < 31; i++) {
    last = await call(env, 'POST', '/v1/replay/upload',
      { match_id: 'm' + i, metadata: { i } }, kas.auth);
    if (i < 30) assert.equal(last.status, 200, 'upload ke-' + (i + 1));
  }
  assert.equal(last.status, 429);
  assert.equal(last.json.error, 'rate_limited');

  for (const [path, body] of [
    ['/v1/maps/sync', { maps: [{ map_id: 'bermuda', downloaded: true }] }],
    ['/v1/backsound/sync', { items: [{ item_id: 's1', owned: true }] }]
  ]) {
    let r = null;
    for (let i = 0; i < 31; i++) {
      r = await call(env, 'POST', path, body, kas.auth);
      if (i < 30) assert.equal(r.status, 200, path + ' ke-' + (i + 1));
    }
    assert.equal(r.status, 429, path);
  }
});

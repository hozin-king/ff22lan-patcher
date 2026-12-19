'use strict';

/** v2.23.0: satu variabel utama dari audit diff dua log perangkat.
 * Jalankan di salinan rakitan (server asli + overlay):
 *   FF22_DUMMY=1 node tests/v223-network-busy.test.js
 *
 * 1. Push TCP REQUEST_NTF (protocol=6 cmd=1, AccountInfoBasic) dari
 *    touch() dan RequestAddingFriend dimatikan; daftar HTTP
 *    GetFriendRequestList dummy tetap dipertahankan.
 * 2. FestivalAttendanceSignin reqType 'Empty', bukan null.
 * 3. LoginGetProfile tidak menulis DB pada GET; normalisasi baca
 *    dan pet tetap jalan.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
process.env.DB_FILE = path.join(
  fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-v223-')), 'lan.db');

const { lookup } = require('../src/protocol/protos');
const activity = require('../src/handlers/_dummy_activity');
const dummy = require('../src/handlers/_dummy');
const getFriendRequestList = require('../src/handlers/GetFriendRequestList');
const loginGetProfile = require('../src/handlers/LoginGetProfile');
const dummyLobbyTabs = require('../src/handlers/DummyLobbyTabs');
const { getRepo } = require('../src/db/repo');
const { getBus } = require('../src/bus/instance');
const { EProtocol, EFriend } = require('../src/tcp/protocol');
const requestAddingFriend = require('../src/handlers/RequestAddingFriend');

const logger = { info() {}, warn() {}, error() {} };

function makeAccount() {
  return {
    uid: 10000001, account_id: 10000001, nickname: 'hozinking',
    region: 'ID', level: 47, exp: 0, liked: 10,
    ranking_points: 2900, max_ranking_points: 2900,
    all_items_unlocked: true,
    selected_items: {
      avatar_id: 101000001, banner_id: 901000036,
      head_pic: 902000011, clothes: [], slots: [], shows: []
    },
    profile: {
      profiles: [{
        avatar_id: 101000001, is_selected: true,
        clothes: [], equiped_skills: []
      }]
    },
    clan: { id: 0, name: null, role: 'none', rank: 0, points: 0, members: [] },
    friends: [], virtual_friends: [], requests: [], mails: [],
    backpack: { items: [] },
    selected_pet_id: 1300000119,
    pet_state: {
      selected_pet_id: 1300000119,
      pets: {
        1300000119: {
          id: 1300000119, skin_id: 1310000121,
          skills: [], selected_skill_id: 0
        }
      }
    }
  };
}

(async () => {
  const account = makeAccount();
  const ctx = {
    account, logger,
    savePlayer() { return account; }
  };

  assert.strictEqual(EProtocol.FRIEND, 6, 'protocol FRIEND = 6');
  assert.strictEqual(EFriend.REQUEST_NTF, 1, 'cmd REQUEST_NTF = 1');

  // Tangkap semua gw.push selama poll pertama (touch di dalam handler).
  const bus = getBus();
  assert.ok(bus, 'embedded bus ada');
  const pushes = [];
  const origPublish = bus.publishPS.bind(bus);
  bus.publishPS = async (type, payloadType, obj) => {
    if (type === 'gw.push') pushes.push(obj);
    return origPublish(type, payloadType, obj);
  };
  let res;
  try {
    res = await getFriendRequestList.handler({}, ctx);
  } finally {
    bus.publishPS = origPublish;
  }

  // Pending dummy ada dan daftar HTTP tetap memuatnya...
  assert.ok(activity.pendingFriendRequestId(account), 'pending dummy terbaca');
  assert.strictEqual(res.infos.length, 1, 'daftar HTTP dummy dipertahankan');
  assert.ok(dummy.isDummyPlayerId(res.infos[0].account_id));
  const T = lookup('AccountInfoBasicBundleRes');
  assert.strictEqual(T.verify(res), null, 'verify daftar request');
  assert.ok(T.encode(T.fromObject(res)).finish().length > 0);
  assert.strictEqual(getFriendRequestList.reqType, 'Empty');

  // ...tetapi tidak ada push protocol=6 (REQUEST_NTF) yang diterbitkan.
  // Sejak v2.24.0 push undangan grup/room juga dimatikan: log 19 Des
  // 07:44 menunjukkan satu-satunya gw.push sesi itu ROOM/INVITE_NTF
  // (14/23) dan popup tetap muncul. Poll pertama harus nol gw.push.
  const friendPushes = pushes.filter((p) => p.protocol === EProtocol.FRIEND);
  assert.strictEqual(friendPushes.length, 0,
    'touch() tidak menerbitkan push protocol=6: ' + JSON.stringify(pushes));
  assert.strictEqual(pushes.length, 0,
    'touch() tidak menerbitkan gw.push apa pun: ' + JSON.stringify(pushes));

  // Jalur pemain nyata: RequestAddingFriend juga tanpa push 6/1.
  const pushes2 = [];
  bus.publishPS = async (type, payloadType, obj) => {
    if (type === 'gw.push') pushes2.push(obj);
    return origPublish(type, payloadType, obj);
  };
  try {
    const out = await requestAddingFriend.handler(
      { adder: account.uid, addee: 10000099 }, ctx);
    assert.deepStrictEqual(out, {});
  } finally {
    bus.publishPS = origPublish;
  }
  assert.strictEqual(
    pushes2.filter((p) => p.protocol === EProtocol.FRIEND).length, 0,
    'RequestAddingFriend tidak menerbitkan push protocol=6');

  // FestivalAttendanceSignin: reqType Empty.
  const festival = dummyLobbyTabs.endpoints
    .find((e) => e.endpoint === 'FestivalAttendanceSignin');
  assert.ok(festival, 'FestivalAttendanceSignin terdaftar');
  assert.strictEqual(festival.reqType, 'Empty', 'reqType bukan null lagi');

  // LoginGetProfile: repo.save tidak dipanggil, respons tetap utuh.
  const repo = getRepo();
  const originalSave = repo.save;
  let saves = 0;
  repo.save = async () => { saves += 1; };
  try {
    const profile = await loginGetProfile.handler({}, ctx);
    assert.strictEqual(saves, 0, 'GET tidak menulis DB');
    assert.ok(profile.profile_res.profiles.length > 0, 'profil tetap ada');
    assert.strictEqual(profile.skill_res.account_id, account.uid);
    assert.strictEqual(Number(profile.pet_info.id), 1300000119,
      'pet terpilih tetap terbaca');
    const PT = lookup('LoginProfileRes');
    assert.strictEqual(PT.verify(profile), null, 'LoginProfileRes verify');
    assert.ok(PT.encode(PT.fromObject(profile)).finish().length > 0);
  } finally {
    repo.save = originalSave;
  }

  console.log('v223-network-busy.test.js: ALL PASS');
  console.log('  push6=0 infos-dummy=1 festival=Empty loginGetProfile saves=0');
})().catch((err) => {
  console.error(err);
  process.exit(1);
});

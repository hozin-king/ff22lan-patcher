'use strict';

/**
 * Test for the Rekrut tab repair (Kas device report v2.13.0: tab Rekrut
 * "TIDAK ADA PESAN!"). Run AFTER applying the overlay onto a server tree:
 *
 *   FF22_DUMMY=1 node tests/recruit-tab.test.js
 *
 * Proven gaps covered:
 *   - Dummy recruit posts shipped extra_info='' (a real tombol-Rekrut
 *     post carries extra_info + group_id); seeded/ambient/fresh posts
 *     now carry the recruit payload and are fresh on join replay.
 *   - After LEAVE_CHANNEL (World -> Rekrut tab switch) recruit posts
 *     were diverted to the notification socket; they now land on the
 *     chatVia socket the chat UI reads. Plain chatter still honours
 *     LEAVE.
 *   - A real recruit TEXT_MSG stamped with a non-WORLD channel_type
 *     was dropped; it is relayed as a world recruit post, payload
 *     intact, and a dummy answers by joining the recruiter.
 *   - GROUP/JOIN from the recruit join button may carry only
 *     partic_group_id; it now materialises the dummy captain's
 *     (public) group and seats the caller. participant_id path and
 *     GROUP/ACCEPT keep working.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
process.env.FF22_DUMMY_CHAT_DELAY_MS = '0';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-recruit-tab-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');

const dummy = require('../src/handlers/_dummy');
const dummyChat = require('../src/tcp/_dummyChat');
const groups = require('../src/tcp/groups');
const { lookup } = require('../src/protocol/protos');
const logger = { info() {}, warn() {}, error() {} };

function makeAccount(uid, nickname = 'KasReal') {
  return {
    uid, account_id: uid, nickname, region: 'ID', level: 30,
    ranking_points: 1500, max_ranking_points: 1500,
    selected_items: { avatar_id: 101000001, banner_id: 901000036, head_pic: 902000011, clothes: [], slots: [], shows: [] },
    profile: { profiles: [{ avatar_id: 101000001, is_selected: true, clothes: [], equiped_skills: [] }] },
    clan: { id: 0, name: null, role: 'none', rank: 0, points: 0, members: [] },
    friends: [], virtual_friends: [], requests: [], mails: []
  };
}
function roundTrip(typeName, obj) {
  const T = lookup(typeName);
  const bytes = T.encode(T.fromObject(obj)).finish();
  return T.toObject(T.decode(bytes), { longs: Number, enums: Number, defaults: true });
}
const tick = () => new Promise((r) => setImmediate(r));

(async () => {
  // --- 1. Seeded + ambient recruit posts carry extra_info, fresh --------
  dummyChat.clearWorldHistory();
  const now = Date.now();
  assert.ok(dummyChat.seedWorldHistory(now, 'ID') > 0, 'seeded');
  const seededRecruit = dummyChat.worldHistory(30).filter((m) => Number(m.group_id) !== 0);
  assert.ok(seededRecruit.length >= 2, `seeded recruit posts (${seededRecruit.length})`);
  for (const m of seededRecruit) {
    assert.ok(m.extra_info, 'recruit post carries extra_info (Rekrut filing)');
    const extra = JSON.parse(m.extra_info);
    assert.strictEqual(extra.group_id, m.group_id, 'extra_info group matches post group');
    assert.strictEqual(m.group_id, m.sender_id, 'group_id = captain uid (joinable)');
    assert.ok(dummy.isDummyPlayerId(m.sender_id), 'dummy captain');
    assert.ok(now / 1000 - m.send_at <= 180, `seeded recruit fresh (age ${Math.floor(now / 1000 - m.send_at)}s)`);
    const wire = roundTrip('tcp.TextMsgReq', m);
    assert.strictEqual(wire.group_id, m.group_id, 'group_id survives wire');
    assert.strictEqual(wire.extra_info, m.extra_info, 'extra_info survives wire');
  }
  let ambientRecruit = 0;
  for (let slot = 0; slot < 9; slot += 1) {
    const amb = dummyChat.ambientForSlot(slot, 'ID');
    if (amb.groupId) {
      ambientRecruit += 1;
      assert.ok(amb.extraInfo && JSON.parse(amb.extraInfo).group_id === amb.groupId,
        'ambient recruit carries extra_info');
    }
  }
  assert.strictEqual(ambientRecruit, 3, 'recruit post every third ambient slot (berkala)');

  // --- 2. JOIN replay delivers recruit posts to the joiner --------------
  const me = makeAccount(10000401);
  const replayed = [];
  const entry = { account: me, chatVia: true, worldChat: true, worldChannelId: 7, worldLang: 'id', socket: {} };
  const gw = {
    sessions: new Map([[me.uid, entry]]), chatSessions: new Map(),
    notifyEntry(e, p, c, t, obj) { replayed.push(obj); return true; }
  };
  const sentCount = dummyChat.replayWorldHistory(gw, entry);
  assert.ok(sentCount > 0, 'history replayed on join');
  const replayRecruit = replayed.filter((m) => Number(m.group_id) !== 0);
  assert.ok(replayRecruit.length >= 2, `replay carries recruit posts (${replayRecruit.length})`);
  assert.ok(replayRecruit.every((m) => m.channel_id === 7 && m.extra_info),
    'replayed recruit rewritten to joined channel, extra_info intact');

  // --- 3. Recruit delivery after LEAVE lands on chatVia socket ----------
  const chatEntry = { account: me, chatVia: true, worldChat: false, worldChannelId: 7, worldLang: 'id', socket: {} };
  const notifyEntry = { account: me, worldChat: true, socket: {} };
  const delivered = [];
  const gw2 = {
    sessions: new Map([[me.uid, notifyEntry]]),
    chatSessions: new Map([[chatEntry.socket, chatEntry]]),
    notifyEntry(e, p, c, t, obj) {
      delivered.push({ which: e === chatEntry ? 'chat' : 'notify', obj });
      return true;
    }
  };
  const captain = dummy.dummyAccounts('ID')[0];
  const amb = dummyChat.recruitForSlot(2, 'ID');
  const recruitMsg = dummyChat.buildTextMsg(amb.speaker, amb.content,
    { groupId: amb.groupId, extraInfo: amb.extraInfo });
  assert.strictEqual(dummyChat.broadcastViaGateway(gw2, recruitMsg), 1, 'recruit broadcast sent');
  assert.strictEqual(delivered[0].which, 'chat',
    'recruit post lands on chatVia socket even after LEAVE_CHANNEL');
  delivered.length = 0;
  const plainMsg = dummyChat.buildTextMsg(captain, 'halo semua', {});
  dummyChat.broadcastViaGateway(gw2, plainMsg);
  assert.strictEqual(delivered[0].which, 'notify',
    'plain world chatter still honours LEAVE (no chatVia delivery)');

  // --- 4. Real recruit post, non-WORLD channel_type: relayed + answered -
  const channel = require('../src/tcp/handlers/ChannelChat');
  const textHandler = channel.find((h) => h.subcmd === 1).handler;
  const recruiter = makeAccount(10000402, 'Perekrut');
  const myGroup = await groups.create(recruiter, { group_mode: 3 });
  const relayed = [];
  const entryR = { account: recruiter, chatVia: true, worldChat: true, worldJoinedExplicit: true, worldChannelId: 7, worldLang: 'id', socket: {} };
  const gw3 = {
    sessions: new Map([[recruiter.uid, entryR]]), chatSessions: new Map(),
    notifyEntry(e, p, c, t, obj) { relayed.push(obj); return true; },
    notify(u, p, c, t, obj) { relayed.push(obj); return true; }
  };
  await textHandler({
    channel_type: 6, channel_id: 7, content: 'rekrut squad kurang 2',
    group_id: myGroup.id, extra_info: '{"mode":1}', msg_type: 0, channel_lang: 'id'
  }, { account: recruiter, logger, entry: entryR, gateway: gw3, connKind: 'chat', ret: 0 });
  const echo = relayed.find((m) => m.sender_id === recruiter.uid);
  assert.ok(echo, 'non-world recruit post relayed (echo), not dropped');
  assert.strictEqual(echo.group_id, myGroup.id, 'group_id preserved');
  assert.strictEqual(echo.extra_info, '{"mode":1}', 'extra_info preserved');
  assert.strictEqual(echo.channel_type, 5, 'relayed as WORLD recruit');
  await tick(); await tick();
  const after = await groups.get(myGroup.id);
  const mate = after.members.find((m) => dummy.isDummyPlayerId(m.account_id));
  assert.ok(mate && mate.ready, 'dummy answered recruit by joining ready');

  // --- 5. Join button: GROUP/JOIN partic_group_id-only + participant ----
  const z = require('../src/tcp/handlers/ZDummySocialTcp');
  const joinHandler = z.find((h) => h.protocol === 5 && h.subcmd === 33).handler;
  const joiner = makeAccount(10000403, 'JoinerRekrut');
  const ctxJ = { account: joiner, logger, ret: 0 };
  await joinHandler({ participant_id: 0, partic_group_id: seededRecruit[0].group_id, available_maps: [1] }, ctxJ);
  assert.strictEqual(ctxJ.ret, 0, 'GROUP/JOIN partic_group_id-only ok');
  const joined = await groups.getByAccount(joiner.uid);
  assert.ok(joined && Number(joined.id) === Number(seededRecruit[0].group_id),
    'caller seated in dummy captain group from recruit post');
  assert.ok(joined.members.some((m) => dummy.isDummyPlayerId(m.account_id) && m.ready),
    'dummy captain/teammate ready');
  assert.strictEqual(joined.is_public, true, 'dummy recruit group public (no approval hang)');

  const joiner2 = makeAccount(10000404, 'JoinerDua');
  const ctxJ2 = { account: joiner2, logger, ret: 0 };
  const otherCaptain = seededRecruit.find((m) => m.group_id !== seededRecruit[0].group_id) || seededRecruit[0];
  await joinHandler({ participant_id: otherCaptain.group_id, partic_group_id: otherCaptain.group_id, available_maps: [1] }, ctxJ2);
  assert.strictEqual(ctxJ2.ret, 0, 'GROUP/JOIN participant_id path still ok');
  assert.ok(await groups.getByAccount(joiner2.uid), 'second joiner seated');

  console.log('recruit-tab.test.js: ALL PASS');
  console.log(`  seededRecruit=${seededRecruit.length} replayRecruit=${replayRecruit.length} ` +
    `ambientRecruitPer9=${ambientRecruit} joinedGroup=${joined.id} dummyMate=${mate.account_id}`);
})().catch((e) => { console.error(e); process.exit(1); });

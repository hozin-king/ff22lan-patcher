'use strict';
/** BR classic/ranked duo+squad: GroupChange presence regression.
 * Router decodes defaults:true; absent group_mode=0/auto_group=false must
 * not reset duo/squad. Run after overlay applied onto server copy. */
const assert = require('assert');
const { lookup } = require('../src/protocol/protos');
const groups = require('../src/tcp/groups');

function wire(type, obj) {
  const T = lookup(type); assert(T, type);
  return Buffer.from(T.encode(T.fromObject(obj)).finish());
}
function decodedDefaults(type, buf) {
  const T = lookup(type);
  return T.toObject(T.decode(buf), { longs: Number, enums: Number, defaults: true });
}

// 1. Mode-card change only (game_mode+match_mode): no group_mode on wire.
let buf = wire('tcp.GroupChangeReq', { group_id: 123, game_mode: 1, match_mode: 1, map_ids: [1] });
let present = groups.presentFields('tcp.GroupChangeReq', buf);
assert(!present.includes('group_mode'), 'group_mode absent on mode-card change');
assert(!present.includes('auto_group'), 'auto_group absent on mode-card change');
let req = decodedDefaults('tcp.GroupChangeReq', buf);
assert.strictEqual(req.group_mode, 0, 'defaults decode indeed hides absence as SOLO');
assert.strictEqual(req.auto_group, false, 'defaults decode hides absence as auto_group off');

// 2. Explicit duo / squad / solo / auto_group are present on wire.
for (const gm of [1, 3, 0]) {
  buf = wire('tcp.GroupChangeReq', { group_id: 123, group_mode: gm, auto_group: true });
  present = groups.presentFields('tcp.GroupChangeReq', buf);
  // proto3 omits 0/false on encode; client sending SOLO explicitly is
  // indistinguishable from absent -- acceptable: solo is the fallback
  // only when no duo/squad was chosen; explicit duo/squad must register.
  if (gm !== 0) assert(present.includes('group_mode'), `group_mode=${gm} present`);
  assert(present.includes('auto_group'), 'auto_group=true present');
}

// 3. GroupStart without group_mode: absent; with squad: present.
buf = wire('MatchmakingGroupStartReq', { map_ids: [1], game_mode: 1, match_mode: 1 });
assert(!groups.presentFields('MatchmakingGroupStartReq', buf).includes('group_mode'));
buf = wire('MatchmakingGroupStartReq', { map_ids: [1], game_mode: 1, match_mode: 2, group_mode: 3 });
assert(groups.presentFields('MatchmakingGroupStartReq', buf).includes('group_mode'));

// 4. Catalogue offers solo/duo/squad for BR classic + ranked.
const gameOpening = require('../src/tcp/handlers/GameOpeningInfo');
const ctx = { account: { uid: 1 }, logger: { info() {}, warn() {}, error() {} }, localAddress: '127.0.0.1' };
const modes = gameOpening.handler({ region: 'ID', language: 'en' }, ctx).opening_info_list.gameOpeningInfos;
for (const mm of [1, 2]) {
  const br = modes.find((m) => m.game_mode === 1 && m.match_mode === mm);
  assert(br && br.player_count_limit === '1;2;4', `BR match_mode=${mm} limit 1;2;4`);
}
console.log('br-duo-squad: ALL PASS');

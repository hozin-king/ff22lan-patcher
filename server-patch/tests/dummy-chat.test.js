'use strict';

/**
 * Test for dummy world chat (chat global). Run AFTER applying the overlay
 * onto a copy of the server tree:
 *
 *   FF22_DUMMY=1 node tests/dummy-chat.test.js
 *
 * Simulates: deterministic ambient schedule (speaker coverage, cadence),
 * reply planning (named/keyword/context), rate limits, gateway broadcast
 * wire bytes (MessageNotify -> tcp.TextMsgReq decode), and CHANNEL router
 * dispatch for JOIN_CHANNEL / TEXT_MSG / non-world drop. No network, no
 * real account; fake sockets capture frames.
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-dummy-chat-test-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');
process.env.FF22_DATA_DIR = tmpDir;

const dummy = require('../src/handlers/_dummy');
const dummyChat = require('../src/tcp/_dummyChat');
const gateway = require('../src/tcp/gateway');
const tcpRouter = require('../src/tcp/router');
const { lookup } = require('../src/protocol/protos');

const logger = { info() {}, warn() {}, error() {} };
const sender = {
  uid: 10000001, nickname: 'KasReal', region: 'ID', level: 30,
  ranking_points: 1500, selected_items: { head_pic: 902000011, banner_id: 901000036 }
};

function fakeSocket() {
  const frames = [];
  return { frames, write(buf) { frames.push(Buffer.from(buf)); return true; }, destroy() {} };
}
// Decode one server frame: Cmd(1) Len(4 BE) MessageNotify{protocol,cmd,content}
function decodeFrame(buf) {
  const cmd = buf[0];
  const len = buf.readUInt32BE(1);
  const payload = buf.subarray(5, 5 + len);
  const MN = lookup('MessageNotify');
  const ntf = MN.toObject(MN.decode(payload), { longs: Number, enums: Number, defaults: true });
  return { cmd, ntf, content: Buffer.from(ntf.content || []) };
}
function decodeContent(typeName, bytes) {
  const T = lookup(typeName);
  return T.toObject(T.decode(bytes), { longs: Number, enums: Number, defaults: true });
}

(async () => {
  // --- flags / cadence -------------------------------------------------------
  assert.strictEqual(dummyChat.chatEnabled({ FF22_DUMMY: '1' }), true);
  assert.strictEqual(dummyChat.chatEnabled({ FF22_DUMMY: '1', FF22_DUMMY_CHAT: '0' }), false);
  assert.strictEqual(dummyChat.chatEnabled({}), false, 'no roster flag -> no dummy chat');
  assert.strictEqual(dummyChat.intervalMs({}), 45000);
  assert.strictEqual(dummyChat.intervalMs({ FF22_DUMMY_CHAT_INTERVAL_MS: '1000' }), 20000, 'clamped, no spam');
  assert.strictEqual(dummyChat.intervalMs({ FF22_DUMMY_CHAT_INTERVAL_MS: '9999999' }), 300000);

  // --- deterministic ambient schedule: all 20 speak, lines vary --------------
  const speakers = new Set();
  const categories = new Set();
  const baseSlot = dummyChat.slotForTime(Date.UTC(2026, 11, 18, 0, 0, 0), 45000);
  for (let i = 0; i < 480; i++) { // 6 simulated hours at 45s
    const a = dummyChat.ambientForSlot(baseSlot + i, 'ID');
    speakers.add(a.speaker.nickname);
    categories.add(a.category);
    assert.ok(dummy.isDummyPlayerId(a.speaker.uid));
    assert.ok(a.content.length >= 8 && a.content.length <= 120, a.content);
    assert.ok(!a.content.includes('{'), `unfilled placeholder: ${a.content}`);
    // determinism: same slot -> same speaker + line
    const b = dummyChat.ambientForSlot(baseSlot + i, 'ID');
    assert.strictEqual(b.speaker.uid, a.speaker.uid);
    assert.strictEqual(b.content, a.content);
  }
  assert.strictEqual(speakers.size, 20, `all 20 dummies speak, got ${speakers.size}: ${[...speakers]}`);
  assert.ok(categories.size >= 5, `categories covered: ${[...categories]}`);
  // due-time inside its slot, jittered (not metronome)
  const offsets = new Set();
  for (let i = 0; i < 40; i++) {
    const slot = baseSlot + i;
    const due = dummyChat.slotDueMs(slot, 45000);
    assert.ok(due >= slot * 45000 && due < slot * 45000 + 22500);
    offsets.add(due - slot * 45000);
  }
  assert.ok(offsets.size > 10, 'in-slot offset varies');

  // --- reply planning ----------------------------------------------------------
  const named = dummyChat.planReply('RakaPratama mabar yuk', sender, 1766000000);
  assert.ok(named && named.named && named.speaker.nickname === 'RakaPratama' && named.intent === 'mabar');
  assert.ok(named.content.includes('KasReal'));
  const bare = dummyChat.planReply('raka, lagi on?', sender, 1766000000);
  assert.ok(bare && bare.named && bare.speaker.nickname === 'RakaPratama');
  const guild = dummyChat.planReply('ada guild yang buka member?', sender, 1766000000);
  assert.ok(guild && guild.intent === 'guild' &&
    /(Garuda Nusantara|Booyah Squad ID|Jambi Elite|Santuy Squad LAN)/.test(guild.content) &&
    !/dummy/i.test(guild.content));
  const room = dummyChat.planReply('buka custom room dong', sender, 1766000000);
  assert.ok(room && room.intent === 'room');
  const win = dummyChat.planReply('akhirnya booyah juga', sender, 1766000000);
  assert.ok(win && win.intent === 'win');
  const greet = dummyChat.planReply('halo semua', sender, 1766000000);
  assert.ok(greet && greet.intent === 'greeting');
  assert.strictEqual(dummyChat.planReply('asdf qwer zxcv', sender, 1766000000), null, 'no keyword/name -> silence');

  // --- scheduler tick + reply rate limits (fake clock/timers) ------------------
  let nowMs = dummyChat.slotDueMs(baseSlot, 45000);
  const sentMsgs = [];
  const timers = [];
  const engine = dummyChat.createDummyChat({
    logger,
    now: () => nowMs,
    setTimeoutFn: (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; },
    broadcast: (msg) => { sentMsgs.push(msg); return 2; },
    env: { FF22_DUMMY: '1' }
  });
  assert.strictEqual(engine.tick(), 2, 'ambient due -> broadcast');
  assert.strictEqual(engine.tick(), 0, 'same slot never repeats');
  assert.ok(dummy.isDummyPlayerId(sentMsgs[0].sender_id));
  assert.strictEqual(sentMsgs[0].channel_type, 5);
  nowMs = dummyChat.slotDueMs(baseSlot + 1, 45000);
  assert.strictEqual(engine.tick(), 2, 'next slot speaks again');
  // reply: named answers, immediate repeat from same sender is rate-limited
  const plan1 = engine.onPlayerMessage(sender, 'SintaAulia halo');
  assert.ok(plan1 && plan1.speaker.nickname === 'SintaAulia');
  assert.strictEqual(engine.onPlayerMessage(sender, 'SintaAulia halo lagi'), null, 'sender cooldown');
  assert.strictEqual(timers.length, 1);
  assert.ok(timers[0].ms >= 2500 && timers[0].ms <= 6000, `human delay ${timers[0].ms}`);
  timers[0].fn();
  const replyMsg = sentMsgs[sentMsgs.length - 1];
  assert.strictEqual(replyMsg.profile.nickname, 'SintaAulia');
  assert.ok(replyMsg.content.includes('KasReal'));
  // dummy sender never triggers a reply (no chains)
  assert.strictEqual(engine.onPlayerMessage({ uid: 990000001, nickname: 'RakaPratama' }, 'halo mabar'), null);
  // flag off -> engine inert
  const offEngine = dummyChat.createDummyChat({
    logger, now: () => nowMs, broadcast: () => 1, env: { FF22_DUMMY: '1', FF22_DUMMY_CHAT: '0' }
  });
  assert.strictEqual(offEngine.tick(), 0);
  assert.strictEqual(offEngine.onPlayerMessage(sender, 'halo mabar'), null);

  // --- broadcast wire bytes via real gateway notifyEntry ------------------------
  const sockA = fakeSocket(); const sockB = fakeSocket(); const sockChat = fakeSocket();
  const entryA = { socket: sockA, account: { uid: 10000001, nickname: 'KasReal' }, worldChat: true, kind: 'notify' };
  const entryB = { socket: sockB, account: { uid: 10000002, nickname: 'Teman' }, worldChat: false, kind: 'notify' };
  const entryChatA = { socket: sockChat, account: { uid: 10000001, nickname: 'KasReal' }, worldChat: true, kind: 'chat' };
  gateway.sessions.set(10000001, entryA);
  gateway.sessions.set(10000002, entryB);
  gateway.chatSessions.set(sockChat, entryChatA);
  const dummyAcc = dummy.dummyAccounts('ID')[0];
  const wireMsg = dummyChat.buildTextMsg(dummyAcc, 'mabar BR yuk, kurang satu nih', { channelId: 7 });
  const recipients = dummyChat.broadcastViaGateway(gateway, wireMsg);
  assert.strictEqual(recipients, 1, 'chat socket wins, left-channel + duplicate skipped');
  assert.strictEqual(sockA.frames.length, 0, 'no duplicate on notify socket');
  assert.strictEqual(sockB.frames.length, 0, 'left world channel -> nothing');
  assert.strictEqual(sockChat.frames.length, 1);
  const frame = decodeFrame(sockChat.frames[0]);
  assert.strictEqual(frame.cmd, 18, 'frame cmd = CHANNEL');
  assert.strictEqual(frame.ntf.protocol, 18);
  assert.strictEqual(frame.ntf.cmd, 2, 'TEXT_MSG_NTF');
  const decoded = decodeContent('tcp.TextMsgReq', frame.content);
  assert.strictEqual(decoded.sender_id, dummyAcc.uid);
  assert.strictEqual(decoded.channel_id, 7);
  assert.strictEqual(decoded.channel_type, 5);
  assert.strictEqual(decoded.content, 'mabar BR yuk, kurang satu nih');
  assert.strictEqual(decoded.profile.nickname, dummyAcc.nickname);
  assert.ok(decoded.profile.head_pic > 0 && decoded.profile.rank >= 1);

  // --- CHANNEL router dispatch: JOIN + TEXT_MSG + non-world drop ----------------
  assert.ok(tcpRouter.routes.has('18:1') && tcpRouter.routes.has('18:3') && tcpRouter.routes.has('18:4'),
    'CHANNEL routes registered');
  const joinReq = lookup('tcp.ChannelIDReq');
  const joinBytes = Buffer.from(joinReq.encode(joinReq.fromObject(
    { channel_id: 7, channel_type: 5, channel_lang: 'id' })).finish());
  dummyChat.clearWorldHistory(); // fresh-server state: join must seed backlog
  const framesBeforeJoin = sockChat.frames.length;
  const joinRes = await tcpRouter.dispatch({
    protocol: 18, subcmd: 3, reqData: joinBytes, account: sender,
    entry: entryChatA, connKind: 'chat', logger, gateway
  });
  assert.strictEqual(joinRes.noReply, true);
  const joinFrames = sockChat.frames.slice(framesBeforeJoin).map(decodeFrame);
  const joinFrame = joinFrames.find((f) => f.ntf.cmd === 5);
  assert.ok(joinFrame, 'JOIN_WORLD_CHAN_NTF sent');
  const joinNtf = decodeContent('tcp.JoinWorldChanNtf', joinFrame.content);
  assert.strictEqual(joinNtf.channel_id, 7);
  assert.strictEqual(joinNtf.enable_custom_msg, true);
  assert.strictEqual(entryChatA.worldChannelId, 7);
  // history replay: seeded dummy backlog arrives right after join, on the
  // joined channel id, so chat global is visibly alive immediately
  const historyFrames = joinFrames.filter((f) => f.ntf.cmd === 2);
  assert.ok(historyFrames.length >= 12, `history replayed on join, got ${historyFrames.length}`);
  for (const hf of historyFrames) {
    const hm = decodeContent('tcp.TextMsgReq', hf.content);
    assert.strictEqual(hm.channel_type, 5);
    assert.strictEqual(hm.channel_id, 7, 'history rewritten to joined channel');
    assert.ok(dummy.isDummyPlayerId(hm.sender_id));
  }

  const textReq = lookup('tcp.TextMsgReq');
  const textBytes = Buffer.from(textReq.encode(textReq.fromObject({
    sender_id: 990000001, // impersonation attempt: must be overwritten
    channel_id: 7, channel_type: 5, content: 'halo semua, mabar yuk',
    profile: { nickname: 'RakaPratama' }
  })).finish());
  const before = sockChat.frames.length;
  const textRes = await tcpRouter.dispatch({
    protocol: 18, subcmd: 1, reqData: textBytes, account: sender,
    entry: entryChatA, connKind: 'chat', logger, gateway
  });
  assert.strictEqual(textRes.noReply, true);
  assert.strictEqual(sockChat.frames.length, before + 1, 'echo broadcast to sender chat socket');
  const echo = decodeContent('tcp.TextMsgReq', decodeFrame(sockChat.frames[sockChat.frames.length - 1]).content);
  assert.strictEqual(echo.sender_id, 10000001, 'sender rebuilt from session, not client claim');
  assert.strictEqual(echo.profile.nickname, 'KasReal');
  assert.strictEqual(echo.content, 'halo semua, mabar yuk');

  // whisper=2 is friend DM: echoed to the sender only, never broadcast
  // to global (full DM behaviour is covered by friend-dm-chat.test.js)
  const whisperBytes = Buffer.from(textReq.encode(textReq.fromObject(
    { channel_id: 9, channel_type: 2, content: 'rahasia' })).finish());
  const beforeW = sockChat.frames.length;
  const beforeA = sockA.frames.length;
  const beforeB = sockB.frames.length;
  await tcpRouter.dispatch({
    protocol: 18, subcmd: 1, reqData: whisperBytes, account: sender,
    entry: entryChatA, connKind: 'chat', logger, gateway
  });
  assert.strictEqual(sockChat.frames.length, beforeW + 1, 'whisper echoed to sender');
  assert.strictEqual(sockA.frames.length, beforeA, 'whisper not leaked to notify/global');
  assert.strictEqual(sockB.frames.length, beforeB, 'whisper not leaked to other players');
  const whisperEcho = decodeContent('tcp.TextMsgReq', decodeFrame(sockChat.frames[sockChat.frames.length - 1]).content);
  assert.strictEqual(whisperEcho.channel_type, 2);
  assert.strictEqual(whisperEcho.channel_id, 9);
  assert.strictEqual(whisperEcho.sender_id, 10000001);

  // --- moderasi chat: sensor ***, block penerima, REPORT_CHAT ---
  const moderation = require('../src/tcp/_chatModeration');
  const modBytes = Buffer.from(textReq.encode(textReq.fromObject({
    channel_id: 7, channel_type: 5,
    content: 'dasar anjing cek contoh.com wa 081234567890'
  })).finish());
  await tcpRouter.dispatch({
    protocol: 18, subcmd: 1, reqData: modBytes, account: sender,
    entry: entryChatA, connKind: 'chat', logger, gateway
  });
  const modEcho = decodeContent('tcp.TextMsgReq',
    decodeFrame(sockChat.frames[sockChat.frames.length - 1]).content);
  assert.strictEqual(modEcho.content, 'dasar *** cek *** wa ***',
    'chat dunia tersensor persis *** (kata kotor+link+no HP)');
  entryB.worldChat = true;
  entryB.worldChannelId = 7;
  moderation.blockUser(10000002, 10000001);
  const beforeBlockB = sockB.frames.length;
  const cleanBytes = Buffer.from(textReq.encode(textReq.fromObject({
    channel_id: 7, channel_type: 5, content: 'halo sesudah block'
  })).finish());
  await tcpRouter.dispatch({
    protocol: 18, subcmd: 1, reqData: cleanBytes, account: sender,
    entry: entryChatA, connKind: 'chat', logger, gateway
  });
  assert.strictEqual(sockB.frames.length, beforeBlockB,
    'penerima yang memblokir pengirim tidak menerima chat dunia');
  moderation.unblockUser(10000002, 10000001);
  assert.ok(tcpRouter.routes.has('30:1'), 'route REPORT_CHAT 30:1 terdaftar');
  const reportReq = lookup('tcp.ReportChatReq');
  const reportBytes = Buffer.from(reportReq.encode(reportReq.fromObject({
    target_account_id: 10000002, reason: 1, message: 'anjing'
  })).finish());
  const reportRes = await tcpRouter.dispatch({
    protocol: 30, subcmd: 1, reqData: reportBytes, account: sender,
    entry: entryChatA, connKind: 'chat', logger, gateway
  });
  assert.ok(reportRes && reportRes.resObj !== undefined, 'REPORT_CHAT dibalas');
  assert.ok(moderation.stats().reports >= 1, 'report chat tercatat ringkas');

  gateway.sessions.clear();
  gateway.chatSessions.clear();
  console.log('dummy-chat.test.js: ALL PASS');
  console.log(`  speakers=${speakers.size}/20 categories=${[...categories].join(',')} interval=45s recipients=${recipients}`);
  process.exit(0);
})().catch((err) => {
  console.error('dummy-chat.test.js: FAIL');
  console.error(err);
  process.exit(1);
});

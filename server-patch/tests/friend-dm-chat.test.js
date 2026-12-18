'use strict';

/**
 * Test for friend DM (whisper) + world-chat history/auto-join.
 * Run AFTER applying the overlay onto a copy of the server tree:
 *
 *   FF22_DUMMY=1 node tests/friend-dm-chat.test.js
 *
 * Covers: whisper send echo/delivery/history, dummy DM reply (contextual,
 * non-repeating, spam-coalesced), DM history replay on thread-open and on
 * world join (once per session), world history seed+replay with channel
 * rewrite, join burst, per-recipient broadcast channel/lang + chatVia
 * socket preference, and a real-socket E2E over both gateway ports
 * (auth, JOIN, world send, whisper to dummy + reply, whisper between two
 * real players, chat auto-join without explicit JOIN, pre-auth JOIN).
 */

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
process.env.FF22_CHAT_AUTOJOIN_MS = '300';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-dm-chat-test-'));
process.env.DB_FILE = path.join(tmpDir, 'test.db');

const dummy = require('../src/handlers/_dummy');
const dummyChat = require('../src/tcp/_dummyChat');
const friendChat = require('../src/tcp/_friendChat');
const gateway = require('../src/tcp/gateway');
const tcpRouter = require('../src/tcp/router');
const player = require('../src/db/player');
const framing = require('../src/tcp/framing');
const { lookup } = require('../src/protocol/protos');

const logger = { info() {}, warn() {}, error() {} };
const kas = {
  uid: 10000001, nickname: 'KasReal', region: 'ID', level: 30,
  ranking_points: 1500, selected_items: { head_pic: 902000011, banner_id: 901000036 }
};
const teman = {
  uid: 10000002, nickname: 'TemanReal', region: 'ID', level: 25,
  ranking_points: 1200, selected_items: { head_pic: 902000011, banner_id: 901000036 }
};

function fakeSocket() {
  const frames = [];
  return { frames, write(buf) { frames.push(Buffer.from(buf)); return true; }, destroy() {} };
}
function decodeFrame(buf) {
  const cmd = buf[0];
  const len = buf.readUInt32BE(1);
  const payload = buf.subarray(5, 5 + len);
  const MN = lookup('MessageNotify');
  const ntf = MN.toObject(MN.decode(payload), { longs: Number, enums: Number, defaults: true });
  return { cmd, ntf, content: Buffer.from(ntf.content || []) };
}
function decodeMsg(frameBuf) {
  const f = decodeFrame(frameBuf);
  const T = lookup('tcp.TextMsgReq');
  return Object.assign(
    T.toObject(T.decode(f.content), { longs: Number, enums: Number, defaults: true }),
    { _ntfCmd: f.ntf.cmd, _protocol: f.ntf.protocol }
  );
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const raka = dummy.dummyAccounts('ID').find((a) => a.nickname === 'RakaPratama');
  assert.ok(raka && dummy.isDummyPlayerId(raka.uid));

  // --- DM reply planning: contextual, always answers, never repeats ----------
  const greet = friendChat.planDmReply('halo raka', kas, 42);
  assert.strictEqual(greet.intent, 'greeting');
  assert.ok(greet.content.includes('KasReal'));
  assert.strictEqual(friendChat.planDmReply('mabar yuk', kas, 42).intent, 'mabar');
  assert.strictEqual(friendChat.planDmReply('gas main bareng', kas, 42).intent, 'mabar');
  assert.strictEqual(friendChat.planDmReply('baru booyah nih', kas, 42).intent, 'win');
  assert.strictEqual(friendChat.planDmReply('kalah terus', kas, 42).intent, 'lose');
  assert.strictEqual(friendChat.planDmReply('makasih ya', kas, 42).intent, 'thanks');
  assert.strictEqual(friendChat.planDmReply('off dulu ya', kas, 42).intent, 'farewell');
  const casual = friendChat.planDmReply('asdf qwer', kas, 42);
  assert.strictEqual(casual.intent, 'casual');
  assert.ok(casual.content.length > 3, 'DM always answered, even casual text');
  const repeatAvoid = friendChat.planDmReply('halo raka', kas, 42, greet.content);
  assert.notStrictEqual(repeatAvoid.content, greet.content, 'never same line twice in a row');

  // --- whisper to dummy: echo + stored + natural reply (fake timers) ----------
  friendChat.clearDmHistory();
  const sockKas = fakeSocket();
  const entryKas = { socket: sockKas, account: kas, worldChat: true, kind: 'chat' };
  gateway.sessions.clear(); gateway.chatSessions.clear();
  gateway.chatSessions.set(sockKas, entryKas);
  const timers = [];
  const fakeSetTimeout = (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; };
  let res = friendChat.handleWhisper({
    gateway, logger, account: kas, entry: entryKas, peerId: raka.uid,
    content: 'halo raka, mabar yuk', lang: 'id', setTimeoutFn: fakeSetTimeout
  });
  assert.strictEqual(res.echoed, true);
  assert.strictEqual(res.peerIsDummy, true);
  assert.strictEqual(res.dummyReplyScheduled, true);
  assert.strictEqual(sockKas.frames.length, 1, 'echo only, reply not instant');
  let echo = decodeMsg(sockKas.frames[0]);
  assert.strictEqual(echo.channel_type, 2);
  assert.strictEqual(echo.channel_id, raka.uid, 'echo threaded under peer');
  assert.strictEqual(echo.sender_id, kas.uid);
  assert.strictEqual(echo.content, 'halo raka, mabar yuk');
  assert.strictEqual(timers.length, 1);
  assert.ok(timers[0].ms >= 1800 && timers[0].ms <= 5000, `human delay ${timers[0].ms}`);
  // spam coalescing: second message before reply -> still one timer
  res = friendChat.handleWhisper({
    gateway, logger, account: kas, entry: entryKas, peerId: raka.uid,
    content: 'gas push rank', lang: 'id', setTimeoutFn: fakeSetTimeout
  });
  assert.strictEqual(timers.length, 1, 'spam coalesced into one pending reply');
  timers[0].fn();
  assert.strictEqual(sockKas.frames.length, 3, 'echo, echo, dummy reply');
  const reply = decodeMsg(sockKas.frames[2]);
  assert.strictEqual(reply.sender_id, raka.uid);
  assert.strictEqual(reply.channel_type, 2);
  assert.strictEqual(reply.channel_id, raka.uid, 'reply threaded under dummy peer');
  assert.strictEqual(reply.profile.nickname, 'RakaPratama');
  assert.ok(reply.content.includes('KasReal') || /gas|yuk|squad|rank/i.test(reply.content), reply.content);
  // history holds all three, in order
  const hist = friendChat.dmHistory(kas.uid, raka.uid);
  assert.strictEqual(hist.length, 3);
  assert.deepStrictEqual(hist.map((m) => m.sender_id), [kas.uid, kas.uid, raka.uid]);

  // --- whisper real -> real: live delivery threaded under sender -------------
  const sockTeman = fakeSocket();
  const entryTeman = { socket: sockTeman, account: teman, worldChat: true, kind: 'notify' };
  gateway.sessions.set(teman.uid, entryTeman);
  const beforeKas = sockKas.frames.length;
  res = friendChat.handleWhisper({
    gateway, logger, account: kas, entry: entryKas, peerId: teman.uid,
    content: 'halo teman, ini DM', lang: 'id', setTimeoutFn: fakeSetTimeout
  });
  assert.strictEqual(res.delivered, true);
  assert.strictEqual(sockKas.frames.length, beforeKas + 1, 'sender echo');
  assert.strictEqual(sockTeman.frames.length, 1, 'peer delivery');
  const delivered = decodeMsg(sockTeman.frames[0]);
  assert.strictEqual(delivered.channel_id, kas.uid, 'peer threads under sender');
  assert.strictEqual(delivered.sender_id, kas.uid);
  assert.strictEqual(delivered.profile.nickname, 'KasReal');
  // offline real peer: stored, not delivered, no crash
  res = friendChat.handleWhisper({
    gateway, logger, account: kas, entry: entryKas, peerId: 10000099,
    content: 'halo yang offline', lang: 'id', setTimeoutFn: fakeSetTimeout
  });
  assert.strictEqual(res.echoed, true);
  assert.strictEqual(res.delivered, false);
  assert.strictEqual(friendChat.dmHistory(kas.uid, 10000099).length, 1);
  // invalid peers rejected
  assert.strictEqual(friendChat.handleWhisper({
    gateway, logger, account: kas, entry: entryKas, peerId: kas.uid, content: 'ke diri sendiri'
  }).echoed, false);

  // --- DM history replay: thread-open + once-per-session -----------------------
  const sockKas2 = fakeSocket();
  const entryKas2 = { socket: sockKas2, account: kas, worldChat: true, kind: 'chat' };
  let sent = friendChat.replayDmHistory(gateway, entryKas2, { peerId: raka.uid });
  assert.strictEqual(sent, 3, 'thread-open replays pair history');
  const replayed = sockKas2.frames.map(decodeMsg);
  assert.deepStrictEqual(replayed.map((m) => m.content),
    ['halo raka, mabar yuk', 'gas push rank', reply.content]);
  assert.ok(replayed.every((m) => m.channel_id === raka.uid && m.channel_type === 2));
  sent = friendChat.replayDmHistory(gateway, entryKas2, { peerId: raka.uid });
  assert.strictEqual(sent, 0, 'same session never replays a pair twice');
  sent = friendChat.replayDmHistory(gateway, entryKas2);
  assert.strictEqual(sent, 2, 'remaining pairs (teman + offline) replayed on chat open');
  sent = friendChat.replayDmHistory(gateway, entryKas2);
  assert.strictEqual(sent, 0, 'all pairs done for this session');

  // --- world history: seed, record, replay with channel rewrite ----------------
  dummyChat.clearWorldHistory();
  const seeded = dummyChat.seedWorldHistory(Date.now(), 'ID', { FF22_DUMMY: '1' });
  assert.strictEqual(seeded, 12);
  assert.strictEqual(dummyChat.seedWorldHistory(Date.now(), 'ID', { FF22_DUMMY: '1' }), 0, 'seed once');
  const sockJoin = fakeSocket();
  const entryJoin = {
    socket: sockJoin, account: kas, worldChat: true, kind: 'chat',
    worldChannelId: 777, worldLang: 'en'
  };
  sent = dummyChat.replayWorldHistory(gateway, entryJoin);
  assert.strictEqual(sent, 12);
  for (const m of sockJoin.frames.map(decodeMsg)) {
    assert.strictEqual(m.channel_id, 777, 'rewritten to joined channel');
    assert.strictEqual(m.channel_lang, 'en', 'rewritten to joined lang');
    assert.strictEqual(m.channel_type, 5);
    assert.ok(dummy.isDummyPlayerId(m.sender_id));
    assert.ok(m.send_at < Math.floor(Date.now() / 1000), 'backlog timestamps in the past');
  }
  dummyChat.recordWorldMessage(dummyChat.buildTextMsg(kas, 'pesan pemain asli', { channelId: 777 }));
  assert.strictEqual(dummyChat.worldHistory(1)[0].content, 'pesan pemain asli');
  assert.strictEqual(dummyChat.recordWorldMessage(
    dummyChat.buildTextMsg(kas, 'whisper bukan world', { channelType: 2, channelId: raka.uid })), null,
    'whisper never enters world history');

  // --- broadcast: chatVia preference + per-recipient channel/lang --------------
  gateway.sessions.clear(); gateway.chatSessions.clear();
  const sockNotify = fakeSocket(); const sockChat = fakeSocket();
  const entryNotify = {
    socket: sockNotify, account: kas, worldChat: true, kind: 'notify',
    chatVia: true, worldChannelId: 555, worldLang: 'id'
  };
  const entryChat = { socket: sockChat, account: kas, worldChat: true, kind: 'chat', worldChannelId: 999 };
  gateway.sessions.set(kas.uid, entryNotify);
  gateway.chatSessions.set(sockChat, entryChat);
  const ambient = dummyChat.buildTextMsg(raka, 'mabar yuk semua', { channelId: 1, lang: 'id' });
  assert.strictEqual(dummyChat.broadcastViaGateway(gateway, ambient), 1, 'exactly one copy');
  assert.strictEqual(sockChat.frames.length, 0, 'chatVia socket wins over chat-port socket');
  assert.strictEqual(sockNotify.frames.length, 1);
  assert.strictEqual(decodeMsg(sockNotify.frames[0]).channel_id, 555, 'per-recipient channel rewrite');
  gateway.sessions.clear(); gateway.chatSessions.clear();

  // --- join burst ---------------------------------------------------------------
  const burstTimers = [];
  const burstSent = [];
  const engine = dummyChat.createDummyChat({
    logger,
    now: () => Date.now(),
    setTimeoutFn: (fn, ms) => { burstTimers.push({ fn, ms }); return { unref() {} }; },
    broadcast: (msg) => { burstSent.push(msg); return 1; },
    env: { FF22_DUMMY: '1' }
  });
  const burst = engine.onWorldJoin(kas);
  assert.ok(burst && burst.speaker && dummy.isDummyPlayerId(burst.speaker.uid));
  assert.strictEqual(engine.onWorldJoin(kas), null, 'join burst rate-limited');
  burstTimers[0].fn();
  assert.strictEqual(burstSent.length, 1);
  assert.strictEqual(burstSent[0].channel_type, 5);

  // --- router: whisper + whisper-join + world join history ----------------------
  friendChat.clearDmHistory();
  dummyChat.clearWorldHistory();
  gateway.sessions.clear(); gateway.chatSessions.clear();
  const sockR = fakeSocket(); const sockT = fakeSocket();
  const entryR = { socket: sockR, account: kas, worldChat: true, kind: 'chat' };
  const entryT = { socket: sockT, account: teman, worldChat: true, kind: 'notify' };
  gateway.chatSessions.set(sockR, entryR);
  gateway.sessions.set(teman.uid, entryT);
  const textReq = lookup('tcp.TextMsgReq');
  const joinReq = lookup('tcp.ChannelIDReq');
  const enc = (T, obj) => Buffer.from(T.encode(T.fromObject(obj)).finish());
  await tcpRouter.dispatch({
    protocol: 18, subcmd: 1, account: kas, entry: entryR, connKind: 'chat', logger, gateway,
    reqData: enc(textReq, {
      sender_id: raka.uid, channel_id: teman.uid, channel_type: 2,
      content: 'DM lewat router', profile: { nickname: 'RakaPratama' }
    })
  });
  assert.strictEqual(sockR.frames.length, 1, 'router whisper echo');
  assert.strictEqual(sockT.frames.length, 1, 'router whisper delivery');
  assert.strictEqual(decodeMsg(sockT.frames[0]).sender_id, kas.uid, 'impersonation overwritten');
  assert.strictEqual(entryR.chatVia, true);
  // teman opens the thread: history replayed to teman
  const sockT2 = fakeSocket();
  const entryT2 = { socket: sockT2, account: teman, worldChat: true, kind: 'chat' };
  await tcpRouter.dispatch({
    protocol: 18, subcmd: 3, account: teman, entry: entryT2, connKind: 'chat', logger, gateway,
    reqData: enc(joinReq, { channel_id: kas.uid, channel_type: 2 })
  });
  assert.strictEqual(sockT2.frames.length, 1, 'whisper join replays DM history');
  assert.strictEqual(decodeMsg(sockT2.frames[0]).content, 'DM lewat router');
  // world join: JOIN_WORLD_CHAN_NTF + seeded history + DM history
  const sockW = fakeSocket();
  const entryW = { socket: sockW, account: kas, worldChat: true, kind: 'chat' };
  await tcpRouter.dispatch({
    protocol: 18, subcmd: 3, account: kas, entry: entryW, connKind: 'chat', logger, gateway,
    reqData: enc(joinReq, { channel_id: 42, channel_type: 5, channel_lang: 'id' })
  });
  const worldFrames = sockW.frames.map(decodeFrame);
  assert.ok(worldFrames.some((f) => f.ntf.cmd === 5), 'JOIN_WORLD_CHAN_NTF');
  const worldMsgs = sockW.frames.map(decodeMsg).filter((m) => m.channel_type === 5);
  assert.ok(worldMsgs.length >= 12, `world history on join: ${worldMsgs.length}`);
  assert.ok(worldMsgs.every((m) => m.channel_id === 42));
  const dmMsgs = sockW.frames.map(decodeMsg).filter((m) => m.channel_type === 2);
  assert.strictEqual(dmMsgs.length, 1, 'DM history also replayed on world join');
  gateway.sessions.clear(); gateway.chatSessions.clear();

  // --- E2E real sockets: notify + chat ports ------------------------------------
  friendChat.clearDmHistory();
  dummyChat.clearWorldHistory();
  const accA = player.createFromLogin({ open_id: 'dm-test-a', nickname: 'KasReal', region: 'ID' });
  accA.token = 'dm-test-token-a'; player.save(accA);
  const accB = player.createFromLogin({ open_id: 'dm-test-b', nickname: 'TemanReal', region: 'ID' });
  accB.token = 'dm-test-token-b'; player.save(accB);

  const notifyServer = gateway.createGateway();
  const chatServer = gateway.createChatGateway();
  await Promise.all([
    new Promise((r) => notifyServer.listen(0, '127.0.0.1', r)),
    new Promise((r) => chatServer.listen(0, '127.0.0.1', r))
  ]);
  const notifyPort = notifyServer.address().port;
  const chatPort = chatServer.address().port;

  function client(port) {
    const sock = net.connect(port, '127.0.0.1');
    const c = { sock, buf: Buffer.alloc(0), frames: [], acks: 0, waiters: [] };
    sock.on('data', (chunk) => {
      c.buf = Buffer.concat([c.buf, chunk]);
      for (;;) {
        if (!c.buf.length) break;
        if (c.buf[0] === 2) { c.acks += 1; c.buf = c.buf.subarray(1); continue; }
        if (c.buf.length < 5) break;
        const len = c.buf.readUInt32BE(1);
        if (c.buf.length < 5 + len) break;
        c.frames.push(Buffer.from(c.buf.subarray(0, 5 + len)));
        c.buf = c.buf.subarray(5 + len);
      }
      c.waiters = c.waiters.filter((w) => !w());
    });
    c.send = (cmd, plain) => {
      const payload = framing.encrypt(plain);
      const head = Buffer.alloc(6);
      head[0] = cmd; head[1] = 1; head.writeUInt32BE(payload.length, 2);
      sock.write(Buffer.concat([head, payload]));
    };
    c.auth = (token) => c.send(1, Buffer.from(token, 'utf8'));
    c.app = (protocol, subcmd, typeName, obj) => {
      const T = lookup(typeName);
      const data = Buffer.from(T.encode(T.fromObject(obj)).finish());
      const PR = lookup('ProtoReq');
      c.send(protocol, Buffer.from(PR.encode(PR.fromObject({ cmd: subcmd, data })).finish()));
    };
    c.msgs = () => c.frames.map(decodeMsg);
    c.waitFor = (pred, timeoutMs = 8000) => new Promise((resolve, reject) => {
      const check = () => {
        const hit = c.msgs().find(pred);
        if (hit) { resolve(hit); return true; }
        return false;
      };
      if (check()) return;
      const to = setTimeout(() => reject(new Error(
        `waitFor timeout; frames=${c.msgs().map((m) => `${m._ntfCmd}:${m.channel_type}:${m.content}`).join(' | ')}`)), timeoutMs);
      c.waiters.push(() => { const done = check(); if (done) clearTimeout(to); return done; });
    });
    c.waitAck = async () => { for (let i = 0; i < 50 && !c.acks; i++) await sleep(50); assert.ok(c.acks > 0, 'init ack'); };
    return c;
  }

  // A on chat port, pre-auth JOIN queued then replayed after auth
  const clientA = client(chatPort);
  await new Promise((r) => clientA.sock.once('connect', r));
  clientA.app(18, 3, 'tcp.ChannelIDReq', { channel_id: 42, channel_type: 5, channel_lang: 'id' });
  clientA.auth('dm-test-token-a');
  await clientA.waitAck();
  await clientA.waitFor((m) => m._ntfCmd === 5);
  const joinFrame = clientA.frames.map(decodeFrame).find((f) => f.ntf.cmd === 5);
  const JW = lookup('tcp.JoinWorldChanNtf');
  const joinNtf = JW.toObject(JW.decode(joinFrame.content), { longs: Number, defaults: true });
  assert.strictEqual(joinNtf.channel_id, 42, 'pre-auth JOIN replayed after auth');
  assert.strictEqual(joinNtf.enable_custom_msg, true);
  await clientA.waitFor((m) => m.channel_type === 5 && dummy.isDummyPlayerId(m.sender_id));
  const historyCount = clientA.msgs().filter((m) => m.channel_type === 5).length;
  assert.ok(historyCount >= 12, `E2E world history on join: ${historyCount}`);

  // A sends world chat -> echo on same socket
  clientA.app(18, 1, 'tcp.TextMsgReq', {
    channel_id: 42, channel_type: 5, content: 'halo dunia dari Kas', channel_lang: 'id'
  });
  const worldEcho = await clientA.waitFor((m) => m.content === 'halo dunia dari Kas');
  assert.strictEqual(worldEcho.sender_id, accA.uid);

  // A DMs dummy Raka -> echo + natural reply within seconds
  clientA.app(18, 1, 'tcp.TextMsgReq', {
    channel_id: raka.uid, channel_type: 2, content: 'halo raka, mabar yuk', channel_lang: 'id'
  });
  const dmEcho = await clientA.waitFor((m) => m.channel_type === 2 && m.content === 'halo raka, mabar yuk');
  assert.strictEqual(dmEcho.channel_id, raka.uid);
  const dmReply = await clientA.waitFor(
    (m) => m.channel_type === 2 && m.sender_id === raka.uid, 9000);
  assert.strictEqual(dmReply.profile.nickname, 'RakaPratama');
  assert.ok(dmReply.content.length > 3);

  // B on notify port; A DMs B -> B receives threaded under A
  const clientB = client(notifyPort);
  await new Promise((r) => clientB.sock.once('connect', r));
  clientB.auth('dm-test-token-b');
  await clientB.waitAck();
  clientA.app(18, 1, 'tcp.TextMsgReq', {
    channel_id: accB.uid, channel_type: 2, content: 'halo teman asli', channel_lang: 'id'
  });
  const dmToB = await clientB.waitFor((m) => m.channel_type === 2 && m.content === 'halo teman asli');
  assert.strictEqual(dmToB.channel_id, accA.uid);
  assert.strictEqual(dmToB.sender_id, accA.uid);

  // B reconnects on chat port and never sends JOIN: auto-join pushes
  // JOIN_WORLD_CHAN_NTF + world history + DM history
  const clientB2 = client(chatPort);
  await new Promise((r) => clientB2.sock.once('connect', r));
  clientB2.auth('dm-test-token-b');
  await clientB2.waitAck();
  await clientB2.waitFor((m) => m._ntfCmd === 5, 6000);
  await clientB2.waitFor((m) => m.channel_type === 5 && dummy.isDummyPlayerId(m.sender_id), 6000);
  const dmHistoryB = await clientB2.waitFor(
    (m) => m.channel_type === 2 && m.content === 'halo teman asli', 6000);
  assert.strictEqual(dmHistoryB.channel_id, accA.uid, 'DM history survives reconnect (server lifetime)');

  clientA.sock.destroy(); clientB.sock.destroy(); clientB2.sock.destroy();
  notifyServer.close(); chatServer.close();
  gateway.sessions.clear(); gateway.chatSessions.clear();

  console.log('friend-dm-chat.test.js: ALL PASS');
  console.log(`  dmReply="${dmReply.content}" worldHistoryE2E=${historyCount} autojoin=ok preAuthJoin=ok`);
  process.exit(0);
})().catch((err) => {
  console.error('friend-dm-chat.test.js: FAIL');
  console.error(err);
  process.exit(1);
});

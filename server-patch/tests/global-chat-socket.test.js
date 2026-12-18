'use strict';

/**
 * Test chat global lewat soket ASLI (bukan fake socket): menjalankan
 * src/servers/tcp.js persis seperti di ponsel (gateway notifikasi +
 * gateway chat terpisah), lalu mensimulasikan klien:
 *
 *   auth 10300 + 10200 bersamaan -> JOIN_CHANNEL dunia -> JOIN_WORLD_CHAN_NTF
 *   + history backlog (termasuk posting Rekrut segar ber-group_id kapten)
 *   -> TEXT_MSG dunia -> echo -> balasan dummy
 *   -> soket kedua kirim TEXT_MSG TANPA join -> implicit join
 *      (NTF + history + echo), bukan hilang ke kehampaan.
 *   -> port chat sempat dipakai proses lain saat start -> bind di-retry
 *      sampai port bebas, chat tetap listen (tidak mati permanen).
 *
 * Jalankan di pohon server terakit (overlay terpasang):
 *   FF22_DUMMY=1 node tests/global-chat-socket.test.js
 */

const assert = require('assert');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ff22-global-chat-socket-'));
const basePort = 20000 + (process.pid % 15000);
const NOTIFY_PORT = basePort;
const CHAT_PORT = basePort + 1;

process.env.FF22_DUMMY = '1';
process.env.FF22_EMBEDDED = '1';
process.env.HOST = '127.0.0.1';
process.env.TCP_PORT = String(NOTIFY_PORT);
process.env.CHAT_PORT = String(CHAT_PORT);
process.env.DB_FILE = path.join(tmpDir, 'test.db');
process.env.FF22_TCP_BIND_RETRY_MS = '300';
delete process.env.DATABASE_URL;
delete process.env.DB_URL;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  // Port chat "dipakai proses lama" saat server start: bind pertama
  // gagal EADDRINUSE, lalu port bebas -> listener chat harus pulih
  // sendiri lewat retry, bukan mati sampai restart aplikasi.
  const squatter = net.createServer();
  await new Promise((r) => squatter.listen(CHAT_PORT, '127.0.0.1', r));

  const player = require('../src/db/player');
  const acc = player.createFromLogin({
    open_id: 'global-chat-socket-test', nickname: 'KasReal', region: 'ID'
  });
  acc.token = 'global-chat-socket-token';
  player.save(acc);

  require('../src/servers/tcp.js'); // listen notify + chat (chat: retry)
  await sleep(700);
  await new Promise((r) => squatter.close(r)); // proses lama akhirnya mati

  const { encrypt } = require('../src/tcp/framing');
  const { lookup } = require('../src/protocol/protos');
  const dummy = require('../src/handlers/_dummy');

  function clientFrame(cmd, payload) {
    const b = Buffer.alloc(6 + payload.length);
    b[0] = cmd; b[1] = 12; // region ID
    b.writeUInt32BE(payload.length, 2);
    payload.copy(b, 6);
    return b;
  }
  function appFrame(subcmd, typeName, obj) {
    const T = lookup(typeName);
    const inner = Buffer.from(T.encode(T.fromObject(obj)).finish());
    const ProtoReq = lookup('ProtoReq');
    const req = Buffer.from(ProtoReq.encode(
      ProtoReq.fromObject({ cmd: subcmd, data: inner })).finish());
    return clientFrame(18, encrypt(req)); // EProtocol.CHANNEL
  }

  async function connect(port, label) {
    // Port chat mungkin belum listen ulang (retry bind): coba lagi
    // sampai 10 detik, seperti klien yang reconnect.
    const deadline = Date.now() + 10000;
    for (;;) {
      try {
        return await connectOnce(port, label);
      } catch (e) {
        if (e.code !== 'ECONNREFUSED' || Date.now() > deadline) throw e;
        await sleep(250);
      }
    }
  }

  function connectOnce(port, label) {
    return new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1');
      const msgs = [];
      let buf = Buffer.alloc(0);
      const timer = setTimeout(
        () => reject(new Error(`${label}: connect/auth timeout`)), 15000);
      socket.on('error', (e) => { clearTimeout(timer); reject(e); });
      socket.on('data', (chunk) => {
        buf = Buffer.concat([buf, chunk]);
        while (buf.length) {
          if (buf[0] === 2) { // init/heartbeat ack
            msgs.push({ ack: true });
            buf = buf.subarray(1);
            continue;
          }
          if (buf.length < 5) break;
          const len = buf.readUInt32BE(1);
          if (buf.length < 5 + len) break;
          const cmd = buf[0];
          const payload = buf.subarray(5, 5 + len);
          buf = buf.subarray(5 + len);
          const MN = lookup('MessageNotify');
          const ntf = MN.toObject(MN.decode(payload),
            { longs: Number, enums: Number, defaults: true });
          let text = null;
          if (ntf.cmd === 2) {
            const T = lookup('tcp.TextMsgReq');
            text = T.toObject(T.decode(Buffer.from(ntf.content || [])),
              { longs: Number, enums: Number, defaults: true });
          }
          msgs.push({ cmd, protocol: ntf.protocol, sub: ntf.cmd, text });
        }
      });
      socket.on('connect', () => {
        socket.write(clientFrame(1, encrypt(Buffer.from(acc.token, 'utf8'))));
        clearTimeout(timer);
        resolve({ socket, msgs, label });
      });
    });
  }

  async function waitFor(client, pred, what, timeoutMs = 12000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const hit = client.msgs.filter(pred);
      if (hit.length) return hit;
      await sleep(100);
    }
    throw new Error(`${client.label}: timeout menunggu ${what}; ` +
      `pesan diterima=${client.msgs.length} ` +
      JSON.stringify(client.msgs.map((m) => m.sub || 'ack')));
  }

  // --- auth dua port: sesi chat tidak menendang sesi notifikasi ----------
  const notify = await connect(NOTIFY_PORT, 'notify');
  const chat = await connect(CHAT_PORT, 'chat'); // membuktikan retry bind pulih
  await waitFor(notify, (m) => m.ack, 'ack notifikasi');
  await waitFor(chat, (m) => m.ack, 'ack chat');
  assert.ok(!notify.socket.destroyed, 'soket notifikasi tetap hidup sesudah auth chat');

  // --- JOIN_CHANNEL dunia -> NTF + history + Rekrut segar -----------------
  chat.socket.write(appFrame(3, 'tcp.ChannelIDReq',
    { channel_id: 7, channel_type: 5, channel_lang: 'id' }));
  await waitFor(chat, (m) => m.sub === 5, 'JOIN_WORLD_CHAN_NTF');
  const history = await waitFor(chat,
    (m) => m.sub === 2 && m.text && dummy.isDummyPlayerId(m.text.sender_id),
    'history dummy sesudah join');
  await sleep(500); // beri waktu seluruh replay tiba
  const historyTexts = chat.msgs.filter((m) => m.sub === 2 && m.text);
  assert.ok(historyTexts.length >= 12,
    `history backlog terkirim (${historyTexts.length} pesan)`);
  assert.ok(historyTexts.every((m) => m.text.channel_type === 5
    && m.text.channel_id === 7), 'history di channel yang di-join (7, dunia)');
  const recruit = historyTexts.filter((m) => Number(m.text.group_id) !== 0);
  assert.ok(recruit.length >= 2,
    `tab Rekrut terisi dari backlog (${recruit.length} posting)`);
  assert.ok(recruit.every((m) => dummy.isDummyPlayerId(m.text.group_id)),
    'posting rekrut ber-group_id kapten dummy (bisa di-join)');
  const nowSec = Math.floor(Date.now() / 1000);
  assert.ok(recruit.some((m) => nowSec - Number(m.text.send_at) <= 180),
    'ada posting rekrut segar (<=3 menit) untuk tab Rekrut');
  assert.ok(history.length >= 1);

  // --- TEXT_MSG dunia -> echo -> balasan dummy ----------------------------
  chat.socket.write(appFrame(1, 'tcp.TextMsgReq', {
    channel_id: 7, channel_type: 5, channel_lang: 'id',
    content: 'halo semua, RakaPratama mabar yuk'
  }));
  const echo = await waitFor(chat,
    (m) => m.text && Number(m.text.sender_id) === Number(acc.uid)
      && m.text.content.includes('RakaPratama mabar'),
    'echo pesan sendiri');
  assert.strictEqual(echo[0].text.profile.nickname, 'KasReal');
  const reply = await waitFor(chat,
    (m) => m.text && dummy.isDummyPlayerId(m.text.sender_id)
      && m.text.content.includes('KasReal'),
    'balasan dummy menyebut nama pemain', 15000);
  assert.ok(reply[0].text.content.length > 0);

  // --- kirim TANPA join (soket baru): implicit join, bukan hilang ---------
  const chat2 = await connect(CHAT_PORT, 'chat-tanpa-join');
  await waitFor(chat2, (m) => m.ack, 'ack chat kedua');
  chat2.socket.write(appFrame(1, 'tcp.TextMsgReq', {
    channel_id: 7, channel_type: 5, channel_lang: 'id',
    content: 'permisi, baru buka chat global'
  }));
  await waitFor(chat2, (m) => m.sub === 5,
    'JOIN_WORLD_CHAN_NTF implicit sesudah TEXT_MSG tanpa join');
  await waitFor(chat2,
    (m) => m.text && Number(m.text.sender_id) === Number(acc.uid)
      && m.text.content.includes('baru buka chat'),
    'echo sesudah implicit join');
  const implicitHistory = chat2.msgs.filter(
    (m) => m.text && dummy.isDummyPlayerId(m.text.sender_id));
  assert.ok(implicitHistory.length >= 12,
    `history ikut terkirim pada implicit join (${implicitHistory.length})`);

  console.log('global-chat-socket.test.js: ALL PASS');
  console.log(`  notify=${NOTIFY_PORT} chat=${CHAT_PORT} (bind retry pulih) ` +
    `history=${historyTexts.length} recruit=${recruit.length} ` +
    `reply="${reply[0].text.profile.nickname}: ${reply[0].text.content}"`);
  process.exit(0);
})().catch((err) => {
  console.error('global-chat-socket.test.js: FAIL');
  console.error(err);
  process.exit(1);
});

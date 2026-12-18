'use strict';

/**
 * Penjaga descriptor proto (overlay optimasi startup/RAM).
 *
 * src/protocol/protos.js memuat protos.json.gz (Root.fromJSON) alih-alih
 * parse keempat .proto. Tes ini membuktikan descriptor terkirim PERSIS
 * sama dengan hasil regenerasi dari berkas .proto di pohon server rakitan:
 * bila .proto basis berubah, tes gagal sampai descriptor diregenerasi
 * (loadSync keepCase -> gzip level 9 atas JSON.stringify(root.toJSON())).
 * Juga cek encode/decode beberapa tipe representatif identik byte-per-byte
 * antara root descriptor dan root hasil parse .proto.
 *
 * Jalankan di pohon server rakitan: node tests/proto-descriptor.test.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const protobuf = require('protobufjs');
const PROTO_DIR = path.join(__dirname, '..', 'protocol', 'protos');
const DESCRIPTOR = path.join(__dirname, '..', 'src', 'protocol', 'protos.json.gz');

const parsed = new protobuf.Root();
parsed.loadSync(
  ['proto.proto', 'tcp.proto', 'message.proto', 'COW.proto'].map((f) => path.join(PROTO_DIR, f)),
  { keepCase: true }
);

const shipped = JSON.parse(zlib.gunzipSync(fs.readFileSync(DESCRIPTOR)).toString('utf8'));
assert.deepStrictEqual(
  shipped,
  parsed.toJSON(),
  'protos.json.gz basi: regenerasi dari .proto basis (lihat kepala src/protocol/protos.js)'
);

const fromDescriptor = protobuf.Root.fromJSON(shipped);

function lookupIn(root, name) {
  for (const c of [name, `proto.${name}`, `tcp.${name}`, `message.${name}`, `COW.${name}`]) {
    try {
      const t = root.lookup(c);
      if (t && t instanceof protobuf.Type) return t;
    } catch (_) { /* lanjut */ }
  }
  return null;
}

const samples = [
  ['LoginReq', { open_id: 'guest1', login_token: 'x' }],
  ['LoginRes', {}],
  ['CSScrollMarqueeRes', {
    scrollMarquees: [{ language: 'id', order_in_this_language: 1, content: 'halo', start_time: 1, end_time: 2, region: 'ID' }]
  }],
  ['CSGetBackpackRes', { wallet: { coins: 5, gems: 2 }, items: [{ id: 902000011, cnt: 1 }] }],
  ['tcp.GroupInviteNtf', { group_id: 5, map_ids: [1, 2], game_mode: 1 }],
  ['MessageNotify', { account_id: 10000001, protocol: 18, ret: 0, cmd: 1, content: Buffer.from([1, 2, 3]) }],
  ['Empty', {}]
];
for (const [name, obj] of samples) {
  const a = lookupIn(parsed, name);
  const b = lookupIn(fromDescriptor, name);
  assert.ok(a && b, `${name} harus resolve di kedua root`);
  const bytesA = a.encode(a.fromObject(obj)).finish();
  const bytesB = b.encode(b.fromObject(obj)).finish();
  assert.ok(Buffer.from(bytesA).equals(Buffer.from(bytesB)), `${name} encode harus identik`);
  assert.deepStrictEqual(
    b.toObject(b.decode(bytesB), { longs: Number, enums: Number, defaults: true }),
    a.toObject(a.decode(bytesA), { longs: Number, enums: Number, defaults: true }),
    `${name} decode harus identik`
  );
}

// lookup() overlay (memoisasi) sepakat dengan root parse untuk nama dikenal
// dan tidak dikenal.
const { lookup, lookupEnum } = require('../src/protocol/protos');
assert.ok(lookup('LoginReq'));
assert.strictEqual(lookup('LoginReq'), lookup('LoginReq'), 'lookup dimemoisasi');
assert.strictEqual(lookup('TipeYangTidakAda123'), null);
assert.strictEqual(lookup('TipeYangTidakAda123'), null);
assert.strictEqual(lookup(null), null);
assert.ok(lookupEnum('tcp.EProtocol.Proto'), 'enum bersarang resolve');

process.stdout.write('proto-descriptor.test.js: ALL PASS\n');

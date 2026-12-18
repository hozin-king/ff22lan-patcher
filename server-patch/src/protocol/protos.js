'use strict';

/**
 * Resolusi tipe protobuf (overlay optimasi).
 *
 * Jalur cepat: descriptor JSON terkompresi `protos.json.gz` di folder ini
 * (hasil `root.toJSON()` dari keempat .proto basis, digzip) dimuat lewat
 * `Root.fromJSON` — terukur ±2x lebih cepat dan RSS ±30 MB lebih rendah
 * daripada parse .proto (protobufjs tokenizer+parser untuk 3.307
 * tipe/enum adalah ±66% waktu bootstrap Node dan menaikkan heapTotal V8
 * jauh di atas heapUsed, yang tidak dikembalikan ke OS).
 *
 * Keamanan kesetaraan:
 *   - `tests/proto-descriptor.test.js` meregenerasi descriptor dari berkas
 *     .proto di pohon server rakitan dan membandingkannya persis dengan
 *     yang terkirim; bila .proto basis berubah tanpa regenerasi, tes gagal.
 *   - Bila descriptor hilang/rusak, atau FF22_PROTO_DESCRIPTOR=0, kembali
 *     ke loadSync .proto persis seperti semula.
 * Regenerasi: muat keempat .proto dengan loadSync({keepCase:true}), lalu
 * gzip level 9 atas JSON.stringify(root.toJSON()).
 *
 * lookup()/lookupEnum() dimemoisasi per nama (jalur panas tiap request):
 * hasil (termasuk null) tidak berubah selama proses hidup karena root
 * statis.
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const protobuf = require('protobufjs');

const logger = require('../logger');

const PROTO_DIR = path.join(__dirname, '..', '..', 'protocol', 'protos');
const DESCRIPTOR_PATH = path.join(__dirname, 'protos.json.gz');

// Package search order used by lookup(). Most request/response types live in
// package `proto`; the rest fall back to tcp / message / COW.
const PACKAGES = ['proto', 'tcp', 'message', 'COW'];

function loadFromProtoFiles() {
  // Load all four definitions into a single Root. proto.proto imports
  // tcp.proto, which protobufjs resolves relative to the importing file;
  // message.proto and COW.proto are standalone. keepCase keeps the
  // snake_case field names as defined in the .proto files (the DB layer
  // and handlers rely on those names).
  const root = new protobuf.Root();
  root.loadSync(
    [
      path.join(PROTO_DIR, 'proto.proto'),
      path.join(PROTO_DIR, 'tcp.proto'),
      path.join(PROTO_DIR, 'message.proto'),
      path.join(PROTO_DIR, 'COW.proto')
    ],
    { keepCase: true }
  );
  return root;
}

function loadRoot() {
  if (!/^(0|false|off|no)$/i.test(String(process.env.FF22_PROTO_DESCRIPTOR || ''))) {
    try {
      const json = JSON.parse(zlib.gunzipSync(fs.readFileSync(DESCRIPTOR_PATH)).toString('utf8'));
      return protobuf.Root.fromJSON(json);
    } catch (err) {
      logger.warn(`[protos] descriptor gagal (${err.message}); kembali ke parse .proto`);
    }
  }
  return loadFromProtoFiles();
}

const root = loadRoot();

logger.info('[protos] loaded proto/tcp/message/COW definitions');

const typeCache = new Map();
const enumCache = new Map();

function resolve(typeName, Klass, cache) {
  if (!typeName) return null;
  if (cache.has(typeName)) return cache.get(typeName);

  let found = null;
  const candidates = [];
  if (typeName.indexOf('.') !== -1) candidates.push(typeName);
  for (const pkg of PACKAGES) candidates.push(`${pkg}.${typeName}`);
  candidates.push(typeName);

  for (const name of candidates) {
    let resolved = null;
    try {
      resolved = root.lookup(name);
    } catch (err) {
      resolved = null;
    }
    if (resolved && resolved instanceof Klass) { found = resolved; break; }
  }
  cache.set(typeName, found);
  return found;
}

/**
 * Resolve a protobuf message Type by (possibly unqualified) name.
 *
 * Tries, in order: the name as-is when it already contains a '.', then
 * "proto.<name>", "tcp.<name>", "message.<name>", "COW.<name>", and finally
 * the bare name. Returns the protobuf.Type, or null when nothing matches /
 * the name is falsy.
 */
function lookup(typeName) {
  return resolve(typeName, protobuf.Type, typeCache);
}

/**
 * Resolve a protobuf Enum by (possibly unqualified) name, mirroring lookup().
 * Nested enums are addressed by their full path, e.g. "tcp.EProtocol.Proto".
 */
function lookupEnum(typeName) {
  return resolve(typeName, protobuf.Enum, enumCache);
}

module.exports = { root, lookup, lookupEnum, protobuf, PACKAGES };

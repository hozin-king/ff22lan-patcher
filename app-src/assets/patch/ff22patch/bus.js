'use strict';

/**
 * Shim lazy untuk `require('../bus')` (overlay optimasi).
 *
 * PENTING soal resolusi Node: berkas ini (src/bus.js) menang atas folder
 * src/bus/index.js untuk require('../bus') / require('./bus'), sedangkan
 * require('../bus/instance' | '/embedded' | '/proto') tetap masuk folder.
 *
 * Alasan: bus/index.js me-require ioredis di baris atas (±55-90 ms parse
 * saat bootstrap + heap), padahal di mode embedded (HP) Redis tidak pernah
 * dipakai — pemakai require('../bus') di jalur embedded hanya butuh
 * Bus.payload (decode envelope, tanpa Redis). Shim ini menunda muat
 * bus/index.js (+ioredis) sampai Bus sungguhan benar-benar dibuat
 * (jalur hosted/Redis), dengan perilaku yang sama:
 *   - new Bus(opts)      -> instance Bus asli dari bus/index.js
 *   - Bus.payload(env,t) -> decode(t, env.payload), persis implementasi asli
 *   - Envelope/encode/decode diteruskan dari bus/proto (ringan)
 */

const { Envelope, encode, decode } = require('./bus/proto');

let RealBus = null;
function loadRealBus() {
  if (!RealBus) RealBus = require('./bus/index').Bus;
  return RealBus;
}

function Bus(opts) {
  // Mengembalikan objek dari konstruktor mengoverride `this` pada `new`,
  // jadi pemanggil menerima instance Bus asli.
  return new (loadRealBus())(opts);
}
Bus.payload = function payload(env, payloadType) {
  return decode(payloadType, env.payload);
};

module.exports = { Bus, Envelope, encode, decode };

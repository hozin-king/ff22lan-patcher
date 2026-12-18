'use strict';

/**
 * _richtext.js — teks berwarna-warni blink-blink ala bio Free Fire.
 *
 * Klien FF merender kode warna [RRGGBB] (tanpa #) di signature/bio dan
 * teks berjalan: warna berlaku sampai kode berikutnya, [b] = tebal,
 * [FFFFFF] = kembali putih. "Blink" dicapai dengan menggeser fase palet
 * berdasarkan waktu: setiap respons baru (poll marquee / buka profil)
 * mewarnai huruf yang sama dengan warna berikutnya, jadi nama/bio
 * terlihat berganti-ganti warna seperti berkedip. Teks yang disimpan
 * tetap polos; pewarnaan hanya di lapisan respons.
 */

const PALETTE = Object.freeze([
  'FF0000', 'FF7F00', 'FFD700', 'FFFF00', '00FF00', '00FFFF',
  '0099FF', '7F00FF', 'FF00FF', 'FF1493'
]);

const COLOR_TAG_RE = /\[[0-9A-Fa-f]{6}\]|\[b\]|\[i\]|\[u\]|\[c\]/g;

function stripRichText(text) {
  return String(text || '').replace(COLOR_TAG_RE, '');
}

/** Fase warna bergeser tiap 1,5 detik supaya respons berikutnya berkedip. */
function blinkPhase(nowMs = Date.now()) {
  return Math.floor(nowMs / 1500) % PALETTE.length;
}

/**
 * Warnai tiap huruf (selain spasi) bergiliran palet mulai dari fase.
 * Hasil diakhiri [FFFFFF] agar teks sesudahnya kembali putih.
 */
function rainbow(text, nowMs = Date.now()) {
  const plain = stripRichText(text);
  if (!plain) return '';
  const phase = blinkPhase(nowMs);
  let i = 0;
  let out = '[b]';
  for (const ch of plain) {
    if (ch === ' ' || ch === '\n') { out += ch; continue; }
    out += `[${PALETTE[(phase + i) % PALETTE.length]}]${ch}`;
    i += 1;
  }
  return `${out}[FFFFFF]`;
}

/** Nama pemain berwarna-warni blink untuk marquee. */
function colorfulName(nickname, nowMs = Date.now()) {
  return rainbow(nickname || 'Player', nowMs);
}

/**
 * Bio/signature berwarna-warni blink. Bio kosong diganti sapaan singkat
 * berisi nama; bio panjang diwarnai per kata agar tidak meledakkan
 * panjang string (tiap kode warna = 8 karakter).
 */
function colorfulBio(signature, nickname, nowMs = Date.now()) {
  const plain = stripRichText(signature).trim();
  if (!plain) {
    return rainbow(`✨ ${nickname || 'Player'} ✨ BOOYAH!`, nowMs);
  }
  if (plain.length <= 40) return rainbow(plain, nowMs);
  const phase = blinkPhase(nowMs);
  const words = plain.split(/\s+/).slice(0, 24);
  return '[b]' + words
    .map((w, i) => `[${PALETTE[(phase + i) % PALETTE.length]}]${w}`)
    .join(' ') + '[FFFFFF]';
}

/**
 * Hias social_info akun asli (bukan dummy) di lapisan respons:
 * signature jadi bio berwarna-warni blink. Objek info tidak diubah
 * di tempat; salinan baru dikembalikan.
 */
function decorateSocialInfo(info, acc, nowMs = Date.now()) {
  if (!info || typeof info !== 'object') return info;
  const uid = Number((acc && (acc.uid || acc.account_id)) || info.account_id || 0);
  if (!uid || uid >= 990000001) return info; // dummy tetap polos
  return Object.assign({}, info, {
    signature: colorfulBio(info.signature, acc && acc.nickname, nowMs)
  });
}

module.exports = {
  PALETTE,
  stripRichText,
  blinkPhase,
  rainbow,
  colorfulName,
  colorfulBio,
  decorateSocialInfo
};

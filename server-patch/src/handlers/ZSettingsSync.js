'use strict';

/**
 * Settings Sync klien 1.70 (tombol Upload/Download di Settings):
 *   QueryOrUploadSettingsInfo   CSPlayerSettingsReq
 *     -> CSSettingsTransferRes
 *   QueryOrDownloadSettingsInfo CSDownloadPlayerSettingsReq
 *     -> CSPlayerSettingsRes
 * Bytes settings opaque disimpan verbatim di state akun +
 * dicerminkan ke cloud /v1/settings/* (utils/settingsSync.js).
 * Berkas IDENTIK di server-patch & server-minimal-gm.
 */

const { requireAccount } = require('./_shared');
const settingsSync = require('../utils/settingsSync');

async function handleUpload(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return { transfer_status: 0 };
  const r = await settingsSync.upload(account, reqObj || {});
  if (r.stored) {
    try { ctx.savePlayer(); } catch (_) { /* diam */ }
  }
  return { transfer_status: r.transfer_status };
}

async function handleDownload(reqObj, ctx) {
  const account = requireAccount(ctx);
  if (!account) return { transfer_status: 1 };
  const r = await settingsSync.download(account, reqObj || {});
  try { ctx.savePlayer(); } catch (_) { /* diam */ }
  return {
    settings: r.settings || Buffer.alloc(0),
    version: r.version,
    transfer_status: r.transfer_status,
    // Bytes dikembalikan persis seperti diupload klien; server
    // tidak mengompres/mengurai isinya.
    is_compressed: false
  };
}

module.exports = {
  endpoints: [
    { endpoint: 'QueryOrUploadSettingsInfo', reqType: 'CSPlayerSettingsReq', resType: 'CSSettingsTransferRes', handler: handleUpload },
    { endpoint: 'QueryOrDownloadSettingsInfo', reqType: 'CSDownloadPlayerSettingsReq', resType: 'CSPlayerSettingsRes', handler: handleDownload }
  ]
};

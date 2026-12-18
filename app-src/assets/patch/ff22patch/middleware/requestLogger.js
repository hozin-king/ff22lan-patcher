'use strict';

/**
 * Pencatat request HTTP.
 *
 * Ringkasan satu baris lewat logger (console + LOG_FILE + full log):
 *   [http] POST   /MajorLogin -> 200 (3.21ms)
 * Rincian lengkap hanya ke berkas full log: http.start (debug) dan
 * http.finish / http.aborted dengan method, URL teredaksi, status, elapsed,
 * alamat klien, endpoint/reqType, dan req/res terdekode (protobuf) atau
 * body JSON — semuanya melewati redaksi fullLog (token/secret/password/
 * nonce/signature/private/JWT tidak pernah tertulis). Body mentah
 * terenkripsi tidak pernah dicatat; payload yang ditandai
 * req.sensitivePayload hanya dicatat keberadaannya.
 */

const logger = require('../logger');
const fullLog = require('../fullLog');

let requestSeq = 0;

module.exports = function applyRequestLogger(app) {
  app.use((req, res, next) => {
    const start = performance.now();
    requestSeq += 1;
    const id = requestSeq;
    req.ff22RequestId = id;
    const remote = (req.socket && req.socket.remoteAddress) || req.ip || undefined;
    const url = fullLog.redactString(req.originalUrl || req.url || '');

    fullLog.debug('http', 'http.start', {
      id,
      method: req.method,
      url,
      remote,
      contentLength: req.headers && req.headers['content-length'],
      userAgent: req.headers && req.headers['user-agent']
    });

    let logged = false;
    const finish = (aborted) => {
      if (logged) return;
      logged = true;
      const elapsedMs = Number((performance.now() - start).toFixed(2));

      logger.info(
        `[http] ${String(req.method).padEnd(6)} ${url} -> ${res.statusCode} (${elapsedMs}ms)` +
        (aborted ? ' (aborted)' : '')
      );

      const fields = {
        id,
        method: req.method,
        url,
        status: res.statusCode,
        elapsedMs,
        remote,
        endpoint: req.endpointName,
        reqType: req.reqTypeName,
        resType: req.resTypeName,
        uid: req.ff22Uid,
        resBytes: req.ff22ResBytes
      };
      // Protobuf game routes: router meng-AES-dekripsi + protobuf-decode body
      // dan menempelkan objek terdekode. Catat OBJEK itu (teredaksi) — bukan
      // Buffer terenkripsi mentah (req.body).
      if (req.decodedRequest !== undefined) {
        fields.req = req.decodedRequest;
        if (req.decodedResponse !== undefined) fields.res = req.decodedResponse;
      } else if (req.sensitivePayload) {
        fields.body = '<sensitive: tidak dicatat>';
      } else if (
        req.body &&
        !Buffer.isBuffer(req.body) &&
        typeof req.body === 'object' &&
        Object.keys(req.body).length > 0 &&
        ['POST', 'PUT', 'PATCH'].includes(req.method)
      ) {
        fields.body = req.body;
      } else if (Buffer.isBuffer(req.body) && req.body.length) {
        fields.bodyBytes = req.body.length;
      }
      if (aborted) fullLog.warn('http', 'http.aborted', fields);
      else fullLog.info('http', 'http.finish', fields);
    };

    res.on('finish', () => finish(false));
    res.on('close', () => { if (!res.writableFinished) finish(true); });

    next();
  });
};

module.exports.safeJson = fullLog.safeJson;

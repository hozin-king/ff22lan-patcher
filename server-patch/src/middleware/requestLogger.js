'use strict';

/**
 * Pencatat request HTTP.
 *
 * Ringkas (audit log): request sukses cepat = SATU baris ringkasan
 * lewat logger (console + LOG_FILE + full log):
 *   [http] POST   /MajorLogin -> 200 (3.21ms)
 * Rincian http.finish/http.aborted (method, URL teredaksi, status,
 * elapsed, klien, endpoint/reqType, req/res terdekode teredaksi) hanya
 * untuk yang penting: status >=400, aborted, lambat (>1 dtk), atau
 * endpoint login/matchmaking/agora/mic. http.start hanya bila
 * FF22_HTTP_DEBUG=1. Body mentah terenkripsi tidak pernah dicatat;
 * payload req.sensitivePayload hanya dicatat keberadaannya.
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

    if (process.env.FF22_HTTP_DEBUG === '1') {
      fullLog.debug('http', 'http.start', {
        id,
        method: req.method,
        url,
        remote,
        contentLength: req.headers && req.headers['content-length'],
        userAgent: req.headers && req.headers['user-agent']
      });
    }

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
      const important = aborted || res.statusCode >= 400 || elapsedMs > 1000
        || /login|matchmaking|agora|mic/i.test(
          String(req.endpointName || '') + ' ' + url);
      if (!important) return; // sukses rutin: baris ringkasan saja
      if (aborted) fullLog.warn('http', 'http.aborted', fields);
      else if (res.statusCode >= 400) fullLog.warn('http', 'http.finish', fields);
      else fullLog.info('http', 'http.finish', fields);
    };

    res.on('finish', () => finish(false));
    res.on('close', () => { if (!res.writableFinished) finish(true); });

    next();
  });
};

module.exports.safeJson = fullLog.safeJson;

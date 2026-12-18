'use strict';
const http = require('http');
const logger = require('../logger');

// Anti-crash supervisor (Kas: crash dipaksa muat ulang terus, tetap jalan).
// Installed once from the first HTTP server: an uncaught error in any
// timer/handler is logged and contained instead of killing embedded Node
// (and with it lobby/chat/connect) for the whole session.
if (!global.__ff22AntiCrash) {
  global.__ff22AntiCrash = true;
  process.on('uncaughtException', (err) => {
    try { logger.error(`[anti-crash] uncaughtException ditahan: ${err && err.stack || err}`); } catch (_) {}
  });
  process.on('unhandledRejection', (err) => {
    try { logger.error(`[anti-crash] unhandledRejection ditahan: ${err && err.stack || err}`); } catch (_) {}
  });
}

function startServer(app, port, name) {
  const server = http.createServer(app);
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  const host = process.env.HOST || process.env.BIND_HOST || '0.0.0.0';
  let attempt = 0;
  const tryListen = (bindHost) => {
    const onError = (err) => {
      // Port still held by previous instance / host unavailable: retry
      // forever with capped backoff, never crash, never give up.
      attempt += 1;
      const nextHost = err && err.code === 'EADDRNOTAVAIL' ? '0.0.0.0' : bindHost;
      const delay = Math.min(30000, 1000 * Math.min(attempt, 30));
      if (attempt === 1 || attempt % 10 === 0) {
        logger.warn(`[${name}] bind ${bindHost}:${port} gagal (${err.message}); muat ulang #${attempt} dalam ${delay}ms`);
      }
      const t = setTimeout(() => tryListen(nextHost), delay);
      if (t.unref) t.unref();
    };
    server.once('error', onError);
    server.listen(port, bindHost, () => {
      server.removeListener('error', onError);
      server.on('error', (err) => logger.warn(`[${name}] runtime error ditahan: ${err.message}`));
      logger.info(`[${name}] listening on ${bindHost}:${port}`);
    });
  };
  tryListen(host);
  // Embedded runtime: SIGTERM/SIGINT must not exit the game process.
  return server;
}
module.exports = { startServer };

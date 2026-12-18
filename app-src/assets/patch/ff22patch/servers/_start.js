'use strict';
const http = require('http');
const logger = require('../logger');
const fullLog = require('../fullLog');

// Anti-crash supervisor (Kas: crash dipaksa muat ulang terus, tetap jalan).
// Installed once from the first HTTP server: an uncaught error in any
// timer/handler is logged and contained instead of killing embedded Node
// (and with it lobby/chat/connect) for the whole session.
if (!global.__ff22AntiCrash) {
  global.__ff22AntiCrash = true;
  process.on('uncaughtException', (err) => {
    try { logger.error(`[anti-crash] uncaughtException ditahan: ${err && err.stack || err}`); } catch (_) {}
    try { fullLog.error('process', 'process.uncaught-exception', { error: err, ...memoryFields() }); } catch (_) {}
  });
  process.on('unhandledRejection', (err) => {
    try { logger.error(`[anti-crash] unhandledRejection ditahan: ${err && err.stack || err}`); } catch (_) {}
    try { fullLog.error('process', 'process.unhandled-rejection', { error: err, ...memoryFields() }); } catch (_) {}
  });
}

// --- heartbeat + peristiwa proses (full log saja, tanpa spam console) ------
// Terpasang sekali per proses dari server HTTP pertama. Heartbeat bawaan
// tiap 60 dtk (FF22_HEARTBEAT_MS; 0 = mati), timer di-unref agar tidak
// menahan proses tetap hidup.
const servers = global.__ff22Servers || (global.__ff22Servers = new Map());

function memoryFields() {
  const m = process.memoryUsage();
  const mb = (n) => Number((n / 1048576).toFixed(1));
  return {
    pid: process.pid,
    uptimeSec: Math.round(process.uptime()),
    rssMB: mb(m.rss),
    heapUsedMB: mb(m.heapUsed),
    heapTotalMB: mb(m.heapTotal),
    externalMB: mb(m.external)
  };
}

function serverFields() {
  return [...servers.entries()].map(([name, s]) => `${name}:${s.port}:${s.state}`).join(',');
}

if (!global.__ff22ProcessLog) {
  global.__ff22ProcessLog = true;

  fullLog.info('process', 'process.start', {
    ...memoryFields(),
    node: process.version,
    platform: process.platform,
    arch: process.arch,
    embedded: process.env.FF22_EMBEDDED === '1',
    lan: process.env.FF22_LAN === '1',
    fullLogFile: fullLog.filePath || '<tidak ada: set FF22_FULL_LOG_FILE atau LOG_FILE>',
    logFile: process.env.LOG_FILE || '<tidak diset>'
  });

  process.on('warning', (warning) => {
    try { fullLog.warn('process', 'process.warning', { error: warning }); } catch (_) {}
  });
  process.on('exit', (code) => {
    // Hanya kerja sinkron di sini; fullLog memang menulis sinkron.
    try { fullLog.info('process', 'process.exit', { code, ...memoryFields() }); } catch (_) {}
  });

  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.on(signal, () => {
      try {
        fullLog.warn('process', 'process.signal', { signal, embedded: process.env.FF22_EMBEDDED === '1' });
      } catch (_) {}
      // Embedded: sinyal tidak boleh mematikan proses game. Di luar
      // embedded perilaku bawaan dipertahankan (proses berhenti).
      if (process.env.FF22_EMBEDDED !== '1') process.exit(signal === 'SIGINT' ? 130 : 143);
    });
  }

  const heartbeatMs = process.env.FF22_HEARTBEAT_MS != null
    ? Number(process.env.FF22_HEARTBEAT_MS)
    : 60000;
  if (heartbeatMs > 0) {
    const timer = setInterval(() => {
      try {
        fullLog.info('process', 'process.heartbeat', {
          ...memoryFields(),
          servers: serverFields() || '<belum ada>',
          logSeq: fullLog.seq
        });
      } catch (_) { /* heartbeat tidak boleh menjatuhkan server */ }
    }, heartbeatMs);
    if (timer.unref) timer.unref();
  }
}

function startServer(app, port, name) {
  const server = http.createServer(app);
  server.keepAliveTimeout = 65000;
  server.headersTimeout = 66000;
  const host = process.env.HOST || process.env.BIND_HOST || '0.0.0.0';
  servers.set(name, { port, state: 'binding' });
  fullLog.info('server', 'server.starting', { name, host, port });
  let attempt = 0;
  const tryListen = (bindHost) => {
    const onError = (err) => {
      // Port still held by previous instance / host unavailable: retry
      // forever with capped backoff, never crash, never give up.
      attempt += 1;
      servers.set(name, { port, state: `retry-${attempt}` });
      const nextHost = err && err.code === 'EADDRNOTAVAIL' ? '0.0.0.0' : bindHost;
      const delay = Math.min(30000, 1000 * Math.min(attempt, 30));
      fullLog.warn('server', 'server.bind.failed', {
        name, host: bindHost, port, attempt, retryInMs: delay, error: err
      });
      if (attempt === 1 || attempt % 10 === 0) {
        logger.warn(`[${name}] bind ${bindHost}:${port} gagal (${err.message}); muat ulang #${attempt} dalam ${delay}ms`);
      }
      const t = setTimeout(() => tryListen(nextHost), delay);
      if (t.unref) t.unref();
    };
    server.once('error', onError);
    server.listen(port, bindHost, () => {
      server.removeListener('error', onError);
      server.on('error', (err) => {
        fullLog.warn('server', 'server.runtime-error', { name, port, error: err });
        logger.warn(`[${name}] runtime error ditahan: ${err.message}`);
      });
      const addr = server.address();
      const boundPort = addr && typeof addr === 'object' ? addr.port : port;
      servers.set(name, { port: boundPort, state: 'listening' });
      logger.info(`[${name}] listening on ${bindHost}:${boundPort}`);
      fullLog.info('server', 'server.listening', { name, host: bindHost, port: boundPort, attempts: attempt });
    });
  };
  server.on('close', () => {
    servers.set(name, { port, state: 'closed' });
    fullLog.warn('server', 'server.closed', { name, port });
  });
  tryListen(host);
  // Embedded runtime: SIGTERM/SIGINT must not exit the game process
  // (ditangani pencatat proses di atas).
  return server;
}
module.exports = { startServer };

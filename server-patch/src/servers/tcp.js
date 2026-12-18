require('dotenv').config();
const config = require('../../config/default');
const logger = require('../logger');
const { createGateway, createChatGateway } = require('../tcp/gateway');

const tcpHost = process.env.HOST || process.env.BIND_HOST || '192.168.1.2';

// Layered bind: the stock default host (192.168.1.2) does not exist on most
// machines, and a failed listen used to leave the gateway/chat port dead
// with only a warning. On EADDRNOTAVAIL retry once on 0.0.0.0 so the
// advertised ports actually listen. On EADDRINUSE — typically the
// previous app instance's Node still holding 10200/10300 for a few
// seconds after an update/relaunch — keep retrying with backoff instead
// of giving up permanently: a single failed bind used to leave global
// chat dead for the whole session (lobby HTTP worked, chat port never
// listened, Rekrut/chat global empty) with nothing but one warn line.
// FF22_TCP_BIND_RETRIES / FF22_TCP_BIND_RETRY_MS tune the budget
// (default 30 x 2s = ~1 minute; 0 retries disables).
function listenWithFallback(server, port, host, label, onListening) {
  const maxRetries = process.env.FF22_TCP_BIND_RETRIES != null
    ? Math.max(0, Number(process.env.FF22_TCP_BIND_RETRIES) || 0) : 30;
  const retryMs = process.env.FF22_TCP_BIND_RETRY_MS != null
    ? Math.max(50, Number(process.env.FF22_TCP_BIND_RETRY_MS) || 2000) : 2000;
  let attempt = 0;
  let announced = false;
  const announce = () => {
    if (announced) return;
    announced = true;
    const addr = server.address();
    onListening(addr && addr.address ? addr.address : host);
  };
  const tryListen = (bindHost) => {
    const onError = (err) => {
      if (err && err.code === 'EADDRNOTAVAIL' && bindHost !== '0.0.0.0') {
        logger.warn(`[tcp] ${label} bind ${bindHost}:${port} unavailable (${err.message}); retrying on 0.0.0.0`);
        tryListen('0.0.0.0');
        return;
      }
      if (err && err.code === 'EADDRINUSE' && attempt < maxRetries) {
        attempt += 1;
        if (attempt === 1 || attempt % 10 === 0) {
          logger.warn(`[tcp] ${label} bind ${bindHost}:${port} in use; retry ${attempt}/${maxRetries} in ${retryMs}ms (previous instance still holding the port?)`);
        }
        const t = setTimeout(() => tryListen(bindHost), retryMs);
        if (t.unref) t.unref();
        return;
      }
      logger.error(`[tcp] ${label} on ${bindHost}:${port} failed permanently: ${err.message}`);
    };
    server.once('error', onError);
    server.listen(port, bindHost, () => {
      server.removeListener('error', onError);
      // Runtime errors after a successful bind: log, never re-listen.
      server.on('error', (err) => {
        logger.warn(`[tcp] ${label} on ${bindHost}:${port} runtime error: ${err.message}`);
      });
      announce();
    });
  };
  tryListen(host);
}

const server = createGateway();
listenWithFallback(server, config.ports.tcp, tcpHost, 'gateway', (host) => {
  logger.info(`[tcp] gateway listening on ${host}:${config.ports.tcp}`);
});

// Overlay: actually listen on the advertised chat port (chat_addr in
// GetLoginData, CHAT_PORT default 10200). Stock server advertised it but
// never listened, so world chat could not connect. Same gateway framing /
// auth / router, separate chat session table (see tcp/gateway.js header).
// A bind failure here (port taken) must not take the notification gateway
// down. FF22_CHAT_LISTEN=0 disables the extra listener.
let chatServer = null;
const chatPort = Number(process.env.CHAT_PORT || (config.protocol && config.protocol.chatPort) || 10200);
if (process.env.FF22_CHAT_LISTEN !== '0' && chatPort && chatPort !== config.ports.tcp) {
  chatServer = createChatGateway();
  listenWithFallback(chatServer, chatPort, tcpHost, 'chat gateway', (host) => {
    logger.info(`[tcp] chat gateway listening on ${host}:${chatPort}`);
  });
}

function shutdown(signal) {
  logger.info(`[tcp] received ${signal}. Shutting down gracefully.`);
  if (chatServer) { try { chatServer.close(); } catch (e) { /* ignore */ } }
  server.close(() => {
    logger.info('[tcp] shutdown complete.');
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 1000).unref();
}
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

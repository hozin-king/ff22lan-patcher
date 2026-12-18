require('dotenv').config();
const config = require('../../config/default');
const logger = require('../logger');
const { createGateway, createChatGateway } = require('../tcp/gateway');

const tcpHost = process.env.HOST || process.env.BIND_HOST || '192.168.1.2';

// Layered bind: the stock default host (192.168.1.2) does not exist on most
// machines, and a failed listen used to leave the gateway/chat port dead
// with only a warning. On EADDRNOTAVAIL retry once on 0.0.0.0 so the
// advertised ports actually listen; other errors keep the old behaviour.
function listenWithFallback(server, port, host, label, onListening) {
  let retried = false;
  let announced = false;
  const announce = () => {
    if (announced) return;
    announced = true;
    const addr = server.address();
    onListening(addr && addr.address ? addr.address : host);
  };
  server.on('error', (err) => {
    if (!retried && err && err.code === 'EADDRNOTAVAIL' && host !== '0.0.0.0') {
      retried = true;
      logger.warn(`[tcp] ${label} bind ${host}:${port} unavailable (${err.message}); retrying on 0.0.0.0`);
      server.listen(port, '0.0.0.0', announce);
      return;
    }
    logger.warn(`[tcp] ${label} on ${host}:${port} failed: ${err.message}`);
  });
  server.listen(port, host, announce);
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

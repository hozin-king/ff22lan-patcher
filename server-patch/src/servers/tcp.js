require('dotenv').config();
const config = require('../../config/default');
const logger = require('../logger');
const { createGateway, createChatGateway } = require('../tcp/gateway');

const server = createGateway();
const tcpHost = process.env.HOST || process.env.BIND_HOST || '192.168.1.2';
server.listen(config.ports.tcp, tcpHost, () => {
  logger.info(`[tcp] gateway listening on ${tcpHost}:${config.ports.tcp}`);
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
  chatServer.on('error', (err) => {
    logger.warn(`[tcp] chat gateway on ${tcpHost}:${chatPort} failed: ${err.message} (notification gateway unaffected)`);
  });
  chatServer.listen(chatPort, tcpHost, () => {
    logger.info(`[tcp] chat gateway listening on ${tcpHost}:${chatPort}`);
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

'use strict';

/**
 * Logger server FF22 (pengganti winston, tanpa dependensi).
 *
 * API lama dipertahankan: logger.info/warn/error/debug(pesan[, meta|Error]),
 * logger.stream.write (morgan), level dari LOG_LEVEL (bawaan info).
 *
 * Setiap panggilan diformat SATU kali oleh fullLog (timestamp seq elapsed
 * level [component] event fields, teredaksi) lalu baris yang sama pergi ke:
 *   - berkas full log (FF22_FULL_LOG_FILE / ff22-full.log di samping
 *     LOG_FILE) — SEMUA level, termasuk debug di bawah LOG_LEVEL;
 *   - console (stdout untuk info/debug, stderr untuk warn/error) dan
 *     LOG_FILE (rotasi 8 MiB x 1, seperti sebelumnya) — hanya level yang
 *     lolos LOG_LEVEL.
 *
 * Pesan gaya lama "[komponen] teks" diurai jadi component + event; pesan
 * tanpa awalan kurung memakai component 'app' (atau child(component)).
 *
 * Console disambungkan ke logger: console.log/info/warn/error/debug/trace
 * di seluruh server (mis. servers/connect.js) ikut masuk full log dengan
 * component 'console'. Matikan dengan FF22_CONSOLE_TO_LOGGER=0. Tulisan
 * logger sendiri memakai console asli yang ditangkap sebelum jembatan
 * dipasang, jadi tidak ada rekursi.
 */

const util = require('util');
const fullLog = require('./fullLog');

const threshold = fullLog.LEVELS[String(process.env.LOG_LEVEL || 'info').toLowerCase()] ?? 2;
const logFile = process.env.LOG_FILE || null;

// Console asli, ditangkap sebelum jembatan dipasang.
const rawConsole = {
  log: console.log.bind(console),
  info: console.info.bind(console),
  warn: console.warn.bind(console),
  error: console.error.bind(console),
  debug: (console.debug || console.log).bind(console)
};

function parseMessage(message) {
  const text = typeof message === 'string' ? message : util.format(message);
  const m = /^\[([A-Za-z0-9_.-]+)\]\s*(.*)$/s.exec(text.trim());
  if (m) return { component: m[1], event: m[2] || '-' };
  return { component: null, event: text.trim() || '-' };
}

function emit(level, component, args) {
  let fields;
  let message = args[0];
  const extra = args.slice(1);
  if (message instanceof Error) {
    fields = { error: message };
    message = message.message;
  } else if (message && typeof message === 'object') {
    fields = { ...message };
    message = fields.message || fields.event || '-';
    delete fields.message;
    delete fields.event;
  }
  for (const item of extra) {
    if (item instanceof Error) fields = { ...(fields || {}), error: item };
    else if (item && typeof item === 'object') fields = { ...(fields || {}), ...item };
    else if (item !== undefined) {
      // Sisa argumen gaya printf/console: tempel ke pesan.
      message = util.format(message, item);
    }
  }
  const parsed = parseMessage(message);
  const line = fullLog.log(level, component || parsed.component || 'app', parsed.event, fields);
  if ((fullLog.LEVELS[level] ?? 2) <= threshold) {
    if (level === 'error' || level === 'warn') rawConsole.error(line);
    else rawConsole.log(line);
    if (logFile) {
      fullLog.appendRotating(logFile, line, { maxBytes: 8 * 1024 * 1024, maxFiles: 1 });
    }
  }
  return line;
}

function makeLogger(component) {
  return {
    error: (...args) => emit('error', component, args),
    warn: (...args) => emit('warn', component, args),
    info: (...args) => emit('info', component, args),
    debug: (...args) => emit('debug', component, args),
    child: (name) => makeLogger(name),
    stream: {
      write(message) { emit('info', component || 'http', [String(message).trim()]); }
    },
    fullLog
  };
}

const logger = makeLogger(null);

// --- jembatan console -> logger -------------------------------------------
function installConsoleBridge() {
  if (console.__ff22Bridged) return false;
  if (/^(0|false|off|no)$/i.test(String(process.env.FF22_CONSOLE_TO_LOGGER || ''))) return false;
  const bridge = (level) => (...args) => {
    try {
      emit(level, 'console', [util.format(...args)]);
    } catch (_) {
      // Jembatan tidak boleh menjatuhkan pemanggil; kembali ke console asli.
      rawConsole[level === 'debug' ? 'debug' : level](...args);
    }
  };
  console.log = bridge('info');
  console.info = bridge('info');
  console.warn = bridge('warn');
  console.error = bridge('error');
  console.debug = bridge('debug');
  console.trace = (...args) => {
    try { emit('debug', 'console', [`trace ${util.format(...args)}`]); } catch (_) { /* abaikan */ }
  };
  console.__ff22Bridged = true;
  return true;
}

installConsoleBridge();
logger.installConsoleBridge = installConsoleBridge;

module.exports = logger;

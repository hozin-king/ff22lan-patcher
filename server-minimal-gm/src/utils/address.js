'use strict';

// OVERLAY v2.34 full offline: deteksi IP lokal tidak boleh menggantung
// saat data/internet mati. UDP connect ke 8.8.8.8 tanpa rute bisa
// menunggu lama; beri batas 300 ms lalu jawab 127.0.0.1 (server lokal
// tetap jalan, antrean/matchserver lokal). Saat online/LAN ada rute,
// hasil sama seperti asli. Tidak pernah reject: pemanggil
// (GetLoginData/version/matchmaker) selalu dapat jawaban cepat.
const dgram = require('dgram');
const { logEvent } = require('./eventLog');

async function getLocalIp() {
    return new Promise((resolve) => {
        let settled = false;
        const done = (ip) => {
            if (settled) return;
            settled = true;
            try { socket.close(); } catch (_) {}
            resolve(ip || '127.0.0.1');
        };
        const socket = dgram.createSocket('udp4');
        const timer = setTimeout(() => { logEvent('network', 'offline-fallback', {}); done('127.0.0.1'); }, 300);
        if (timer.unref) timer.unref();
        socket.on('error', () => { clearTimeout(timer); done('127.0.0.1'); });
        try {
            socket.connect(53, '8.8.8.8', () => {
                clearTimeout(timer);
                let ip = '127.0.0.1';
                try { ip = socket.address().address || ip; } catch (_) {}
                done(ip);
            });
        } catch (_) {
            clearTimeout(timer);
            done('127.0.0.1');
        }
    });
}

module.exports = { getLocalIp };

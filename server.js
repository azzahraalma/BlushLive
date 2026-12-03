const express = require('express');
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Server } = require('socket.io');

const port = process.env.PORT || 8080;

// ---------------------------------------------------------------
// SSL: dibuat otomatis kalau folder ssl/ belum ada.
// (selfsigned v5 itu async -> makanya pakai await)
// ---------------------------------------------------------------
const sslDir = path.join(__dirname, 'ssl');
const keyPath = path.join(sslDir, 'key.pem');
const certPath = path.join(sslDir, 'cert.pem');

// Semua IPv4 non-internal (dipakai untuk sertifikat) dan versi yang sudah diurutkan
// (dipakai untuk link undangan: Wi-Fi / LAN asli didahulukan, adapter virtual dibuang).
const VIRTUAL_IF = /vbox|virtualbox|vmware|vmnet|vethernet|hyper-v|docker|wsl|veth|br-|tailscale|zerotier|bluetooth|loopback|utun/i;
function allIPv4() {
  return Object.entries(os.networkInterfaces()).flatMap(([name, list]) =>
    (list || [])
      .filter(i => i && (i.family === 'IPv4' || i.family === 4) && !i.internal && !i.address.startsWith('169.254.'))
      .map(i => ({ name, address: i.address }))
  );
}
function ipRank(ip) {
  if (/^192\.168\./.test(ip)) return /^192\.168\.(56|99)\./.test(ip) ? 3 : 0;
  if (/^10\./.test(ip)) return 1;
  if (/^172\.(1[6-9]|2\d|3[01])\./.test(ip)) return /^172\.(17|18)\./.test(ip) ? 4 : 2;
  return 5;
}
function lanIPs() {
  const all = allIPv4();
  let list = all.filter(x => !VIRTUAL_IF.test(x.name));
  if (!list.length) list = all;
  return list.sort((a, b) => ipRank(a.address) - ipRank(b.address)).map(x => x.address);
}

const ipsPath = path.join(sslDir, 'ips.json');

async function ensureSSL() {
  const current = allIPv4().map(x => x.address);
  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    // sertifikat lama + IP laptop sudah berubah (mis. pindah Wi-Fi) -> buat ulang supaya IP barunya ikut
    let known = null;
    try { known = JSON.parse(fs.readFileSync(ipsPath, 'utf8')); } catch (e) {}
    if (!known) { try { fs.writeFileSync(ipsPath, JSON.stringify(current)); } catch (e) {} return; }
    if (current.every(ip => known.includes(ip))) return;
    console.log('IP jaringan berubah -> membuat ulang sertifikat SSL…');
  }
  fs.mkdirSync(sslDir, { recursive: true });
  const selfsigned = require('selfsigned');
  const altNames = [
    { type: 2, value: 'localhost' },
    { type: 7, ip: '127.0.0.1' },
    ...current.map(ip => ({ type: 7, ip }))
  ];
  const pems = await selfsigned.generate(
    [{ name: 'commonName', value: 'localhost' }],
    { days: 365, keySize: 2048, extensions: [{ name: 'subjectAltName', altNames }] }
  );
  fs.writeFileSync(keyPath, pems.private);
  fs.writeFileSync(certPath, pems.cert);
  fs.writeFileSync(ipsPath, JSON.stringify(current));
  console.log('Sertifikat SSL otomatis berhasil dibuat!');
}

async function main() {
  await ensureSSL();

  const app = express();
  const options = {
    key: fs.readFileSync(keyPath),
    cert: fs.readFileSync(certPath)
  };

  // Hanya file ini yang public. Root project juga isinya server.js,
  // ssl/key.pem, node_modules, .git — jadi folder tidak boleh di-serve utuh.
  const PUBLIC_FILES = ['index.html', 'script.js', 'stream.js', 'conference.js', 'style.css'];
  app.get('/', (req, res) => res.sendFile(path.join(__dirname, 'index.html')));
  PUBLIC_FILES.forEach(file => {
    app.get('/' + file, (req, res) => res.sendFile(path.join(__dirname, file)));
  });

  // Alamat yang bisa dibuka dari perangkat lain di jaringan yang sama (dipakai tombol "Invite link").
  // Kalau mau pakai domain / IP sendiri: PUBLIC_URL=https://192.168.100.172:8080 node server.js
  app.get('/api/network', (req, res) => {
    res.set('Cache-Control', 'no-store');
    const base = (process.env.PUBLIC_URL || '').trim().replace(/\/+$/, '');
    res.json({
      port,
      publicUrl: base || null,
      urls: lanIPs().map(ip => 'https://' + ip + ':' + port)
    });
  });

  const server = https.createServer(options, app);
  const io = new Server(server);

  // ===== Logika Signaling =====
  const hosts = new Map();     // roomId -> socket.id broadcaster
  const hostMuted = new Map(); // roomId -> bool (host mic muted)
  const histories = new Map(); // roomId -> last chat messages

  function emitCount(roomId, leaving = 0) {
    const size = io.sockets.adapter.rooms.get(roomId)?.size || 0;
    io.to(roomId).emit('viewer-count', { roomId, count: Math.max(0, size - 1 - leaving) });
  }

  function endRoom(roomId) {
    io.to(roomId).emit('stream-ended', { roomId });
    hosts.delete(roomId);
    histories.delete(roomId);
    hostMuted.delete(roomId);
    io.in(roomId).socketsLeave(roomId);
  }

  io.on('connection', (socket) => {
    console.log('User terhubung:', socket.id);
    socket.emit('server-ready');

    // Broadcaster membuat room
    socket.on('join-room', (roomId) => {
      hosts.set(roomId, socket.id);
      histories.set(roomId, []);
      socket.join(roomId);
      emitCount(roomId);
    });

    // Viewer bergabung (dengan nama)
    socket.on('join-as-viewer', (payload) => {
      const roomId = typeof payload === 'string' ? payload : payload && payload.roomId;
      const name = String((payload && payload.name) || '').trim().slice(0, 20) || 'viewer-' + socket.id.slice(0, 4);
      if (!hosts.has(roomId)) { socket.emit('no-stream'); return; }
      socket.data.name = name;
      socket.join(roomId);
      socket.emit('host-mic', { roomId, muted: !!hostMuted.get(roomId) });
      socket.emit('chat-history', { roomId, messages: histories.get(roomId) || [] });
      io.to(hosts.get(roomId)).emit('viewer-joined', { viewerId: socket.id, name });
      emitCount(roomId);
    });

    // Keluar room (stop broadcast / leave stream)
    socket.on('leave-room', (roomId) => {
      if (hosts.get(roomId) === socket.id) {
        endRoom(roomId);          // broadcaster selesai -> semua viewer dikeluarkan
      } else {
        socket.leave(roomId);
        emitCount(roomId);
      }
    });

    // Host mute / unmute -> kasih tahu viewer
    socket.on('host-mic', ({ roomId, muted } = {}) => {
      if (hosts.get(roomId) !== socket.id) return;
      hostMuted.set(roomId, !!muted);
      io.to(roomId).emit('host-mic', { roomId, muted: !!muted });
    });

    // Komentar live
    socket.on('chat-message', ({ roomId, text } = {}) => {
      if (!socket.rooms.has(roomId)) return;
      text = String(text || '').trim().slice(0, 200);
      if (!text) return;
      const host = hosts.get(roomId) === socket.id;
      const msg = { roomId, text, host, name: host ? 'host' : (socket.data.name || 'viewer-' + socket.id.slice(0, 4)) };
      const hist = histories.get(roomId);
      if (hist) { hist.push(msg); if (hist.length > 100) hist.shift(); }
      io.to(roomId).emit('chat-message', msg);
    });

    // Relay offer / answer (langsung ke target)
    socket.on('offer', (p) => io.to(p.target).emit('offer', { sdp: p.sdp, broadcasterId: socket.id }));
    socket.on('answer', (p) => io.to(p.target).emit('answer', { sdp: p.sdp, viewerId: socket.id }));

    // Relay ICE candidate.
    // FIX: dikirim ke target tertentu (bukan broadcast ke seluruh room),
    // supaya kalau ada banyak viewer, candidate tidak nyasar ke koneksi lain.
    socket.on('ice-candidate', (p) => {
      if (!p) return;
      const payload = { candidate: p.candidate, senderId: socket.id };
      if (p.target) io.to(p.target).emit('ice-candidate', payload);
      else if (p.roomId) socket.to(p.roomId).emit('ice-candidate', payload); // kompatibel dgn client lama
    });

    socket.on('disconnecting', () => {
      cancelPending(socket);
      if (socket.data.roomId && socket.data.token && startGrace(socket)) return;
      confLeave(socket);
    });
  });

    // ===============================================================
  // CONFERENCE (multiparty mesh) - namespace terpisah "/conference"
  // supaya event-nya tidak bentrok dengan Socket.IO cadangan milik stream.
  // ===============================================================
  const MAX_CONF = 8;
  const REACTIONS = new Set(['❤️', '👏', '😂', '🔥', '😮', '🎉', '👍', '🥰']);
  const conf = io.of('/conference');
  const confRooms = new Map(); // roomId -> { hostId, chat: [] }
  const endedRooms = new Map(); // roomId -> waktu di-end host (supaya peserta yang reconnect tidak membuat room baru)
  const ENDED_TTL = 5 * 60 * 1000;
  const GRACE_MS = 20000;

  const cleanRoomId = v => String(v || '').trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 32);

  function confUser(s) {
    return {
      id: s.id,
      name: s.data.userName || 'Peserta',
      camera: s.data.camera !== false,
      microphone: s.data.microphone !== false,
      sharing: !!s.data.sharing,
      hand: !!s.data.hand
    };
  }

  function confMembers(roomId) {
    const ids = conf.adapter.rooms.get(roomId);
    return ids ? [...ids].map(id => conf.sockets.get(id)).filter(Boolean) : [];
  }

  // Peserta yang masih menunggu persetujuan host (belum jadi anggota room)
  function cancelPending(socket) {
    const roomId = socket.data.pendingRoom;
    if (!roomId) return;
    socket.data.pendingRoom = null;
    const room = confRooms.get(roomId);
    if (!room) return;
    if (room.pending.delete(socket.id)) conf.to(room.hostId).emit('join-request-cancel', { id: socket.id });
  }

  function cancelShareReq(socket, room) {
    if (room && room.shareReq.delete(socket.id)) conf.to(room.hostId).emit('share-request-cancel', { id: socket.id });
  }

  function confLeave(socket) {
    const roomId = socket.data.roomId;
    if (!roomId) return;
    const room = confRooms.get(roomId);
    cancelShareReq(socket, room);
    if (room && socket.data.token) room.tokens.delete(socket.data.token);
    socket.data.token = null;
    socket.data.roomId = null;
    socket.data.hand = false;
    socket.data.sharing = false;
    socket.data.shareUntil = 0;
    socket.leave(roomId);
    socket.to(roomId).emit('user-left', { id: socket.id, name: socket.data.userName });
    if (!room) return;
    const rest = confMembers(roomId).filter(s => s.id !== socket.id);
    if (rest.length === 0) {
      if (room.grace.size > 0) return;
      // room kosong: yang masih menunggu diberi tahu, lalu room dihapus
      room.pending.forEach((v, id) => {
        const t = conf.sockets.get(id);
        if (t) { t.data.pendingRoom = null; t.emit('join-error', { message: 'the host left, so this room is closed.' }); }
      });
      confRooms.delete(roomId);
      return;
    }
    if (room.hostId === socket.id) {
      room.hostId = rest[0].id;
      conf.to(roomId).emit('host-changed', { hostId: room.hostId });
      // permintaan yang belum dijawab dioper ke host yang baru
      room.pending.forEach((v, id) => conf.to(room.hostId).emit('join-request', { id, name: v.name }));
      room.shareReq.forEach((v, id) => {
        const t = conf.sockets.get(id);
        if (t) conf.to(room.hostId).emit('share-request', { id, name: t.data.userName });
      });
    }
  }
  function finalizeGone(roomId, token) {
    const room = confRooms.get(roomId);
    if (!room) return;
    const g = room.grace.get(token);
    if (!g) return;
    room.grace.delete(token);
    room.tokens.delete(token);
    if (room.shareReq.delete(g.oldId) && conf.sockets.get(room.hostId)) conf.to(room.hostId).emit('share-request-cancel', { id: g.oldId });
    conf.to(roomId).emit('user-left', { id: g.oldId, name: g.name });
    const rest = confMembers(roomId);
    if (rest.length === 0) {
      if (room.grace.size > 0) return;
      room.pending.forEach((v, id) => {
        const t = conf.sockets.get(id);
        if (t) { t.data.pendingRoom = null; t.emit('join-error', { message: 'the host left, so this room is closed.' }); }
      });
      confRooms.delete(roomId);
      return;
    }
    if (g.wasHost) {
      room.hostId = rest[0].id;
      conf.to(roomId).emit('host-changed', { hostId: room.hostId });
      resendRequests(room);
    }
  }
  function resendRequests(room) {
    room.pending.forEach((v, id) => conf.to(room.hostId).emit('join-request', { id, name: v.name }));
    room.shareReq.forEach((v, id) => {
      const t = conf.sockets.get(id);
      if (t) conf.to(room.hostId).emit('share-request', { id, name: t.data.userName });
    });
  }
  function startGrace(socket) {
    const roomId = socket.data.roomId, token = socket.data.token;
    const room = confRooms.get(roomId);
    if (!room || !token) return false;
    const wasHost = room.hostId === socket.id;
    const timer = setTimeout(() => finalizeGone(roomId, token), GRACE_MS);
    room.grace.set(token, { oldId: socket.id, name: socket.data.userName, wasHost, timer });
    socket.data.roomId = null;
    return true;
  }

  // Masukkan socket ke room (dipanggil langsung untuk pembuat room / reconnect, atau setelah host menyetujui)
  function admit(socket, roomId, name, room, reuse) {
    const members = confMembers(roomId);
    if (members.length >= MAX_CONF) {
      socket.emit('join-error', { message: 'this room is full (max ' + MAX_CONF + ' people).' });
      return;
    }
    const graceHost = [...room.grace.values()].some(g => g.wasHost);
    if (reuse && reuse.wasHost) room.hostId = socket.id;
    else if (members.length === 0 && !graceHost) room.hostId = socket.id;

    socket.data.roomId = roomId;
    socket.data.pendingRoom = null;
    socket.data.userName = name;
    socket.data.camera = true;
    socket.data.microphone = true;
    socket.data.sharing = false;
    socket.data.shareUntil = 0;
    socket.data.hand = false;

    const rejoinToken = (reuse && reuse.token) || crypto.randomBytes(12).toString('hex');
    room.tokens.set(rejoinToken, true);
    socket.data.token = rejoinToken;

    const existing = members.map(confUser);
    socket.join(roomId);
    socket.emit('room-joined', { roomId, selfId: socket.id, hostId: room.hostId, users: existing, history: room.chat, rejoinToken });
    if (reuse && reuse.wasHost) { socket.to(roomId).emit('host-changed', { hostId: room.hostId }); resendRequests(room); }
    console.log('[conference] ' + name + ' masuk room ' + roomId + ' (' + (members.length + 1) + ' peserta)');
  }

  conf.on('connection', (socket) => {
    console.log('[conference] terhubung:', socket.id);

    const sameRoom = (id) => {
      const t = conf.sockets.get(id);
      return Boolean(t && socket.data.roomId && t.data.roomId === socket.data.roomId);
    };
    const isHost = () => {
      const r = confRooms.get(socket.data.roomId);
      return Boolean(r && r.hostId === socket.id);
    };

    socket.on('join-room', (p) => {
      p = p || {};
      const roomId = cleanRoomId(p.roomId);
      const name = String(p.userName || '').trim().slice(0, 30) || 'Peserta';
      if (!roomId) { socket.emit('join-error', { message: 'invalid room token.' }); return; }
      if (socket.data.roomId) confLeave(socket);
      cancelPending(socket);

      // room sudah di-end host -> peserta yang baru sambung ulang tidak boleh menghidupkannya lagi
      const endedAt = endedRooms.get(roomId);
      if (endedAt && Date.now() - endedAt < ENDED_TTL && p.rejoinToken) {
        socket.emit('join-error', { message: 'the host ended this conference.' });
        return;
      }
      if (endedAt && Date.now() - endedAt >= ENDED_TTL) endedRooms.delete(roomId);

      let room = confRooms.get(roomId);
      if (!room) {
        if (!p.create) {
          socket.emit('join-error', { message: 'room "' + roomId + '" not found — check the token, or press Create Room.' });
          return;
        }
        room = { hostId: socket.id, chat: [], pending: new Map(), tokens: new Map(), grace: new Map(), shareReq: new Map() };
        confRooms.set(roomId, room);
        endedRooms.delete(roomId);   // token yang sama boleh dipakai lagi kalau host membuat room baru
      }

      const members = confMembers(roomId);

    const token = p.rejoinToken ? String(p.rejoinToken) : '';
    if (token && room.tokens.has(token)) {
      let wasHost = false;
      const g = room.grace.get(token);
      if (g) {
        clearTimeout(g.timer);
        room.grace.delete(token);
        wasHost = g.wasHost;
        conf.to(roomId).emit('user-left', { id: g.oldId, name: g.name });
        if (room.shareReq.delete(g.oldId) && conf.sockets.get(room.hostId)) conf.to(room.hostId).emit('share-request-cancel', { id: g.oldId });
      } else {
        const old = members.find(m => m.data.token === token && m.id !== socket.id);
        if (old) {
          wasHost = room.hostId === old.id;
          old.data.roomId = null; old.data.token = null;
          old.leave(roomId);
          conf.to(roomId).emit('user-left', { id: old.id, name: old.data.userName });
        }
      }
      admit(socket, roomId, name, room, { token, wasHost });
      return;
    }

if (members.length === 0 && ![...room.grace.values()].some(x => x.wasHost)) { admit(socket, roomId, name, room); return; }

      // room sudah ada isinya -> minta izin host, peserta menunggu
      room.pending.set(socket.id, { name });
      socket.data.pendingRoom = roomId;
      socket.data.userName = name;
      socket.emit('join-waiting', { roomId });
      conf.to(room.hostId).emit('join-request', { id: socket.id, name });
      console.log('[conference] ' + name + ' minta izin masuk room ' + roomId);
    });

    socket.on('cancel-join', () => cancelPending(socket));

    // host menjawab permintaan join
    socket.on('join-decision', (p) => {
      if (!p || !isHost()) return;
      const roomId = socket.data.roomId;
      const room = confRooms.get(roomId);
      if (!room) return;
      const pend = room.pending.get(p.target);
      if (!pend) return;
      room.pending.delete(p.target);
      const t = conf.sockets.get(p.target);
      if (!t) return;
      t.data.pendingRoom = null;
      if (p.accept) admit(t, roomId, pend.name, room);
      else t.emit('join-declined', { message: 'the host declined your request to join.' });
    });

    // peserta minta izin share layar (host tidak perlu izin)
    socket.on('share-request', () => {
      const room = confRooms.get(socket.data.roomId);
      if (!room) return;
      if (isHost()) { socket.data.shareUntil = Date.now() + 60000; socket.emit('share-approved'); return; }
      room.shareReq.set(socket.id, true);
      conf.to(room.hostId).emit('share-request', { id: socket.id, name: socket.data.userName });
    });
    socket.on('share-cancel', () => cancelShareReq(socket, confRooms.get(socket.data.roomId)));
    socket.on('share-decision', (p) => {
      if (!p || !isHost()) return;
      const room = confRooms.get(socket.data.roomId);
      if (!room || !room.shareReq.delete(p.target) || !sameRoom(p.target)) return;
      const t = conf.sockets.get(p.target);
      if (!t) return;
      if (p.allow) { t.data.shareUntil = Date.now() + 60000; t.emit('share-approved'); }
      else t.emit('share-declined');
    });

    // relay signaling ke target tertentu (hanya kalau satu room)
    socket.on('offer', (p) => {
      if (!p || !sameRoom(p.target)) return;
      conf.to(p.target).emit('offer', { from: socket.id, name: socket.data.userName, sdp: p.sdp });
    });
    socket.on('answer', (p) => {
      if (!p || !sameRoom(p.target)) return;
      conf.to(p.target).emit('answer', { from: socket.id, sdp: p.sdp });
    });
    socket.on('ice-candidate', (p) => {
      if (!p || !sameRoom(p.target)) return;
      conf.to(p.target).emit('ice-candidate', { from: socket.id, candidate: p.candidate });
    });

    socket.on('media-status', (p) => {
      const roomId = socket.data.roomId;
      if (!roomId || !p) return;
      socket.data.camera = Boolean(p.camera);
      socket.data.microphone = Boolean(p.microphone);
      // share layar hanya sah kalau host / sudah disetujui host (atau memang sedang berjalan)
      socket.data.sharing = Boolean(p.sharing) && (isHost() || socket.data.sharing || Date.now() < (socket.data.shareUntil || 0));
      if (!socket.data.sharing) socket.data.shareUntil = 0;
      socket.to(roomId).emit('media-status', {
        id: socket.id, camera: socket.data.camera, microphone: socket.data.microphone, sharing: socket.data.sharing
      });
    });

    socket.on('hand', (p) => {
      const roomId = socket.data.roomId;
      if (!roomId) return;
      socket.data.hand = Boolean(p && p.raised);
      socket.to(roomId).emit('hand', { id: socket.id, raised: socket.data.hand });
    });

    socket.on('reaction', (p) => {
      const roomId = socket.data.roomId;
      if (!roomId || !p || !REACTIONS.has(p.emoji)) return;
      socket.to(roomId).emit('reaction', { id: socket.id, emoji: p.emoji });
    });

    socket.on('chat-message', (p) => {
      const roomId = socket.data.roomId;
      if (!roomId) return;
      const text = String((p && p.text) || '').trim().slice(0, 400);
      if (!text) return;
      const msg = { id: socket.id, name: socket.data.userName, text, time: Date.now() };
      const room = confRooms.get(roomId);
      if (room) { room.chat.push(msg); if (room.chat.length > 60) room.chat.shift(); }
      conf.to(roomId).emit('chat-message', msg);
    });

    // aksi host
    socket.on('mute-all', () => {
      if (!isHost()) return;
      socket.to(socket.data.roomId).emit('force-mute');
    });
    socket.on('kick', (p) => {
      if (!isHost() || !p || p.target === socket.id || !sameRoom(p.target)) return;
      const t = conf.sockets.get(p.target);
      if (!t) return;
      t.emit('kicked');
      confLeave(t);
    });

    // host mengakhiri conference untuk SEMUA orang (beda dengan leave-room, yang cuma keluar sendiri)
    socket.on('end-room', () => {
      if (!isHost()) return;
      const roomId = socket.data.roomId;
      const room = confRooms.get(roomId);
      if (!room) return;
      const others = confMembers(roomId).filter(s => s.id !== socket.id);
      others.forEach(t => {
        t.emit('room-ended', { message: 'the host ended the conference.' });
        t.data.roomId = null; t.data.hand = false; t.data.sharing = false; t.data.shareUntil = 0;
        t.leave(roomId);
      });
      // yang masih menunggu izin masuk juga diberi tahu
      room.pending.forEach((v, id) => {
        const t = conf.sockets.get(id);
        if (t) { t.data.pendingRoom = null; t.emit('join-error', { message: 'the host ended the conference.' }); }
      });
      room.pending.clear();
      room.shareReq.clear();
      room.grace.forEach(g => clearTimeout(g.timer));
      room.grace.clear();
      socket.data.roomId = null; socket.data.hand = false; socket.data.sharing = false; socket.data.shareUntil = 0;
      socket.leave(roomId);
      confRooms.delete(roomId);
      endedRooms.set(roomId, Date.now());
      console.log('[conference] host mengakhiri room ' + roomId);
    });

    socket.on('leave-room', () => confLeave(socket));
    socket.on('disconnecting', () => { cancelPending(socket); confLeave(socket); });
    socket.on('disconnect', () => console.log('[conference] terputus:', socket.id));
  });
  
  server.listen(port, () => {
    console.log(`blush live (HTTPS) berjalan di https://localhost:${port}`);
    lanIPs().forEach(ip => console.log(`  atau dari device lain di jaringan sama: https://${ip}:${port}`));
  });
}

main().catch(err => {
  console.error('Gagal menjalankan server:', err);
  process.exit(1);
});
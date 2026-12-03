// Podcast Studio — a tiny, free, self-hosted remote recording studio.
// Live call: peer-to-peer WebRTC (this server only relays signaling messages).
// Recording: each browser records itself locally at high quality and uploads
// small chunks while recording; this server stores them and stitches them for download.

const express = require('express');
const http = require('http');
const { WebSocketServer } = require('ws');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');

const PORT = process.env.PORT || 3000;
const DATA = process.env.DATA_DIR || path.join(__dirname, 'recordings');
const HOST_PASSWORD = process.env.HOST_PASSWORD || '';
fs.mkdirSync(DATA, { recursive: true });

const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0;
const ID = /^[a-zA-Z0-9_-]{1,64}$/;
const valid = (...xs) => xs.every((x) => ID.test(String(x)));

const app = express();
app.set('trust proxy', true);
app.use(express.static(path.join(__dirname, 'public')));
app.get('/healthz', (req, res) => res.send('ok'));

// ---------- host login ----------
// The host signs in with HOST_PASSWORD and gets a signed cookie. Guests never need it.
// If HOST_PASSWORD is not set (running on your own computer), whoever creates a studio is the host.
const SECRET = crypto.createHash('sha256').update('podcast-studio:' + (HOST_PASSWORD || crypto.randomBytes(16).toString('hex'))).digest();
const HOST_TOKEN = crypto.createHmac('sha256', SECRET).update('host').digest('hex');
const cookies = (req) => Object.fromEntries(
  (req.headers.cookie || '').split(';').map((c) => c.trim().split('=')).filter((x) => x.length === 2));
const isHostReq = (req) => {
  const t = cookies(req).host || '';
  return t.length === HOST_TOKEN.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(HOST_TOKEN));
};
const setHostCookie = (req, res) =>
  res.setHeader('Set-Cookie', `host=${HOST_TOKEN}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${60 * 60 * 24 * 90}${req.secure ? '; Secure' : ''}`);
const requireHost = (req, res, next) => (isHostReq(req) ? next() : res.status(401).json({ error: 'Host sign-in required' }));

app.get('/api/me', (req, res) => res.json({ host: isHostReq(req), passwordRequired: !!HOST_PASSWORD }));

app.post('/api/login', express.json(), (req, res) => {
  const given = Buffer.from(String(req.body.password || ''));
  const want = Buffer.from(HOST_PASSWORD);
  const ok = !HOST_PASSWORD || (given.length === want.length && crypto.timingSafeEqual(given, want));
  if (!ok) return setTimeout(() => res.status(401).json({ error: 'Wrong password' }), 800);
  setHostCookie(req, res);
  res.json({ ok: true });
});

// ---------- rooms ----------
// rooms: id -> { peers: Map(peerId -> {ws, name, isHost}), recording: {sessionId, startedAt} | null }
const rooms = new Map();
const roomsFile = path.join(DATA, 'rooms.json');
try {
  for (const id of Object.keys(JSON.parse(fs.readFileSync(roomsFile, 'utf8')))) {
    rooms.set(id, { peers: new Map(), recording: null });
  }
} catch {}
const saveRooms = () =>
  fs.writeFileSync(roomsFile, JSON.stringify(Object.fromEntries([...rooms.keys()].map((id) => [id, true]))));

app.post('/api/rooms', (req, res) => {
  if (HOST_PASSWORD && !isHostReq(req)) return res.status(401).json({ error: 'Host sign-in required' });
  if (!HOST_PASSWORD) setHostCookie(req, res);
  const id = crypto.randomBytes(6).toString('hex');
  rooms.set(id, { peers: new Map(), recording: null });
  saveRooms();
  res.json({ id });
});

app.get('/room/:id', (req, res) => res.sendFile(path.join(__dirname, 'public', 'room.html')));
app.get('/room/:id/recordings', (req, res) => res.sendFile(path.join(__dirname, 'public', 'recordings.html')));

// ---------- chunk upload ----------
// PUT /api/upload/:room/:session/:track/:seq   body = raw chunk bytes
app.put('/api/upload/:room/:session/:track/:seq', express.raw({ type: () => true, limit: '100mb' }), (req, res) => {
  const { room, session, track } = req.params;
  const seq = Number(req.params.seq);
  if (!valid(room, session, track) || !Number.isInteger(seq) || seq < 0) return res.status(400).end();
  if (!rooms.has(room)) return res.status(404).end();
  if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).end();
  const dir = path.join(DATA, room, session, track);
  fs.mkdirSync(dir, { recursive: true });
  const metaPath = path.join(dir, 'meta.json');
  if (!fs.existsSync(metaPath)) {
    fs.writeFileSync(
      metaPath,
      JSON.stringify({
        name: (() => { try { return decodeURIComponent(req.get('x-name') || track); } catch { return track; } })().slice(0, 80),
        mimeType: String(req.get('x-mime') || 'video/webm').slice(0, 80),
        startedAt: Number(req.get('x-started-at')) || Date.now(),
        totalChunks: null,
      })
    );
  }
  fs.writeFileSync(path.join(dir, `chunk-${String(seq).padStart(7, '0')}.part`), req.body);
  res.json({ ok: true });
});

// POST /api/finalize/:room/:session/:track  {totalChunks}
app.post('/api/finalize/:room/:session/:track', express.json(), (req, res) => {
  const { room, session, track } = req.params;
  if (!valid(room, session, track)) return res.status(400).end();
  const metaPath = path.join(DATA, room, session, track, 'meta.json');
  if (!fs.existsSync(metaPath)) return res.status(404).end();
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  meta.totalChunks = Number(req.body.totalChunks) || 0;
  fs.writeFileSync(metaPath, JSON.stringify(meta));
  res.json({ ok: true });
});

const chunkFiles = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith('.part')).sort();

// GET /api/recordings/:room -> list of sessions and tracks
app.get('/api/recordings/:room', requireHost, (req, res) => {
  const { room } = req.params;
  if (!valid(room)) return res.status(400).end();
  const roomDir = path.join(DATA, room);
  const out = { ffmpeg: HAS_FFMPEG, sessions: [] };
  if (!fs.existsSync(roomDir)) return res.json(out);
  for (const session of fs.readdirSync(roomDir)) {
    const sDir = path.join(roomDir, session);
    if (!fs.statSync(sDir).isDirectory()) continue;
    const tracks = [];
    for (const track of fs.readdirSync(sDir)) {
      const tDir = path.join(sDir, track);
      const metaPath = path.join(tDir, 'meta.json');
      if (!fs.existsSync(metaPath)) continue;
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      const files = chunkFiles(tDir);
      const bytes = files.reduce((n, f) => n + fs.statSync(path.join(tDir, f)).size, 0);
      tracks.push({ track, ...meta, chunksReceived: files.length, bytes,
        complete: meta.totalChunks != null && files.length >= meta.totalChunks });
    }
    const startedAt = Math.min(...tracks.map((t) => t.startedAt));
    out.sessions.push({ session, startedAt, tracks });
  }
  out.sessions.sort((a, b) => b.startedAt - a.startedAt);
  res.json(out);
});

// GET /api/download/:room/:session/:track?format=webm|mp4|wav
app.get('/api/download/:room/:session/:track', requireHost, async (req, res) => {
  const { room, session, track } = req.params;
  if (!valid(room, session, track)) return res.status(400).end();
  const dir = path.join(DATA, room, session, track);
  if (!fs.existsSync(path.join(dir, 'meta.json'))) return res.status(404).end();
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
  const base = `${meta.name.replace(/[^a-zA-Z0-9 _-]/g, '').trim() || 'track'}-${session}`;
  const files = chunkFiles(dir);
  const format = req.query.format || 'webm';

  if (format === 'webm') {
    res.setHeader('Content-Type', 'video/webm');
    res.setHeader('Content-Disposition', `attachment; filename="${base}.webm"`);
    for (const f of files) {
      await new Promise((ok, fail) => {
        const s = fs.createReadStream(path.join(dir, f));
        s.on('end', ok).on('error', fail).pipe(res, { end: false });
      });
    }
    return res.end();
  }

  if (!HAS_FFMPEG || !['mp4', 'wav'].includes(format)) return res.status(400).send('Conversion not available');
  // Stitch to a temp file, then convert with ffmpeg (also fixes duration/seeking).
  const raw = path.join(dir, 'stitched.webm');
  fs.writeFileSync(raw, Buffer.concat(files.map((f) => fs.readFileSync(path.join(dir, f)))));
  const outFile = path.join(dir, `out.${format}`);
  const args = format === 'wav'
    ? ['-y', '-i', raw, '-vn', '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', outFile]
    : ['-y', '-i', raw, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'aac', '-b:a', '256k',
       '-movflags', '+faststart', outFile];
  const ff = spawn('ffmpeg', args, { stdio: 'ignore' });
  ff.on('close', (code) => {
    fs.rmSync(raw, { force: true });
    if (code !== 0) return res.status(500).send('ffmpeg failed');
    res.download(outFile, `${base}.${format}`, () => fs.rmSync(outFile, { force: true }));
  });
});

// DELETE /api/recordings/:room/:session -> remove a whole session from disk
app.delete('/api/recordings/:room/:session', requireHost, (req, res) => {
  const { room, session } = req.params;
  if (!valid(room, session)) return res.status(400).end();
  fs.rmSync(path.join(DATA, room, session), { recursive: true, force: true });
  res.json({ ok: true });
});

// ---------- signaling over WebSocket ----------
const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

const send = (ws, msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
const broadcast = (room, msg, exceptId) => {
  for (const [id, p] of room.peers) if (id !== exceptId) send(p.ws, msg);
};

wss.on('connection', (ws, req) => {
  const hostConn = isHostReq(req);
  let room = null;
  let peerId = null;

  ws.on('message', (data) => {
    let msg;
    try { msg = JSON.parse(data); } catch { return; }

    if (msg.type === 'join') {
      room = rooms.get(String(msg.room));
      if (!room) return send(ws, { type: 'error', message: 'Room not found' });
      peerId = crypto.randomBytes(6).toString('hex');
      const isHost = hostConn;
      const name = String(msg.name || 'Guest').slice(0, 40);
      const existing = [...room.peers].map(([id, p]) => ({ id, name: p.name, isHost: p.isHost }));
      room.peers.set(peerId, { ws, name, isHost });
      send(ws, { type: 'joined', id: peerId, isHost, peers: existing, recording: room.recording });
      broadcast(room, { type: 'peer-joined', id: peerId, name, isHost }, peerId);
      return;
    }
    if (!room || !peerId) return;

    // Relay WebRTC offers/answers/ICE candidates to a specific peer.
    if (['offer', 'answer', 'ice'].includes(msg.type)) {
      const target = room.peers.get(msg.to);
      if (target) send(target.ws, { ...msg, from: peerId });
      return;
    }

    const me = room.peers.get(peerId);
    if (msg.type === 'record-start' && me.isHost && !room.recording) {
      room.recording = { sessionId: `${Date.now()}`, startedAt: Date.now() };
      broadcast(room, { type: 'record-start', ...room.recording });
    }
    if (msg.type === 'record-stop' && me.isHost && room.recording) {
      room.recording = null;
      broadcast(room, { type: 'record-stop' });
    }
  });

  ws.on('close', () => {
    if (!room || !peerId) return;
    room.peers.delete(peerId);
    broadcast(room, { type: 'peer-left', id: peerId });
    if (room.peers.size === 0) room.recording = null;
  });
});

server.listen(PORT, () => {
  console.log(`Podcast Studio running at http://localhost:${PORT}`);
  console.log(HOST_PASSWORD ? 'Host password is ON.' : 'No HOST_PASSWORD set: anyone who opens this site can create studios (fine on your own computer).');
  console.log(HAS_FFMPEG ? 'ffmpeg found: MP4/WAV downloads enabled.' : 'ffmpeg not found: WebM downloads only.');
});

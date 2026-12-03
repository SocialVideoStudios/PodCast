// Podcast Studio room client.
// 1) Live call: peer-to-peer WebRTC mesh (fine for 2–4 people).
// 2) Recording: MediaRecorder records YOUR camera+mic locally at high bitrate.
//    Every 2 s a chunk is saved to IndexedDB first, then uploaded. If upload fails
//    (bad Wi-Fi, server down), chunks stay on disk and retry — even after a reload.

const roomId = location.pathname.split('/')[2];
const hostKey = localStorage.getItem('hostKey:' + roomId);
const trackId = sessionStorage.getItem('trackId') || Math.random().toString(36).slice(2, 12);
sessionStorage.setItem('trackId', trackId);

const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };
const CHUNK_MS = 2000;

const $ = (id) => document.getElementById(id);
let localStream, ws, myId, myName, isHost = false;
const peers = new Map(); // id -> { pc, name, pendingIce: [] }

// ---------------- IndexedDB (durable chunk queue) ----------------
const dbReady = new Promise((resolve, reject) => {
  const req = indexedDB.open('podcast-studio', 1);
  req.onupgradeneeded = () => {
    req.result.createObjectStore('chunks');   // key -> {room, session, track, seq, blob, name, mime, startedAt}
    req.result.createObjectStore('finals');   // key -> {room, session, track, totalChunks}
  };
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
async function idb(store, mode, fn) {
  const db = await dbReady;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const r = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(r && r.result);
    tx.onerror = () => reject(tx.error);
  });
}
const idbPut = (store, key, val) => idb(store, 'readwrite', (s) => s.put(val, key));
const idbDel = (store, key) => idb(store, 'readwrite', (s) => s.delete(key));
const idbAll = async (store) => {
  const keys = await idb(store, 'readonly', (s) => s.getAllKeys());
  const vals = await idb(store, 'readonly', (s) => s.getAll());
  return keys.map((k, i) => [k, vals[i]]);
};

// ---------------- Upload pump ----------------
let pumping = false, uploadedCount = 0, pendingCount = 0;
async function pump() {
  if (pumping) return;
  pumping = true;
  let backoff = 1000;
  try {
    while (true) {
      const chunks = (await idbAll('chunks')).sort((a, b) => (a[0] < b[0] ? -1 : 1));
      const finals = await idbAll('finals');
      pendingCount = chunks.length;
      updateStatus();
      if (!chunks.length && !finals.length) break;
      try {
        for (const [key, c] of chunks) {
          const res = await fetch(`/api/upload/${c.room}/${c.session}/${c.track}/${c.seq}`, {
            method: 'PUT', body: c.blob,
            headers: { 'content-type': 'application/octet-stream', 'x-name': encodeURIComponent(c.name), 'x-mime': c.mime, 'x-started-at': c.startedAt },
          });
          if (!res.ok) throw new Error('upload ' + res.status);
          await idbDel('chunks', key);
          uploadedCount++; pendingCount--; updateStatus();
        }
        // Only finalize a track once all of its chunks are gone from the queue.
        const left = await idbAll('chunks');
        for (const [key, f] of finals) {
          if (left.some(([, c]) => c.session === f.session && c.track === f.track)) continue;
          const res = await fetch(`/api/finalize/${f.room}/${f.session}/${f.track}`, {
            method: 'POST', headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ totalChunks: f.totalChunks }),
          });
          if (res.ok) await idbDel('finals', key);
        }
        backoff = 1000;
        if (recorder) break; // while recording, new chunks will call pump() again
      } catch (e) {
        console.warn('Upload failed, retrying…', e);
        $('status').textContent = `⚠️ Upload paused (connection problem). Your recording is safe on this computer — retrying in ${backoff / 1000}s…`;
        await new Promise((r) => setTimeout(r, backoff));
        backoff = Math.min(backoff * 2, 30000);
      }
    }
  } finally {
    pumping = false;
    updateStatus();
  }
}

// ---------------- Local recording ----------------
let recorder = null, recSession = null, recSeq = 0, recStart = 0, timerInt = null;

function pickMime() {
  const types = ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus', 'video/webm'];
  return types.find((t) => MediaRecorder.isTypeSupported(t)) || '';
}

function startRecording(sessionId) {
  if (recorder) return;
  const mime = pickMime();
  recorder = new MediaRecorder(localStream, {
    mimeType: mime,
    videoBitsPerSecond: 8_000_000, // high quality — not limited by internet speed
    audioBitsPerSecond: 256_000,
  });
  recSession = sessionId; recSeq = 0; recStart = Date.now();
  const session = sessionId, startedAt = recStart, name = myName;
  recorder.ondataavailable = async (e) => {
    if (!e.data || !e.data.size) return;
    const seq = recSeq++;
    const key = `${session}/${trackId}/${String(seq).padStart(7, '0')}`;
    await idbPut('chunks', key, { room: roomId, session, track: trackId, seq, blob: e.data,
      name, mime: mime || 'video/webm', startedAt });
    pump();
  };
  recorder.onstop = async () => {
    // onstop fires after the final ondataavailable
    await new Promise((r) => setTimeout(r, 300));
    await idbPut('finals', `${session}/${trackId}`, { room: roomId, session, track: trackId, totalChunks: recSeq });
    recorder = null;
    pump();
  };
  recorder.start(CHUNK_MS);
  $('recBadge').textContent = '● Recording';
  $('recBadge').classList.add('live');
  $('record').textContent = '■ Stop recording';
  timerInt = setInterval(() => {
    const s = Math.floor((Date.now() - recStart) / 1000);
    $('timer').textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
  }, 500);
}

function stopRecording() {
  if (!recorder) return;
  recorder.stop();
  clearInterval(timerInt);
  $('timer').textContent = '';
  $('recBadge').textContent = 'Not recording';
  $('recBadge').classList.remove('live');
  $('record').textContent = '● Start recording';
}

function updateStatus() {
  if (!$('status')) return;
  if (pendingCount > 0) $('status').textContent = `⬆️ Uploading your recording… ${pendingCount} chunk(s) left. Keep this tab open.`;
  else if (recorder) $('status').textContent = `✅ Recording locally in high quality. Upload is keeping up (${uploadedCount} chunks sent).`;
  else if (uploadedCount) $('status').textContent = '✅ All of your recording is uploaded.';
  else $('status').textContent = '';
}

window.addEventListener('beforeunload', (e) => {
  if (recorder || pendingCount > 0) { e.preventDefault(); e.returnValue = ''; }
});

// ---------------- Video tiles ----------------
function addTile(id, name, stream, muted) {
  let tile = document.getElementById('tile-' + id);
  if (!tile) {
    tile = document.createElement('div');
    tile.className = 'tile'; tile.id = 'tile-' + id;
    tile.innerHTML = '<video autoplay playsinline></video><div class="label"></div>';
    $('grid').appendChild(tile);
  }
  const v = tile.querySelector('video');
  v.muted = !!muted;
  if (v.srcObject !== stream) v.srcObject = stream;
  tile.querySelector('.label').textContent = name;
}
const removeTile = (id) => document.getElementById('tile-' + id)?.remove();

// ---------------- WebRTC mesh ----------------
function makePeer(id, name) {
  const pc = new RTCPeerConnection(ICE);
  const peer = { pc, name, pendingIce: [] };
  peers.set(id, peer);
  localStream.getTracks().forEach((t) => pc.addTrack(t, localStream));
  pc.onicecandidate = (e) => e.candidate && ws.send(JSON.stringify({ type: 'ice', to: id, candidate: e.candidate }));
  pc.ontrack = (e) => addTile(id, peer.name, e.streams[0], false);
  pc.onconnectionstatechange = () => { if (pc.connectionState === 'failed') console.warn('Connection to', name, 'failed'); };
  return peer;
}

async function flushIce(peer) {
  for (const c of peer.pendingIce) await peer.pc.addIceCandidate(c).catch(() => {});
  peer.pendingIce = [];
}

function connect() {
  ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onopen = () => ws.send(JSON.stringify({ type: 'join', room: roomId, name: myName, hostKey }));
  ws.onclose = () => { $('status').textContent = '⚠️ Lost connection to the studio server. Reload to rejoin (any recording already made is safe).'; };
  ws.onmessage = async ({ data }) => {
    const msg = JSON.parse(data);
    switch (msg.type) {
      case 'error':
        alert(msg.message); location.href = '/'; break;
      case 'joined':
        myId = msg.id; isHost = msg.isHost;
        $('record').hidden = !isHost;
        // Newcomer calls everyone already in the room.
        for (const p of msg.peers) {
          const peer = makePeer(p.id, p.name);
          const offer = await peer.pc.createOffer();
          await peer.pc.setLocalDescription(offer);
          ws.send(JSON.stringify({ type: 'offer', to: p.id, sdp: peer.pc.localDescription, name: myName }));
        }
        if (msg.recording) startRecording(msg.recording.sessionId); // joined mid-recording
        break;
      case 'peer-joined':
        break; // they will send us an offer
      case 'offer': {
        const peer = peers.get(msg.from) || makePeer(msg.from, msg.name || 'Guest');
        await peer.pc.setRemoteDescription(msg.sdp);
        await flushIce(peer);
        const answer = await peer.pc.createAnswer();
        await peer.pc.setLocalDescription(answer);
        ws.send(JSON.stringify({ type: 'answer', to: msg.from, sdp: peer.pc.localDescription, name: myName }));
        break;
      }
      case 'answer': {
        const peer = peers.get(msg.from);
        if (!peer) break;
        await peer.pc.setRemoteDescription(msg.sdp);
        await flushIce(peer);
        break;
      }
      case 'ice': {
        const peer = peers.get(msg.from);
        if (!peer) break;
        if (peer.pc.remoteDescription) await peer.pc.addIceCandidate(msg.candidate).catch(() => {});
        else peer.pendingIce.push(msg.candidate);
        break;
      }
      case 'peer-left': {
        peers.get(msg.id)?.pc.close();
        peers.delete(msg.id);
        removeTile(msg.id);
        break;
      }
      case 'record-start': startRecording(msg.sessionId); break;
      case 'record-stop': stopRecording(); break;
    }
  };
}

// ---------------- UI ----------------
async function init() {
  $('name').value = localStorage.getItem('name') || '';
  try {
    localStream = await navigator.mediaDevices.getUserMedia({
      video: { width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } },
      audio: { echoCancellation: true, noiseSuppression: true, sampleRate: 48000, channelCount: 1 },
    });
  } catch (e) {
    $('join').textContent = 'Camera/mic blocked';
    $('camError').hidden = false;
    $('camError').textContent = 'Allow camera and microphone access (click the camera icon in the address bar), then reload this page. Error: ' + e.message;
    return;
  }
  $('preview').srcObject = localStream;
  $('join').disabled = false;
  $('join').textContent = 'Join';
  pump(); // upload anything left over from a previous crash/reload
}

$('join').onclick = () => {
  myName = $('name').value.trim() || 'Guest';
  localStorage.setItem('name', myName);
  $('lobby').hidden = true;
  $('studio').hidden = false;
  $('recLink').href = `/room/${roomId}/recordings`;
  addTile('me', myName + ' (you)', localStream, true);
  connect();
};

$('copyLink').onclick = async () => {
  await navigator.clipboard.writeText(`${location.origin}/room/${roomId}`);
  $('copyLink').textContent = 'Copied!';
  setTimeout(() => ($('copyLink').textContent = 'Copy invite link'), 1500);
};

$('record').onclick = () => ws.send(JSON.stringify({ type: recorder ? 'record-stop' : 'record-start' }));

$('mic').onclick = () => {
  const t = localStream.getAudioTracks()[0]; t.enabled = !t.enabled;
  $('mic').textContent = t.enabled ? '🎤 Mic on' : '🔇 Mic off';
  $('mic').classList.toggle('off', !t.enabled);
};
$('cam').onclick = () => {
  const t = localStream.getVideoTracks()[0]; t.enabled = !t.enabled;
  $('cam').textContent = t.enabled ? '📷 Camera on' : '🚫 Camera off';
  $('cam').classList.toggle('off', !t.enabled);
};
$('leave').onclick = () => {
  if ((recorder || pendingCount > 0) && !confirm('Your recording is still uploading. Leave anyway? (It will resume next time you open this page.)')) return;
  location.href = '/';
};

init();

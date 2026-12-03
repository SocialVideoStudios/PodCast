# 🎙️ Podcast Studio

A tiny, free, self-hosted remote recording studio, a basic Riverside-style setup.

- **Live video call** between 2–4 people (peer-to-peer WebRTC)
- **Local high-quality recording**: each person's browser records their own camera and mic at full quality (up to 1080p, 8 Mbps video, 256 kbps audio). Internet hiccups during the call don't affect the recording.
- **Chunked uploads while you talk**: every 2 seconds a chunk is saved to the browser's storage and then uploaded. If someone's Wi-Fi drops, the chunks wait and retry. If they reload the page, uploading picks up where it stopped.
- **A separate file for each person**, downloadable as WebM, MP4 or WAV (MP4/WAV need ffmpeg).

No accounts, subscriptions or paid services.

## Run it

You need [Node.js](https://nodejs.org) 18+. [ffmpeg](https://ffmpeg.org/download.html) is optional (it enables MP4/WAV downloads).

```bash
npm install
npm start
```

Open http://localhost:3000 in **Chrome or Edge**, click **Create a studio**, and join.

## Invite a guest (free)

Browsers only allow camera access on `localhost` or `https://`. The quickest free way to give a guest an https link is a Cloudflare quick tunnel:

```bash
# install cloudflared: https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/
cloudflared tunnel --url http://localhost:3000
```

It prints a `https://something.trycloudflare.com` address. Open your studio through **that** address, then use **Copy invite link** and send it to your guest.

> Use the same browser you created the studio in. That browser holds the host key, which is what shows the **Start recording** button. Guests don't see it.

## How to record

1. Everyone joins (headphones recommended to prevent echo).
2. The host clicks **● Start recording**. Every participant starts recording on their own device.
3. Talk. The status bar at the bottom shows upload progress.
4. The host clicks **■ Stop recording**. **Everyone should keep their tab open** until it says "All of your recording is uploaded."
5. Open **Recordings ↗** to download each person's file.

Recordings are saved in the `recordings/` folder on the computer running the server.

## Lining up the tracks in your editor

Each track starts within a fraction of a second of the others. To line them up exactly, have everyone **clap once** after recording starts, then match the clap spikes in your editor (Audacity, Descript, Premiere, DaVinci Resolve, etc.).

## Known limits (it's a v1)

- **Chrome/Edge on desktop only.** Safari and phones aren't supported.
- **Some strict networks (corporate or some mobile networks) can block the peer-to-peer call.** This only affects the call, not the local recording. The fix is a TURN relay server: run [coturn](https://github.com/coturn/coturn) yourself for free, then add it to `ICE` at the top of `public/room.js`.
- **Audio is Opus at 256 kbps**, not uncompressed. That's transparent for podcasts, and the WAV download decodes it to 48 kHz PCM for your editor.
- **No accounts or passwords.** Anyone with a room link can join, and anyone who knows a room ID can open its recordings page. Don't run it on a public server for sensitive content without adding a login.
- The WebM download is stitched raw, so some players can't seek in it. The MP4 and WAV downloads fix that.

## Files

```
server.js              Express server: rooms, signaling (WebSocket), chunk upload, stitching, downloads
public/index.html      "Create a studio" page
public/room.html       Studio UI
public/room.js         Call (WebRTC), local recording (MediaRecorder), durable upload queue (IndexedDB)
public/recordings.html Downloads page
```

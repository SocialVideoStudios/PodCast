# 🎙️ Podcast Studio

A tiny, free, self-hosted remote recording studio, a basic Riverside-style setup.

- **Live video call** between 2–4 people (peer-to-peer WebRTC)
- **Local high-quality recording**: each person's browser records their own camera and mic at full quality (up to 1080p, 8 Mbps video, 256 kbps audio). Internet hiccups during the call don't affect the recording.
- **Chunked uploads while you talk**: every 2 seconds a chunk is saved to the browser's storage and then uploaded. If someone's Wi-Fi drops, the chunks wait and retry. If they reload the page, uploading picks up where it stopped.
- **Host password**: only you can create studios and download recordings. Guests just use the invite link.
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

> The **Start recording** button only appears for the host, meaning whoever created the studio (or signed in with the host password). Guests don't see it.

## Put it online on a DigitalOcean Droplet (recommended, about $6/month)

1. In DigitalOcean, **Create → Droplets**: Ubuntu 24.04, Basic, Regular, **$6/month** (1 GB RAM, 25 GB disk). Use a region near you, and pick password or SSH key, whichever you prefer.
2. Copy the Droplet's **IP address**.
3. In your DNS provider (GoDaddy: **My Products → Domain → DNS → Add New Record**), add an **A** record with name `studio` and value set to the Droplet IP.
4. In DigitalOcean, open the Droplet and click **Console** (top-right). Paste this, replacing the domain with yours:
   ```bash
   curl -fsSL https://raw.githubusercontent.com/SocialVideoStudios/PodCast/main/deploy/setup.sh | sudo bash -s -- studio.yourdomain.com
   ```
   It asks you to choose a host password, then installs everything. HTTPS is set up automatically (via Caddy and Let's Encrypt).
5. Open `https://studio.yourdomain.com` and sign in.

**Updating** after new code is pushed to GitHub: open the Droplet console and run `sudo bash /opt/podcast-studio/deploy/setup.sh`.
**Recordings** are stored in `/opt/podcast-studio/data` on the Droplet. The 25 GB disk holds roughly 6–7 person-hours of 1080p. Delete sessions after downloading them, or attach a DigitalOcean Volume for more space.
**MP4 conversion** on a $6 Droplet takes roughly as long as the recording itself. WAV downloads are quick.

## Alternative: Railway (Railway, about $5/month)

This gives you a permanent link that works without your Mac being on.

1. Sign up at [railway.com](https://railway.com) with your GitHub account, and choose the **Hobby** plan.
2. Click **New Project → Deploy from GitHub repo** and pick this repo. Railway finds the `Dockerfile` and builds it (ffmpeg is included).
3. Open the new service and go to **Variables**. Add:
   - `HOST_PASSWORD` = a password only you know
   - `DATA_DIR` = `/data`
4. Right-click the service (or use the **+** button) → **Attach Volume**, and set the mount path to `/data`. Recordings are stored there. **Without a volume, recordings are deleted every time the app redeploys.**
5. Go to **Settings → Networking → Generate Domain**. That's your studio's address. You can also add your own domain (like `studio.yourdomain.com`) there.
6. Open the address, sign in with your host password, and create a studio.

Every time you push to GitHub, Railway redeploys automatically. Don't push while a recording is in progress.

**Storage:** at the default quality, 1080p video uses about **3.5 GB per person per hour**. Railway's Hobby volume starts at 5 GB and can be resized (billed per GB). Download your files after each session, then click **🗑 Delete** on the Recordings page to free up space.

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
- **The host password protects creating studios and viewing, downloading or deleting recordings.** Guests only need the room link, so anyone who has a link can join that room's call. Always set `HOST_PASSWORD` when the site is online. Without it, anyone who finds the site can create studios.
- The WebM download is stitched raw, so some players can't seek in it. The MP4 and WAV downloads fix that.

## Files

```
server.js              Express server: rooms, signaling (WebSocket), chunk upload, stitching, downloads
public/index.html      "Create a studio" page
public/room.html       Studio UI
public/room.js         Call (WebRTC), local recording (MediaRecorder), durable upload queue (IndexedDB)
public/recordings.html Downloads page
```

# Home Media

A phone app for your home server's movies, TV shows, music and photos.

There are two parts:

- **The server** (`server/`) runs on your home server. It indexes the folders you point it at and streams them. It's a single Node.js file with no npm dependencies. ffmpeg is optional and adds thumbnails.
- **The app** (`public/`) is an installable web app (PWA). Open it on your phone once and add it to your home screen. It then opens full-screen like a native app.

## What it does

- **Home**: continue watching, recently added, music and recent photos.
- **Watch**: separate movie and TV show views. Seasons and episodes are grouped automatically, playback resumes where you left off and the next episode plays automatically. `.srt`/`.vtt` subtitles next to a video are loaded too.
- **Music**: albums, artists and songs. Album art comes from `cover.jpg`/`folder.jpg`. The mini player keeps playing while you browse, there's a full-screen player with a queue, shuffle and repeat, and the lock screen shows playback controls.
- **Photos**: a timeline grouped by month and a swipeable full-screen viewer with a download button.
- **Files**: browse every folder and play, view or download anything in it.
- **Search** covers your whole library. The app is password-protected and keeps you signed in for 90 days.

## Setup

### Option A: Node.js

Requires Node 18 or newer. ffmpeg is recommended (`sudo apt install ffmpeg`).

```bash
git clone <this repo> home-media && cd home-media
cp config.example.json config.json
nano config.json          # set your password and media folders
npm start
```

The server prints the address to open, e.g. `http://192.168.1.20:8080`.

To keep it running, use systemd, pm2, or Docker (option B).

### Option B: Docker

```bash
mkdir config && cp config.example.json config/config.json   # edit it
# edit docker-compose.yml: replace /path/to/... with your real media folders
docker compose up -d
```

### config.json

| Key | Meaning |
| --- | --- |
| `password` | Password the app asks for. **Set one.** |
| `port` | Port to listen on (default 8080). |
| `libraries` | List of `{ name, type, path }`. `type` is `video`, `audio`, `image`, or `mixed`. |
| `rescanMinutes` | How often to look for new files (default 30). You can also tap Settings → Rescan in the app. |

You can also set `MEDIA_PASSWORD`, `MEDIA_PORT` and `MEDIA_LIBRARIES="Movies=video:/srv/movies;Music=audio:/srv/music"` as environment variables.

## Install on your phone

1. Connect your phone to your home Wi-Fi and open the server address in the browser.
2. Sign in.
3. **iPhone (Safari):** Share → **Add to Home Screen**.
   **Android (Chrome):** ⋮ menu → **Install app** or **Add to Home screen**.

## Using it away from home

Don't expose the port directly to the internet. Easier and safer options:

- **[Tailscale](https://tailscale.com)** (recommended, free): install it on the server and your phone. Run `tailscale serve --bg 8080` on the server to get an `https://yourserver.tailnet-name.ts.net` address that works anywhere. HTTPS also gives you the full "Install app" experience on Android.
- A reverse proxy (Caddy, Nginx Proxy Manager, Cloudflare Tunnel) with HTTPS in front of port 8080.

## How to name your files

The scanner works from folder and file names:

```
Movies/
  Big Sky (2019)/Big.Sky.2019.1080p.mp4      → "Big Sky (2019)"
  Big Sky (2019)/Big.Sky.2019.1080p.en.srt   → English subtitles
  Big Sky (2019)/poster.jpg                  → poster (optional; otherwise a frame from the video)
TV/
  Coastline/Season 1/Coastline.S01E02.mkv    → Coastline · Season 1 · Episode 2
Music/
  Artist/Album/01 - Song.mp3                 → track 1, with Artist and Album
  Artist/Album/cover.jpg                     → album art
Photos/
  anything/you/like.jpg                      → sorted by date
```

## About video formats

The app plays video in the phone's own player, so the phone decides what it can play. **MP4 (H.264/AAC)** plays everywhere. MKV usually works on Android but often not on iPhone, and AVI/WMV usually don't play at all. For those, tap **Open with…** to hand the file to an app like VLC, or tap **Download**. The server doesn't transcode on the fly, which keeps it light enough to run on a Raspberry Pi or NAS.

## Security notes

- Every media, thumbnail and API request requires login. Paths are checked so nothing outside your library folders can be read, and symlinks that point outside a library are blocked.
- Login attempts are rate-limited (10 failures per 15 minutes per IP).
- Mount media read-only in Docker. The server never writes to your media folders. Thumbnails go into `.cache/`.

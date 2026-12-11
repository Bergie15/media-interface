#!/usr/bin/env node
// Home Media server: indexes your media folders and serves them to the phone app.
// Zero npm dependencies. Optional: ffmpeg on PATH for thumbnails.
'use strict';

const http = require('http');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');
const os = require('os');

// ---------- configuration ----------
const ROOT = path.resolve(__dirname, '..');
const CONFIG_PATH = process.env.MEDIA_CONFIG || path.join(ROOT, 'config.json');

function loadConfig() {
  let cfg = {};
  if (fs.existsSync(CONFIG_PATH)) {
    cfg = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));
  } else {
    console.warn(`No config file at ${CONFIG_PATH}; using environment variables only.`);
  }
  if (process.env.MEDIA_PORT) cfg.port = Number(process.env.MEDIA_PORT);
  if (process.env.MEDIA_PASSWORD) cfg.password = process.env.MEDIA_PASSWORD;
  if (process.env.MEDIA_LIBRARIES) {
    // Format: "Movies=video:/srv/movies;Music=audio:/srv/music"
    cfg.libraries = process.env.MEDIA_LIBRARIES.split(';').filter(Boolean).map((s) => {
      const [name, rest] = s.split('=');
      const idx = rest.indexOf(':');
      return { name: name.trim(), type: rest.slice(0, idx).trim(), path: rest.slice(idx + 1).trim() };
    });
  }
  cfg.port = cfg.port || 8080;
  cfg.libraries = (cfg.libraries || []).map((lib, i) => ({
    id: slug(lib.name) || `lib${i}`,
    name: lib.name,
    type: lib.type || 'mixed', // video | audio | image | mixed
    path: path.resolve(lib.path),
  }));
  cfg.cacheDir = path.resolve(cfg.cacheDir || process.env.MEDIA_CACHE || path.join(ROOT, '.cache'));
  if (!cfg.password) {
    console.warn('WARNING: no password set. Anyone who can reach this server can browse your media.');
  }
  return cfg;
}

function slug(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

const config = loadConfig();
fs.mkdirSync(config.cacheDir, { recursive: true });

// A persistent secret signs login tokens so sessions survive restarts.
const SECRET_FILE = path.join(config.cacheDir, 'secret');
if (!fs.existsSync(SECRET_FILE)) fs.writeFileSync(SECRET_FILE, crypto.randomBytes(32).toString('hex'), { mode: 0o600 });
const SECRET = fs.readFileSync(SECRET_FILE, 'utf8').trim();

const HAS_FFMPEG = (() => {
  try { execFileSync('ffmpeg', ['-version'], { stdio: 'ignore' }); return true; } catch { return false; }
})();

// ---------- media classification ----------
const EXT = {
  video: ['mp4', 'm4v', 'mkv', 'webm', 'mov', 'avi', 'wmv', 'mpg', 'mpeg', 'ts', 'm2ts', '3gp'],
  audio: ['mp3', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'wav', 'wma', 'alac', 'aiff'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'heic', 'heif', 'bmp', 'avif', 'tif', 'tiff'],
  doc: ['pdf', 'txt', 'md', 'epub', 'cbz', 'cbr', 'srt', 'vtt'],
};
const KIND_BY_EXT = {};
for (const [kind, list] of Object.entries(EXT)) for (const e of list) KIND_BY_EXT[e] = kind;

const MIME = {
  mp4: 'video/mp4', m4v: 'video/mp4', mkv: 'video/x-matroska', webm: 'video/webm', mov: 'video/quicktime',
  avi: 'video/x-msvideo', wmv: 'video/x-ms-wmv', mpg: 'video/mpeg', mpeg: 'video/mpeg', ts: 'video/mp2t',
  m2ts: 'video/mp2t', '3gp': 'video/3gpp',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/ogg', wav: 'audio/wav', wma: 'audio/x-ms-wma', aiff: 'audio/aiff',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', bmp: 'image/bmp', avif: 'image/avif', tif: 'image/tiff', tiff: 'image/tiff',
  pdf: 'application/pdf', txt: 'text/plain; charset=utf-8', md: 'text/plain; charset=utf-8',
  srt: 'text/plain; charset=utf-8', vtt: 'text/vtt; charset=utf-8', epub: 'application/epub+zip',
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json', webmanifest: 'application/manifest+json', svg: 'image/svg+xml', ico: 'image/x-icon',
};

const extOf = (p) => path.extname(p).slice(1).toLowerCase();
const kindOf = (p) => KIND_BY_EXT[extOf(p)] || 'other';
const COVER_NAMES = ['cover', 'folder', 'front', 'album', 'poster', 'artwork'];

// ---------- library index ----------
let index = { items: [], byKey: new Map(), scannedAt: 0, scanning: false };

async function walk(dir, out, depth = 0) {
  if (depth > 20) return;
  let entries;
  try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const ent of entries) {
    if (ent.name.startsWith('.') || ent.name === '@eaDir' || ent.name === '$RECYCLE.BIN') continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) await walk(full, out, depth + 1);
    else if (ent.isFile() || ent.isSymbolicLink()) out.push(full);
  }
}

function prettyTitle(file) {
  let t = path.basename(file, path.extname(file));
  t = t.replace(/[._]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Strip common release junk: "Movie Name 2010 1080p BluRay x264" -> "Movie Name (2010)"
  const m = t.match(/^(.*?)[\s(\[]*((?:19|20)\d{2})[\s)\]]*(?:\s|$)/);
  if (m && m[1].length > 1) return `${m[1].trim()} (${m[2]})`;
  return t.replace(/\s(1080p|720p|2160p|4k|x264|x265|hevc|bluray|web-?dl|webrip|hdrip).*$/i, '').trim();
}

async function scan() {
  if (index.scanning) return;
  index.scanning = true;
  const t0 = Date.now();
  const items = [];
  try {
    for (const lib of config.libraries) {
      const files = [];
      await walk(lib.path, files);
      const dirFiles = new Map(); // directory -> list of basenames (for cover lookup)
      for (const f of files) {
        const d = path.dirname(f);
        if (!dirFiles.has(d)) dirFiles.set(d, []);
        dirFiles.get(d).push(path.basename(f));
      }
      const coverFor = (dir, base) => {
        const names = dirFiles.get(dir) || [];
        const imgs = names.filter((n) => KIND_BY_EXT[extOf(n)] === 'image');
        if (base) {
          const same = imgs.find((n) => path.basename(n, path.extname(n)).toLowerCase() === base.toLowerCase());
          if (same) return path.join(dir, same);
        }
        const named = imgs.find((n) => COVER_NAMES.includes(path.basename(n, path.extname(n)).toLowerCase()));
        return named ? path.join(dir, named) : null;
      };
      for (const f of files) {
        const kind = kindOf(f);
        if (kind === 'other') continue;
        // Typed libraries only list their own kind (cover art / subtitles are attached below).
        if (lib.type !== 'mixed' && lib.type !== kind) continue;
        if (kind === 'image' && lib.type === 'mixed' && COVER_NAMES.includes(path.basename(f, path.extname(f)).toLowerCase())) continue;
        let st;
        try { st = await fsp.stat(f); } catch { continue; }
        const rel = path.relative(lib.path, f).split(path.sep).join('/');
        const dir = path.dirname(f);
        const parts = rel.split('/');
        const item = {
          id: crypto.createHash('sha1').update(lib.id + '/' + rel).digest('hex').slice(0, 16),
          lib: lib.id,
          path: rel,
          name: path.basename(f),
          kind,
          ext: extOf(f),
          size: st.size,
          mtime: Math.round(st.mtimeMs),
          title: kind === 'video' ? prettyTitle(f) : path.basename(f, path.extname(f)),
        };
        if (kind === 'audio') {
          // Folder convention: Artist/Album/01 - Track.mp3
          item.album = parts.length >= 2 ? parts[parts.length - 2] : 'Singles';
          item.artist = parts.length >= 3 ? parts[parts.length - 3] : (parts.length === 2 ? 'Unknown artist' : 'Unknown artist');
          const tm = item.title.match(/^(\d{1,3})[\s.\-_]+(.*)$/);
          if (tm) { item.track = Number(tm[1]); item.title = tm[2].replace(/^[\s\-]+/, ''); }
          const cover = coverFor(dir);
          if (cover) item.cover = path.relative(lib.path, cover).split(path.sep).join('/');
        }
        if (kind === 'video') {
          const cover = coverFor(dir, path.basename(f, path.extname(f)));
          if (cover) item.cover = path.relative(lib.path, cover).split(path.sep).join('/');
          // Show / season grouping: "Show/Season 1/S01E02 ..." or "Show.S01E02"
          const se = f.match(/[Ss](\d{1,2})[Ee](\d{1,3})/);
          if (se) {
            item.season = Number(se[1]);
            item.episode = Number(se[2]);
            const dirs = parts.slice(0, -1).filter((p) => !/^(season|series|s)\s*\d+$/i.test(p));
            item.show = dirs.length
              ? dirs[dirs.length - 1]
              : path.basename(f).split(/[._\s-]+[Ss]\d{1,2}[Ee]/)[0].replace(/[._]+/g, ' ').trim();
            const epTitle = path.basename(f, path.extname(f)).split(/[Ss]\d{1,2}[Ee]\d{1,3}/)[1];
            item.title = (epTitle || '').replace(/[._]+/g, ' ').replace(/^[\s\-]+/, '').replace(/\s(1080p|720p|2160p|x26[45]|web|hdtv).*$/i, '').trim() || `Episode ${item.episode}`;
          }
          // Subtitles alongside: Movie.srt / Movie.en.vtt
          const base = path.basename(f, path.extname(f));
          const subs = (dirFiles.get(dir) || []).filter((n) => /\.(srt|vtt)$/i.test(n) && n.startsWith(base));
          if (subs.length) item.subs = subs.map((n) => path.relative(lib.path, path.join(dir, n)).split(path.sep).join('/'));
        }
        items.push(item);
      }
    }
    index.items = items;
    index.byKey = new Map(items.map((i) => [i.id, i]));
    index.scannedAt = Date.now();
    console.log(`Indexed ${items.length} files in ${Date.now() - t0} ms`);
  } finally {
    index.scanning = false;
  }
}

// ---------- auth ----------
function sign(payload) {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const mac = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  return `${body}.${mac}`;
}
function verify(token) {
  if (!token || !token.includes('.')) return null;
  const [body, mac] = token.split('.');
  const expect = crypto.createHmac('sha256', SECRET).update(body).digest('base64url');
  if (mac.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString());
    return p.exp > Date.now() ? p : null;
  } catch { return null; }
}
function parseCookies(req) {
  const out = {};
  for (const part of (req.headers.cookie || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}
function isAuthed(req) {
  if (!config.password) return true;
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  return !!verify(parseCookies(req).hm_session || bearer);
}

// Simple brute-force protection: 10 failed logins per IP per 15 minutes.
const failures = new Map();
function tooManyFailures(ip) {
  const f = failures.get(ip);
  if (!f) return false;
  if (Date.now() - f.first > 15 * 60e3) { failures.delete(ip); return false; }
  return f.count >= 10;
}
function recordFailure(ip) {
  const f = failures.get(ip) || { count: 0, first: Date.now() };
  f.count++;
  failures.set(ip, f);
}

// ---------- helpers ----------
function send(res, status, body, headers = {}) {
  const isObj = typeof body === 'object' && !Buffer.isBuffer(body);
  const data = isObj ? JSON.stringify(body) : body;
  res.writeHead(status, {
    'Content-Type': isObj ? 'application/json' : 'text/plain; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  res.end(data);
}

async function readBody(req, limit = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw new Error('Body too large');
    chunks.push(c);
  }
  const raw = Buffer.concat(chunks).toString();
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}

// Resolve a library-relative path safely; returns null if it escapes the library root.
async function resolveInLib(libId, rel) {
  const lib = config.libraries.find((l) => l.id === libId);
  if (!lib) return null;
  const target = path.resolve(lib.path, '.' + path.sep + (rel || ''));
  let real, rootReal;
  try {
    rootReal = await fsp.realpath(lib.path);
    real = await fsp.realpath(target);
  } catch { return null; }
  if (real !== rootReal && !real.startsWith(rootReal + path.sep)) return null;
  return { lib, full: real };
}

async function serveFile(req, res, file, { cache = 'private, max-age=3600', download = false } = {}) {
  let st;
  try { st = await fsp.stat(file); } catch { return send(res, 404, 'Not found'); }
  if (!st.isFile()) return send(res, 404, 'Not found');
  const type = MIME[extOf(file)] || 'application/octet-stream';
  const etag = `"${st.size.toString(16)}-${Math.round(st.mtimeMs).toString(16)}"`;
  const headers = {
    'Content-Type': type,
    'Accept-Ranges': 'bytes',
    'Cache-Control': cache,
    ETag: etag,
    'Last-Modified': st.mtime.toUTCString(),
  };
  if (download) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(file))}`;
  if (req.headers['if-none-match'] === etag) { res.writeHead(304, headers); return res.end(); }

  const range = req.headers.range;
  if (range) {
    const m = range.match(/bytes=(\d*)-(\d*)/);
    let start = m && m[1] ? Number(m[1]) : NaN;
    let end = m && m[2] ? Number(m[2]) : NaN;
    if (Number.isNaN(start)) { start = st.size - end; end = st.size - 1; } // suffix range
    if (Number.isNaN(end) || end >= st.size) end = st.size - 1;
    if (start < 0 || start > end || start >= st.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
      return res.end();
    }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${st.size}`, 'Content-Length': end - start + 1 });
    if (req.method === 'HEAD') return res.end();
    return fs.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  }
  res.writeHead(200, { ...headers, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
}

// ---------- thumbnails (ffmpeg) ----------
const thumbQueue = [];
let thumbActive = 0;
const thumbPending = new Map();
const THUMB_CONCURRENCY = Math.max(1, Math.min(4, os.cpus().length - 1));

function makeThumb(src, dest, isVideo) {
  if (thumbPending.has(dest)) return thumbPending.get(dest);
  const p = new Promise((resolve) => {
    thumbQueue.push(() => {
      const args = ['-hide_banner', '-loglevel', 'error', '-y'];
      if (isVideo) args.push('-ss', '30');
      args.push('-i', src, '-frames:v', '1', '-vf', "scale='min(480,iw)':-2", '-q:v', '5', dest);
      const run = (a, retry) => {
        const p2 = spawn('ffmpeg', a, { stdio: 'ignore' });
        const timer = setTimeout(() => p2.kill('SIGKILL'), 30000);
        p2.on('close', (code) => {
          clearTimeout(timer);
          if (code !== 0 && retry) {
            // Short video: seek past the end fails; retry from the start.
            return run(a.filter((x, i) => !(x === '-ss' || a[i - 1] === '-ss')), false);
          }
          thumbActive--; pump();
          resolve(code === 0 && fs.existsSync(dest));
        });
      };
      run(args, isVideo);
    });
    pump();
  }).finally(() => thumbPending.delete(dest));
  thumbPending.set(dest, p);
  return p;
}
function pump() {
  while (thumbActive < THUMB_CONCURRENCY && thumbQueue.length) { thumbActive++; thumbQueue.shift()(); }
}

async function serveThumb(req, res, item) {
  const loc = await resolveInLib(item.lib, item.cover || item.path);
  if (!loc) return send(res, 404, 'Not found');
  const srcKind = kindOf(loc.full);
  if (!HAS_FFMPEG) {
    if (srcKind === 'image') return serveFile(req, res, loc.full, { cache: 'private, max-age=86400' });
    return send(res, 404, 'No thumbnail');
  }
  const st = await fsp.stat(loc.full);
  const key = crypto.createHash('sha1').update(`${loc.full}|${st.mtimeMs}|${st.size}`).digest('hex');
  const dest = path.join(config.cacheDir, 'thumbs', key.slice(0, 2), key + '.jpg');
  if (!fs.existsSync(dest)) {
    await fsp.mkdir(path.dirname(dest), { recursive: true });
    const ok = await makeThumb(loc.full, dest, srcKind === 'video');
    if (!ok) {
      if (srcKind === 'image') return serveFile(req, res, loc.full);
      return send(res, 404, 'No thumbnail');
    }
  }
  return serveFile(req, res, dest, { cache: 'private, max-age=604800, immutable' });
}

// ---------- API ----------
const routes = {
  'POST /api/login': async (req, res) => {
    const ip = req.socket.remoteAddress;
    if (tooManyFailures(ip)) return send(res, 429, { error: 'Too many attempts. Try again later.' });
    const { password } = await readBody(req);
    const ok = !config.password || (typeof password === 'string' &&
      crypto.timingSafeEqual(crypto.createHash('sha256').update(password).digest(), crypto.createHash('sha256').update(config.password).digest()));
    if (!ok) { recordFailure(ip); return send(res, 401, { error: 'Wrong password' }); }
    const token = sign({ exp: Date.now() + 90 * 24 * 3600e3 });
    const secure = req.headers['x-forwarded-proto'] === 'https' || req.socket.encrypted ? '; Secure' : '';
    send(res, 200, { ok: true, token }, {
      'Set-Cookie': `hm_session=${token}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${90 * 24 * 3600}${secure}`,
    });
  },
  'POST /api/logout': async (req, res) => {
    send(res, 200, { ok: true }, { 'Set-Cookie': 'hm_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0' });
  },
  'GET /api/status': async (req, res) => {
    send(res, 200, {
      authed: isAuthed(req),
      passwordRequired: !!config.password,
      name: config.name || 'Home Media',
    });
  },
};

const authedRoutes = {
  'GET /api/libraries': async (req, res) => {
    const counts = {};
    for (const i of index.items) {
      counts[i.lib] = counts[i.lib] || { video: 0, audio: 0, image: 0, doc: 0 };
      counts[i.lib][i.kind]++;
    }
    send(res, 200, {
      libraries: config.libraries.map((l) => ({ id: l.id, name: l.name, type: l.type, counts: counts[l.id] || {} })),
      scannedAt: index.scannedAt,
      scanning: index.scanning,
      thumbnails: HAS_FFMPEG,
    });
  },
  'GET /api/items': async (req, res, url) => {
    const kind = url.searchParams.get('kind');
    const lib = url.searchParams.get('lib');
    const q = (url.searchParams.get('q') || '').toLowerCase().trim();
    let items = index.items;
    if (kind) items = items.filter((i) => i.kind === kind);
    if (lib) items = items.filter((i) => i.lib === lib);
    if (q) {
      const terms = q.split(/\s+/);
      items = items.filter((i) => {
        const hay = `${i.title} ${i.name} ${i.artist || ''} ${i.album || ''} ${i.show || ''} ${i.path}`.toLowerCase();
        return terms.every((t) => hay.includes(t));
      });
    }
    const limit = Math.min(Number(url.searchParams.get('limit')) || 100000, 100000);
    send(res, 200, { items: items.slice(0, limit), total: items.length });
  },
  'GET /api/browse': async (req, res, url) => {
    const libId = url.searchParams.get('lib');
    const rel = url.searchParams.get('path') || '';
    const loc = await resolveInLib(libId, rel);
    if (!loc) return send(res, 404, { error: 'Not found' });
    let entries;
    try { entries = await fsp.readdir(loc.full, { withFileTypes: true }); } catch { return send(res, 404, { error: 'Not a folder' }); }
    const rootReal = await fsp.realpath(loc.lib.path);
    const relDir = path.relative(rootReal, loc.full).split(path.sep).join('/');
    const out = [];
    for (const e of entries) {
      if (e.name.startsWith('.') || e.name === '@eaDir') continue;
      const childRel = relDir ? `${relDir}/${e.name}` : e.name;
      let isDir = e.isDirectory();
      let size = 0;
      let mtime = 0;
      try {
        const st = await fsp.stat(path.join(loc.full, e.name));
        isDir = st.isDirectory(); size = st.size; mtime = Math.round(st.mtimeMs);
      } catch { continue; }
      const id = crypto.createHash('sha1').update(libId + '/' + childRel).digest('hex').slice(0, 16);
      out.push({ name: e.name, path: childRel, dir: isDir, kind: isDir ? 'folder' : kindOf(e.name), size, mtime, id: index.byKey.has(id) ? id : null });
    }
    out.sort((a, b) => (b.dir - a.dir) || a.name.localeCompare(b.name, undefined, { numeric: true }));
    send(res, 200, { lib: libId, path: relDir, entries: out });
  },
  'POST /api/rescan': async (req, res) => {
    scan().catch((e) => console.error(e));
    send(res, 202, { ok: true });
  },
};

// ---------- static files (the phone app) ----------
const PUBLIC = path.join(ROOT, 'public');
async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (rel === '/' || !path.extname(rel)) rel = '/index.html'; // SPA fallback
  const file = path.resolve(PUBLIC, '.' + rel);
  if (!file.startsWith(PUBLIC + path.sep)) return send(res, 403, 'Forbidden');
  const noCache = /(index\.html|sw\.js|manifest\.webmanifest)$/.test(file);
  return serveFile(req, res, file, { cache: noCache ? 'no-cache' : 'public, max-age=300' });
}

// ---------- server ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const p = url.pathname;
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  try {
    const key = `${req.method} ${p}`;
    if (routes[key]) return await routes[key](req, res, url);
    if (p.startsWith('/api/') || p.startsWith('/media/') || p.startsWith('/thumb/') || p.startsWith('/download/')) {
      if (!isAuthed(req)) return send(res, 401, { error: 'Login required' });
      if (authedRoutes[key]) return await authedRoutes[key](req, res, url);
      // /media/<lib>/<path>   (streams with Range support)
      // /download/<lib>/<path> (forces a file download)
      const fm = p.match(/^\/(media|download)\/([^/]+)\/(.+)$/);
      if (fm && (req.method === 'GET' || req.method === 'HEAD')) {
        const loc = await resolveInLib(decodeURIComponent(fm[2]), decodeURIComponent(fm[3]));
        if (!loc) return send(res, 404, 'Not found');
        return serveFile(req, res, loc.full, { download: fm[1] === 'download' });
      }
      const tm = p.match(/^\/thumb\/([0-9a-f]{16})$/);
      if (tm) {
        const item = index.byKey.get(tm[1]);
        if (!item) return send(res, 404, 'Not found');
        return serveThumb(req, res, item);
      }
      return send(res, 404, { error: 'Not found' });
    }
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, p);
    send(res, 405, 'Method not allowed');
  } catch (err) {
    console.error(err);
    if (!res.headersSent) send(res, 500, { error: 'Server error' });
    else res.destroy();
  }
});

server.listen(config.port, config.host || '0.0.0.0', () => {
  const addrs = Object.values(os.networkInterfaces()).flat().filter((a) => a && a.family === 'IPv4' && !a.internal).map((a) => a.address);
  console.log(`Home Media server running.`);
  console.log(`  Libraries: ${config.libraries.map((l) => `${l.name} (${l.type}) -> ${l.path}`).join(', ') || 'none configured!'}`);
  console.log(`  Thumbnails: ${HAS_FFMPEG ? 'ffmpeg found' : 'ffmpeg not found (install it for video/photo thumbnails)'}`);
  for (const a of addrs) console.log(`  Open on your phone: http://${a}:${config.port}`);
  scan().catch((e) => console.error('Scan failed:', e));
});

// Rescan periodically so new files show up.
const RESCAN_MIN = Number(config.rescanMinutes || process.env.MEDIA_RESCAN_MINUTES || 30);
if (RESCAN_MIN > 0) setInterval(() => scan().catch(() => {}), RESCAN_MIN * 60e3).unref();

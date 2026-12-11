'use strict';
/* Home Media – phone app. Plain JS, no build step. */

// ---------- small helpers ----------
const $ = (s, el = document) => el.querySelector(s);
const view = $('#view');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const enc = (p) => p.split('/').map(encodeURIComponent).join('/');
const mediaUrl = (i) => `/media/${encodeURIComponent(i.lib)}/${enc(i.path)}`;
const downloadUrl = (i) => `/download/${encodeURIComponent(i.lib)}/${enc(i.path)}`;
const thumbUrl = (i) => `/thumb/${i.id}`;
const fmtTime = (s) => {
  if (!isFinite(s) || s < 0) s = 0;
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = Math.floor(s % 60);
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
};
const fmtSize = (b) => {
  if (!b) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(b < 10 && i ? 1 : 0)} ${u[i]}`;
};
const fmtDate = (ms) => new Date(ms).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
const store = {
  get(k, d) { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch {} },
};

const ICON = {
  video: '<svg viewBox="0 0 24 24"><rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M10 9.5v5l4.5-2.5z" class="fill"/></svg>',
  audio: '<svg viewBox="0 0 24 24"><path d="M9 18V6l11-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="17.5" cy="16" r="2.5"/></svg>',
  image: '<svg viewBox="0 0 24 24"><rect x="3" y="4.5" width="18" height="15" rx="2.5"/><circle cx="9" cy="10" r="1.8"/><path d="M4 18l5.5-5 4 3.5 3-2.5 3.5 3"/></svg>',
  folder: '<svg viewBox="0 0 24 24"><path d="M3.5 7.5a2 2 0 012-2h4l2 2h7a2 2 0 012 2v8a2 2 0 01-2 2h-13a2 2 0 01-2-2z"/></svg>',
  doc: '<svg viewBox="0 0 24 24"><path d="M6 3.5h8l4 4V20a.5.5 0 01-.5.5h-11A.5.5 0 016 20z"/><path d="M14 3.5V8h4M9 12h6M9 15.5h6"/></svg>',
  other: '<svg viewBox="0 0 24 24"><path d="M6 3.5h8l4 4V20a.5.5 0 01-.5.5h-11A.5.5 0 016 20z"/><path d="M14 3.5V8h4"/></svg>',
  play: '<svg viewBox="0 0 24 24" class="fill"><path d="M7 4.5v15l13-7.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" class="fill"><path d="M6 4.5h4v15H6zM14 4.5h4v15h-4z"/></svg>',
  shuffle: '<svg viewBox="0 0 24 24"><path d="M4 7h3.5c4 0 5 10 9 10H20M17 14l3 3-3 3M4 17h3.5c1.4 0 2.4-1.2 3.3-2.8M13.2 9.8C14.1 8.2 15.1 7 16.5 7H20M17 4l3 3-3 3"/></svg>',
  download: '<svg viewBox="0 0 24 24"><path d="M12 4v11m-5-5l5 5 5-5M5 20h14"/></svg>',
};

function toast(msg, ms = 2200) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms);
}

// Fade images in once loaded; drop broken thumbnails back to the placeholder icon.
document.addEventListener('load', (e) => { if (e.target.tagName === 'IMG') e.target.classList.add('loaded'); }, true);
document.addEventListener('error', (e) => { if (e.target.tagName === 'IMG' && e.target.dataset.fallback !== undefined) e.target.remove(); }, true);

// ---------- API ----------
async function api(path, opts = {}) {
  const res = await fetch(path, { credentials: 'same-origin', ...opts, headers: { 'Content-Type': 'application/json', ...(opts.headers || {}) } });
  if (res.status === 401 && !path.includes('/login')) { showLogin(); throw new Error('auth'); }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || res.statusText), { status: res.status });
  return data;
}

// Cached library load; refreshes in background on each visit.
const lib = { items: null, byId: new Map(), libraries: [], loading: null };
async function loadLibrary(force = false) {
  if (lib.items && !force) return lib;
  if (lib.loading) return lib.loading;
  lib.loading = (async () => {
    const [{ items }, meta] = await Promise.all([api('/api/items'), api('/api/libraries')]);
    lib.items = items;
    lib.byId = new Map(items.map((i) => [i.id, i]));
    lib.libraries = meta.libraries;
    lib.scanning = meta.scanning;
    return lib;
  })().finally(() => (lib.loading = null));
  return lib.loading;
}
const byKind = (k) => lib.items.filter((i) => i.kind === k);
const numSort = (a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

// ---------- watch progress ----------
const progress = {
  all() { return store.get('hm_progress', {}); },
  get(id) { return this.all()[id]; },
  save(id, t, d) {
    const all = this.all();
    if (d && t / d > 0.94) delete all[id]; // finished
    else if (t > 15) all[id] = { t, d, at: Date.now() };
    else return;
    store.set('hm_progress', all);
  },
};

// ---------- router ----------
const routes = [];
const route = (re, fn) => routes.push([re, fn]);
let currentCleanup = null;

function setChrome({ title, tab, back = false }) {
  $('#pageTitle').textContent = title;
  $('#backBtn').hidden = !back;
  document.querySelectorAll('.tabbar a').forEach((a) => a.classList.toggle('active', a.dataset.tab === tab));
  document.title = title === 'Home' ? 'Home Media' : `${title} · Home Media`;
}

async function render() {
  if (currentCleanup) { currentCleanup(); currentCleanup = null; }
  const hash = location.hash.slice(1) || '/';
  const [pathPart, query = ''] = hash.split('?');
  const params = new URLSearchParams(query);
  for (const [re, fn] of routes) {
    const m = pathPart.match(re);
    if (m) {
      view.innerHTML = '<div class="spinner"></div>';
      try {
        await loadLibrary();
        const cleanup = await fn(m.slice(1).map(decodeURIComponent), params);
        if (typeof cleanup === 'function') currentCleanup = cleanup;
      } catch (e) {
        if (e.message !== 'auth') view.innerHTML = `<div class="empty"><h3>Couldn't reach your server</h3><p>${esc(e.message)}</p><button class="btn" onclick="location.reload()">Try again</button></div>`;
      }
      const y = scrollMemory.get(location.hash);
      window.scrollTo(0, y || 0);
      return;
    }
  }
  location.hash = '#/';
}
const scrollMemory = new Map();
let lastHash = location.hash;
window.addEventListener('hashchange', () => { scrollMemory.set(lastHash, window.scrollY); lastHash = location.hash; render(); });
$('#backBtn').onclick = () => history.length > 1 ? history.back() : (location.hash = '#/');
$('#searchBtn').onclick = () => (location.hash = '#/search');
$('#menuBtn').onclick = () => (location.hash = '#/settings');

// ---------- shared renderers ----------
function videoCard(i, { sub } = {}) {
  const p = progress.get(i.id);
  const pct = p && p.d ? Math.min(100, (p.t / p.d) * 100) : 0;
  return `<a class="card" href="#/watch/${i.id}">
    <div class="art"><div class="ph">${ICON.video}</div><img loading="lazy" data-fallback src="${thumbUrl(i)}" alt="">
      ${pct ? `<div class="bar"><i style="width:${pct}%"></i></div>` : ''}
      ${i.subs ? '<span class="badge">CC</span>' : ''}</div>
    <div class="t">${esc(i.title)}</div>
    <div class="s">${esc(sub ?? (i.show ? `${i.show} · S${i.season}E${i.episode}` : fmtSize(i.size)))}</div>
  </a>`;
}

function groupAlbums(tracks) {
  const map = new Map();
  for (const t of tracks) {
    const key = `${t.lib}|${t.artist}|${t.album}`;
    if (!map.has(key)) map.set(key, { key, album: t.album, artist: t.artist, tracks: [], cover: null, mtime: 0 });
    const a = map.get(key);
    a.tracks.push(t);
    if (!a.cover && t.cover) a.cover = t;
    a.mtime = Math.max(a.mtime, t.mtime);
  }
  for (const a of map.values()) a.tracks.sort((x, y) => (x.track ?? 999) - (y.track ?? 999) || numSort(x.name, y.name));
  return [...map.values()];
}

function albumCard(a) {
  return `<a class="card sq" href="#/album/${encodeURIComponent(a.key)}">
    <div class="art"><div class="ph">${ICON.audio}</div>${a.cover ? `<img loading="lazy" data-fallback src="${thumbUrl(a.cover)}" alt="">` : ''}</div>
    <div class="t">${esc(a.album)}</div><div class="s">${esc(a.artist)}</div></a>`;
}

function trackRow(t, idx, { showNum = true, showArt = false } = {}) {
  const playing = player.current && player.current.id === t.id;
  const lead = showArt
    ? `<span class="lead">${t.cover ? `<img loading="lazy" data-fallback src="${thumbUrl(t)}" alt="">` : ICON.audio}</span>`
    : showNum ? `<span class="lead num">${t.track ?? idx + 1}</span>` : '';
  return `<li><button class="row ${playing ? 'playing' : ''}" data-track="${idx}" data-id="${t.id}">${lead}
    <span class="body"><b>${esc(t.title)}</b><small>${esc(t.artist)}${showArt ? ` · ${esc(t.album)}` : ''}</small></span>
    <span class="trail">${fmtSize(t.size)}</span></button></li>`;
}

function bindTrackList(container, tracks) {
  container.addEventListener('click', (e) => {
    const b = e.target.closest('[data-track]');
    if (b) player.playQueue(tracks, Number(b.dataset.track));
  });
}

function empty(title, msg) {
  return `<div class="empty"><h3>${esc(title)}</h3><p>${esc(msg)}</p></div>`;
}

// ---------- views ----------
route(/^\/$/, () => {
  setChrome({ title: 'Home', tab: 'home' });
  const videos = byKind('video');
  const prog = progress.all();
  const cont = Object.entries(prog).sort((a, b) => b[1].at - a[1].at).map(([id]) => lib.byId.get(id)).filter(Boolean).slice(0, 12);
  const recentVideos = [...videos].sort((a, b) => b.mtime - a.mtime).slice(0, 12);
  const albums = groupAlbums(byKind('audio')).sort((a, b) => b.mtime - a.mtime).slice(0, 12);
  const photos = byKind('image').sort((a, b) => b.mtime - a.mtime).slice(0, 18);

  if (!lib.items.length) {
    view.innerHTML = empty(lib.scanning ? 'Scanning your library…' : 'Nothing here yet',
      lib.scanning ? 'This can take a minute the first time. Pull down or reopen to refresh.'
        : 'Add folders to config.json on your server, then restart it.');
    if (lib.scanning) { const t = setTimeout(() => loadLibrary(true).then(render), 3000); return () => clearTimeout(t); }
    return;
  }
  let html = '';
  if (cont.length) html += `<div class="section"><div class="section-head"><h2>Continue watching</h2></div><div class="rail">${cont.map((i) => videoCard(i, { sub: `${fmtTime(prog[i.id].d - prog[i.id].t)} left` })).join('')}</div></div>`;
  if (recentVideos.length) html += `<div class="section"><div class="section-head"><h2>Recently added</h2><a href="#/videos">See all</a></div><div class="rail">${recentVideos.map((i) => videoCard(i)).join('')}</div></div>`;
  if (albums.length) html += `<div class="section"><div class="section-head"><h2>Music</h2><a href="#/music">See all</a></div><div class="rail">${albums.map(albumCard).join('')}</div></div>`;
  if (photos.length) html += `<div class="section"><div class="section-head"><h2>Recent photos</h2><a href="#/photos">See all</a></div><div class="photo-grid" id="homePhotos">${photos.map((p, n) => `<button data-n="${n}"><img loading="lazy" src="${thumbUrl(p)}" alt=""></button>`).join('')}</div></div>`;
  view.innerHTML = html;
  const hp = $('#homePhotos');
  if (hp) hp.onclick = (e) => { const b = e.target.closest('[data-n]'); if (b) lightbox.open(photos, Number(b.dataset.n)); };
});

route(/^\/videos$/, (_, params) => {
  setChrome({ title: 'Watch', tab: 'videos' });
  const videos = byKind('video');
  const movies = videos.filter((v) => !v.show);
  const shows = new Map();
  for (const v of videos.filter((v) => v.show)) {
    if (!shows.has(v.show)) shows.set(v.show, []);
    shows.get(v.show).push(v);
  }
  const tab = params.get('t') || (movies.length || !shows.size ? 'movies' : 'shows');
  const sort = store.get('hm_vsort', 'recent');
  const sorted = [...movies].sort(sort === 'az' ? (a, b) => numSort(a.title, b.title) : (a, b) => b.mtime - a.mtime);
  let body = '';
  if (tab === 'movies') {
    body = movies.length
      ? `<div class="segmented"><button data-sort="recent" class="${sort === 'recent' ? 'on' : ''}">Recently added</button><button data-sort="az" class="${sort === 'az' ? 'on' : ''}">A–Z</button></div>
         <div class="grid">${sorted.map((v) => videoCard(v)).join('')}</div>`
      : empty('No movies', 'Videos without an S01E01-style name show up here.');
  } else {
    const list = [...shows.entries()].sort((a, b) => numSort(a[0], b[0]));
    body = list.length
      ? `<div class="grid">${list.map(([name, eps]) => {
          const first = eps.find((e) => e.cover) || eps[0];
          const seasons = new Set(eps.map((e) => e.season)).size;
          return `<a class="card" href="#/show/${encodeURIComponent(name)}"><div class="art"><div class="ph">${ICON.video}</div><img loading="lazy" data-fallback src="${thumbUrl(first)}" alt=""></div>
            <div class="t">${esc(name)}</div><div class="s">${seasons} season${seasons > 1 ? 's' : ''} · ${eps.length} episodes</div></a>`;
        }).join('')}</div>`
      : empty('No TV shows', 'Name episodes like "Show/Season 1/S01E02.mkv" and they will be grouped here.');
  }
  view.innerHTML = `<div class="segmented" id="vtabs">
      <button data-t="movies" class="${tab === 'movies' ? 'on' : ''}">Movies · ${movies.length}</button>
      <button data-t="shows" class="${tab === 'shows' ? 'on' : ''}">TV Shows · ${shows.size}</button></div>${body}`;
  view.onclick = (e) => {
    const t = e.target.closest('[data-t]');
    if (t) history.replaceState(null, '', `#/videos?t=${t.dataset.t}`), render();
    const s = e.target.closest('[data-sort]');
    if (s) { store.set('hm_vsort', s.dataset.sort); render(); }
  };
  return () => (view.onclick = null);
});

route(/^\/show\/(.+)$/, ([name], params) => {
  setChrome({ title: name, tab: 'videos', back: true });
  const eps = byKind('video').filter((v) => v.show === name).sort((a, b) => a.season - b.season || a.episode - b.episode);
  const seasons = [...new Set(eps.map((e) => e.season))];
  const season = Number(params.get('s')) || seasons[0];
  const list = eps.filter((e) => e.season === season);
  // Next unwatched episode
  const prog = progress.all();
  const next = eps.find((e) => prog[e.id]) || eps[0];
  view.innerHTML = `
    <div class="btn-row" style="margin:8px 0 14px"><a class="btn primary" href="#/watch/${next.id}">${ICON.play} ${prog[next.id] ? 'Resume' : 'Play'} S${next.season}E${next.episode}</a></div>
    ${seasons.length > 1 ? `<div class="segmented">${seasons.map((s) => `<button data-s="${s}" class="${s === season ? 'on' : ''}">Season ${s}</button>`).join('')}</div>` : ''}
    <div class="grid">${list.map((v) => videoCard(v, { sub: `Episode ${v.episode}` })).join('')}</div>`;
  view.onclick = (e) => {
    const b = e.target.closest('[data-s]');
    if (b) history.replaceState(null, '', `#/show/${encodeURIComponent(name)}?s=${b.dataset.s}`), render();
  };
  return () => (view.onclick = null);
});

// Browsers natively play mp4/webm/mov(h264); mkv often works on Android Chrome but not iOS.
const PLAYABLE = new Set(['mp4', 'm4v', 'webm', 'mov', 'mkv', 'ogg']);

function srtToVtt(srt) {
  return 'WEBVTT\n\n' + srt.replace(/\r/g, '').replace(/(\d\d:\d\d:\d\d),(\d\d\d)/g, '$1.$2');
}

route(/^\/watch\/([0-9a-f]+)$/, ([id]) => {
  const v = lib.byId.get(id);
  if (!v) { view.innerHTML = empty('Not found', 'This video may have been moved.'); return; }
  setChrome({ title: v.show || 'Watch', tab: 'videos', back: true });
  if (player.audio && !player.audio.paused) player.toggle(); // pause music
  const p = progress.get(id);
  const maybeUnplayable = !PLAYABLE.has(v.ext);
  // Next episode, if any
  let nextEp = null;
  if (v.show) {
    const eps = byKind('video').filter((e) => e.show === v.show).sort((a, b) => a.season - b.season || a.episode - b.episode);
    nextEp = eps[eps.findIndex((e) => e.id === id) + 1] || null;
  }
  view.innerHTML = `
    <div class="player-wrap"><video id="vid" controls playsinline preload="metadata" poster="${thumbUrl(v)}" src="${mediaUrl(v)}"></video></div>
    ${maybeUnplayable ? `<div class="notice">.${esc(v.ext)} files often can't play in a browser. If it doesn't start, use “Open with…” (e.g. VLC) or download it.</div>` : ''}
    <div class="video-meta">
      <h2>${esc(v.show ? `S${v.season}E${v.episode} · ${v.title}` : v.title)}</h2>
      <p>${esc(v.name)} · ${fmtSize(v.size)} · added ${fmtDate(v.mtime)}</p>
    </div>
    <div class="btn-row">
      ${p ? `<button class="btn" id="restart">Start over</button>` : ''}
      <a class="btn" href="${mediaUrl(v)}" target="_blank" rel="noopener">Open with…</a>
      <a class="btn" href="${downloadUrl(v)}" download>${ICON.download} Download</a>
    </div>
    ${nextEp ? `<div class="section"><div class="section-head"><h2>Up next</h2></div><div class="rail">${videoCard(nextEp)}</div></div>` : ''}`;
  const vid = $('#vid');
  vid.addEventListener('error', () => toast("This video format isn't supported here. Try Download.", 4000));
  if (p) vid.addEventListener('loadedmetadata', () => { if (p.t < vid.duration - 5) vid.currentTime = p.t; }, { once: true });
  vid.play().catch(() => {});
  const restart = $('#restart');
  if (restart) restart.onclick = () => { vid.currentTime = 0; vid.play(); };

  // Subtitles (.srt is converted to WebVTT on the fly)
  const blobs = [];
  (v.subs || []).forEach(async (s, n) => {
    try {
      const r = await fetch(`/media/${encodeURIComponent(v.lib)}/${enc(s)}`);
      let text = await r.text();
      if (/\.srt$/i.test(s)) text = srtToVtt(text);
      const url = URL.createObjectURL(new Blob([text], { type: 'text/vtt' }));
      blobs.push(url);
      const tr = document.createElement('track');
      const lang = (s.match(/\.([a-z]{2,3})\.(srt|vtt)$/i) || [])[1] || '';
      Object.assign(tr, { kind: 'subtitles', src: url, label: lang ? lang.toUpperCase() : `Subtitles ${n + 1}`, srclang: lang || 'und' });
      vid.appendChild(tr);
    } catch {}
  });

  const save = () => { if (vid.duration) progress.save(id, vid.currentTime, vid.duration); };
  const iv = setInterval(save, 5000);
  vid.addEventListener('pause', save);
  vid.addEventListener('ended', () => {
    progress.save(id, vid.duration, vid.duration);
    if (nextEp) { toast(`Up next: ${nextEp.title}`); setTimeout(() => (location.hash = `#/watch/${nextEp.id}`), 1500); }
  });
  return () => { save(); clearInterval(iv); vid.pause(); vid.removeAttribute('src'); vid.load(); blobs.forEach(URL.revokeObjectURL); };
});

route(/^\/music$/, (_, params) => {
  setChrome({ title: 'Music', tab: 'music' });
  const tracks = byKind('audio');
  if (!tracks.length) { view.innerHTML = empty('No music', 'Add an audio library in config.json (Artist/Album/Track.mp3 works best).'); return; }
  const tab = params.get('t') || 'albums';
  const albums = groupAlbums(tracks).sort((a, b) => numSort(a.album, b.album));
  let body = '';
  if (tab === 'albums') body = `<div class="grid square">${albums.map(albumCard).join('')}</div>`;
  if (tab === 'artists') {
    const artists = new Map();
    for (const a of albums) { if (!artists.has(a.artist)) artists.set(a.artist, []); artists.get(a.artist).push(a); }
    body = `<ul class="list">${[...artists.entries()].sort((a, b) => numSort(a[0], b[0])).map(([name, al]) => {
      const c = al.find((a) => a.cover);
      return `<li><a class="row" href="#/artist/${encodeURIComponent(name)}"><span class="lead">${c ? `<img loading="lazy" data-fallback src="${thumbUrl(c.cover)}" alt="">` : ICON.audio}</span>
        <span class="body"><b>${esc(name)}</b><small>${al.length} album${al.length > 1 ? 's' : ''}</small></span></a></li>`;
    }).join('')}</ul>`;
  }
  let sortedTracks = [];
  if (tab === 'songs') {
    sortedTracks = [...tracks].sort((a, b) => numSort(a.title, b.title));
    body = `<div class="btn-row" style="margin-bottom:8px"><button class="btn primary" id="shuffleAll">${ICON.shuffle} Shuffle all</button></div>
      <ul class="list" id="songs">${sortedTracks.map((t, n) => trackRow(t, n, { showArt: true })).join('')}</ul>`;
  }
  view.innerHTML = `<div class="segmented">${['albums', 'artists', 'songs'].map((t) =>
    `<button data-t="${t}" class="${t === tab ? 'on' : ''}">${t[0].toUpperCase() + t.slice(1)}</button>`).join('')}</div>${body}`;
  view.onclick = (e) => {
    const t = e.target.closest('[data-t]');
    if (t) history.replaceState(null, '', `#/music?t=${t.dataset.t}`), render();
  };
  if (tab === 'songs') {
    bindTrackList($('#songs'), sortedTracks);
    $('#shuffleAll').onclick = () => player.playQueue(sortedTracks, 0, { shuffle: true });
  }
  return () => (view.onclick = null);
});

route(/^\/artist\/(.+)$/, ([name]) => {
  setChrome({ title: name, tab: 'music', back: true });
  const albums = groupAlbums(byKind('audio').filter((t) => t.artist === name)).sort((a, b) => numSort(a.album, b.album));
  const all = albums.flatMap((a) => a.tracks);
  view.innerHTML = `<div class="btn-row" style="margin:8px 0 18px">
      <button class="btn primary" id="play">${ICON.play} Play</button><button class="btn" id="shuf">${ICON.shuffle} Shuffle</button></div>
    <div class="grid square">${albums.map(albumCard).join('')}</div>`;
  $('#play').onclick = () => player.playQueue(all, 0, { shuffle: false });
  $('#shuf').onclick = () => player.playQueue(all, 0, { shuffle: true });
});

route(/^\/album\/(.+)$/, ([key]) => {
  const a = groupAlbums(byKind('audio')).find((x) => x.key === key);
  if (!a) { view.innerHTML = empty('Album not found', ''); return; }
  setChrome({ title: a.album, tab: 'music', back: true });
  const total = a.tracks.reduce((s, t) => s + t.size, 0);
  view.innerHTML = `
    <div class="hero"><div class="cover">${a.cover ? `<img src="${thumbUrl(a.cover)}" alt="">` : ICON.audio}</div>
      <div><h2>${esc(a.album)}</h2><p><a href="#/artist/${encodeURIComponent(a.artist)}">${esc(a.artist)}</a></p><p>${a.tracks.length} tracks · ${fmtSize(total)}</p></div></div>
    <div class="btn-row" style="margin-bottom:8px"><button class="btn primary" id="play">${ICON.play} Play</button><button class="btn" id="shuf">${ICON.shuffle} Shuffle</button></div>
    <ul class="list" id="tracks">${a.tracks.map((t, n) => trackRow(t, n)).join('')}</ul>`;
  bindTrackList($('#tracks'), a.tracks);
  $('#play').onclick = () => player.playQueue(a.tracks, 0, { shuffle: false });
  $('#shuf').onclick = () => player.playQueue(a.tracks, 0, { shuffle: true });
});

route(/^\/photos$/, (_, params) => {
  setChrome({ title: 'Photos', tab: 'photos' });
  const libs = lib.libraries.filter((l) => (l.counts.image || 0) > 0);
  const which = params.get('lib') || '';
  let photos = byKind('image').filter((p) => !which || p.lib === which).sort((a, b) => b.mtime - a.mtime);
  if (!photos.length) { view.innerHTML = empty('No photos', 'Add an image library in config.json on your server.'); return; }
  // Group by month; render in chunks so huge libraries stay smooth.
  const groups = [];
  for (const [n, p] of photos.entries()) {
    const label = new Date(p.mtime).toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
    if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
    groups[groups.length - 1].items.push(n);
  }
  view.innerHTML = `${libs.length > 1 ? `<div class="segmented"><button data-lib="" class="${!which ? 'on' : ''}">All</button>${libs.map((l) =>
    `<button data-lib="${esc(l.id)}" class="${which === l.id ? 'on' : ''}">${esc(l.name)}</button>`).join('')}</div>` : ''}<div id="pgroups"></div><div id="sentinel" style="height:1px"></div>`;
  const host = $('#pgroups');
  let gi = 0;
  const more = () => {
    let added = 0;
    while (gi < groups.length && added < 150) {
      const g = groups[gi++];
      host.insertAdjacentHTML('beforeend', `<div class="month">${esc(g.label)}</div><div class="photo-grid">${g.items.map((n) =>
        `<button data-n="${n}" aria-label="${esc(photos[n].name)}"><img loading="lazy" src="${thumbUrl(photos[n])}" alt=""></button>`).join('')}</div>`);
      added += g.items.length;
    }
  };
  more();
  const io = new IntersectionObserver((e) => { if (e[0].isIntersecting) more(); }, { rootMargin: '800px' });
  io.observe($('#sentinel'));
  view.onclick = (e) => {
    const b = e.target.closest('[data-n]');
    if (b) lightbox.open(photos, Number(b.dataset.n));
    const l = e.target.closest('[data-lib]');
    if (l) history.replaceState(null, '', `#/photos${l.dataset.lib ? `?lib=${l.dataset.lib}` : ''}`), render();
  };
  return () => { io.disconnect(); view.onclick = null; };
});

route(/^\/files$/, () => {
  setChrome({ title: 'Files', tab: 'files' });
  if (!lib.libraries.length) { view.innerHTML = empty('No libraries', 'Add folders to config.json on your server.'); return; }
  view.innerHTML = `<ul class="list">${lib.libraries.map((l) => {
    const c = l.counts; const parts = [];
    if (c.video) parts.push(`${c.video} videos`); if (c.audio) parts.push(`${c.audio} songs`); if (c.image) parts.push(`${c.image} photos`);
    return `<li><a class="row" href="#/browse/${encodeURIComponent(l.id)}"><span class="lead kind-folder">${ICON[{ video: 'video', audio: 'audio', image: 'image' }[l.type] || 'folder']}</span>
      <span class="body"><b>${esc(l.name)}</b><small>${parts.join(' · ') || 'Empty'}</small></span></a></li>`;
  }).join('')}</ul>`;
});

route(/^\/browse\/([^/]+)\/?(.*)$/, async ([libId, rel]) => {
  const L = lib.libraries.find((l) => l.id === libId);
  const data = await api(`/api/browse?lib=${encodeURIComponent(libId)}&path=${encodeURIComponent(rel)}`);
  const segs = data.path ? data.path.split('/') : [];
  setChrome({ title: segs.length ? segs[segs.length - 1] : (L ? L.name : 'Files'), tab: 'files', back: true });
  const crumbs = [`<a href="#/browse/${encodeURIComponent(libId)}">${esc(L ? L.name : libId)}</a>`];
  segs.forEach((s, n) => crumbs.push(n === segs.length - 1 ? `<span>${esc(s)}</span>` : `<a href="#/browse/${encodeURIComponent(libId)}/${enc(segs.slice(0, n + 1).join('/'))}">${esc(s)}</a>`));
  const audioHere = data.entries.filter((e) => e.kind === 'audio' && e.id).map((e) => lib.byId.get(e.id)).filter(Boolean);
  const imagesHere = data.entries.filter((e) => e.kind === 'image' && e.id).map((e) => lib.byId.get(e.id)).filter(Boolean);
  view.innerHTML = `<div class="crumbs">${crumbs.join(' / ')}</div>
    ${audioHere.length > 1 ? `<div class="btn-row" style="margin-bottom:6px"><button class="btn primary" id="playFolder">${ICON.play} Play folder</button></div>` : ''}
    ${data.entries.length ? `<ul class="list">${data.entries.map((e) => {
      const href = e.dir ? `#/browse/${encodeURIComponent(libId)}/${enc(e.path)}` : '';
      const lead = (e.kind === 'image' || e.kind === 'video') && e.id
        ? `<span class="lead"><img loading="lazy" data-fallback src="/thumb/${e.id}" alt=""></span>`
        : `<span class="lead ${e.dir ? 'kind-folder' : ''}">${ICON[e.kind] || ICON.other}</span>`;
      const inner = `${lead}<span class="body"><b>${esc(e.name)}</b><small>${e.dir ? 'Folder' : `${fmtSize(e.size)} · ${fmtDate(e.mtime)}`}</small></span>`;
      return `<li>${e.dir ? `<a class="row" href="${href}">${inner}</a>` : `<button class="row" data-file="${esc(e.path)}" data-kind="${e.kind}" data-id="${e.id || ''}">${inner}</button>`}</li>`;
    }).join('')}</ul>` : empty('Empty folder', '')}`;
  const pf = $('#playFolder');
  if (pf) pf.onclick = () => player.playQueue(audioHere, 0, { shuffle: false });
  view.onclick = (e) => {
    const b = e.target.closest('[data-file]');
    if (!b) return;
    const item = b.dataset.id && lib.byId.get(b.dataset.id);
    if (item && item.kind === 'video') location.hash = `#/watch/${item.id}`;
    else if (item && item.kind === 'audio') player.playQueue(audioHere, audioHere.indexOf(item));
    else if (item && item.kind === 'image') lightbox.open(imagesHere, imagesHere.indexOf(item));
    else window.open(`/media/${encodeURIComponent(libId)}/${enc(b.dataset.file)}`, '_blank', 'noopener');
  };
  return () => (view.onclick = null);
});

route(/^\/search$/, (_, params) => {
  setChrome({ title: 'Search', tab: '', back: true });
  view.innerHTML = `<label class="searchbox"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>
    <input id="q" type="search" placeholder="Movies, songs, artists, photos…" autocomplete="off" enterkeyhint="search" value="${esc(params.get('q') || '')}"></label><div id="results"></div>`;
  const input = $('#q');
  const out = $('#results');
  let songs = [];
  const run = () => {
    const q = input.value.trim().toLowerCase();
    history.replaceState(null, '', `#/search${q ? `?q=${encodeURIComponent(q)}` : ''}`);
    if (!q) { out.innerHTML = ''; return; }
    const terms = q.split(/\s+/);
    const hit = (i) => { const h = `${i.title} ${i.name} ${i.artist || ''} ${i.album || ''} ${i.show || ''}`.toLowerCase(); return terms.every((t) => h.includes(t)); };
    const vids = lib.items.filter((i) => i.kind === 'video' && hit(i)).slice(0, 24);
    songs = lib.items.filter((i) => i.kind === 'audio' && hit(i)).slice(0, 50);
    const albums = groupAlbums(byKind('audio')).filter((a) => terms.every((t) => `${a.album} ${a.artist}`.toLowerCase().includes(t))).slice(0, 12);
    const photos = lib.items.filter((i) => i.kind === 'image' && hit(i)).slice(0, 30);
    out.innerHTML = (!vids.length && !songs.length && !photos.length && !albums.length) ? empty('No results', `Nothing matches “${q}”.`) : `
      ${vids.length ? `<div class="section"><div class="section-head"><h2>Videos</h2></div><div class="rail">${vids.map((v) => videoCard(v)).join('')}</div></div>` : ''}
      ${albums.length ? `<div class="section"><div class="section-head"><h2>Albums</h2></div><div class="rail">${albums.map(albumCard).join('')}</div></div>` : ''}
      ${songs.length ? `<div class="section"><div class="section-head"><h2>Songs</h2></div><ul class="list" id="sres">${songs.map((t, n) => trackRow(t, n, { showArt: true })).join('')}</ul></div>` : ''}
      ${photos.length ? `<div class="section"><div class="section-head"><h2>Photos</h2></div><div class="photo-grid" id="pres">${photos.map((p, n) => `<button data-n="${n}"><img loading="lazy" src="${thumbUrl(p)}" alt=""></button>`).join('')}</div></div>` : ''}`;
    const sres = $('#sres'); if (sres) bindTrackList(sres, songs);
    const pres = $('#pres'); if (pres) pres.onclick = (e) => { const b = e.target.closest('[data-n]'); if (b) lightbox.open(photos, Number(b.dataset.n)); };
  };
  let t;
  input.addEventListener('input', () => { clearTimeout(t); t = setTimeout(run, 150); });
  run();
  setTimeout(() => input.focus(), 50);
});

route(/^\/settings$/, () => {
  setChrome({ title: 'Settings', tab: '', back: true });
  const n = lib.items.length;
  view.innerHTML = `<ul class="list settings">
    <li><div class="row"><span class="body"><b>Library</b><small>${n} items across ${lib.libraries.length} libraries</small></span></div></li>
    <li><button class="row" id="rescan"><span class="body"><b>Rescan library</b><small>Pick up new files now (also happens automatically)</small></span></button></li>
    <li><button class="row" id="clearProgress"><span class="body"><b>Clear watch history</b><small>Resets “Continue watching” on this phone</small></span></button></li>
    <li><button class="row" id="install" ${deferredInstall ? '' : 'hidden'}><span class="body"><b>Install app</b><small>Add Home Media to your home screen</small></span></button></li>
    <li><button class="row" id="logout"><span class="body"><b>Sign out</b></span></button></li>
  </ul>
  <p style="color:var(--muted);font-size:13px;margin-top:20px">To install on iPhone: tap Share → “Add to Home Screen”. On Android: browser menu → “Install app” / “Add to Home screen”.</p>`;
  $('#rescan').onclick = async () => { await api('/api/rescan', { method: 'POST' }); toast('Rescanning… new files will appear shortly'); setTimeout(() => loadLibrary(true), 4000); };
  $('#clearProgress').onclick = () => { store.set('hm_progress', {}); toast('Watch history cleared'); };
  $('#install').onclick = async () => { if (deferredInstall) { deferredInstall.prompt(); deferredInstall = null; } };
  $('#logout').onclick = async () => { await api('/api/logout', { method: 'POST' }); lib.items = null; showLogin(); };
});

// ---------- login ----------
function showLogin() {
  setChrome({ title: '', tab: '' });
  document.body.classList.add('logged-out');
  $('#tabbar').hidden = true;
  $('.topbar').hidden = true;
  view.innerHTML = `<form class="login" id="loginForm">
    <img class="logo" src="/icons/icon.svg" alt="">
    <h2>Home Media</h2><p>Enter your server password</p>
    <input type="password" id="pw" autocomplete="current-password" placeholder="Password" required>
    <button class="btn primary" type="submit">Sign in</button><div class="err" id="err"></div></form>`;
  $('#loginForm').onsubmit = async (e) => {
    e.preventDefault();
    try {
      await api('/api/login', { method: 'POST', body: JSON.stringify({ password: $('#pw').value }) });
      $('#tabbar').hidden = false; $('.topbar').hidden = false;
      document.body.classList.remove('logged-out');
      render();
    } catch (err) { $('#err').textContent = err.message; }
  };
}

// ---------- audio player ----------
const player = {
  audio: new Audio(),
  queue: [], order: [], pos: -1, current: null,
  shuffle: store.get('hm_shuffle', false), repeat: store.get('hm_repeat', false),

  playQueue(tracks, start = 0, { shuffle } = {}) {
    if (!tracks.length) return;
    if (shuffle !== undefined) { this.shuffle = shuffle; store.set('hm_shuffle', shuffle); }
    this.queue = tracks.slice();
    this.order = this.queue.map((_, n) => n);
    if (this.shuffle) {
      for (let n = this.order.length - 1; n > 0; n--) { const j = Math.floor(Math.random() * (n + 1)); [this.order[n], this.order[j]] = [this.order[j], this.order[n]]; }
      if (!shuffle) { this.order.splice(this.order.indexOf(start), 1); this.order.unshift(start); } // tapped track first
      this.pos = 0;
    } else this.pos = start;
    this.load();
  },
  load() {
    const t = this.queue[this.order[this.pos]];
    if (!t) return;
    this.current = t;
    this.audio.src = mediaUrl(t);
    this.audio.play().catch(() => {});
    this.updateUi();
    if ('mediaSession' in navigator) {
      navigator.mediaSession.metadata = new MediaMetadata({
        title: t.title, artist: t.artist, album: t.album,
        artwork: t.cover ? [{ src: new URL(thumbUrl(t), location.href).href, sizes: '480x480', type: 'image/jpeg' }] : [],
      });
    }
    store.set('hm_last', { queue: this.queue.map((q) => q.id), order: this.order, pos: this.pos });
  },
  next(auto = false) {
    if (this.pos < this.order.length - 1) { this.pos++; this.load(); }
    else if (this.repeat || !auto) { this.pos = 0; this.load(); }
  },
  prev() {
    if (this.audio.currentTime > 4 || this.pos === 0) { this.audio.currentTime = 0; return; }
    this.pos--; this.load();
  },
  toggle() { if (!this.current) return; this.audio.paused ? this.audio.play() : this.audio.pause(); },
  updateUi() {
    const t = this.current;
    document.body.classList.toggle('has-player', !!t);
    $('#miniPlayer').hidden = !t;
    if (!t) return;
    const art = t.cover ? thumbUrl(t) : '/icons/icon.svg';
    $('#mpArt').src = art; $('#npArt').src = art;
    $('#mpTitle').textContent = t.title; $('#npTitle').textContent = t.title;
    $('#mpSub').textContent = `${t.artist} · ${t.album}`; $('#npSub').textContent = `${t.artist} — ${t.album}`;
    this.updatePlayState();
    $('#npShuffle').classList.toggle('on', this.shuffle);
    $('#npRepeat').classList.toggle('on', this.repeat);
    document.querySelectorAll('[data-id].row').forEach((r) => r.classList.toggle('playing', r.dataset.id === t.id));
    const upNext = this.order.slice(this.pos + 1, this.pos + 51).map((n) => this.queue[n]);
    $('#npQueue').innerHTML = upNext.length ? upNext.map((q, n) => `<li><button class="row" data-qpos="${this.pos + 1 + n}"><span class="body"><b>${esc(q.title)}</b><small>${esc(q.artist)}</small></span></button></li>`).join('')
      : '<li style="color:var(--muted);font-size:14px">End of queue</li>';
  },
  updatePlayState() {
    const icon = this.audio.paused ? ICON.play : ICON.pause;
    $('#mpPlay').innerHTML = icon; $('#npPlay').innerHTML = icon;
  },
};

player.audio.preload = 'auto';
player.audio.addEventListener('play', () => player.updatePlayState());
player.audio.addEventListener('pause', () => player.updatePlayState());
player.audio.addEventListener('ended', () => player.next(true));
player.audio.addEventListener('error', () => { if (player.current) { toast(`Can't play ${player.current.name}`); setTimeout(() => player.next(true), 800); } });
player.audio.addEventListener('timeupdate', () => {
  const a = player.audio;
  const pct = a.duration ? a.currentTime / a.duration : 0;
  $('#mpBar').style.width = `${pct * 100}%`;
  if (!seeking) $('#npSeek').value = Math.round(pct * 1000);
  $('#npCur').textContent = fmtTime(a.currentTime);
  $('#npDur').textContent = fmtTime(a.duration);
  if ('mediaSession' in navigator && a.duration && navigator.mediaSession.setPositionState) {
    try { navigator.mediaSession.setPositionState({ duration: a.duration, position: a.currentTime, playbackRate: a.playbackRate }); } catch {}
  }
});
let seeking = false;
$('#npSeek').addEventListener('input', () => { seeking = true; $('#npCur').textContent = fmtTime(($('#npSeek').value / 1000) * player.audio.duration); });
$('#npSeek').addEventListener('change', () => { seeking = false; if (player.audio.duration) player.audio.currentTime = ($('#npSeek').value / 1000) * player.audio.duration; });
$('#mpPlay').onclick = $('#npPlay').onclick = () => player.toggle();
$('#mpNext').onclick = $('#npNext').onclick = () => player.next();
$('#npPrev').onclick = () => player.prev();
$('#mpOpen').onclick = () => { $('#nowPlaying').hidden = false; history.pushState({ sheet: 1 }, ''); };
$('#npClose').onclick = () => history.back();
$('#npShuffle').onclick = () => {
  player.shuffle = !player.shuffle; store.set('hm_shuffle', player.shuffle);
  const cur = player.order[player.pos];
  player.order = player.queue.map((_, n) => n);
  if (player.shuffle) {
    const rest = player.order.filter((n) => n !== cur).sort(() => Math.random() - 0.5);
    player.order = [cur, ...rest]; player.pos = 0;
  } else player.pos = cur;
  player.updateUi();
};
$('#npRepeat').onclick = () => { player.repeat = !player.repeat; store.set('hm_repeat', player.repeat); player.updateUi(); };
$('#npQueue').onclick = (e) => { const b = e.target.closest('[data-qpos]'); if (b) { player.pos = Number(b.dataset.qpos); player.load(); } };
if ('mediaSession' in navigator) {
  const ms = navigator.mediaSession;
  ms.setActionHandler('play', () => player.audio.play());
  ms.setActionHandler('pause', () => player.audio.pause());
  ms.setActionHandler('nexttrack', () => player.next());
  ms.setActionHandler('previoustrack', () => player.prev());
  try { ms.setActionHandler('seekto', (d) => { player.audio.currentTime = d.seekTime; }); } catch {}
}
// Close overlays with the phone's back gesture
window.addEventListener('popstate', () => {
  if (!$('#nowPlaying').hidden) $('#nowPlaying').hidden = true;
  if (!$('#lightbox').hidden) lightbox.close(true);
});

// ---------- photo lightbox ----------
const lightbox = {
  items: [], idx: 0,
  open(items, idx) {
    this.items = items; this.idx = idx;
    const track = $('#lbTrack');
    // Only render a window of slides around the current photo; refilled on scroll.
    this.base = Math.max(0, idx - 20);
    const slice = items.slice(this.base, idx + 21);
    track.innerHTML = slice.map((p, n) => `<figure data-i="${this.base + n}"><img ${Math.abs(this.base + n - idx) < 3 ? 'src' : 'data-src'}="${mediaUrl(p)}" alt="${esc(p.name)}" decoding="async"></figure>`).join('');
    $('#lightbox').hidden = false;
    document.body.style.overflow = 'hidden';
    track.scrollLeft = (idx - this.base) * track.clientWidth;
    this.update();
    history.pushState({ lb: 1 }, '');
  },
  update() {
    const p = this.items[this.idx];
    $('#lbCaption').textContent = `${this.idx + 1} / ${this.items.length} · ${fmtDate(p.mtime)}`;
    $('#lbDownload').href = downloadUrl(p);
    // Load neighbours
    document.querySelectorAll('#lbTrack figure').forEach((f) => {
      const i = Number(f.dataset.i); const img = f.firstElementChild;
      if (Math.abs(i - this.idx) <= 2 && img.dataset.src) { img.src = img.dataset.src; delete img.dataset.src; }
    });
  },
  close(fromPop) {
    $('#lightbox').hidden = true; $('#lbTrack').innerHTML = ''; document.body.style.overflow = '';
    if (!fromPop) history.back();
  },
};
$('#lbTrack').addEventListener('scroll', () => {
  const tr = $('#lbTrack');
  const i = lightbox.base + Math.round(tr.scrollLeft / tr.clientWidth);
  if (i !== lightbox.idx && lightbox.items[i]) { lightbox.idx = i; lightbox.update(); }
}, { passive: true });
$('#lbClose').onclick = () => lightbox.close();
document.addEventListener('keydown', (e) => {
  if ($('#lightbox').hidden) return;
  const tr = $('#lbTrack');
  if (e.key === 'ArrowRight') tr.scrollBy({ left: tr.clientWidth, behavior: 'smooth' });
  if (e.key === 'ArrowLeft') tr.scrollBy({ left: -tr.clientWidth, behavior: 'smooth' });
  if (e.key === 'Escape') lightbox.close();
});

// ---------- install / service worker ----------
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferredInstall = e; });
if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});

// ---------- boot ----------
(async () => {
  try {
    const s = await api('/api/status');
    if (!s.authed) return showLogin();
  } catch {
    view.innerHTML = empty("Can't reach your server", 'Check that you are on your home network (or VPN) and the server is running.');
    return;
  }
  // Restore last music queue (paused) so the mini player is there when you come back.
  loadLibrary().then(() => {
    const last = store.get('hm_last');
    if (last && !player.current) {
      const q = last.queue.map((id) => lib.byId.get(id)).filter(Boolean);
      if (q.length === last.queue.length) {
        player.queue = q; player.order = last.order; player.pos = last.pos;
        player.current = q[last.order[last.pos]];
        player.audio.src = mediaUrl(player.current);
        player.audio.preload = 'metadata';
        player.updateUi();
      }
    }
  }).catch(() => {});
  render();
})();

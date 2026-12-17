const APP_CACHE = 'previewer-shell-v1';
const APP_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './icon.svg'
];

const DB_NAME = '__web_previewer_storage_v1__';
const DB_VERSION = 1;
const STORE_FILES = 'files';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(APP_CACHE)
      .then((cache) => cache.addAll(APP_ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((k) => k !== APP_CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_FILES)) {
        db.createObjectStore(STORE_FILES, { keyPath: 'path' });
      }
      if (!db.objectStoreNames.contains('meta')) {
        db.createObjectStore('meta', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function getFileRecord(path) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_FILES, 'readonly');
    const req = tx.objectStore(STORE_FILES).get(path);
    req.onsuccess = () => { db.close(); resolve(req.result || null); };
    req.onerror = () => { db.close(); reject(req.error); };
  });
}

function normalizePath(raw) {
  const parts = raw.replace(/\\/g, '/').split('/');
  const stack = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') stack.pop();
    else stack.push(part);
  }
  return stack.join('/');
}

async function servePreview(request, url, previewPrefix) {
  let rawRel = url.pathname.slice(previewPrefix.length);
  try {
    rawRel = decodeURIComponent(rawRel);
  } catch (_) {}

  const isDirLike = rawRel === '' || rawRel.endsWith('/');
  let cleanPath = normalizePath(isDirLike ? rawRel + 'index.html' : rawRel);
  let record = await getFileRecord(cleanPath);

  if (!record && !isDirLike && cleanPath !== '') {
    const dirIndex = await getFileRecord(cleanPath + '/index.html');
    if (dirIndex) {
      return Response.redirect(url.pathname + '/' + url.search, 302);
    }
  }

  if (!record) {
    return new Response('Not Found: ' + cleanPath, {
      status: 404,
      headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }
    });
  }

  const data = record.data;
  const total = data.byteLength;
  const rangeHeader = request.headers.get('Range');

  if (rangeHeader) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
    if (match) {
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? Math.min(parseInt(match[2], 10), total - 1) : total - 1;
      if (start <= end && start < total) {
        const sliced = data.slice(start, end + 1);
        return new Response(sliced, {
          status: 206,
          headers: {
            'Content-Type': record.type,
            'Content-Range': `bytes ${start}-${end}/${total}`,
            'Content-Length': String(sliced.byteLength),
            'Accept-Ranges': 'bytes',
            'Cache-Control': 'no-store'
          }
        });
      }
      return new Response(null, {
        status: 416,
        headers: { 'Content-Range': `bytes */${total}` }
      });
    }
  }

  return new Response(data, {
    status: 200,
    headers: {
      'Content-Type': record.type,
      'Content-Length': String(total),
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store'
    }
  });
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  const scopeUrl = new URL(self.registration.scope);
  const previewPrefix = scopeUrl.pathname + '__preview__/';

  if (url.origin === scopeUrl.origin && url.pathname.startsWith(previewPrefix)) {
    event.respondWith(servePreview(event.request, url, previewPrefix));
    return;
  }

  if (event.request.method === 'GET' && url.origin === scopeUrl.origin) {
    event.respondWith(
      fetch(event.request)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(APP_CACHE).then((cache) => cache.put(event.request, copy));
          }
          return res;
        })
        .catch(() => caches.match(event.request))
    );
  }
});
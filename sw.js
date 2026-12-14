/* 홈 화면 앱(PWA)용 서비스 워커
   - 지도 화면(index.html): 항상 인터넷에서 최신본을 먼저 받고, 인터넷이 안 될 때만 저장본을 보여 준다.
   - 기름 가격(prices.json 등 .json), 지도 그림(타일), 주소 검색: 손대지 않는다 → 항상 최신.
   - 아이콘·앱 정보, 지도 도구(Leaflet)·글꼴: 저장해 두고 쓰면서 뒤에서 새로 받아 둔다.
   이 파일을 고치면 VERSION을 앱 버전(안내 탭의 버전)에 맞춰 올려 주세요. */
const VERSION = '0.13.1';
const SHELL = 'gasmap-shell-' + VERSION;
const ASSETS = 'gasmap-assets-' + VERSION;
const PRECACHE = ['./', 'manifest.json', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png'];
const CDN_HOSTS = ['unpkg.com', 'cdn.jsdelivr.net'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(SHELL).then(c => c.addAll(PRECACHE)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('gasmap-') && k !== SHELL && k !== ASSETS).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  const sameOrigin = url.origin === self.location.origin;

  // 지도 화면: 인터넷 먼저, 안 되면 저장본
  if (req.mode === 'navigate' || (sameOrigin && /\/(index\.html)?$/.test(url.pathname))) {
    e.respondWith(
      fetch(req, { cache: 'no-store' })
        .then(res => {
          if (res.ok) { const copy = res.clone(); caches.open(SHELL).then(c => c.put('./', copy)); }
          return res;
        })
        .catch(() => caches.match('./', { ignoreSearch: true }).then(r => r || caches.match(req)))
    );
    return;
  }

  // 기름 가격 같은 데이터 파일은 절대 저장하지 않는다
  if (url.pathname.endsWith('.json') && !url.pathname.endsWith('/manifest.json')) return;

  // 우리 사이트의 아이콘·앱 정보, 지도 도구·글꼴: 저장본을 쓰고 뒤에서 새로 받아 둔다
  const isOwnStatic = sameOrigin && (url.pathname.includes('/icons/') || url.pathname.endsWith('/manifest.json'));
  const isCdn = CDN_HOSTS.includes(url.hostname);
  if (isOwnStatic || isCdn) {
    e.respondWith(caches.open(isOwnStatic ? SHELL : ASSETS).then(async c => {
      const hit = await c.match(req);
      const net = fetch(req).then(res => { if (res.ok || res.type === 'opaque') c.put(req, res.clone()); return res; }).catch(() => hit);
      return hit || net;
    }));
  }
  // 그 밖(지도 타일, 주소 검색, 다른 사이트)은 그대로 인터넷으로 보낸다
});

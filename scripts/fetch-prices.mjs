// 오피넷 '반경 내 주유소' API로 대전 주유소의 휘발유·경유 가격을 받아 prices.json에 저장한다.
// GitHub Actions에서 실행되며, 인증키는 저장소 비밀값 OPINET_KEY에서 읽는다(파일에 남기지 않음).
// 하루 세 번(8:30·13:30·18:30) 자동 실행되고, 이 파일이 바뀌면 한 번 더 실행된다.
import fs from 'node:fs';
import proj4 from 'proj4';

const KEY = (process.env.OPINET_KEY || '').trim();
const kst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
// 실패 원인을 저장소에 남긴다(인증키는 지워서 기록)
function fail(msg, extra) {
  const scrub = t => String(t || '').split(KEY || '\u0000').join('***').slice(0, 900);
  fs.writeFileSync('prices-status.json', JSON.stringify({ at: kst(), ok: false, error: scrub(msg), detail: scrub(extra) }, null, 1));
  console.error('실패:', scrub(msg), scrub(extra));
  process.exit(1);
}
process.on('unhandledRejection', e => fail(e && e.message || e, e && e.stack));
const MOCK = process.env.OPINET_MOCK; // 시험용: 가짜 응답 파일
if (!KEY && !MOCK) fail('OPINET_KEY 비밀값이 비어 있어요');

const KATEC = '+proj=tmerc +lat_0=38 +lon_0=128 +k=0.9999 +x_0=400000 +y_0=600000 +ellps=bessel +units=m +no_defs +towgs84=-115.80,474.99,674.11,1.16,-2.31,-1.63,6.43';
const toK = (lat, lng) => proj4('WGS84', KATEC, [lng, lat]);
const PRODUCTS = ['B027', 'D047']; // 휘발유, 경유

// index.html 안의 주유소 데이터(앱과 같은 id 계산)
const html = fs.readFileSync('index.html', 'utf8');
const m = html.match(/<script id="station-data" type="application\/json">\s*([\s\S]*?)\s*<\/script>/);
const ds = JSON.parse(m[1]);
const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
const addrKey = a => norm(a).replace(/\s*\(.*\)$/, '').split(',')[0].trim();
const hashId = s => { let h = 2166136261; for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return 's' + (h >>> 0).toString(36); };
const ours = ds.stations.map(s => ({ id: hashId(addrKey(s.addr)), names: s.names, lat: s.lat, lng: s.lng, apx: !!s.apx }))
  .filter(s => s.lat && s.lng).map(s => { const [x, y] = toK(s.lat, s.lng); return { ...s, x, y }; });

// 대전을 덮는 격자(반경 5km 원, 간격 6.5km). 주유소가 근처에 없는 점은 건너뛴다.
const xs = ours.map(s => s.x), ys = ours.map(s => s.y);
const STEP = 6500, R = 5000, points = [];
for (let x = Math.min(...xs); x <= Math.max(...xs) + STEP / 2; x += STEP)
  for (let y = Math.min(...ys); y <= Math.max(...ys) + STEP / 2; y += STEP)
    if (ours.some(s => Math.hypot(s.x - x, s.y - y) < R + 300)) points.push([Math.round(x), Math.round(y)]);

let firstBody = '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function around(x, y, prodcd) {
  if (MOCK) return JSON.parse(fs.readFileSync(MOCK, 'utf8'))[prodcd].filter(o => Math.hypot(o.GIS_X_COOR - x, o.GIS_Y_COOR - y) <= R);
  const url = `https://www.opinet.co.kr/api/aroundAll.do?out=json&x=${x}&y=${y}&radius=${R}&sort=2&prodcd=${prodcd}&certkey=${encodeURIComponent(KEY)}&code=${encodeURIComponent(KEY)}`;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 ontong-gasmap' } });
      const text = await r.text();
      if (!firstBody) firstBody = text;
      if (!r.ok) throw Object.assign(new Error('HTTP ' + r.status), { body: text });
      let j; try { j = JSON.parse(text); } catch { throw Object.assign(new Error('JSON이 아닌 응답'), { body: text }); }
      return (j.RESULT && j.RESULT.OIL) || [];
    } catch (e) { if (i === 2) fail(`오피넷 호출 실패(${prodcd}): ${e.message}${e.cause ? ' / ' + e.cause.code : ''}`, e.body); await sleep(2000); }
  }
}

// 오피넷 주유소 모으기
const op = new Map(); // UNI_ID -> {name, x, y, B027, D047}
let calls = 0;
for (const prodcd of PRODUCTS) for (const [x, y] of points) {
  const list = await around(x, y, prodcd); calls++;
  for (const o of list) {
    const id = o.UNI_ID; if (!id) continue;
    const e = op.get(id) || { name: o.OS_NM, x: +o.GIS_X_COOR, y: +o.GIS_Y_COOR };
    const p = Math.round(+o.PRICE); if (p > 0) e[prodcd] = p;
    op.set(id, e);
  }
  if (!MOCK) await sleep(300);
}
if (!op.size) {
  // 인증키가 맞는지 따로 확인: 전국 평균 가격 API를 여러 방식으로 불러 비교
  const squash = t => String(t).replace(/\s+/g, '');
  const tryGet = async (label, u) => { try { const r = await fetch(u, { headers: { 'User-Agent': 'Mozilla/5.0 ontong-gasmap' } }); return `${label}: HTTP ${r.status} ${squash(await r.text()).slice(0, 90)}`; } catch (e) { return `${label}: 실패 ${e.message}`; } };
  const k = encodeURIComponent(KEY);
  const avg = [
    await tryGet('certkey', `https://www.opinet.co.kr/api/avgAllPrice.do?out=json&certkey=${k}`),
    await tryGet('code', `https://www.opinet.co.kr/api/avgAllPrice.do?out=json&code=${k}`),
    await tryGet('http', `http://www.opinet.co.kr/api/avgAllPrice.do?out=json&certkey=${k}&code=${k}`),
    await tryGet('틀린키', `https://www.opinet.co.kr/api/avgAllPrice.do?out=json&certkey=WRONG0000&code=WRONG0000`),
    await tryGet('실행위치', 'https://ipinfo.io/country'),
  ].join(' | ');
  fail('오피넷에서 받은 주유소가 0곳이에요', `호출 ${calls}번 | 첫 응답: ${firstBody.replace(/\s+/g, '').slice(0, 90)} | ${avg} | 첫 좌표: ${points[0]}`);
}

// 짝 맞추기: 가까운 곳 중 이름이 겹치면 우선, 아니면 아주 가까운 곳(대략 위치는 넓게)
const clean = s => norm(s).replace(/\(주\)|㈜|주식회사|\(유\)|유한회사|주유소|셀프|직영|에너지|SK|GS|S-OIL|에쓰오일|현대오일뱅크|오일뱅크|칼텍스|지에스|에스케이|알뜰|농협|NH|대전|네트웍스|정유|석유|유통|상사|엘지|LG|HD|현대|케이케이|KK|스테이션|[()\s\-·.]/gi, '');
const bigrams = s => { const t = clean(s); const b = new Set(); for (let i = 0; i < t.length - 1; i++) b.add(t.slice(i, i + 2)); if (t.length === 1) b.add(t); return b; };
const sim = (a, b) => { const A = bigrams(a), B = bigrams(b); if (!A.size || !B.size) return 0; let n = 0; for (const g of A) if (B.has(g)) n++; return n / Math.min(A.size, B.size); };
const dice = (a, b) => { const A = bigrams(a), B = bigrams(b); if (!A.size || !B.size) return 0; let n = 0; for (const g of A) if (B.has(g)) n++; return 2 * n / (A.size + B.size); };
const opList = [...op.entries()].map(([uni, e]) => ({ uni, ...e }));
const pairs = [];
// 이름 정리 규칙으로는 짝이 안 맞지만 같은 곳으로 확인한 주유소(우리 id → 오피넷 UNI_ID, 2026-12-14 전체 점검)
const FIXED = {
  sqwyxsw: 'A0013807',  // 현대셀프주유소(서구 변동로114)
  suo63cf: 'A0003125',  // 옥계주유소(중구 대종로103)
  s1gutzzz: 'A0000652', // 씨제이대한통운(주)대전주유 = CJ대한통운㈜ 대전지사주유소(대덕구 신탄진로1)
  scs5o2o: 'A0016827'   // 케이피에스 서대전아이씨 롯데마트 주유소(유성구 유성대로26-37)
};
for (const [sid, uni] of Object.entries(FIXED)) {
  const s = ours.find(x => x.id === sid), o = opList.find(x => x.uni === uni);
  if (s && o) pairs.push({ s, o, score: 1e9, d: 0, n: 1 });
}
for (const s of ours) for (const o of opList) {
  const d = Math.hypot(s.x - o.x, s.y - o.y);
  const n = Math.max(...s.names.map(nm => sim(nm, o.name)));   // 한쪽 이름이 다른 쪽에 들어 있는 정도
  const t = Math.max(...s.names.map(nm => dice(nm, o.name)));  // 두 이름이 서로 얼마나 같은지
  // 우리 좌표는 주소로 찾은 거라 수 km 어긋난 곳도 있어서, 이름이 거의 같으면 멀리까지 허용
  const lim = (t >= 0.8 ? 6000 : n >= 0.99 ? 3500 : n >= 0.75 ? 2000 : n >= 0.5 ? 1200 : 80) + (s.apx ? 1500 : 0);
  if (d > lim) continue;
  let score = -1;
  if (n >= 0.5) score = 100 + t * 100 - d / 100;       // 이름이 맞음
  else score = 50 - d / 10;                             // 이름은 다르지만 거의 같은 자리
  if (score > 0) pairs.push({ s, o, score, d, n });
}
pairs.sort((a, b) => b.score - a.score);
const usedS = new Set(), usedO = new Set(), out = {};
for (const p of pairs) {
  if (usedS.has(p.s.id) || usedO.has(p.o.uni)) continue;
  usedS.add(p.s.id); usedO.add(p.o.uni);
  const r = { uni: p.o.uni, nm: p.o.name };
  if (p.o.B027) r.g = p.o.B027;
  if (p.o.D047) r.d = p.o.D047;
  out[p.s.id] = r;
}

const now = kst(); // 한국 시간
const result = { updatedAt: now, source: '오피넷(한국석유공사)', matched: Object.keys(out).length, total: ds.stations.length, prices: out };
fs.writeFileSync('prices.json', JSON.stringify(result));
fs.writeFileSync('prices-status.json', JSON.stringify({ at: now, ok: true, calls, opinet: op.size, matched: result.matched, total: result.total }, null, 1));
fs.writeFileSync('opinet-stations.json', JSON.stringify(opList.map(o => ({ uni: o.uni, nm: o.name, x: Math.round(o.x), y: Math.round(o.y) }))));
console.log(`호출 ${calls}번 · 오피넷 주유소 ${op.size}곳 · 짝 맞춤 ${result.matched}/${result.total}곳 · ${now}`);


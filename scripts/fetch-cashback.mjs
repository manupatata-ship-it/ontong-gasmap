// 대전사랑카드(온통대전) 공식 가맹점 검색 페이지에서 '캐시백 안 되는 곳'(연매출 30억 초과) 목록을 받아
// 우리 지도 주유소 중 어디가 해당하는지 골라 cashback-excluded.json에 저장한다.
// GitHub Actions에서 매일 한 번 실행된다. 못 받은 날엔 cashback-excluded.json을 건드리지 않아(전날 목록 그대로)
// 실패 이유만 cashback-status.json에 남긴다.
//
// 판정 규칙(애매하면 숨기지 않는다):
//  - 공식 목록의 업종이 '주유소'인 곳만 본다(LPG 충전소는 우리 지도에 없음).
//  - 도로명 주소(괄호·쉼표 뒤 빼고)가 우리 주유소와 같고, 회사 표기(주식회사 등)·정유사 이름·'직영'을 뺀 상호가
//    같거나 한쪽이 다른 쪽을 포함하면 → 그 주유소를 숨긴다.
//  - 주소만 같고 상호가 다르면 → 숨기지 않고 'check' 목록에 남긴다(사람이 확인).
import fs from 'node:fs';

const kst = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
const OUT = 'cashback-excluded.json', STATUS = 'cashback-status.json';
function fail(msg) {
  fs.writeFileSync(STATUS, JSON.stringify({ at: kst(), ok: false, error: String(msg).slice(0, 600), note: '목록을 못 받아서 전날 목록을 그대로 써요' }, null, 1) + '\n');
  console.error('실패:', msg);
  process.exit(0); // 실패 기록은 저장되게 0으로 끝낸다
}
process.on('unhandledRejection', e => fail(e && e.message || e));

// 공식 페이지 주소. 매년 4월 1일 등급이 다시 정해지면 날짜 폴더가 바뀔 수 있어서 올해·작년 3월 31일 폴더를 차례로 시도한다.
const BASE = 'https://cdn.nmcs.co.kr/zdata/merchant/';
const PAGE = 'daejeon_market_list.html';
function candidates() {
  const now = new Date(Date.now() + 9 * 3600e3), y = now.getUTCFullYear();
  const list = [];
  if (now.getUTCMonth() >= 3) list.push(`${y}0331`);
  list.push(`${y - 1}0331`, '20260331');
  return [...new Set(list)];
}
const MOCK = process.env.CASHBACK_MOCK; // 시험용: 저장해 둔 페이지 파일

async function getPage() {
  if (MOCK) return { html: fs.readFileSync(MOCK, 'utf8'), url: BASE + '20260331/' + PAGE, folder: '20260331' };
  const errs = [];
  for (const folder of candidates()) {
    const url = BASE + folder + '/' + PAGE;
    for (let i = 0; i < 3; i++) {
      try {
        const r = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0 ontong-gasmap' } });
        if (r.status === 404) { errs.push(`${folder}: 404`); break; }
        if (!r.ok) throw new Error('HTTP ' + r.status);
        return { html: await r.text(), url, folder };
      } catch (e) { if (i === 2) errs.push(`${folder}: ${e.message}`); else await new Promise(r => setTimeout(r, 3000)); }
    }
  }
  fail('공식 페이지를 못 받았어요: ' + errs.join(', '));
}

const { html: page, url, folder } = await getPage();
const m = page.match(/MERCHANT_DATA\s*=\s*(\[[\s\S]*?\]);/);
if (!m) fail('페이지 안에서 가맹점 목록(MERCHANT_DATA)을 못 찾았어요. 페이지 모양이 바뀌었을 수 있어요.');
let all; try { all = JSON.parse(m[1]); } catch (e) { fail('가맹점 목록을 읽지 못했어요: ' + e.message); }
const official = all.filter(o => o && o.category === '주유소');
if (official.length < 30) fail(`주유소가 ${official.length}곳뿐이라 이상해요. 전날 목록을 그대로 써요.`);

// 우리 주유소(앱과 같은 id 계산)
const html = fs.readFileSync('index.html', 'utf8');
const ds = JSON.parse(html.match(/<script id="station-data" type="application\/json">\s*([\s\S]*?)\s*<\/script>/)[1]);
const norm = s => String(s || '').replace(/\s+/g, ' ').trim();
const addrKey = a => norm(a).replace(/\s*\(.*\)$/, '').split(',')[0].trim();
const hashId = s => { let h = 2166136261; for (const c of s) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619); } return 's' + (h >>> 0).toString(36); };
const road = a => addrKey(a).replace(/\s+/g, '');
// 가맹점 이름은 글자 그대로 비교한다(띄어쓰기와 ㈜·주식회사 표기만 맞춤).
// '(주)탄방주유소'와 '탄방주유소'처럼 같은 자리라도 이름이 다르면 다른 사업자(새 가맹점)일 수 있어 숨기지 않는다.
const raw = n => norm(n).replace(/㈜/g, '(주)').replace(/주식회사\s*/g, '(주)').replace(/\s+/g, '').toLowerCase();
const ours = ds.stations.map(s => ({ id: hashId(addrKey(s.addr)), addr: norm(s.addr), names: s.names, road: road(s.addr), raws: s.names.map(raw) }));

// 목록에 옛 가맹점 이름이 있지만 지금 운영자(오피넷 현재 이름)가 다른 사업자라 숨기지 않는 주소(도로명, 띄어쓰기 없이).
// 2026-12-14 전체 점검에서 확인, 사용자 승인.
const OPERATOR_CHANGED = [
  '대전대덕구동서대로1811', // 목록 '대덕주유소' / 지금 대양석유㈜ 대덕주유소
  '대전대덕구동서대로1787', // 목록 '(주)메이저플러스' / 지금 대전IC주유소 삼승유화㈜직영1호점
  '대전유성구현충원로201',  // 목록 '계림주유소' / 지금 필승주유소
  '대전서구계룡로202',      // 목록 '현대오일뱅크(주)직영 만년교셀프' / 지금 (주)동건에너지 만년교셀프주유소
  '대전중구문화로97',       // 목록 '동건셀프주유소' / 지금 동성셀프주유소
  '대전서구동서대로1081'    // 목록 '황금주유소' / 지금 대양석유㈜ 내동주유소
];
// 공개 목록(3월 31일 기준)에는 없지만 대전사랑카드 앱에서 '캐시백 미제공'으로 확인된 주소(도로명, 띄어쓰기 없이).
// 앱이 공개 목록보다 새 정보를 보여 줄 수 있어서, 앱으로 확인한 곳은 여기에 주소로 넣어 매일 갱신에도 숨긴다.
const APP_CONFIRMED_NO_CASHBACK = [
  '대전유성구가정북로163' // 신성주유소: 2026-12-15 사용자가 앱에서 '캐시백 미제공' 확인
];
const hidden = {}, check = [];
for (const s of ours) if (APP_CONFIRMED_NO_CASHBACK.includes(s.road)) hidden[s.id] = { name: s.names[0], official: ['앱 확인: 캐시백 미제공'] };
for (const o of official) {
  const on = raw(o.name), at = ours.filter(s => s.road === road(o.address));
  const hit = at.filter(s => s.raws.includes(on) && !OPERATOR_CHANGED.includes(s.road));
  for (const s of hit) (hidden[s.id] ||= { name: s.names[0], official: [] }).official.includes(o.name) || hidden[s.id].official.push(o.name);
  if (!hit.length && at.length) check.push({ official: o.name, address: norm(o.address), ours: at.map(s => ({ id: s.id, names: s.names })) });
}
// 이미 숨긴 주유소에 대한 '확인 필요'는 뺀다
const checkLeft = check.filter(c => c.ours.some(s => !hidden[s.id]));

const out = {
  updatedAt: kst(),
  source: url,
  listFolder: folder,
  officialStations: official.length,
  count: Object.keys(hidden).length,
  ids: Object.keys(hidden).sort(),
  detail: hidden,
  check: checkLeft
};
const prev = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : null;
// 내용이 같으면 시각만 바꿔 커밋이 매일 쌓이지 않게 파일을 그대로 둔다
if (!prev || JSON.stringify(prev.ids) !== JSON.stringify(out.ids) || JSON.stringify(prev.check) !== JSON.stringify(out.check) || prev.source !== out.source)
  fs.writeFileSync(OUT, JSON.stringify(out, null, 1) + '\n');
fs.writeFileSync(STATUS, JSON.stringify({ at: kst(), ok: true, source: url, officialStations: official.length, hidden: out.count, check: checkLeft.length }, null, 1) + '\n');
console.log(`공식 목록 주유소 ${official.length}곳 → 우리 지도에서 숨길 곳 ${out.count}곳, 확인 필요 ${checkLeft.length}곳`);

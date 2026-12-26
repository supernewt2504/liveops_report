// 자체 게임 지표(DAU·NU·PU·매출·MAU·월 누적) — 구글 시트 탭을 Sheets API(읽기 전용)로 읽는다. 공개 CSV 게시 안 씀.
//   GOOGLE_SERVICE_ACCOUNT_JSON : 서비스 계정 키(드라이브 백업과 동일). 시트를 이 계정에 '보기 전용'으로 공유해야 읽힘.
// 탭 열: 날짜, 구분(전체/GO/ON/AP), DAU, NU, PU, 매출, MAU, 월NU누적, 월매출누적, 집계시각
import { JWT } from 'google-auth-library';

export const gameKpiEnabled = () => !!process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
const MKEY = { '전체': 'total', 'GO': 'google', 'ON': 'onestore', 'AP': 'apple' };
const num = v => { if (v == null || v === '') return null; const n = Number(String(v).replace(/[,₩\s]/g, '')); return Number.isFinite(n) ? n : null; };

export async function fetchGameKpi({ id, tab }) {
  const key = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '{}');
  const jwt = new JWT({ email: key.client_email, key: key.private_key, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] });
  await jwt.authorize();
  const range = encodeURIComponent(`'${tab}'!A:J`);
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${range}?valueRenderOption=UNFORMATTED_VALUE`, { headers: { Authorization: `Bearer ${jwt.credentials.access_token}` } });
  if (!r.ok) throw new Error(`sheets ${r.status}: ${(await r.text()).slice(0, 160)}`);
  const rows = (await r.json()).values || [];
  const byDate = {};
  for (const row of rows.slice(1)) {
    const [date, kind, dau, nu, pu, rev, mau, nuCum, revCum, at] = row;
    const m = MKEY[String(kind || '').trim()]; if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || '')) || !m) continue;
    (byDate[date] ??= {})[m] = { dau: num(dau), nu: num(nu), pu: num(pu), rev: num(rev), mau: num(mau), nuCum: num(nuCum), revCum: num(revCum), at: at || null };
  }
  const dates = Object.keys(byDate).sort();
  if (!dates.length) return null;
  const date = dates[dates.length - 1];
  return { date, ...byDate[date], fetchedAt: new Date().toISOString() };   // {date,total,google,onestore,apple}
}

// 광고 지표 탭(데이터분석 팀장 작성): A~K = 날짜|매체|광고비|누적광고비|전환|CPI|매출|일ROAS|누적ROAS|상태|집계시각.
//   '전체' 줄만 사용. 광고비 VAT 별도·원 단위, ROAS는 % 값(73.2=73.2%). 기준일(기본: 마지막 날짜)에 맞는 줄을 돌려준다.
export async function fetchAdKpi({ id, adTab }, wantDate) {
  if (!adTab) return null;
  const key = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '{}');
  const jwt = new JWT({ email: key.client_email, key: key.private_key, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] });
  await jwt.authorize();
  const range = encodeURIComponent(`'${adTab}'!A:K`);
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${range}?valueRenderOption=UNFORMATTED_VALUE`, { headers: { Authorization: `Bearer ${jwt.credentials.access_token}` } });
  if (!r.ok) throw new Error(`sheets(ad) ${r.status}: ${(await r.text()).slice(0, 160)}`);
  const rows = (await r.json()).values || [];
  const by = {};
  for (const row of rows.slice(1)) {
    const [date, media, cost, cumCost, conv, cpi, rev, roas, cumRoas, status, at] = row;
    if (String(media || '').trim() !== '전체' || !/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) continue;
    by[date] = { date, dayCost: num(cost), cumCost: num(cumCost), installs: num(conv), cpi: num(cpi), rev: num(rev), dayRoas: num(roas), cumRoas: num(cumRoas), status: String(status || '').trim() || null, at: at || null };
  }
  const dates = Object.keys(by).sort(); if (!dates.length) return null;
  return by[wantDate] || by[dates[dates.length - 1]];
}

// 유저 단톡(카카오 오픈채팅) 탭: A~I = 날짜|단톡(1번/2번/요약)|방 이름|인원|신규|대화 수|참여 유저 수|요약(줄바꿈, 최대 5줄)|집계시각. 최근 14일치.
export async function fetchTalk({ id, talkTab }) {
  if (!talkTab) return null;
  const key = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '{}');
  const jwt = new JWT({ email: key.client_email, key: key.private_key, scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly'] });
  await jwt.authorize();
  const range = encodeURIComponent(`'${talkTab}'!A:I`);
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${id}/values/${range}?valueRenderOption=UNFORMATTED_VALUE`, { headers: { Authorization: `Bearer ${jwt.credentials.access_token}` } });
  if (!r.ok) throw new Error(`sheets(talk) ${r.status}: ${(await r.text()).slice(0, 160)}`);
  return parseTalk(((await r.json()).values || []).slice(1));
}
export function parseTalk(rows) {
  const by = {};
  for (const [date, no, name, members, joined, msgs, users, lines] of rows) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date || ''))) continue;
    const d = (by[date] ??= { rooms: [], lines: [] });
    if (no === '요약') d.lines = String(lines || '').split('\n').map(x => x.replace(/^-\s*/, '').trim()).filter(Boolean).slice(0, 5);
    else d.rooms.push({ no: String(no || ''), name: String(name || ''), members: num(members), joined: num(joined), msgs: num(msgs), users: num(users) });
  }
  const keep = Object.keys(by).sort().slice(-14);
  return keep.length ? Object.fromEntries(keep.map(d => [d, by[d]])) : null;
}

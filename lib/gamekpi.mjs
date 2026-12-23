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

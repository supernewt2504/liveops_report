// 광고 웹 리포트 서버 모듈 (로컬 초안 — 아직 game-ops에 넣지 않음)
//  - GET  /robots.txt                  전체 Disallow
//  - GET  /<ADS_SLUG>                  광고 리포트(저장된 하루 단위 JSON을 요청 때 그려서 응답)
//  - POST /admin/ads-upload            JSON 업로드(헤더 x-ads-token = ADS_UPLOAD_TOKEN, 운영 관리 토큰과 별개)
// server.mjs에서 `app.get('/:key', …)` 보다 먼저 mountAds(app, {...}) 호출.
import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { readFileSync, readdirSync, writeFileSync, mkdirSync, renameSync, existsSync } from 'node:fs';

// 메일(파이썬 %.1f)과 같은 반올림: 정확히 절반(이진수로 딱 떨어지는 값)이면 짝수 쪽, 아니면 toFixed
const P = v => { if (v == null) return null; const x = v * 100, e = x.toFixed(40).replace(/0+$/, '');
  if (/\.\d5$/.test(e)) { const f = Math.floor(x * 10); return (f % 2 === 0 ? f : f + 1) / 10; } return Number(x.toFixed(1)); };
const I = v => (v == null ? null : Math.round(v));
const pc = (a, b) => (!b ? null : Math.round((a / b - 1) * 100));
const md = d => String(d).slice(5);
const row = (x, key) => ({ name: x[key], cost: x.cost, installs: I(x.installs), cpi: x.cpi, pay: I(x.purchases), rev: x.revenue, roas: P(x.roas) });

// ads_daily_v1 → 화면용 (표기 변환만, 지표 재계산 없음. 전일 대비 %만 화면 표기용)
export function convert(s) {
  const y = s.summary.yesterday, p = s.summary.prev_day, t = s.total, im = s.images_total;
  const cre = (x, net) => {
    const r = { name: x.name, cost: x.total.cost, installs: I(x.total.installs), cpi: x.total.cpi, pay: I(x.total.purchases), rev: x.total.revenue, roas: P(x.total.roas),
      yCost: x.yesterday.cost, verdict: x.judge, basis: x.judge_note };
    if (net) { const bn = x.by_network || {};
      for (const [k, a] of [['유튜브', 'yt'], ['디스플레이', 'dp'], ['검색', 'se']]) r[a] = bn[k] ? { cost: bn[k].cost, roas: P(bn[k].roas) } : null; }
    return r; };
  return {
    date: s.day, campaign: s.campaign, dailyBudget: s.daily_budget, startedAt: s.start, queriedAt: String(s.generated_at).slice(5),
    summary: { cost: y.cost, rev: y.revenue, roas: P(y.roas), installs: I(y.installs), cpi: y.cpi,
      vs: { cost: pc(y.cost, p.cost), rev: pc(y.revenue, p.revenue), installs: pc(y.installs, p.installs), roasPrev: P(p.roas), roas: P(y.roas) }, todo: s.summary.look || [] },
    daily: s.daily.map(r => ({ ...row(r, 'date'), d: md(r.date), clicks: r.clicks, pending: !!r.partial })),
    total: { cost: t.cost, installs: I(t.installs), cpi: t.cpi, pay: I(t.purchases), rev: t.revenue, roas: P(t.roas), clicks: t.clicks },
    growth: s.roas_growth.map(g => ({ d: md(g.click_date), ...Object.fromEntries(['D0', 'D1', 'D2', 'D3', 'D4', 'D5'].map(k => [k, P(g[k])])) })),
    placement: s.by_network.map(x => row(x, 'network')), adgroup: s.by_ad_group.map(x => row(x, 'ad_group')),
    hourly: s.by_hour.map(x => ({ h: String(x.hour).padStart(2, '0') + '시', cost: x.cost, installs: I(x.installs), rev: x.revenue, cum: P(x.budget_used) })),
    videos: s.videos.filter(x => x.enabled !== false).map(x => cre(x, true)),
    texts: s.texts.filter(x => x.enabled !== false).map(x => cre(x, false)),
    lengths: s.video_length.map(x => row(x, 'length')),
    criteria: s.judge_rule || '',
    note: '소재별 결제·매출은 한 광고의 여러 소재에 함께 잡혀 합이 캠페인 합계보다 클 수 있음' + (im ? ` · 이미지 소재 합계 비용 ₩${im.cost.toLocaleString('en-US')}·설치 ${I(im.installs)}·매출 ₩${im.revenue.toLocaleString('en-US')}·ROAS ${P(im.roas)}%` : ''),
    blanks: Object.fromEntries(Object.entries(s.blank_reasons || {}).map(([k, v]) => [k, String(v).replace('구글애즈 API에 ', '').replace('API에 ', '')])),
  };
}

const okSchema = s => s && s.schema === 'ads_daily_v1' && /^\d{4}-\d\d-\d\d$/.test(s.day || '') &&
  s.summary?.yesterday && s.summary?.prev_day && Array.isArray(s.daily) && Array.isArray(s.videos) && Array.isArray(s.texts) &&
  Array.isArray(s.by_hour) && Array.isArray(s.by_network) && Array.isArray(s.by_ad_group) && Array.isArray(s.roas_growth) && Array.isArray(s.video_length) && s.total;

export function mountAds(app, { dataDir, slug, uploadToken, templatePath }) {
  if (!slug || slug.length < 32) { console.warn('⚠ ADS_SLUG 없음/32자 미만 — 광고 리포트 비활성'); return; }
  const dir = path.join(dataDir, 'ads');
  mkdirSync(dir, { recursive: true });
  const tpl = () => readFileSync(templatePath, 'utf8');
  const eq = (a, b) => { const x = Buffer.from(String(a || '')), z = Buffer.from(String(b || '')); return x.length === z.length && x.length > 0 && crypto.timingSafeEqual(x, z); };

  app.get('/robots.txt', (req, res) => res.type('text/plain').send('User-agent: *\nDisallow: /\n'));

  app.post('/admin/ads-upload', express.json({ limit: '2mb' }), (req, res) => {
    if (!uploadToken || !eq(req.get('x-ads-token'), uploadToken)) return res.status(401).json({ error: 'unauthorized' });
    const s = req.body;
    if (!okSchema(s)) return res.status(400).json({ error: 'schema' });
    try { convert(s); } catch (e) { return res.status(400).json({ error: 'convert: ' + e.message }); }
    const tmp = path.join(dir, `.${s.day}.tmp`);
    writeFileSync(tmp, JSON.stringify(s));
    renameSync(tmp, path.join(dir, `${s.day}.json`));
    res.json({ ok: true, day: s.day });
  });

  app.get('/' + slug, (req, res) => {
    const data = {};
    for (const f of readdirSync(dir).filter(f => /^\d{4}-\d\d-\d\d\.json$/.test(f))) {
      try { data[f.slice(0, 10)] = convert(JSON.parse(readFileSync(path.join(dir, f), 'utf8'))); } catch (e) { console.error('ads json 오류', f, e.message); }
    }
    if (!Object.keys(data).length) return res.status(503).send('아직 리포트가 준비되지 않았습니다.');
    const json = JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028|\u2029/g, '');
    res.set({ 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex, nofollow, noarchive', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
    res.type('html').send(tpl().replace('/*DATA*/null', () => json));
  });
}

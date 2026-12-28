// 유저 단톡(카카오 오픈채팅) AI 총평 — 시트에서 수집한 방별 지표·요약 줄을 Claude로 2~3문장 총평으로 정리.
//   proj.talkSummary = { days: {YYYY-MM-DD: {gist}}, weeks: {월요일: {gist}}, generatedAt, model }
//   ANTHROPIC_API_KEY 없으면 스킵(총평 없이 기존 요약 줄만 표시). 이미 만든 날짜는 다시 만들지 않는다(주간은 이번 주만 갱신).
//   TALK_MODEL : 모델 override (기본 claude-opus-5, 라운지·고객센터 요약과 동일).
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const DIR = dirname(fileURLToPath(import.meta.url));
const DATA_DIR = process.env.DATA_DIR || DIR;
const MODEL = process.env.TALK_MODEL || 'claude-opus-5';
const KEY = process.env.ANTHROPIC_API_KEY;
const PROJ_FILTER = process.env.PROJECT;

if (!KEY) { console.log('ℹ 단톡 요약 스킵 (ANTHROPIC_API_KEY 미설정)'); process.exit(0); }

const dbPath = join(DATA_DIR, 'data.json');
const db = JSON.parse(readFileSync(dbPath, 'utf8'));
const cfg = JSON.parse(readFileSync(join(DIR, 'config.json'), 'utf8'));

const SYSTEM = `당신은 게임 운영 애널리스트입니다. 게임 유저 단톡(카카오 오픈채팅)의 방별 지표와 대화 요약 줄을 받아 운영진용 총평을 씁니다.
반드시 JSON 객체 하나만 출력하세요(설명·마크다운·코드펜스 없이): {"gist":"2~3문장 총평"}
규칙:
- 유저들이 무슨 이야기를 하는지(주요 주제·불만·질문·건의)를 먼저, 그다음 활발함(대화 수·참여 유저·인원 변화)을 한 문장으로.
- 입력에 없는 내용은 지어내지 않는다. 닉네임·개인정보는 쓰지 않는다. 과장 없이 운영 보고 톤, 한국어.`;

function buildInput(tk, dates, label) {
  const out = [`기간: ${label}`];
  for (const d of dates) {
    const x = tk[d]; if (!x) continue;
    out.push(`\n[${d}]`);
    for (const r of x.rooms || []) out.push(`- ${r.no} ${r.name}: 인원 ${r.members ?? '-'}명, 신규 ${r.joined ?? '-'}명, 대화 ${r.msgs ?? '-'}건, 참여 유저 ${r.users ?? '-'}명`);
    for (const l of x.lines || []) out.push(`  · ${l}`);
  }
  return out.join('\n');
}

async function gistOf(client, tk, dates, label) {
  const resp = await client.messages.create({
    model: MODEL, max_tokens: 1500,
    system: SYSTEM, messages: [{ role: 'user', content: buildInput(tk, dates, label) }],
  });
  const txt = resp.content.filter(b => b.type === 'text').map(b => b.text).join('');
  const out = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1));
  return String(out.gist || '').trim() || null;
}

const monOf = d => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };

async function run(proj) {
  const p = db.projects[proj.id]; const tk = p?.talk;
  if (!tk || !Object.keys(tk).length) { console.log(`  [${proj.id}] 단톡 데이터 없음 → 스킵`); return; }
  const { default: Anthropic } = await import('@anthropic-ai/sdk');
  const client = new Anthropic({ apiKey: KEY });
  const prev = p.talkSummary || { days: {}, weeks: {} };
  const dates = Object.keys(tk).sort();
  const days = {}, weeks = {};
  for (const d of dates) {                       // 일간: 아직 총평이 없는 날짜만 생성
    if (prev.days?.[d]?.gist) { days[d] = prev.days[d]; continue; }
    try { const g = await gistOf(client, tk, [d], d); if (g) days[d] = { gist: g }; } catch (e) { console.error(`  ✗ [${proj.id}] 단톡 ${d} 총평 실패: ${e.message}`); }
  }
  const byWeek = {}; for (const d of dates) (byWeek[monOf(d)] ||= []).push(d);
  const curMon = monOf(dates[dates.length - 1]);
  for (const [mon, ds] of Object.entries(byWeek)) {  // 주간: 이번 주는 매번 갱신, 지난 주는 한 번만
    if (mon !== curMon && prev.weeks?.[mon]?.gist) { weeks[mon] = prev.weeks[mon]; continue; }
    try { const g = await gistOf(client, tk, ds, `${ds[0]}~${ds[ds.length - 1]}`); if (g) weeks[mon] = { gist: g }; } catch (e) { console.error(`  ✗ [${proj.id}] 단톡 주간 ${mon} 총평 실패: ${e.message}`); }
  }
  p.talkSummary = { days, weeks, generatedAt: new Date().toISOString(), model: MODEL };
  console.log(`  ✓ [${proj.id}] 단톡 총평 — 일간 ${Object.keys(days).length}개 · 주간 ${Object.keys(weeks).length}개`);
}

for (const proj of (cfg.projects || [])) {
  if (PROJ_FILTER && proj.id !== PROJ_FILTER) continue;
  if (!proj.kpiSheet?.talkTab) continue;
  try { await run(proj); } catch (e) { console.error(`  ✗ [${proj.id}] 단톡 요약 실패: ${e.message}`); }
}
writeFileSync(dbPath, JSON.stringify(db, null, 2));
console.log('✅ 단톡 요약 완료 → data.json 갱신');

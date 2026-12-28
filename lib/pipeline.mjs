// 리포트 파이프라인: 수집 → (분류) → 프로젝트별 대시보드 빌드 → (메일)
// 스케줄러(worker/scheduler.mjs)와 수동 실행(node lib/pipeline.mjs) 양쪽에서 사용.
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { readFileSync } from 'node:fs';
import { backupToDrive } from './gdrive-backup.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

// 자식 프로세스를 async(spawn)로 실행 — 이벤트 루프를 막지 않아 실행 중에도 서버가 응답함.
function step(name, file, env = {}, optional = false) {
  console.log(`\n━━ ${name} ━━`);
  return new Promise((resolve, reject) => {
    const child = spawn('node', [join(ROOT, file)], { cwd: ROOT, stdio: 'inherit', env: { ...process.env, ...env } });
    child.on('error', err => { if (optional) { console.error(`✗ ${name} 실패 (건너뜀): ${err.message}`); resolve(false); } else reject(err); });
    child.on('close', code => {
      if (code === 0) return resolve(true);
      if (optional) { console.error(`✗ ${name} 실패 (건너뜀): exit ${code}`); return resolve(false); }
      reject(new Error(`${name} exit ${code}`));
    });
  });
}

export async function runPipeline({ mail = true, testTo = null, mailProject = null, subjectSuffix = null } = {}) {
  await step('1 수집 (스토어 순위·리뷰·평점 + 시트)', 'collect.mjs');       // 전 프로젝트 일괄
  await step('2 리뷰 감성·주제 분류', 'classify.mjs', {}, true);            // 키 없으면 자동 스킵
  await step('2.5 라운지 AI 요약', 'lounge-summarize.mjs', {}, true);        // ANTHROPIC_API_KEY 없으면 자동 스킵
  await step('2.6 고객센터 AI 요약', 'cs-summarize.mjs', {}, true);          // helpdesk 프로젝트만·키 없으면 스킵
  await step('2.7 유저 단톡 AI 총평', 'talk-summarize.mjs', {}, true);       // 삼노 단톡 탭 있는 프로젝트만·키 없으면 스킵
  const cfg = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
  for (const p of (cfg.projects || [])) await step(`3 대시보드 빌드 [${p.id}]`, 'build-dashboard.mjs', { PROJECT: p.id });
  console.log('\n━━ 4 구글드라이브 백업 ━━');
  try { await backupToDrive(); } catch (e) { console.error('✗ 드라이브 백업 실패 (건너뜀):', e.message); }
  if (mail) { // 프로젝트별 발송 (자격증명/수신자 없으면 각 프로젝트 스킵). mailProject 지정 시 해당 프로젝트만(테스트용).
    const mailProjs = mailProject ? (cfg.projects || []).filter(p => p.id === mailProject) : (cfg.projects || []);
    for (const p of mailProjs) await step(`5 리포트 메일 발송 [${p.id}]`, 'send-mail.mjs', { PROJECT: p.id, ...(testTo ? { MAIL_TEST_TO: testTo } : {}), ...(subjectSuffix ? { MAIL_SUBJECT_SUFFIX: subjectSuffix } : {}) }, true);
  }
  console.log('\n✅ 파이프라인 완료');
}

// 일중 순위 피크만 갱신 → 대시보드 재빌드 (수집·요약·메일 없음). 하루 여러 번 호출.
export async function runRankPeak() {
  await step('순위 피크 수집', 'rank-peak.mjs', {}, true);
  const cfg = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
  for (const p of (cfg.projects || [])) await step(`대시보드 재빌드 [${p.id}]`, 'build-dashboard.mjs', { PROJECT: p.id }, true);
  console.log('\n✅ 순위 피크 갱신 완료');
}

// 단독 실행: node lib/pipeline.mjs  (MAIL=0 이면 메일 생략)
if (import.meta.url === `file://${process.argv[1]}`) {
  runPipeline({ mail: process.env.MAIL !== '0' }).catch(e => { console.error(e); process.exit(1); });
}

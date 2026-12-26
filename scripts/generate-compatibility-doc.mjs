#!/usr/bin/env node
/**
 * Generates docs/compatibility.md from protocol/compatibility.json (Single Source of Truth).
 *
 * Usage:
 *   node scripts/generate-compatibility-doc.mjs          # write docs/compatibility.md
 *   node scripts/generate-compatibility-doc.mjs --check  # exit 1 if out of sync
 */
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = join(ROOT, 'protocol/compatibility.json');
const DOC_PATH = join(ROOT, 'docs/compatibility.md');

const HARNESS_ORDER = ['opencode', 'pi', 'omp'];
const CATEGORY_ORDER = ['browser', 'conversation', 'interaction', 'workspace', 'runtime'];
const CATEGORY_LABELS = {
  browser: '브라우저 제어',
  conversation: '대화 · 실행',
  interaction: '질문 · 권한',
  workspace: '작업 도구 · 자동화',
  runtime: '실행 환경',
};
const CHANGE_LABELS = {
  baseline: '기준선',
  added: '추가',
  changed: '변경',
  deprecated: '지원 종료 예정',
  removed: '지원 종료',
};

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?$/;
const VALID_STATUSES = new Set(['supported', 'partial', 'unsupported']);
const VALID_CHANGES = new Set(['baseline', 'added', 'changed', 'deprecated', 'removed']);

function escapeCell(text) {
  return String(text ?? '')
    .replaceAll('|', '\\|')
    .replace(/\r?\n/g, ' ')
    .trim();
}

function minorLineRange(lines) {
  if (!Array.isArray(lines) || !lines.length) return '없음';
  if (lines.length === 1) return `\`${lines[0]}.x\``;
  return `\`${lines[0]}.x\` ~ \`${lines[lines.length - 1]}.x\``;
}

export function validateCompatibilityManifest(manifest) {
  const errors = [];
  if (!manifest || typeof manifest !== 'object') {
    return ['manifest must be a JSON object'];
  }
  if (manifest.schemaVersion !== 1) {
    errors.push(`schemaVersion must be 1 (got ${manifest.schemaVersion})`);
  }
  if (typeof manifest.updatedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(manifest.updatedAt)) {
    errors.push(`updatedAt must be YYYY-MM-DD (got ${manifest.updatedAt})`);
  }
  for (const key of HARNESS_ORDER) {
    const h = manifest.harnesses?.[key];
    if (!h) {
      errors.push(`missing harness entry: ${key}`);
      continue;
    }
    if (!SEMVER_RE.test(h.baseline ?? '')) {
      errors.push(`harness ${key}: invalid baseline semver "${h.baseline}"`);
    }
    if (!Array.isArray(h.verifiedMinorLines) || !h.verifiedMinorLines.length) {
      errors.push(`harness ${key}: verifiedMinorLines must be non-empty`);
    }
    if (!Array.isArray(h.testedSnapshots) || !h.testedSnapshots.length) {
      errors.push(`harness ${key}: testedSnapshots must be non-empty`);
    } else {
      for (const snap of h.testedSnapshots) {
        const m = SEMVER_RE.exec(snap.version ?? '');
        if (!m) {
          errors.push(`harness ${key}: snapshot has invalid semver "${snap.version}"`);
          continue;
        }
        const expectedLine = `${m[1]}.${m[2]}`;
        if (snap.minorLine !== expectedLine) {
          errors.push(`harness ${key}: snapshot ${snap.version} minorLine "${snap.minorLine}" != "${expectedLine}"`);
        }
        if (Array.isArray(h.verifiedMinorLines) && !h.verifiedMinorLines.includes(snap.minorLine)) {
          errors.push(`harness ${key}: snapshot ${snap.version} minorLine "${snap.minorLine}" not in verifiedMinorLines`);
        }
      }
    }
    if (!Array.isArray(h.requiredContracts) || !h.requiredContracts.length) {
      errors.push(`harness ${key}: requiredContracts must be non-empty`);
    }
  }
  if (!Array.isArray(manifest.features) || !manifest.features.length) {
    errors.push('features must be a non-empty array');
  } else {
    const seen = new Set();
    for (const feat of manifest.features) {
      if (!feat.id || seen.has(feat.id)) {
        errors.push(`duplicate or missing feature id: ${feat.id}`);
      }
      seen.add(feat.id);
      if (!CATEGORY_ORDER.includes(feat.category)) {
        errors.push(`feature ${feat.id}: invalid category "${feat.category}"`);
      }
      for (const key of HARNESS_ORDER) {
        const rule = feat.harnesses?.[key];
        if (!rule) {
          errors.push(`feature ${feat.id}: missing rule for harness ${key}`);
          continue;
        }
        if (!VALID_STATUSES.has(rule.status)) {
          errors.push(`feature ${feat.id}.${key}: invalid status "${rule.status}"`);
        }
        if (rule.since && !SEMVER_RE.test(rule.since)) {
          errors.push(`feature ${feat.id}.${key}: invalid since "${rule.since}"`);
        }
        if (!rule.contract) {
          errors.push(`feature ${feat.id}.${key}: missing contract`);
        }
      }
    }
  }
  if (!Array.isArray(manifest.timeline) || !manifest.timeline.length) {
    errors.push('timeline must be a non-empty array');
  } else {
    for (const entry of manifest.timeline) {
      if (!HARNESS_ORDER.includes(entry.harness)) {
        errors.push(`timeline entry has invalid harness "${entry.harness}"`);
      }
      if (!VALID_CHANGES.has(entry.change)) {
        errors.push(`timeline entry ${entry.harness}@${entry.version} has invalid change "${entry.change}"`);
      }
    }
  }
  return errors;
}

function formatRuleCell(rule) {
  if (rule.status === 'supported') {
    return rule.since ? `✓ 지원 (\`v${rule.since}+\`)` : '✓ 지원';
  }
  if (rule.status === 'partial') {
    return rule.since ? `◐ 제한 지원 (\`v${rule.since}+\`)` : '◐ 제한 지원';
  }
  return '— 미지원';
}

export function renderCompatibilityDoc(manifest) {
  const lines = [];
  lines.push('<!-- AUTO-GENERATED from protocol/compatibility.json by scripts/generate-compatibility-doc.mjs — DO NOT EDIT DIRECTLY -->');
  lines.push('');
  lines.push('# 하네스 버전 호환성 및 지원 기능 매트릭스');
  lines.push('');
  lines.push(`> 기준 매니페스트: \`protocol/compatibility.json\` (갱신일: ${manifest.updatedAt}) · 자동 생성 스크립트: \`scripts/generate-compatibility-doc.mjs\``);
  lines.push('');
  lines.push('AgentBrowser는 특정 버전 번호에 고정되지 않고, 실행 시점에 각 하네스의 **필수 프로토콜 계약(OpenAPI · Pi RPC · OMP ACP)** 을 직접 프로브해 공식 기준선 이후의 신규 버전도 연속 지원합니다.');
  lines.push('사용 중인 버전과 기능 지원 여부는 Chrome 사이드 패널 상단의 호환성 배지, 확장 설정, 또는 `diagnose.cmd` / `browser-bridge.exe doctor --json`에서 바로 확인할 수 있습니다.');
  lines.push('설치·사용 안내와 문제 해결은 [사용 가이드](./user-guide.md), [브라우저 기능 안내](./browser-capabilities.md), [문제 해결](./troubleshooting.md)을 참고하세요.');
  lines.push('');

  lines.push('## 1. 하네스별 공식 기준선 및 실측 검증 라인');
  lines.push('');
  lines.push('| 하네스 | 프로토콜 | 공식 기준선 | 실측 검증 마이너 라인 | 최근 실측 스냅샷 | 비고 |');
  lines.push('| --- | --- | --- | --- | --- | --- |');
  for (const key of HARNESS_ORDER) {
    const h = manifest.harnesses[key];
    const latest = h.testedSnapshots[h.testedSnapshots.length - 1];
    const note = h.hardRejectReason ? h.hardRejectReason : '필수 계약 충족 시 신규 버전 연속 호환';
    lines.push(
      `| **${escapeCell(h.label)}** | ${escapeCell(h.protocol)} | \`${escapeCell(h.baseline)}+\` | ${minorLineRange(h.verifiedMinorLines)} | \`${escapeCell(latest.version)}\` (${escapeCell(latest.date)}) | ${escapeCell(note)} |`
    );
  }
  lines.push('');

  lines.push('## 2. 4상태 호환성 판정 기준');
  lines.push('');
  lines.push('| 상태 | 패널 배지 | 판정 조건 | 동작 방식 |');
  lines.push('| --- | --- | --- | --- |');
  lines.push('| **검증됨** (`verified`) | `검증됨` | 공식 기준선 이상 + 실측 검증 마이너 라인 + 필수 계약 통과 | 정상 실행. 선택 기능은 런타임 프로브 결과에 따라 자동 활성화 |');
  lines.push('| **호환 · 미검증** (`compatible`) | `호환` | 공식 기준선 이상 + 미검증 신규 마이너/메이저 + 필수 계약 통과 | 정상 실행. 사이드 패널·진단에서 신규 버전 호환 상태 표시 |');
  lines.push('| **지원 종료 구버전** (`legacy`) | `구버전` | 공식 기준선 미만 + 필수 계약 통과 | 경고와 함께 실행 허용. 일부 최신 기능은 제한·미지원 |');
  lines.push('| **미지원** (`incompatible`) | `미지원` | OpenCode `1.x` 또는 필수 프로토콜 계약 누락 | 차단하고 누락된 계약 또는 업그레이드 경로를 명시 |');
  lines.push('');

  lines.push(`## 3. 전체 기능 지원 매트릭스 (${manifest.features.length}개 기능)`);
  lines.push('');
  lines.push('사이드 패널 기본 화면에는 현재 하네스가 지원하는 컨트롤만 표시되며, 상단 호환성 배지를 열면 아래 전체 기능의 지원 상태와 미지원 사유를 확인할 수 있습니다.');
  lines.push('');

  for (const cat of CATEGORY_ORDER) {
    const group = manifest.features.filter(f => f.category === cat);
    if (!group.length) continue;
    lines.push(`### ${CATEGORY_LABELS[cat] ?? cat}`);
    lines.push('');
    lines.push('| 기능 | 설명 | OpenCode | Pi | OMP |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const feat of group) {
      lines.push(
        `| **${escapeCell(feat.label)}** | ${escapeCell(feat.summary)} | ${formatRuleCell(feat.harnesses.opencode)} | ${formatRuleCell(feat.harnesses.pi)} | ${formatRuleCell(feat.harnesses.omp)} |`
      );
    }
    lines.push('');

    const notes = [];
    for (const feat of group) {
      for (const key of HARNESS_ORDER) {
        const rule = feat.harnesses[key];
        if (rule.reason) {
          notes.push(`- **${feat.label} (${manifest.harnesses[key].label})**: ${rule.reason}`);
        }
        if (rule.fallback) {
          notes.push(`- **${feat.label} (${manifest.harnesses[key].label} 폴백)**: ${rule.fallback}`);
        }
      }
      for (const hist of feat.history ?? []) {
        const label = manifest.harnesses[hist.harness]?.label ?? hist.harness;
        notes.push(`- **${feat.label} (${label} \`v${hist.version}\` ${CHANGE_LABELS[hist.change] ?? hist.change})**: ${hist.detail}`);
      }
    }
    if (notes.length) {
      lines.push('<details>');
      lines.push(`<summary>${CATEGORY_LABELS[cat] ?? cat} 상세 사유 및 버전별 변경 참고 (${notes.length})</summary>`);
      lines.push('');
      for (const note of notes) lines.push(note);
      lines.push('');
      lines.push('</details>');
      lines.push('');
    }
  }

  lines.push('## 4. 버전별 기능 변경 타임라인');
  lines.push('');
  for (const key of HARNESS_ORDER) {
    const h = manifest.harnesses[key];
    const entries = manifest.timeline.filter(t => t.harness === key);
    if (!entries.length) continue;
    lines.push(`### ${h.label}`);
    lines.push('');
    lines.push('| 버전 | 구분 | 요약 | 상세 내용 |');
    lines.push('| --- | --- | --- | --- |');
    for (const entry of entries) {
      lines.push(
        `| \`${escapeCell(entry.version)}\` | ${escapeCell(CHANGE_LABELS[entry.change] ?? entry.change)} | **${escapeCell(entry.title)}** | ${escapeCell(entry.detail)} |`
      );
    }
    lines.push('');
  }

  lines.push('## 5. 실측 스냅샷 기록');
  lines.push('');
  lines.push('아래 버전은 격리된 환경에서 LLM 호출 없이(`scripts/compat-probe.mjs`) 프로토콜 계약과 선택 기능을 직접 실측해 매니페스트와 일치함을 확인했습니다.');
  lines.push('');
  for (const key of HARNESS_ORDER) {
    const h = manifest.harnesses[key];
    lines.push(`### ${h.label} (${h.testedSnapshots.length}개 스냅샷)`);
    lines.push('');
    lines.push('| 버전 | 마이너 라인 | 실측일 | 플랫폼 | 비고 |');
    lines.push('| --- | --- | --- | --- | --- |');
    for (const snap of h.testedSnapshots) {
      lines.push(
        `| \`${escapeCell(snap.version)}\` | \`${escapeCell(snap.minorLine)}.x\` | ${escapeCell(snap.date)} | ${escapeCell((snap.platforms ?? []).join(', '))} | ${escapeCell(snap.notes ?? '')} |`
      );
    }
    lines.push('');
  }

  lines.push('## 6. 세부 계약 부록 (OpenAPI · Pi RPC · OMP ACP)');
  lines.push('');
  lines.push('### 필수 런타임 계약');
  lines.push('');
  for (const key of HARNESS_ORDER) {
    const h = manifest.harnesses[key];
    lines.push(`#### ${h.label}`);
    lines.push('');
    lines.push('| 계약 ID | 종류 | 대상 | 역할 |');
    lines.push('| --- | --- | --- | --- |');
    for (const req of h.requiredContracts) {
      lines.push(`| \`${escapeCell(req.id)}\` | \`${escapeCell(req.kind)}\` | \`${escapeCell(req.target)}\` | ${escapeCell(req.summary)} |`);
    }
    lines.push('');
  }

  lines.push('### 기능별 사용 계약 매핑');
  lines.push('');
  lines.push('| 기능 | OpenCode 계약 | Pi 계약 | OMP 계약 |');
  lines.push('| --- | --- | --- | --- |');
  for (const feat of manifest.features) {
    lines.push(
      `| **${escapeCell(feat.label)}** | \`${escapeCell(feat.harnesses.opencode.contract)}\` | \`${escapeCell(feat.harnesses.pi.contract)}\` | \`${escapeCell(feat.harnesses.omp.contract)}\` |`
    );
  }
  lines.push('');

  return lines.join('\n');
}

async function main() {
  const check = process.argv.includes('--check');
  const manifest = JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
  const errors = validateCompatibilityManifest(manifest);
  if (errors.length) {
    console.error('Invalid protocol/compatibility.json:\n' + errors.map(e => `  - ${e}`).join('\n'));
    process.exitCode = 1;
    return;
  }
  const rendered = renderCompatibilityDoc(manifest);
  if (check) {
    let existing = '';
    try {
      existing = await readFile(DOC_PATH, 'utf8');
    } catch {
      console.error('docs/compatibility.md does not exist. Run: node scripts/generate-compatibility-doc.mjs');
      process.exitCode = 1;
      return;
    }
    if (existing.replace(/\r\n/g, '\n') !== rendered) {
      console.error('docs/compatibility.md is out of sync with protocol/compatibility.json. Run: node scripts/generate-compatibility-doc.mjs');
      process.exitCode = 1;
      return;
    }
    console.log('PASS docs/compatibility.md matches protocol/compatibility.json');
    return;
  }
  await writeFile(DOC_PATH, rendered, 'utf8');
  console.log(`Wrote docs/compatibility.md (${manifest.features.length} features, ${manifest.timeline.length} timeline entries)`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(error => {
    console.error(error?.stack || String(error));
    process.exitCode = 1;
  });
}

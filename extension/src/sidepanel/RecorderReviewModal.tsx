import { useState } from "react";
import { buildPlaybookMarkdown, type PlaybookDraft, type PlaybookStepDraft } from "../content/recorder";
import { callAutomationBridge, type Playbook } from "./automation-types";

type Props = {
  initialDraft: PlaybookDraft;
  onSaved: (playbook: Playbook) => void;
  onCancel: () => void;
};

function referencedVarNames(steps: PlaybookStepDraft[]): Set<string> {
  const used = new Set<string>();
  const re = /\{\{\s*([^}]+?)\s*\}\}/g;
  for (const s of steps) {
    for (const raw of [s.find, s.text, s.option, s.url]) {
      if (!raw) continue;
      for (const m of raw.matchAll(re)) {
        if (m[1]) used.add(m[1].trim());
      }
    }
  }
  return used;
}

/**
 * Post-recording review modal: lets the user inspect recorded semantic steps,
 * edit or delete steps, configure `{{variable}}` defaults (sensitive values stay masked),
 * and save the playbook to Bridge `data/playbooks/`.
 */
export function RecorderReviewModal({ initialDraft, onSaved, onCancel }: Props) {
  const [name, setName] = useState(initialDraft.name);
  const [description, setDescription] = useState(initialDraft.description);
  const [startUrl, setStartUrl] = useState(initialDraft.startUrl);
  const [patternsText, setPatternsText] = useState(initialDraft.urlPatterns.join("\n"));
  const [variables, setVariables] = useState(initialDraft.variables);
  const [steps, setSteps] = useState(initialDraft.steps);
  const [allowUnattendedWrite, setAllowUnattendedWrite] = useState(initialDraft.allowUnattendedWrite);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  const removeStep = (index: number) => {
    setSteps(prev => {
      const next = prev.filter((_, i) => i !== index);
      const used = referencedVarNames(next);
      setVariables(vs => vs.filter(v => used.has(v.name)));
      return next;
    });
  };

  const moveStep = (index: number, delta: -1 | 1) => {
    setSteps(prev => {
      const nextIdx = index + delta;
      if (nextIdx < 0 || nextIdx >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(nextIdx, 0, item!);
      return copy;
    });
  };

  const save = async () => {
    if (!name.trim()) {
      setError("플레이북 이름을 입력하세요.");
      return;
    }
    const validSteps = steps.filter(s => Boolean(s.find || s.url || s.key));
    const usedVars = referencedVarNames(validSteps);
    const cleanedVars = variables
      .filter(v => usedVars.has(v.name))
      .map(v => ({
        ...v,
        defaultValue: v.sensitive ? "" : v.defaultValue,
      }));
    setSaving(true);
    setError("");
    try {
      const slug = name
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48);
      const id = initialDraft.id.trim() || slug || `pb-${Date.now().toString(36)}`;
      const urlPatterns = patternsText
        .split(/\r?\n/)
        .map(s => s.trim())
        .filter(Boolean);
      const res = await callAutomationBridge<{ playbook: Playbook }>("playbook.save", {
        playbook: {
          id,
          name: name.trim(),
          description: description.trim(),
          startUrl: startUrl.trim(),
          urlPatterns,
          variables: cleanedVars,
          steps: validSteps,
          markdown: buildPlaybookMarkdown(validSteps, cleanedVars),
          allowUnattendedWrite,
        },
      });
      onSaved(res.playbook);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="recorder-review-modal" role="dialog" aria-label="녹화 플레이북 검토 및 저장">
      <div className="section-heading">
        <h3>녹화 검토 · 변수 편집 ({steps.length}단계)</h3>
        <button type="button" className="quiet" onClick={onCancel}>닫기</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}

      <div className="auto-form-stack">
        <label>
          플레이북 이름
          <input value={name} onChange={e => setName(e.target.value)} maxLength={120} />
        </label>
        <label>
          설명
          <input value={description} onChange={e => setDescription(e.target.value)} maxLength={300} />
        </label>
        <label>
          시작 URL
          <input value={startUrl} onChange={e => setStartUrl(e.target.value)} spellCheck={false} />
        </label>
        <label>
          자동 추천 URL 패턴 (줄바꿈 구분)
          <textarea rows={2} value={patternsText} onChange={e => setPatternsText(e.target.value)} spellCheck={false} />
        </label>
      </div>

      {variables.length > 0 && (
        <div className="recorder-vars-box">
          <h4>추출된 변수 ({variables.length})</h4>
          {variables.map((v, idx) => (
            <div key={v.name} className="recorder-var-row">
              <code>{`{{${v.name}}}`}</code>
              {v.sensitive ? (
                <span className="muted">비밀번호/인증코드 — 저장 안 함(실행 시 입력)</span>
              ) : (
                <input
                  aria-label={`${v.name} 기본값`}
                  value={v.defaultValue}
                  placeholder="기본값 (선택)"
                  onChange={e => {
                    const val = e.target.value;
                    setVariables(prev => prev.map((item, i) => (i === idx ? { ...item, defaultValue: val } : item)));
                  }}
                />
              )}
            </div>
          ))}
        </div>
      )}

      <div className="recorder-steps-box">
        <h4>녹화된 시맨틱 단계</h4>
        {steps.length === 0 ? (
          <p className="muted">녹화된 단계가 없습니다.</p>
        ) : (
          <ol className="recorder-step-list">
            {steps.map((s, idx) => (
              <li key={`${s.id}-${idx}`} className="recorder-step-item">
                <div className="recorder-step-main">
                  <strong>{s.tool}</strong>
                  <span>{s.find || s.url || s.key || "-"}</span>
                  {s.text && <code>{s.text}</code>}
                  {s.option && <code>{s.option}</code>}
                  {s.highRisk && <span className="risk-pill">제출/주의</span>}
                </div>
                <div className="recorder-step-actions">
                  <button type="button" className="quiet" disabled={idx === 0} onClick={() => moveStep(idx, -1)} aria-label="위로 이동">↑</button>
                  <button type="button" className="quiet" disabled={idx === steps.length - 1} onClick={() => moveStep(idx, 1)} aria-label="아래로 이동">↓</button>
                  <button type="button" className="quiet" onClick={() => removeStep(idx)} aria-label="단계 삭제">삭제</button>
                </div>
              </li>
            ))}
          </ol>
        )}
      </div>

      <label className="check">
        <input
          type="checkbox"
          checked={allowUnattendedWrite}
          onChange={e => setAllowUnattendedWrite(e.target.checked)}
        />
        예약·배치 무인 실행 시 제출/쓰기 단계 자동 실행 허용 (결제는 항상 수동 확인)
      </label>

      <div className="domain-card-actions">
        <button type="button" className="primary" disabled={saving} onClick={() => void save()}>
          {saving ? "저장 중…" : "플레이북 저장"}
        </button>
        <button type="button" onClick={onCancel}>취소</button>
      </div>
    </section>
  );
}

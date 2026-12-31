import { A2UI_KEYS, a2uiModeOf, a2uiStored, type A2uiMode } from "../sidepanel/a2ui/mode";
import { THEMES, themeNames } from "../theme/themes";
import { useStored } from "./controls";

const MODES: Array<[A2uiMode, string]> = [
  ["auto", "필요할 때만"],
  ["always", "항상"],
  ["off", "글로만"],
];

export function DisplaySettings({ theme, chooseTheme }: { theme: string; chooseTheme: (theme: string) => void }) {
  const { value = "auto", error, save } = useStored(A2UI_KEYS, a2uiModeOf);
  return <>
    <label className="setting-select">
      <span><strong>테마</strong><small>사이드 패널과 결과 화면에 함께 적용됩니다.</small></span>
      <select aria-label="테마" value={theme} onChange={event => chooseTheme(event.target.value)}>
        {(["system", ...THEMES] as const).map(name => <option key={name} value={name}>{themeNames[name]}</option>)}
      </select>
    </label>
    <label className="setting-select">
      <span><strong>답변을 카드로 보기</strong><small>비교, 표, 차트처럼 화면으로 보는 편이 나은 답변을 카드로 그립니다.</small></span>
      <select aria-label="답변을 카드로 보기" value={value} onChange={event => { const mode = event.target.value as A2uiMode; void save(mode, a2uiStored(mode)); }}>
        {MODES.map(([mode, name]) => <option key={mode} value={mode}>{name}</option>)}
      </select>
    </label>
    {error && <p role="alert" className="error">{error}</p>}
  </>;
}

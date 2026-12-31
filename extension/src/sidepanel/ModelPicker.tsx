import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { DownIcon } from "./Icons";
import type { Data } from "./workbench-state";

const FAVORITES = "★ 즐겨찾기";
const EFFORT: Record<string, string> = { none: "없음", minimal: "최소", low: "낮음", medium: "보통", high: "높음", xhigh: "매우 높음", max: "최대" };
/** The usual reasoning levels in Korean; a provider's own name is shown as it is. */
export const effortName = (name: string) => EFFORT[name.toLowerCase()] ?? name;
const keyOf = (item: Data) => `${item.providerID}/${item.id}`;
const primaryAgents = (agents: Data[]) => agents.filter(item => !item.hidden && ["primary", "all"].includes(item.mode));

type Props = {
  models: Data[];
  modelKey: string;
  variant: string;
  agent: string;
  agents: Data[];
  native: boolean;
  /** What the chosen model can do with pictures and coordinates. */
  capability: string;
  onChoose(change: { modelKey?: string; variant?: string; agent?: string }): void;
  /** Opens the choices and moves the focus there, for the /models command. */
  openRef: RefObject<(() => void) | null>;
};

/** One button that names the model of the next message; model, reasoning and agent are chosen behind it. */
export function ModelPicker({ models, modelKey, variant, agent, agents, native, capability, onChoose, openRef }: Props) {
  const [open, setOpen] = useState(false), [searching, setSearching] = useState(false), [search, setSearch] = useState("");
  const [favorites, setFavorites] = useState<string[]>([]);
  const root = useRef<HTMLDivElement>(null), trigger = useRef<HTMLButtonElement>(null), first = useRef<HTMLSelectElement>(null);
  openRef.current = () => setOpen(true);
  useEffect(() => { void chrome.storage.local.get("modelFavorites").then(saved => { if (Array.isArray(saved.modelFavorites)) setFavorites(saved.modelFavorites); }).catch(() => {}); }, []);
  useEffect(() => {
    if (!open) return;
    first.current?.focus();
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const model = models.find(item => keyOf(item) === modelKey), variants = Object.keys(model?.variants ?? {});
  const choices = primaryAgents(agents);
  // Favorites get their own group first; the rest are grouped by provider so the closed select shows only the model name.
  const groups = useMemo(() => {
    const query = search.toLowerCase(), starred = new Set(favorites), byGroup = new Map<string, Data[]>([[FAVORITES, []]]);
    for (const item of models) {
      if (keyOf(item) !== modelKey && !`${item.name} ${item.id} ${item.providerName}`.toLowerCase().includes(query)) continue;
      const group = starred.has(keyOf(item)) ? FAVORITES : item.providerName as string;
      byGroup.set(group, [...byGroup.get(group) ?? [], item]);
    }
    return [...byGroup].filter(([, items]) => items.length);
  }, [models, modelKey, search, favorites]);
  const starred = favorites.includes(modelKey);
  const star = () => {
    const next = starred ? favorites.filter(key => key !== modelKey) : [...favorites, modelKey];
    setFavorites(next);
    void chrome.storage.local.set({ modelFavorites: next });
  };
  // The agent is named only when it is not the one a new conversation starts with.
  const summary = model
    ? [model.name ?? model.id, variant && `추론 ${effortName(variant)}`, agent && agent !== choices[0]?.name && agent].filter(Boolean).join(" · ")
    : "모델 선택";
  return <div className="model-picker" ref={root} onKeyDown={event => {
    if (event.key !== "Escape" || !open) return;
    event.preventDefault(); event.stopPropagation(); setOpen(false); trigger.current?.focus();
  }}>
    <button ref={trigger} type="button" className="quiet model-button" aria-expanded={open} title={model ? `${model.providerName} · ${summary}\n${capability}` : "사용할 모델을 선택하세요"} onClick={() => setOpen(!open)}><span className="sr-only">모델과 추론: </span><span className="model-summary">{summary}</span><DownIcon size={12} /></button>
    <div className="composer-popover composer-settings" role="group" aria-label="모델과 추론" hidden={!open}>
      <div className="composer-selectors">
        <span aria-hidden="true">모델</span>
        <div className="model-row">
          <select ref={first} aria-label="모델" className="model-select" title={model ? `${model.providerName} · ${model.name ?? model.id}` : undefined} value={modelKey} onChange={event => onChoose({ modelKey: event.target.value, variant: "" })}><option value="">모델 선택</option>{groups.map(([label, items]) => <optgroup key={label} label={label}>{items.map(item => <option key={keyOf(item)} value={keyOf(item)}>{item.name ?? item.id}{label === FAVORITES ? ` · ${item.providerName}` : ""}</option>)}</optgroup>)}</select>
          <button type="button" className="quiet icon-button" aria-label="모델 검색·즐겨찾기" aria-expanded={searching} title="모델 검색·즐겨찾기" onClick={() => { if (searching) setSearch(""); setSearching(!searching); }}>{starred ? "★" : "☆"}</button>
        </div>
        {variants.length > 0 && <><span aria-hidden="true">추론</span><select aria-label="모델 variant·추론 옵션" value={variant} onChange={event => onChoose({ variant: event.target.value })}><option value="">기본</option>{variants.map(name => <option key={name} value={name}>{effortName(name)}</option>)}</select></>}
        {(!native || agents.length > 0) && <><span aria-hidden="true">{native ? "모드" : "에이전트"}</span><select aria-label={native ? "OMP 모드" : "에이전트"} value={agent} onChange={event => onChoose({ agent: event.target.value })}>{!native && <option value="">기본 에이전트</option>}{choices.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}</select></>}
      </div>
      {searching && <div className="model-search"><input aria-label="모델 검색" placeholder="모델 이름으로 찾기" value={search} onChange={event => setSearch(event.target.value)}
        // The picker is part of the message's form, which Enter would send.
        onKeyDown={event => { if (event.key === "Enter") event.preventDefault(); }} /><button type="button" disabled={!modelKey} onClick={star}>{starred ? "즐겨찾기 해제" : "즐겨찾기 추가"}</button></div>}
      <p className="composer-capability">{capability}</p>
    </div>
  </div>;
}

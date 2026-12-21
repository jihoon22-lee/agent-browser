import { buildTurnSegments } from "./activity-grouping";
import type { Data, UiMessage } from "./workbench-state";

export type SearchMatch = {
  messageId: string;
  groupId?: string;
  snippet: string;
};

export type SessionSearchResult = {
  matches: SearchMatch[];
  groupIdsToOpen: Set<string>;
};

function partSearchText(part: Data): string {
  if (part.type === "text" || part.type === "reasoning") {
    return typeof part.text === "string" ? part.text : "";
  }
  if (part.type === "tool") {
    const state = part.state ?? {};
    const out = typeof state.output === "string" ? state.output : state.output ? JSON.stringify(state.output) : "";
    const err = typeof state.error === "string" ? state.error : "";
    const inp = state.input ? JSON.stringify(state.input) : "";
    return `${part.tool ?? ""} ${state.title ?? ""} ${inp} ${out} ${err}`;
  }
  return "";
}

function snippetAround(haystack: string, needleLower: string): string {
  const idx = haystack.toLowerCase().indexOf(needleLower);
  if (idx < 0) return haystack.slice(0, 80);
  const start = Math.max(0, idx - 24);
  const end = Math.min(haystack.length, idx + needleLower.length + 40);
  return `${start > 0 ? "…" : ""}${haystack.slice(start, end).replace(/\s+/g, " ")}${end < haystack.length ? "…" : ""}`;
}

export function searchSessionMessages(messages: UiMessage[], rawQuery: string): SessionSearchResult {
  const needle = rawQuery.trim().toLowerCase();
  if (!needle) return { matches: [], groupIdsToOpen: new Set() };

  const matches: SearchMatch[] = [];
  const groupIdsToOpen = new Set<string>();

  // Mirror Workbench turn grouping so activity group IDs match rendered TurnActivityGroup IDs.
  const turns: Array<{ user: boolean; messages: UiMessage[] }> = [];
  for (const message of messages) {
    const user = message.info.role === "user";
    const last = turns.at(-1);
    if (!user && last && !last.user) {
      last.messages.push(message);
    } else {
      turns.push({ user, messages: [message] });
    }
  }

  for (const turn of turns) {
    if (turn.user) {
      for (const message of turn.messages) {
        for (const part of message.parts ?? []) {
          const text = partSearchText(part);
          if (text.toLowerCase().includes(needle)) {
            matches.push({ messageId: message.info.id, snippet: snippetAround(text, needle) });
          }
        }
      }
      continue;
    }

    const segments = buildTurnSegments(turn.messages);
    for (const seg of segments) {
      if (seg.kind === "activity-group") {
        let hitInGroup = false;
        for (const item of seg.items) {
          const text = partSearchText(item.part);
          if (text.toLowerCase().includes(needle)) {
            hitInGroup = true;
            matches.push({ messageId: turn.messages[0]!.info.id, groupId: seg.id, snippet: snippetAround(text, needle) });
          }
        }
        if (hitInGroup) groupIdsToOpen.add(seg.id);
      } else {
        const text = partSearchText(seg.item.part);
        if (text.toLowerCase().includes(needle)) {
          matches.push({ messageId: turn.messages[0]!.info.id, snippet: snippetAround(text, needle) });
        }
      }
    }
  }

  return { matches, groupIdsToOpen };
}

export function SessionSearchBar({
  open,
  query,
  matchCount,
  activeIndex,
  onQueryChange,
  onPrev,
  onNext,
  onClose,
}: {
  open: boolean;
  query: string;
  matchCount: number;
  activeIndex: number;
  onQueryChange: (next: string) => void;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <div className="session-search-bar" role="search" aria-label="대화 내 검색">
      <input
        type="search"
        aria-label="대화 내 검색어"
        placeholder="대화·도구 결과 검색…"
        value={query}
        autoFocus
        onChange={e => onQueryChange(e.target.value)}
        onKeyDown={e => {
          if (e.key === "Escape") { e.preventDefault(); onClose(); }
          else if (e.key === "Enter") { e.preventDefault(); if (e.shiftKey) onPrev(); else onNext(); }
        }}
      />
      <span className="session-search-count" role="status">
        {query.trim() ? (matchCount > 0 ? `${activeIndex + 1}/${matchCount}` : "0건") : ""}
      </span>
      <button type="button" className="quiet" disabled={matchCount === 0} aria-label="이전 일치 항목" onClick={onPrev}>↑</button>
      <button type="button" className="quiet" disabled={matchCount === 0} aria-label="다음 일치 항목" onClick={onNext}>↓</button>
      <button type="button" className="quiet" aria-label="검색 닫기" onClick={onClose}>×</button>
    </div>
  );
}

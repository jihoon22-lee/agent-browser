import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { MoreIcon } from "./Icons";
import { shouldSubmit } from "./workbench-state";

export type SessionAction = { label: string; run: () => void; confirm?: string; icon?: ReactNode; detail?: string };
type Props = {
  label: string;
  actions: SessionAction[];
  /** What the button shows; ⋯ by default. */
  trigger?: ReactNode;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  className?: string;
  /** Which edge of the button the list lines up with. */
  align?: "start" | "end";
};

/** Actions that stay behind one button, so rows, titles and the composer remain readable. */
export function SessionMenu({ label, actions, trigger: face = <MoreIcon size={16} />, triggerRef, className, align = "end" }: Props) {
  const [open, setOpen] = useState(false), [flipUp, setFlipUp] = useState(false), [confirming, setConfirming] = useState<SessionAction>();
  const root = useRef<HTMLDivElement>(null), own = useRef<HTMLButtonElement>(null), trigger = triggerRef ?? own;
  const close = (refocus = false) => { setOpen(false); setConfirming(undefined); if (refocus) trigger.current?.focus(); };
  const toggleOpen = () => {
    if (open) { close(); return; }
    const rect = trigger.current?.getBoundingClientRect();
    setFlipUp(Boolean(rect && typeof window !== "undefined" && window.innerHeight - rect.bottom < Math.min(320, 24 + actions.length * 32)));
    setOpen(true);
  };
  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => { if (!root.current?.contains(event.target as Node)) close(); };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const preferred = confirming
      ? root.current?.querySelector<HTMLButtonElement>(".session-menu-popover button[data-safe-focus]")
      : root.current?.querySelector<HTMLButtonElement>(".session-menu-popover button");
    preferred?.focus();
  }, [open, confirming]);
  const choose = (action: SessionAction) => { if (action.confirm) { setConfirming(action); return; } close(); action.run(); };
  const menuKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (!open) return;
    if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); close(true); return; }
    const items = [...(root.current?.querySelectorAll<HTMLButtonElement>(".session-menu-popover button") ?? [])];
    if (!items.length) return;
    const index = items.indexOf(document.activeElement as HTMLButtonElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const shift = event.key === "ArrowDown" ? 1 : -1;
      items[(index + shift + items.length) % items.length]?.focus();
    } else if (event.key === "Tab") {
      if ((event.shiftKey && index <= 0) || (!event.shiftKey && index >= items.length - 1)) close();
    }
  };
  return <div className="session-menu" ref={root} onKeyDown={menuKeys}>
    <button ref={trigger} type="button" className={className ?? "quiet session-menu-trigger"} aria-label={label} title={label} aria-expanded={open} aria-haspopup="true" onClick={toggleOpen}>{face}</button>
    {open && <div className={`session-menu-popover align-${align}${flipUp ? " flip-up" : ""}`} role="group" aria-label={label}>
      {confirming ? <>
        <p>{confirming.confirm}</p>
        <button type="button" className="stop" onClick={() => { const action = confirming; close(); action.run(); }}>{confirming.label} 확인</button>
        <button type="button" data-safe-focus="true" onClick={() => setConfirming(undefined)}>취소</button>
      </> : actions.map(action => <button type="button" key={action.label} className={action.confirm ? "danger-text" : undefined} onClick={() => choose(action)}>{action.icon}{action.label}{action.detail && <small>{action.detail}</small>}</button>)}
    </div>}
  </div>;
}

/** Enter saves, Escape cancels; Enter while composing Hangul only finishes the syllable. */
export function RenameField({ initial, onSubmit, onCancel }: { initial: string; onSubmit: (title: string) => void; onCancel: () => void }) {
  const [value, setValue] = useState(initial), done = useRef(false), composing = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return; done.current = true;
    const title = value.trim();
    if (save && title && title !== initial) onSubmit(title); else onCancel();
  };
  return <input className="rename-field" aria-label="세션 이름" autoFocus value={value} onChange={event => setValue(event.target.value)}
    onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
    onKeyDown={event => {
      if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); finish(false); }
      else if (!composing.current && shouldSubmit(event.nativeEvent)) { event.preventDefault(); finish(true); }
    }} onBlur={() => finish(true)} />;
}

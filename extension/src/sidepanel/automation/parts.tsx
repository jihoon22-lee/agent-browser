// The pieces every automation screen is built from.
import { Fragment, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { BackIcon, ChevronIcon } from "../Icons";
import { trouble, type Hub, type Message } from "./hub";
import { outcome } from "./text";

/** Facts on one line in the order given; what is missing takes no dot. */
export const Facts = ({ of }: { of: ReactNode[] }) => <>{of.filter(Boolean).map((fact, i) => <Fragment key={i}>{i > 0 && " · "}{fact}</Fragment>)}</>;

export function Result({ status }: { status?: string }) {
  const { text, tone } = outcome(status);
  return <span className={tone && `hub-${tone}`}>{text}</span>;
}

/** What an action came to, with whatever can be done next. */
export function Notice({ message: { text, detail, original, bad, actions }, onClose }: { message: Message; onClose?: () => void }) {
  return <div className={`${bad ? "error" : "notice"} hub-notice`} role={bad ? "alert" : "status"}>
    {onClose && <button type="button" className="quiet error-dismiss" aria-label="알림 닫기" onClick={onClose}>×</button>}
    {text}
    {detail && <p className="muted">{detail}</p>}
    {original && <details className="error-original"><summary>원문</summary><code>{original}</code></details>}
    {!!actions?.length && <div className="hub-actions">{actions.map(({ label, run, primary }) => <button key={label} type="button" className={primary ? "primary" : undefined} onClick={run}>{label}</button>)}</div>}
  </div>;
}

/** How many there are, and the way to make another. */
export const ListHead = ({ title, count, children }: { title?: string; count?: number; children?: ReactNode }) => <div className="hub-head">
  {title && <h3>{title}</h3>}<span className="muted">{count === undefined ? "불러오는 중…" : count > 0 && `${count}개`}</span>{children}
</div>;

/** One saved thing. Its text opens it; its controls stay beside it. */
export function Row({ title, lines, fresh, onOpen, children }: { title: string; lines: ReactNode[]; fresh?: boolean; onOpen?: () => void; children?: ReactNode }) {
  const text = <><strong>{title}</strong>{lines.map((line, i) => line && <small key={i}>{line}</small>)}</>;
  return <li className={`hub-row${fresh ? " hub-new" : ""}`}>
    {onOpen ? <button type="button" className="hub-text" onClick={onOpen}>{text}</button> : <div className="hub-text">{text}</div>}
    {children}
  </li>;
}

/** Starts a saved thing. It shows only an icon, so `label` has to say which one. */
export const RunButton = ({ label, busy, onRun, children }: { label: string; busy: boolean; onRun: () => void; children: ReactNode }) =>
  <button type="button" className="hub-run" aria-label={label} title={label} aria-busy={busy} disabled={busy} onClick={onRun}>{children}</button>;

export const LinkRow = ({ icon, title, detail, end, onOpen }: { icon: ReactNode; title: ReactNode; detail?: ReactNode; end?: string; onOpen: () => void }) => <li>
  <button type="button" className="hub-link" onClick={onOpen}>{icon}<span className="hub-text">{title}{detail && <small>{detail}</small>}</span>{end ? <small>{end}</small> : <ChevronIcon size={15} />}</button>
</li>;

export function PageHead({ hub, title, menu }: { hub: Hub; title: string; menu?: ReactNode }) {
  const heading = useRef<HTMLHeadingElement>(null);
  // The button that opened this page is gone; reading goes on here.
  useEffect(() => heading.current?.focus({ preventScroll: true }), []);
  return <>
    <button type="button" className="quiet back-button" onClick={hub.back}><BackIcon size={15} />{hub.from}</button>
    <div className="hub-title"><h2 ref={heading} tabIndex={-1}>{title}</h2>{menu}</div>
  </>;
}

export const Field = ({ label, hint, children }: { label: string; hint?: ReactNode; children: ReactNode }) => <div>
  <label><span>{label}</span>{children}</label>{hint && <small>{hint}</small>}
</div>;

export type Option = readonly [value: string, text: string];
export const Choose = ({ label, hint, value, options, change }: { label: string; hint?: ReactNode; value: string; options: readonly Option[]; change: (value: string) => void }) => <Field label={label} hint={hint}>
  <select value={value} onChange={event => change(event.target.value)}>{options.map(([id, text]) => <option key={id} value={id}>{text}</option>)}</select>
</Field>;

export const Check = ({ label, hint, on, change }: { label: string; hint?: string; on: boolean; change: (on: boolean) => void }) => <div>
  <label className="hub-check"><input type="checkbox" checked={on} onChange={event => change(event.target.checked)} />{label}</label>{hint && <small>{hint}</small>}
</div>;

/** `save` throws what is wrong with the entries, or what the Bridge had against them; it is shown beside the button. */
export function Form({ save, label = "저장", busyLabel = label, onCancel, children }: { save: () => Promise<void> | void; label?: string; busyLabel?: string; onCancel?: () => void; children: ReactNode }) {
  const [busy, setBusy] = useState(false), [problem, setProblem] = useState<Message>();
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true); setProblem(undefined);
    try { await save(); } catch (error) { setProblem(trouble(error)); } finally { setBusy(false); }
  };
  // Says in the panel's own words what is missing, instead of the browser's bubble.
  return <form className="hub-form" noValidate onSubmit={event => void submit(event)}>
    {children}
    {problem && <Notice message={problem} />}
    <div className="hub-actions"><button type="submit" className="primary" disabled={busy}>{busy ? busyLabel : label}</button>{onCancel && <button type="button" onClick={onCancel}>취소</button>}</div>
  </form>;
}

/** The page the user looks at, when it is one a watch or a note can be about. */
export async function currentPage(): Promise<{ url: string; title: string } | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true }).catch(() => []);
  return tab?.url && /^https?:/i.test(tab.url) ? { url: tab.url, title: tab.title ?? "" } : undefined;
}

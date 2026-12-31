// What the automation screens share: the lists they show, the page that covers them, and how an action reports back.
import { useCallback, useEffect, useRef, useState } from "react";
import type { PlaybookDraft } from "../../content/recorder";
import { onAutomationChange } from "../automation-events";
import {
  callAutomationBridge, type AuditSummary, type BatchSummary, type HandoffPause, type InboxItem, type PageWatchRecord,
  type Playbook, type ReplayOutcome, type ScheduleJob, type SiteNote,
} from "../automation-types";
import { explain } from "./text";

export type SubTab = "playbooks" | "schedules" | "batch" | "records" | "site";
export const SUB_TABS: ReadonlyArray<readonly [SubTab, string]> = [
  ["playbooks", "플레이북"], ["schedules", "예약·감시"], ["batch", "표로 실행"], ["records", "기록"], ["site", "사이트"],
];

/** Covers the lists until the user goes back. A form starts from the record with this `id`, or from a `preset` for a new one. */
export type Page =
  | { name: "playbook" | "run" | "edit"; id: string }
  | { name: "draft"; draft: Playbook | PlaybookDraft }
  | { name: "import" }
  | { name: "schedule"; id?: string; preset?: Partial<ScheduleJob> }
  | { name: "watch"; id?: string; preset?: Partial<PageWatchRecord> }
  | { name: "note"; id?: string; preset?: Partial<SiteNote> };

export type Profile = { id: string; name: string };
/** A playbook as a schedule or watch needs it: what to call it and what it asks for. */
export type Choice = Pick<Playbook, "id" | "name" | "variables">;
export type Lists = {
  playbooks: Playbook[]; schedules: ScheduleJob[]; choices: Choice[]; watches: PageWatchRecord[]; profiles: Profile[];
  batches: BatchSummary[]; audits: AuditSummary[]; inbox: InboxItem[]; handoffs: HandoffPause[]; notes: SiteNote[];
};

/** `fields`: the answer's names for the lists. `follows`: the changes after which the list is read again. */
type Source = { method: string; params?: Record<string, unknown>; fields: Record<string, keyof Lists>; follows: string[] };
const SOURCES = {
  playbooks: { method: "playbook.list", fields: { playbooks: "playbooks" }, follows: ["playbook"] },
  schedules: { method: "schedule.list", params: { includePlaybooks: true }, fields: { schedules: "schedules", choices: "choices" }, follows: ["schedule", "playbook"] },
  watches: { method: "watch.list", fields: { watches: "watches" }, follows: ["watch"] },
  profiles: { method: "profile.list", fields: { profiles: "profiles" }, follows: [] },
  batches: { method: "batch.list", params: { summary: true }, fields: { batches: "batches" }, follows: ["batch"] },
  audits: { method: "audit.list", params: { summary: true }, fields: { runs: "audits" }, follows: ["audit"] },
  inbox: { method: "inbox.list", fields: { items: "inbox" }, follows: ["inbox", "handoff", "schedule", "watch"] },
  handoffs: { method: "handoff.list", fields: { handoffs: "handoffs" }, follows: ["handoff"] },
  notes: { method: "sitenote.list", fields: { notes: "notes" }, follows: ["sitenote"] },
} satisfies Record<string, Source>;
export type SourceName = keyof typeof SOURCES;

const VIEWS: Record<SubTab, SourceName[]> = {
  playbooks: ["playbooks", "audits", "schedules", "watches", "batches"],
  schedules: ["schedules", "watches", "profiles"],
  batch: ["batches"],
  records: ["inbox", "audits"],
  site: ["notes", "playbooks"],
};
const PAGES: Partial<Record<Page["name"], SourceName[]>> = {
  playbook: VIEWS.playbooks, run: ["playbooks"], edit: ["playbooks"], draft: ["playbooks"],
  schedule: ["schedules", "profiles"], watch: ["schedules", "watches", "profiles"], note: ["notes"],
};
/** Every view also tells which runs wait for the user. */
export const needs = (sub: SubTab, page?: Page): SourceName[] => [...new Set<SourceName>(["handoffs", ...VIEWS[sub], ...((page && PAGES[page.name]) ?? [])])];

export const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Reads the needed lists and keeps them current. A list nobody looks at is neither read nor followed. */
export function useLists(live: boolean, needed: readonly SourceName[]) {
  const [lists, setLists] = useState<Partial<Lists>>({}), [failed, setFailed] = useState<Partial<Record<SourceName, string>>>({});
  const work = useRef({ wanted: new Set<SourceName>(), versions: new Map<SourceName, number>(), reading: new Map<SourceName, Promise<void>>(), due: new Set<SourceName>() }).current;
  /** Answers that were asked for before this no longer count. */
  const next = useCallback((name: SourceName) => {
    const version = (work.versions.get(name) ?? 0) + 1;
    work.versions.set(name, version);
    work.due.delete(name);
    return () => work.versions.get(name) === version;
  }, [work]);
  const forget = useCallback((name: SourceName) => setFailed(old => {
    if (!(name in old)) return old;
    const { [name]: _, ...others } = old;
    return others;
  }), []);
  const load = useCallback((name: SourceName) => {
    const current = next(name), { method, params, fields }: Source = SOURCES[name];
    const reading: Promise<void> = callAutomationBridge<Record<string, unknown[] | undefined>>(method, params).then(answer => {
      if (!current()) return;
      setLists(old => ({ ...old, ...Object.fromEntries(Object.entries(fields).map(([from, to]) => [to, answer[from] ?? []])) }));
      forget(name);
    }, error => { if (current()) setFailed(old => ({ ...old, [name]: messageOf(error) })); }).then(() => {
      // Whoever waits for the list wants the newer answer that has replaced this one.
      const newest = work.reading.get(name);
      return newest === reading ? undefined : newest;
    });
    work.reading.set(name, reading);
    return reading;
  }, [work, next, forget]);
  const reload = useCallback(async (...names: SourceName[]) => { await Promise.all(names.filter(name => work.wanted.has(name)).map(load)); }, [work, load]);

  const key = live ? needed.join() : "";
  useEffect(() => {
    const before = work.wanted, wanted = new Set((key ? key.split(",") : []) as SourceName[]);
    work.wanted = wanted;
    for (const name of before) if (!wanted.has(name)) { next(name); forget(name); }
    for (const name of wanted) if (!before.has(name)) void load(name);
  }, [key, work, next, forget, load]);

  useEffect(() => {
    if (!live) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = onAutomationChange(what => {
      for (const name of work.wanted) if (!what || (SOURCES[name].follows as string[]).includes(what)) work.due.add(name);
      if (!work.due.size) return;
      clearTimeout(timer);
      timer = setTimeout(() => { for (const name of [...work.due]) void load(name); }, 50);
    });
    return () => { stop(); clearTimeout(timer); };
  }, [live, work, load]);

  return { lists, failed, reload };
}

export type Message = { text: string; detail?: string; original?: string; bad?: boolean; actions?: Array<{ label: string; run: () => void; primary?: boolean }> };
export const trouble = (error: unknown): Message => ({ ...explain(messageOf(error)), bad: true });

export type Hub = {
  /** A list that has not been read yet is missing; an empty one is really empty. */
  lists: Partial<Lists>;
  /** Settles when the lists show what the Bridge holds now. */
  reload: (...names: SourceName[]) => Promise<void>;
  /** Runs an action and shows its failure above the lists. `ids`: what is busy with it meanwhile. */
  act: (action: () => Promise<void>, ...ids: string[]) => Promise<void>;
  busy: ReadonlySet<string>;
  say: (message?: Message) => void;
  /** Shows what a run came to. */
  tell: (out: RunReport) => void;
  /** `instead`: the page takes the place of the one that is open. */
  open: (page: Page, instead?: boolean) => void;
  back: () => void;
  /** Where `back` leads. */
  from: string;
  /** Without `values`, a playbook that needs some asks for them first. */
  run: (playbook: Playbook, values?: Record<string, string>) => void;
  /** Starts a recording, or ends the one that is running and shows its steps. */
  record: () => void;
  recording: boolean;
  showTab: (tabId: number) => void;
  /** Puts text into the chat's input for the user to finish. */
  draft: (text: string) => void;
  /** `profileId`: the environment the conversation belongs to, if it is known. */
  openSession?: (sessionId: string, profileId?: string) => void;
};
/** What another part of the panel wants to see here, with what it has to say about it. */
export type HubRequest = { id: number; page: Page; message?: Message };
/** A replay's result, or that of a schedule, which may have handed an instruction to a chat. */
export type RunReport = Partial<ReplayOutcome> & { sessionId?: string; profileId?: string; batchId?: string };

import { useEffect, useState } from "react";
import { harnessName } from "../agents/harness";
import type { Data } from "./workbench-state";
import { leaseOf, sameLeaseScope, type RequestLease } from "./request-target";

type Props = {
  leases: RequestLease[];
  current: Pick<RequestLease, "profileId" | "sessionId" | "directory">;
  profiles: Data[];
  sessions: Record<string, Data>;
  disabled: boolean;
  open: (lease: RequestLease) => Promise<void>;
  fail: (error: unknown) => void;
};

type Reasons = Record<string, "question" | "permission">;

function reasons(value: unknown): Reasons {
  if (!value || typeof value !== "object") return {};
  return Object.fromEntries(
    Object.entries(value).filter(([, reason]) => reason === "question" || reason === "permission"),
  );
}

/** Active work is scoped to the request, never to whichever profile happens
 * to be selected now. No prompts or permission details go into storage. */
export function RunningSessions({ leases, current, profiles, sessions, disabled, open, fail }: Props) {
  const [pending, setPending] = useState<Reasons>({});
  const [working, setWorking] = useState("");
  useEffect(() => {
    let stale = false;
    const changed = (updates: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === "session" && updates.panelRequestAttention) {
        stale = true;
        setPending(reasons(updates.panelRequestAttention.newValue));
      }
    };
    chrome.storage.onChanged?.addListener(changed);
    void chrome.storage.session
      ?.get("panelRequestAttention")
      .then((data) => {
        if (!stale) setPending(reasons(data.panelRequestAttention));
      })
      .catch(() => {});
    return () => {
      stale = true;
      chrome.storage.onChanged?.removeListener(changed);
    };
  }, []);
  if (!pending.$global && !leases.some((lease) => !sameLeaseScope(lease, current))) return null;
  async function act(lease: RequestLease, stop: boolean) {
    setWorking(lease.requestId);
    try {
      const saved = (await chrome.storage.local.get("panelBrowserRequest")).panelBrowserRequest;
      if (leaseOf(saved, lease)?.requestId !== lease.requestId) return;
      if (stop) {
        const result = await chrome.runtime.sendMessage({ kind: "request-cancel", scope: lease });
        if (!result?.ok) throw new Error(result?.error?.message ?? "진행 중인 작업을 중단하지 못했습니다.");
      } else await open(lease);
    } catch (error) {
      fail(error);
    } finally {
      setWorking("");
    }
  }
  return (
    <section className="running-conversations" aria-label="진행 중인 대화">
      <h3>
        진행 중인 대화 <span>{leases.length}</span>
      </h3>
      {pending.$global && <p role="status" className="notice" aria-label="공통 브라우저 확인">
        대화를 구분할 수 없는 브라우저 확인 요청이 있습니다. OpenCode에서 요청을 확인하세요.
      </p>}
      {leases.map((lease) => {
        const profile = profiles.find((p) => p.id === lease.profileId);
        const selected = sameLeaseScope(lease, current);
        const title = lease.profileId === current.profileId ? sessions[lease.sessionId]?.title : undefined;
        const label = (profile?.name || lease.profileId) + " · " + (title || lease.sessionId.slice(-6));
        const reason = pending[lease.requestId];
        return (
          <div className="running-conversation" key={lease.requestId}>
            <button
              type="button"
              disabled={disabled || !!working}
              aria-label={label + " 열기"}
              aria-current={selected || undefined}
              onClick={() => void act(lease, false)}
            >
              <strong>{label}</strong>
              <small>
                {profile && harnessName(profile.harness) + " · "}
                <span className={reason ? "needs-reply" : ""}>
                  {reason === "question"
                    ? "답변 대기"
                    : reason === "permission"
                      ? "권한 확인"
                      : selected
                        ? "현재 대화"
                        : "진행 중"}
                </span>
              </small>
            </button>
            <button
              className="quiet"
              type="button"
              disabled={!!working}
              aria-label={label + " 중단"}
              onClick={() => void act(lease, true)}
            >
              중단
            </button>
          </div>
        );
      })}
    </section>
  );
}

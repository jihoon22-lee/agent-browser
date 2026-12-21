import { useState } from "react";
import { harnessName } from "../agents/harness";
import { bridgeRequest } from "../sidepanel/workbench-state";
import type { ProfileForm } from "./profile-form";

type Props = {
  form: ProfileForm;
  disabled: boolean;
  choose: (path: string) => void;
};

/** This component is keyed by the launch scope. A delayed result for another
 * harness, distribution or account can never change the current form. */
export function HarnessSearch({ form, disabled, choose }: Props) {
  const [searching, setSearching] = useState(false);
  const [found, setFound] = useState<string[]>();
  const [error, setError] = useState("");
  const wsl = form.kind === "wsl";
  const distribution = form.distribution?.trim();
  const user = form.user?.trim();
  const label = harnessName(form.harness);
  async function search() {
    setSearching(true);
    setFound(undefined);
    setError("");
    try {
      const result = await bridgeRequest("profile.discover", {
        kind: form.kind,
        harness: form.harness ?? "opencode",
        ...(wsl ? { distribution, ...(user ? { user } : {}) } : {}),
      });
      setFound(result.executables ?? []);
    } catch {
      setError(
        wsl
          ? "배포판 이름과 사용자, WSL 실행 상태를 확인하거나 직접 경로를 입력하세요."
          : "Bridge 연결을 확인하거나 실행 파일 경로를 직접 입력하세요.",
      );
    } finally {
      setSearching(false);
    }
  }
  return (
    <div className="harness-search">
      <button
        type="button"
        onClick={() => void search()}
        disabled={disabled || searching || (wsl && !distribution)}
      >
        {searching ? "찾는 중…" : label + " 실행 파일 찾기"}
      </button>
      {wsl && <span>선택한 WSL 배포판을 시작해 찾습니다.</span>}
      <div role="status">
        {error ||
          (found?.length === 0 ? label + " 실행 파일을 찾지 못했습니다. 절대 경로를 직접 입력하세요." : "")}
      </div>
      {found && found.length > 0 && (
        <ul aria-label="찾은 실행 파일">
          {found.map((path) => (
            <li key={path}>
              <button
                type="button"
                disabled={disabled}
                onClick={() => {
                  choose(path);
                  setFound(undefined);
                }}
              >
                {path}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

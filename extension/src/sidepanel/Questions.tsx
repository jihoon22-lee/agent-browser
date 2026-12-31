import { useEffect, useState } from "react";
import type { Question } from "../background/questions";
import { AskCard } from "./BrowserConfirmation";

/**
 * What the Bridge asks for a program that cannot ask its own user. The background sends the list whenever
 * it changes, and a page that has it on screen says so: without one, the question gets its own window.
 */
export function useQuestions(): Question[] {
  const [list, setList] = useState<Question[]>([]);
  useEffect(() => {
    let current = false;
    const listener = (message: { kind?: string; questions?: Question[] } | undefined, _sender: chrome.runtime.MessageSender, reply: (shown: unknown) => void) => {
      if (message?.kind !== "browser-questions" || !Array.isArray(message.questions)) return;
      current = true;
      setList(message.questions);
      if (document.visibilityState !== "visible") return;
      void chrome.windows.getCurrent().then(window => reply({ shown: true, windowId: window.id, focused: window.focused }), () => reply({ shown: true }));
      return true;
    };
    chrome.runtime.onMessage.addListener(listener);
    void chrome.runtime.sendMessage({ kind: "browser-questions-get" })
      .then(saved => { if (!current && Array.isArray(saved?.questions)) setList(saved.questions); }).catch(() => {});
    return () => { current = true; chrome.runtime.onMessage.removeListener(listener); };
  }, []);
  return list;
}

export function Questions({ list }: { list: Question[] }) {
  return <>{list.map(({ id, message, waiting }) => <AskCard key={id} message={message}
    note={waiting ? "거부하면 실행하지 않고, 요청한 프로그램에 거부했다고 알립니다." : "요청한 프로그램이 기다리다 멈췄습니다. 허용해 두면 같은 동작을 다시 요청할 때 한 번 실행됩니다."}
    onAnswer={async accepted => { await chrome.runtime.sendMessage({ kind: "browser-question-answer", id, accepted }); }} />)}</>;
}

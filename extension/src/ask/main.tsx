import { createRoot } from "react-dom/client";
import "../sidepanel/style.css";
import { Questions, useQuestions } from "../sidepanel/Questions";
import { useTheme } from "../theme/themes";

/** The question's own window, opened when no side panel is in sight. The background closes it. */
function Ask() {
  useTheme();
  const list = useQuestions();
  return <main className="ask-window">{list.length ? <Questions list={list} /> : <p className="muted">확인할 내용이 없습니다. 이 창을 닫아도 됩니다.</p>}</main>;
}

createRoot(document.getElementById("root")!).render(<Ask />);

import { sinkInput } from "./sink-input";

// Only the background hears this page; it checks the pick id and the tab before using a point.
sinkInput(window, new URLSearchParams(location.search).get("pick") ?? "", message => chrome.runtime.sendMessage(message));

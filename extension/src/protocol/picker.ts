/** The port the side panel opens for one element pick. Disconnecting it (the panel closed or the
 * person cancelled) ends the pick in every frame. */
export const PICKER_PORT = "element-picker";

/** The extension page the top frame lays over the whole tab while picking. Every press lands in this
 * page, a document of the extension's own origin, so the web page never gets one on any of its elements. */
export const PICKER_SINK_PATH = "src/picker/sink.html";

/** The element the person clicked, as read from the page. Every field is page content, clipped and on one line. */
export type PickedElement = {
  role: string;
  name: string;
  /** A short excerpt of the element's own text; never a control's value. */
  text: string;
  tag: string;
  href?: string;
  /** The latest browser_snapshot's ref for this element, or for the closest listed element around it,
   * only while that ref still resolves to it. */
  ref?: string;
  refExact?: boolean;
  /** The URL and title of the document the element is in (a frame's own, inside a frame). */
  url: string;
  title: string;
};

/** A frame's answer to picker-start: it is picking, or the agent's own input is being delivered there. */
export type PickStartReply = { started: true } | { busy: true };

/** What the background asks a frame at a point: outline what is there, pick it, or clear the outline. */
export type PickAtAction = "hover" | "pick" | "clear";

/** A frame's answer to picker-at. `child`: the point is inside the child frame in that place among this
 * window's frames (window[child]), at these coordinates of its own viewport. `elsewhere`: the question was
 * for the child frame in another place. */
export type PickAtReply = { child: number; x: number; y: number } | { hovered: true } | { picked: PickedElement } | { none: true } | { elsewhere: true };

/** What the sink page reports. The point is a fraction of the sink, which covers the top viewport. */
export type SinkInput = { kind: "picker-input"; pickId: string; type: "move" | "leave" | "press" | "cancel"; fx?: number; fy?: number };

/** How the pick ended for the tab. `switched`: the person moved to another tab; `busy`: the agent's own input
 * was being delivered there; `interrupted`: the agent's input started while picking. */
export type PickResult =
  | { status: "picked"; element: PickedElement; frameId: number }
  | { status: "cancelled" | "timeout" | "navigated" | "closed" | "unavailable" | "switched" | "busy" | "interrupted" };

/** The one answer the side panel gets on the picker port. */
export type PickAnswer =
  | { ok: true; result: PickResult & { tabId: number; tabTitle?: string; tabUrl?: string } }
  | { ok: false; error: { message: string } };

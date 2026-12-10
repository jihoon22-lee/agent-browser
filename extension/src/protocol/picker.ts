/** The port the side panel opens for one element pick. Disconnecting it (the panel closed or the
 * person cancelled) ends the pick in every frame. */
export const PICKER_PORT = "element-picker";

/** The element the person clicked, as read from the page. Every field is page content, clipped. */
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

/** One frame's answer to picker-start. */
export type PickReply = { picked: PickedElement } | { cancelled: true } | { stopped: true };

/** How the pick ended for the tab. */
export type PickResult =
  | { status: "picked"; element: PickedElement; frameId: number }
  | { status: "cancelled" | "timeout" | "navigated" | "closed" | "unavailable" };

/** The one answer the side panel gets on the picker port. */
export type PickAnswer =
  | { ok: true; result: PickResult & { tabId: number; tabTitle?: string; tabUrl?: string } }
  | { ok: false; error: { message: string } };

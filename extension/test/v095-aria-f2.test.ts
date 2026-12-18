import { runAction } from "../src/content/actions";
import { resetRegistry } from "../src/content/refs";
import { takeSnapshot } from "../src/content/snapshot";
import { textConditions } from "../src/content/wait";
import { accessibleName, roleOf } from "../src/content/dom";

beforeEach(() => { document.body.innerHTML = ""; resetRegistry(); });

const refOf = (name: string) =>
  takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 4000, offset: 0, checkLayout: false })
    .elements.find(e => e.name === name)!.ref;

describe("F2 ARIA composite widgets and DOM/snapshot/wait accuracy", () => {
  it("browser_select toggles ARIA switch and checkbox and verifies aria-checked", async () => {
    document.body.innerHTML = '<button role="switch" aria-checked="false">Dark mode</button><div role="checkbox" aria-checked="false" tabindex="0">Agree</div>';
    const sw = document.querySelector('[role="switch"]')!;
    sw.addEventListener("click", () => { sw.setAttribute("aria-checked", sw.getAttribute("aria-checked") === "true" ? "false" : "true"); });
    const cb = document.querySelector('[role="checkbox"]')!;
    cb.addEventListener("click", () => { cb.setAttribute("aria-checked", "true"); });

    await expect(runAction("select", { ref: refOf("Dark mode"), checked: true }))
      .resolves.toMatchObject({ executed: true, verified: { checked: true, matches: true, role: "switch" } });
    expect(sw.getAttribute("aria-checked")).toBe("true");
    // Already true: no duplicate click.
    await expect(runAction("select", { ref: refOf("Dark mode"), checked: true }))
      .resolves.toMatchObject({ executed: false, verified: { checked: true, matches: true } });
    // Toggle back off.
    await expect(runAction("select", { ref: refOf("Dark mode"), checked: false }))
      .resolves.toMatchObject({ executed: true, verified: { checked: false, matches: true } });
    await expect(runAction("select", { ref: refOf("Agree"), checked: true }))
      .resolves.toMatchObject({ executed: true, verified: { checked: true, matches: true, role: "checkbox" } });
  });

  it("browser_select rejects ARIA switch if page refuses state change (no false success)", async () => {
    document.body.innerHTML = '<button role="switch" aria-checked="false">Locked switch</button>';
    await expect(runAction("select", { ref: refOf("Locked switch"), checked: true }))
      .rejects.toMatchObject({ code: "ELEMENT_NOT_INTERACTABLE", details: { executed: true, checked: false } });
  });

  it("browser_select opens ARIA combobox popup, chooses an option, and verifies selection", async () => {
    document.body.innerHTML = `
      <button role="combobox" aria-expanded="false" aria-controls="menu">Sort: Relevance</button>
      <div id="menu" role="listbox" hidden>
        <div role="option" aria-selected="true">Relevance</div>
        <div role="option" aria-selected="false">Price: Low to High</div>
      </div>
    `;
    const combo = document.querySelector('[role="combobox"]')!;
    const menu = document.getElementById("menu")!;
    const opts = [...menu.querySelectorAll('[role="option"]')];
    combo.addEventListener("click", () => {
      combo.setAttribute("aria-expanded", "true");
      menu.hidden = false;
    });
    for (const opt of opts) {
      opt.addEventListener("click", () => {
        for (const o of opts) o.setAttribute("aria-selected", o === opt ? "true" : "false");
        combo.textContent = `Sort: ${opt.textContent}`;
        menu.hidden = true;
      });
    }
    await expect(runAction("select", { ref: refOf("Sort: Relevance"), option: "Price: Low to High" }))
      .resolves.toMatchObject({ executed: true, verified: { label: "Price: Low to High", matches: true, role: "combobox" } });
    expect(opts[1]!.getAttribute("aria-selected")).toBe("true");
  });

  it("recognizes input[type=image] as button with alt name, SVG pointer targets, hidden checkbox labels, and shadow nestedLabel", () => {
    document.body.innerHTML = `
      <input type="image" alt="Submit icon">
      <svg id="close-svg" style="cursor:pointer"><title>Close icon</title></svg>
      <input id="hcb" type="checkbox" style="display:none"><label for="hcb">Styled toggle</label>
      <div id="shadow-btn" role="button" tabindex="0"></div>
      <div id="shadow-host"><button id="unslotted">Ghost</button></div>
      <a href="https://example.test/doc" target="_blank">External doc</a>
    `;
    const shadowBtn = document.getElementById("shadow-btn")!;
    const sr = shadowBtn.attachShadow({ mode: "open" });
    sr.innerHTML = '<svg><title>Shadow Close</title></svg>';
    const host = document.getElementById("shadow-host")!;
    const hostSr = host.attachShadow({ mode: "open" });
    hostSr.innerHTML = '<span>No slot</span>';

    const img = document.querySelector('input[type="image"]')!;
    expect(roleOf(img)).toBe("button");
    expect(accessibleName(img)).toBe("Submit icon");
    expect(accessibleName(shadowBtn)).toBe("Shadow Close");

    const snap = takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 4000, offset: 0, checkLayout: false });
    const names = snap.elements.map(e => e.name);
    expect(names).toContain("Submit icon");
    expect(names).toContain("Close icon");
    expect(names).toContain("Styled toggle");
    expect(names).toContain("Shadow Close");
    expect(names).not.toContain("Ghost");
    const extLink = snap.elements.find(e => e.name === "External doc");
    expect(extLink?.opensNewTab).toBe(true);
  });

  it("snapshot query matches words past 80 chars and textConditions.element matches 80-char clipped names", () => {
    const longLabel = "Very long product button description that exceeds eighty characters easily before naming SPECIALSKU99";
    document.body.innerHTML = `<button>${longLabel}</button>`;
    const snap = takeSnapshot({ snapshotId: 1, frameId: 0, maxChars: 4000, offset: 0, query: "SPECIALSKU99", checkLayout: false });
    expect(snap.elements).toHaveLength(1);
    const clippedName = snap.elements[0]!.name;
    expect(clippedName.length).toBeLessThanOrEqual(80);
    expect(textConditions({ element: clippedName })).toEqual({ element: true });
    expect(textConditions({ element: longLabel })).toEqual({ element: true });
  });
});

import { attachmentFor, attachmentForAsync, attachmentRegistry, MAX_ATTACHMENT_BYTES } from "../src/background/uploads";

const file = (name: string, bytes = 3, mime = "image/png") => ({ name, mime, dataUrl: `data:${mime};base64,` + "A".repeat(Math.ceil(bytes / 3) * 4) });

it("keeps a request's attachments to that request until it is forgotten", () => {
  const r = attachmentRegistry();
  expect(r.register("A", [file("a.png")])).toEqual({ accepted: ["a.png"], skipped: [] });
  expect(r.take("B", "a.png")).toBeUndefined();
  expect(r.take("A", "a.png")).toMatchObject({ name: "a.png", mime: "image/png" });
  r.forget("A");
  expect(r.take("A", "a.png")).toBeUndefined();
});
it("skips files over the size limit and beyond five per request", () => {
  const r = attachmentRegistry();
  const big = file("big.bin", MAX_ATTACHMENT_BYTES + 3, "application/octet-stream");
  const result = r.register("A", [big, ...["1", "2", "3", "4", "5", "6"].map(n => file(`${n}.png`))]);
  expect(result).toEqual({ accepted: ["1.png", "2.png", "3.png", "4.png", "5.png"], skipped: ["big.bin", "6.png"] });
  expect(r.take("A", "big.bin")).toBeUndefined();
  expect(r.take("A", "6.png")).toBeUndefined();
});
it("accepts only data URLs with a plain file name", () => {
  const r = attachmentRegistry();
  expect(r.register("A", [{ name: "x.png", mime: "image/png", dataUrl: "https://example.test/x.png" }, { name: "", mime: "image/png", dataUrl: "data:image/png;base64,AAAA" }, { name: "../x.png", mime: "image/png", dataUrl: "data:image/png;base64,AAAA" }]).accepted).toEqual([]);
});
it("gives an attachment only to the panel request the Bridge says owns the operation", () => {
  const r = attachmentRegistry();
  r.register("A", [file("a.png")]);
  expect(attachmentFor(r, { requestId: "A" }, "A", "a.png")).toMatchObject({ name: "a.png" });
  expect(attachmentFor(r, { requestId: "A" }, undefined, "a.png")).toBeUndefined();
  expect(attachmentFor(r, { requestId: "A" }, "B", "a.png")).toBeUndefined();
  expect(attachmentFor(r, undefined, "A", "a.png")).toBeUndefined();
});
it("two attachments with the same name both stay uploadable under distinct names", () => {
  const r = attachmentRegistry();
  expect(r.register("A", [file("a.png"), file("a.png"), file("a.png"), file("README"), file("README")]).accepted).toEqual(["a.png", "a (2).png", "a (3).png", "README", "README (2)"]);
  expect(r.take("A", "a (2).png")).toMatchObject({ name: "a (2).png" });
});

function sessionArea() {
  const items: Record<string,unknown> = {};
  return {
    get: vi.fn(async (key:string) => ({[key]:items[key]})),
    set: vi.fn(async (entries:Record<string,unknown>) => { Object.assign(items,entries); }),
    remove: vi.fn(async (key:string) => { delete items[key]; }),
    items,
  };
}

it("recovers small attachments once after worker restart and requires the same live panel request", async () => {
  const area = sessionArea();
  attachmentRegistry(() => area).register("A", [file("first"),file("last")]);
  const restored = attachmentRegistry(() => area);
  expect(await attachmentForAsync(restored, {requestId:"A"}, "B", "first")).toBeUndefined();
  expect(area.get).not.toHaveBeenCalled();
  const read = (name:string) => attachmentForAsync(restored,{requestId:"A"},"A",name);
  expect(await Promise.all([read("first"),read("last")])).toEqual([file("first"),file("last")]);
  expect(await read("not-attached")).toBeUndefined();
  expect(area.get).toHaveBeenCalledTimes(1);
  restored.forget("A");
  expect(area.items).toEqual({});
});

it("does not resurrect a request when a storage read returns after Stop or replacement", async () => {
  for (const replace of [false,true]) {
    const area = sessionArea();
    const r = attachmentRegistry(() => area);
    let finish!: () => void;
    area.get.mockImplementationOnce(key => new Promise(resolve => { finish = () => resolve({[key]:[file("old")]}); }));
    const read = r.takeOrRestore("A", "old");
    if (replace) r.register("A", [file("new")]);
    else r.forget("A");
    finish();
    expect(await read).toBeUndefined();
    expect(r.take("A","old")).toBeUndefined();
    if (replace) expect(r.take("A","new")).toEqual(file("new"));
  }
});

it("orders Stop after a pending session write and clears old data for a memory-only replacement", async () => {
  const area = sessionArea(), r = attachmentRegistry(() => area);
  let finish!: () => void;
  area.set.mockImplementationOnce(entries => new Promise(resolve => {
    finish = () => { Object.assign(area.items,entries); resolve(); };
  }));
  r.register("A",[file("first")]);
  r.forget("A");
  finish();
  await vi.waitFor(() => expect(area.items).toEqual({}));
  r.register("B",[file("small")]);
  await vi.waitFor(() => expect(Object.keys(area.items)).toHaveLength(1));
  r.register("B",[file("large",4*1024*1024)]);
  expect(await r.takeOrRestore("B","small")).toBeUndefined();
  expect(r.take("B","large")?.name).toBe("large");
  await vi.waitFor(() => expect(area.items).toEqual({}));
});

it("keeps a memory-only file on quota failure and ignores malformed session data", async () => {
  const area = sessionArea(), r = attachmentRegistry(() => area);
  area.set.mockRejectedValueOnce(new Error("quota"));
  r.register("A",[file("a")]);
  expect(await r.takeOrRestore("A","a")).toEqual(file("a"));
  area.get.mockImplementationOnce(async key => ({[key]:[file("../path")]}));
  expect(await r.takeOrRestore("B","../path")).toBeUndefined();
  area.get.mockRejectedValueOnce(new Error("unavailable"));
  expect(await r.takeOrRestore("C","c")).toBeUndefined();
  expect(await attachmentRegistry().takeOrRestore("D","d")).toBeUndefined();
});

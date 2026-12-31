import { useEffect, useState } from "react";
import { callAutomationBridge, type SiteNote } from "../automation-types";
import { PlusIcon } from "../Icons";
import { SessionMenu } from "../SessionActions";
import type { Hub } from "./hub";
import { Choose, currentPage, Field, Form, ListHead, PageHead, Row, type Option } from "./parts";
import { SiteCheck } from "./SiteCheck";

const short = (address: string) => address.replace(/^https?:\/\//i, "");

export function SiteView({ hub }: { hub: Hub }) {
  const { notes } = hub.lists;
  return <>
    <section aria-label="사이트 메모">
      <ListHead title="사이트 메모" count={notes?.length}><button type="button" className="hub-add" onClick={() => hub.open({ name: "note" })}><PlusIcon size={13} />새로 만들기</button></ListHead>
      {notes?.length === 0 && <p className="hub-empty">사이트마다 알아 둘 점을 적어 두면 그 사이트에서 작업할 때 에이전트가 참고합니다.</p>}
      {!!notes?.length && <ul className="hub-list">{notes.map(note => <Row key={note.id} title={note.title} lines={[note.notes, short(note.urlPattern || note.origin)]} onOpen={() => hub.open({ name: "note", id: note.id })}>
        <SessionMenu label={`${note.title} 메뉴`} actions={[
          { label: "삭제", confirm: `‘${note.title}’ 메모를 삭제할까요?`, run: () => void hub.act(async () => { await callAutomationBridge("sitenote.delete", { id: note.id }); await hub.reload("notes"); }) },
        ]} />
      </Row>)}</ul>}
    </section>
    <SiteCheck hub={hub} />
  </>;
}

type Where = "site" | "below" | "manual";
/** Where a note about the page can apply: the whole site, or everything from this page's path on. */
function placesOf(url: string): { site: string; below?: string } {
  const { origin, pathname } = new URL(url);
  return { site: origin, below: pathname === "/" ? undefined : `${origin}${pathname}*` };
}

export function NoteForm({ hub, record, preset }: { hub: Hub; record?: SiteNote; preset?: Partial<SiteNote> }) {
  const first = record ?? preset ?? {}, known = first.urlPattern || first.origin;
  const [where, setWhere] = useState<Where>("manual"), [address, setAddress] = useState(known ?? ""), [title, setTitle] = useState(first.title ?? ""), [notes, setNotes] = useState(first.notes ?? "");
  const [places, setPlaces] = useState<ReturnType<typeof placesOf>>();
  useEffect(() => { if (!known) void currentPage().then(page => { if (page) { setPlaces(placesOf(page.url)); setWhere("site"); } }); }, []);

  const save = async () => {
    const place = (where === "manual" ? address : places?.[where] ?? "").trim();
    let origin = "";
    // A star is no address, but the site before it is.
    try { const url = new URL(place.replaceAll("*", "")); if (/^https?:$/.test(url.protocol)) origin = url.origin; } catch { /* told below */ }
    if (!origin) throw Error("주소를 http:// 또는 https://로 시작하게 적으세요.");
    if (!title.trim()) throw Error("제목을 입력하세요.");
    if (!notes.trim()) throw Error("메모를 적으세요.");
    await callAutomationBridge("sitenote.save", { note: {
      ...record, id: record?.id ?? `sn-${Date.now().toString(36)}`, origin, urlPattern: place.replace(/[/*]+$/, "") === origin ? undefined : place,
      title: title.trim(), notes: notes.trim(), approvedByUser: true,
    } });
    await hub.reload("notes");
    hub.back();
    hub.say({ text: "저장했습니다." });
  };
  const options: Option[] = places ? [["site", `${short(places.site)} 전체`], ...(places.below ? [["below", `${short(places.below).slice(0, -1)} 아래`] as const] : []), ["manual", "직접 적기"]] : [];
  return <>
    <PageHead hub={hub} title={record ? record.title : "새 사이트 메모"} />
    <Form onCancel={hub.back} save={save}>
      {places && <Choose label="어디에" value={where} change={value => setWhere(value as Where)} options={options} />}
      {where === "manual" && <Field label="주소" hint="주소 끝에 *를 붙이면 그 아래 페이지까지 모두 해당합니다."><input value={address} spellCheck={false} placeholder="https://" onChange={event => setAddress(event.target.value)} /></Field>}
      <Field label="제목"><input value={title} maxLength={120} placeholder="예: 검색하는 법" onChange={event => setTitle(event.target.value)} /></Field>
      <Field label="메모"><textarea rows={4} value={notes} placeholder="예: Enter 대신 검색 버튼을 눌러야 합니다." onChange={event => setNotes(event.target.value)} /></Field>
    </Form>
  </>;
}

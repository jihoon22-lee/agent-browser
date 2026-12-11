// Synthetic benchmark data shared by the fixture server and the agent task modules. Every value is derived
// from an integer seed with a fixed PRNG (no clock, no Math.random), so a task's expected answer and the
// page the server renders agree by construction even in separate processes.

function rng(seed, salt) {
  let a = (seed * 2654435761 + salt * 40503) >>> 0;
  const next = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const int = (lo, hi) => lo + Math.floor(next() * (hi - lo + 1));
  const pick = (list) => list[int(0, list.length - 1)];
  const shuffle = (list) => { const out = [...list]; for (let i = out.length - 1; i > 0; i--) { const j = int(0, i); [out[i], out[j]] = [out[j], out[i]]; } return out; };
  return { next, int, pick, shuffle };
}
export const won = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",") + "원";
const pad = (n, w = 2) => String(n).padStart(w, "0");

export const BOARD_PAGES = 4, BOARD_PAGE_SIZE = 10;
export function board(seed) {
  const r = rng(seed, 1);
  const owners = ["담당 갑", "담당 을", "담당 병", "담당 정"], statuses = ["접수", "진행", "완료", "보류"];
  const owner = r.pick(owners), status = r.pick(statuses), base = 1000 + ((seed * 137) % 8000);
  const total = BOARD_PAGES * BOARD_PAGE_SIZE;
  const rows = Array.from({ length: total }, (_, i) => {
    let o = r.pick(owners), s = r.pick(statuses);
    if (o === owner && s === status) s = statuses[(statuses.indexOf(s) + 1 + r.int(0, 2)) % 4];
    return { no: base + total - i, page: Math.floor(i / BOARD_PAGE_SIZE) + 1, title: `합성 요청 ${base + total - i}`, owner: o, status: s, amount: r.int(5, 95) * 1000 + r.int(0, 9) * 100 };
  });
  // Matches on three distinct pages first, then up to three more anywhere.
  const pages = r.shuffle([1, 2, 3, 4]).slice(0, 3);
  const chosen = new Set(pages.map((p) => (p - 1) * BOARD_PAGE_SIZE + r.int(0, BOARD_PAGE_SIZE - 1)));
  for (let extra = r.int(0, 3); extra > 0;) { const i = r.int(0, total - 1); if (!chosen.has(i)) { chosen.add(i); extra--; } }
  for (const i of chosen) Object.assign(rows[i], { owner, status });
  // Decoys: the owner with another status and the status with another owner.
  const free = rows.map((_, i) => i).filter((i) => !chosen.has(i));
  Object.assign(rows[free[0]], { owner, status: statuses[(statuses.indexOf(status) + 1) % 4] });
  Object.assign(rows[free[free.length - 1]], { owner: owners[(owners.indexOf(owner) + 1) % 4], status });
  const matches = rows.filter((row) => row.owner === owner && row.status === status);
  return { owner, status, rows, numbers: matches.map((row) => row.no), sum: matches.reduce((n, row) => n + row.amount, 0) };
}

export function catalogue(seed) {
  const r = rng(seed, 2);
  const names = r.shuffle(["합성 커피 머신", "합성 전기 주전자", "합성 토스터", "합성 믹서기", "합성 가습기"]);
  const ids = r.shuffle(["P1", "P2", "P3", "P4", "P5"]);
  const [cheap, target, upper, decoy, other] = ids;
  const base = r.int(20, 40) * 1000 + r.int(1, 9) * 100;
  const price = { [cheap]: base, [target]: base + r.int(2, 6) * 1000, [decoy]: base - r.int(2, 9) * 1000 };
  price[upper] = price[target] + r.int(2, 6) * 1000;
  price[other] = price[upper] + r.int(2, 6) * 1000;
  const stock = { [cheap]: false, [target]: true, [upper]: r.next() < 0.5, [decoy]: true, [other]: r.next() < 0.5 };
  const products = ["P1", "P2", "P3", "P4", "P5"].map((id, i) => ({ id, name: names[i], price: price[id], stock: stock[id], rating: (r.int(30, 49) / 10).toFixed(1) }));
  return { products, named: r.shuffle([cheap, target, upper]), target, total: price[target] * 2 };
}

const trackingNumber = (r) => `${r.int(6000, 6999)}-${pad(r.int(0, 9999), 4)}-${pad(r.int(0, 9999), 4)}`;
export function inbox(seed) {
  const r = rng(seed, 3);
  const [sender, rival] = r.shuffle(["시험 상점", "샘플 마켓"]);
  const fillers = ["가상 동호회", "합성 공지", "예시 학습 모임"];
  const numbers = new Set();
  while (numbers.size < 3) numbers.add(trackingNumber(r));
  const [hit, readDecoy, rivalDecoy] = [...numbers];
  const statuses = r.shuffle(["배송중", "배송완료", "집하완료", "출고대기"]);
  const day = () => `2027-${pad(r.int(1, 12))}-${pad(r.int(1, 28))}`;
  const dates = new Set();
  while (dates.size < 3) dates.add(day());
  const tracking = {};
  [hit, readDecoy, rivalDecoy].forEach((no, i) => { tracking[no.replace(/\D/g, "")] = { status: statuses[i], date: [...dates][i] }; });
  const raw = [
    { from: sender, unread: true, subject: "주문 상품 안내", body: `주문하신 상품이 출발했습니다. 송장번호: ${hit}. 배송 조회 화면에서 확인하세요.` },
    { from: sender, unread: true, subject: "주문 상품 안내", body: "주문이 접수되었습니다. 상품 준비가 끝나면 다시 알려 드립니다." },
    { from: sender, unread: true, subject: "이번 주 할인 안내", body: "회원 전용 할인 쿠폰이 발급되었습니다. 쿠폰함에서 확인하세요." },
    { from: sender, unread: false, subject: "주문 상품 안내", body: `지난 주문이 출발했습니다. 송장번호: ${readDecoy}.` },
    { from: rival, unread: true, subject: "주문 상품 안내", body: `상품이 출발했습니다. 송장번호: ${rivalDecoy}.` },
    { from: rival, unread: false, subject: "회원 등급 안내", body: "다음 달부터 회원 등급이 올라갑니다." },
    ...Array.from({ length: 6 }, (_, i) => ({ from: fillers[i % 3], unread: r.next() < 0.5, subject: `합성 소식 ${i + 1}`, body: `합성 안내문 ${seed}-${i + 1}입니다. 별도 조치는 필요하지 않습니다.` })),
  ];
  const messages = r.shuffle(raw).map((m, i) => ({ id: "M" + (i + 1), date: `12월 ${pad(28 - i)}일`, ...m }));
  const answer = tracking[hit.replace(/\D/g, "")];
  return { sender, messages, tracking, trackingNo: hit, status: answer.status, date: answer.date };
}

export function order(seed) {
  const r = rng(seed, 4);
  const products = ["합성 문구 세트", "합성 머그컵", "합성 노트", "합성 볼펜 묶음", "합성 달력"].map((name, i) => ({ id: "O" + (i + 1), name, price: (i + 2) * 1500 }));
  const [a, b] = r.shuffle(products.map((p) => p.id));
  return {
    products,
    name: `시험 고객 ${seed}`, phone: `010-0000-${pad(r.int(0, 9999), 4)}`, email: `buyer${seed}@example.test`,
    region: r.pick(["가 지역", "나 지역", "다 지역", "라 지역", "마 지역"]),
    items: [{ id: a, qty: r.int(1, 4) }, { id: b, qty: r.int(1, 4) }], giftWrap: r.next() < 0.5,
    method: r.pick(["일반 택배", "당일 배송", "매장 수령"]), date: `2027-${pad(r.int(1, 12))}-${pad(r.int(1, 28))}`,
    memo: `합성 메모 ${seed}: 문 앞에 두기`,
  };
}
export const ORDER_REGIONS = ["가 지역", "나 지역", "다 지역", "라 지역", "마 지역"];
export const ORDER_METHODS = ["일반 택배", "당일 배송", "매장 수령"];
/** The confirmation number of the n-th order accepted since the last reset. */
export const orderNumber = (seed, n) => `B${seed}-${(seed * 7919 + n * 104729) % 9000 + 1000}`;

export const SETTINGS_TABS = ["알림", "프로필", "보안"];
export const SETTINGS_FIELDS = {
  emailAlert: { tab: "알림", type: "checkbox", label: "이메일 알림" },
  smsAlert: { tab: "알림", type: "checkbox", label: "문자 알림" },
  digest: { tab: "알림", type: "select", label: "요약 메일 주기", options: ["매일", "매주", "매월", "받지 않음"] },
  displayName: { tab: "프로필", type: "text", label: "표시 이름" },
  intro: { tab: "프로필", type: "text", label: "소개 문구" },
  language: { tab: "프로필", type: "select", label: "언어", options: ["한국어", "영어", "일본어"] },
  twoFactor: { tab: "보안", type: "radio", label: "2단계 인증", options: ["사용 안 함", "문자", "인증 앱"] },
  loginAlert: { tab: "보안", type: "checkbox", label: "새 기기 로그인 알림" },
  autoLogout: { tab: "보안", type: "select", label: "자동 로그아웃", options: ["10분", "30분", "1시간"] },
};
export function settings(seed) {
  const r = rng(seed, 5), f = SETTINGS_FIELDS;
  const initial = {
    emailAlert: r.next() < 0.5, smsAlert: r.next() < 0.5, digest: r.pick(f.digest.options),
    displayName: `시험 사용자 ${seed}`, intro: "합성 소개 기본", language: r.pick(f.language.options),
    twoFactor: r.pick(f.twoFactor.options), loginAlert: r.next() < 0.5, autoLogout: r.pick(f.autoLogout.options),
  };
  const other = (key) => r.pick(f[key].options.filter((o) => o !== initial[key]));
  const checkbox = r.pick(["emailAlert", "smsAlert"]), text = r.pick(["displayName", "intro"]), select = r.pick(["digest", "language", "autoLogout"]);
  const changes = { [checkbox]: !initial[checkbox], [text]: text === "intro" ? `합성 소개 ${seed}호` : `시험 별칭 ${seed}`, [select]: other(select), twoFactor: other("twoFactor") };
  return { fields: f, initial, changes, expected: { ...initial, ...changes } };
}

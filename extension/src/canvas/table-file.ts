// Turns the file a user picks into rows. The Bridge parses it; the browser only reads it and its text encoding.
import { callAutomationBridge, type TabularData } from "../sidepanel/automation-types";

const TEXT = ["csv", "tsv", "json"], WORKBOOK = ["xlsx", "xls", "ods"];
export const ACCEPT = [...TEXT, ...WORKBOOK].map(format => "." + format).join();
/** The Bridge's own limit, told before a large file has been read for nothing. */
const MAX_BYTES = 10 * 1024 * 1024;

/** Excel in Korean Windows saves CSV in the Windows code page and "유니코드 텍스트" in UTF-16. */
export function decodeText(bytes: Uint8Array): string {
  const wide = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : "";
  for (const encoding of wide ? [wide] : ["utf-8", "euc-kr"]) {
    try { return new TextDecoder(encoding, { fatal: true }).decode(bytes); } catch { /* Not this one. */ }
  }
  throw Error("글자 형식을 읽지 못했습니다. 파일을 UTF-8로 저장하세요.");
}

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

/** Explorer's "경로로 복사" puts quotes around a path. */
export const cleanPath = (path: string) => path.trim().replace(/^"(.*)"$/, "$1").trim();

/** `source` is a picked file, or the path of one that the Bridge opens itself. */
export async function readTable(source: File | string, sheet?: string): Promise<TabularData> {
  const parse = async (method: string, params: Record<string, unknown>) =>
    (await callAutomationBridge<{ data: TabularData }>(method, { ...params, ...(sheet && { sheet }) })).data;
  if (typeof source === "string") return parse("batch.parseFile", { path: source });
  const format = source.name.split(".").pop()!.toLowerCase(), workbook = WORKBOOK.includes(format);
  if (!workbook && !TEXT.includes(format)) throw Error("CSV, TSV, JSON, XLSX 파일만 읽을 수 있습니다.");
  if (source.size > MAX_BYTES) throw Error("파일이 너무 큽니다. 10MB까지 읽을 수 있습니다.");
  const bytes = new Uint8Array(await source.arrayBuffer());
  return parse("batch.parseInline", { format, ...(workbook ? { base64: base64(bytes) } : { text: decodeText(bytes) }) });
}

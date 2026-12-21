//! A projection of native messages for the existing panel. No transcript is
//! persisted by the Bridge. Pi supplies history on request, ACP replays on load.
use crate::server::now_ms;
use serde_json::{Value, json};
use std::collections::VecDeque;

// Retain complete turns and reserve room for the current prompt, metadata,
// terminal status and WebSocket envelope within the 16 MiB frame.
const PAST_BYTES: usize = 8 * 1024 * 1024;
const PART_BYTES: usize = 4 * 1024 * 1024;

fn size(value: &Value) -> usize {
    serde_json::to_vec(value).map_or(0, |v| v.len() + 1)
}

#[derive(Default)]
pub(super) struct Transcript {
    session: String,
    rows: VecDeque<Value>,
    past: VecDeque<usize>,
    current_bytes: usize,
    serial: u64,
    part: u64,
}

pub(super) fn prompt_text(message: &str, id: &str, instructions: &str) -> String {
    format!("<agentbrowser id=\"{id}\">\n{instructions}\n</agentbrowser>\n{message}")
}

fn user_prompt(text: &str) -> (Option<&str>, &str) {
    if let Some((id, tail)) = text
        .strip_prefix("<agentbrowser id=\"")
        .and_then(|s| s.split_once("\">\n"))
        && crate::server::binding::session_id(id)
        && let Some((_, user)) = tail.split_once("\n</agentbrowser>\n")
    {
        return (Some(id), user);
    }
    (None, text)
}

fn text_of(raw: &Value) -> String {
    if let Some(s) = raw.as_str() {
        return s.into();
    }
    raw.as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| v["text"].as_str().or_else(|| v["content"]["text"].as_str()))
        .collect::<Vec<_>>()
        .join("\n")
}

fn clip(s: &str, max: usize) -> String {
    if s.len() <= max {
        s.into()
    } else {
        format!("{}…", &s[..s.floor_char_boundary(max)])
    }
}

fn tool_label(name: &str) -> &str {
    name.strip_prefix("mcp__agentbrowser__")
        .or_else(|| name.strip_prefix("mcp__agentbrowser_"))
        .unwrap_or(name)
}

impl Transcript {
    pub fn new(id: &str) -> Self {
        Self {
            session: id.into(),
            ..Self::default()
        }
    }
    pub fn messages(&self) -> Value {
        Value::Array(self.rows.iter().cloned().collect())
    }

    fn archive(&mut self) {
        if self.rows.is_empty() {
            return;
        }
        self.past
            .push_back(self.rows.iter().rev().take(2).map(size).sum());
        self.current_bytes = 0;
        while self.past.len() >= 100 || self.past.iter().sum::<usize>() > PAST_BYTES {
            self.past.pop_front();
            self.rows.pop_front();
            self.rows.pop_front();
        }
    }

    // A turn can contain thousands of large snapshots. Drop older parts in
    // batches so the newest tool result, final reply and error stay visible.
    fn account(&mut self, bytes: usize) {
        self.current_bytes += bytes;
        let Some(row) = self.rows.back_mut() else {
            return;
        };
        let message = row["info"]["id"].clone();
        let Some(parts) = row["parts"].as_array_mut() else {
            return;
        };
        if self.current_bytes <= PART_BYTES && parts.len() <= 2048 {
            return;
        }
        let mut keep = 0;
        self.current_bytes = 0;
        for part in parts.iter().rev().take(1024) {
            let n = size(part);
            if keep > 0 && self.current_bytes + n > PART_BYTES / 2 {
                break;
            }
            self.current_bytes += n;
            keep += 1;
        }
        parts.drain(..parts.len() - keep);
        let notice = json!({
            "id":format!("shortened_{}",self.serial),"type":"text",
            "messageID":message,"sessionID":self.session,
            "text":"대화가 길어 앞부분의 일부 내용을 패널에서 생략했습니다."
        });
        self.current_bytes += size(&notice);
        parts.insert(0, notice);
    }
    pub fn start(&mut self, id: &str, prompt: &str, model: &Value, agent: &str) {
        self.finish(None);
        self.archive();
        self.serial += 1;
        let session = &self.session;
        let now = now_ms();
        let assistant = format!("reply_{id}");
        self.rows.push_back(json!({"info":{"id":id,"sessionID":session,"role":"user","model":model,"agent":agent,"time":{"created":now}},
            "parts":[{"id":format!("p_{id}"),"messageID":id,"sessionID":session,"type":"text","text":clip(prompt,256*1024)}]}));
        self.rows.push_back(json!({"info":{"id":assistant,"sessionID":session,"role":"assistant","parentID":id,"agent":agent,
            "providerID":model["providerID"],"modelID":model["modelID"],"time":{"created":now}},"parts":[]}));
    }
    fn replay_user(&mut self, s: &str) {
        let (id, user) = user_prompt(s);
        let fallback = format!("history_{}", self.serial);
        self.start(id.unwrap_or(&fallback), user, &Value::Null, "");
    }
    fn add(&mut self, mut part: Value) {
        let Some(row) = self.rows.back_mut() else {
            return;
        };
        self.part += 1;
        part["id"] = json!(format!("part_{}", self.part));
        part["messageID"] = row["info"]["id"].clone();
        part["sessionID"] = json!(self.session);
        if let Some(parts) = row["parts"].as_array_mut() {
            let n = size(&part);
            parts.push(part);
            self.account(n);
        }
    }
    fn delta(&mut self, kind: &str, text: &str) {
        if text.is_empty() {
            return;
        }
        if let Some(last) = self
            .rows
            .back_mut()
            .and_then(|v| v["parts"].as_array_mut())
            .and_then(|p| p.last_mut())
            && last["type"] == kind
            && let Value::String(current) = &mut last["text"]
        {
            if current.len() < 512 * 1024 {
                let end = text.floor_char_boundary((512 * 1024 - current.len()).min(text.len()));
                current.push_str(&text[..end]);
                // Account for JSON escapes without re-encoding the full message.
                self.account(serde_json::to_vec(&text[..end]).map_or(0, |v| v.len() - 2));
            }
            return;
        }
        self.add(json!({"type":kind,"text":clip(text,512*1024)}));
    }
    fn tool(&mut self, id: &Value, name: &Value, input: &Value) {
        if !id.as_str().is_some_and(|s| s.len() <= 1024) {
            return;
        }
        let input = if serde_json::to_vec(input).is_ok_and(|v| v.len() <= 64 * 1024) {
            input.clone()
        } else {
            json!({})
        };
        self.add(
            json!({"type":"tool","tool":clip(tool_label(name.as_str().unwrap_or("tool")),512),"callID":id,
            "state":{"status":"running","input":input,"time":{"start":now_ms()}}}),
        );
    }
    fn result(&mut self, id: &Value, raw: &Value, failed: bool) {
        if let Some(item) = self
            .rows
            .back_mut()
            .and_then(|v| v["parts"].as_array_mut())
            .and_then(|p| {
                p.iter_mut()
                    .rev()
                    .find(|v| v["callID"] == *id && v["type"] == "tool")
            })
        {
            let st = &mut item["state"];
            st["time"]["end"] = json!(now_ms());
            let text = text_of(raw);
            st["status"] = json!(if failed { "error" } else { "completed" });
            let key = if failed { "error" } else { "output" };
            st[key] = json!(clip(&text, 96 * 1024));
            let added = size(&st[key]) + 64;
            self.account(added);
        }
    }
    pub fn finish(&mut self, error: Option<&str>) {
        if let Some(last) = self.rows.back_mut()
            && last["info"]["time"]["completed"].is_null()
        {
            let now = now_ms();
            last["info"]["time"]["completed"] = json!(now);
            if let Some(error) = error {
                last["info"]["error"] = json!({"name":"HarnessError","data":{"message":error}});
            }
            for part in last["parts"].as_array_mut().into_iter().flatten() {
                if part["type"] == "tool" && part["state"]["status"] == "running" {
                    part["state"]["status"] = json!("error");
                    part["state"]["error"] = json!("Tool stopped without a confirmed result");
                    part["state"]["time"]["end"] = json!(now);
                }
            }
        }
    }
    pub fn restore_receipts(&mut self, entry: &super::Entry) {
        const MESSAGE: &str =
            "이전 요청의 완료를 확인하지 못했습니다. 다시 시도하기 전에 페이지 상태를 확인하세요.";
        for receipt in entry.receipts.iter().filter(|r| !r.completed) {
            if let Some(row) = self
                .rows
                .iter_mut()
                .find(|row| row["info"]["parentID"] == receipt.message)
            {
                row["info"]["error"] =
                    json!({"name":"HarnessInterrupted","data":{"message":MESSAGE}});
            } else if entry
                .receipts
                .back()
                .is_some_and(|r| r.message == receipt.message)
            {
                // The worker may have died before it could flush the last prompt.
                self.start(
                    &receipt.message,
                    "기록되지 않은 요청",
                    &entry.model,
                    &entry.mode,
                );
                self.finish(Some(MESSAGE));
            }
        }
    }

    pub fn pi_history(&mut self, messages: &Value) {
        for m in messages.as_array().into_iter().flatten() {
            match m["role"].as_str() {
                Some("user") => self.replay_user(&text_of(&m["content"])),
                Some("assistant") => {
                    for p in m["content"].as_array().into_iter().flatten() {
                        match p["type"].as_str() {
                            Some("text") => {
                                self.delta("text", p["text"].as_str().unwrap_or_default())
                            }
                            Some("thinking") => {
                                self.delta("reasoning", p["thinking"].as_str().unwrap_or_default())
                            }
                            Some("toolCall") => self.tool(&p["id"], &p["name"], &p["arguments"]),
                            _ => {}
                        }
                    }
                    self.usage(&m["usage"]["input"], &m["usage"]["output"]);
                }
                Some("toolResult") => {
                    self.result(&m["toolCallId"], &m["content"], m["isError"] == true)
                }
                _ => {}
            }
        }
        self.finish(None);
    }
    pub fn pi_event(&mut self, msg: &Value) {
        match msg["type"].as_str() {
            Some("message_update") => {
                let e = &msg["assistantMessageEvent"];
                if let Some(delta) = e["delta"].as_str() {
                    match e["type"].as_str() {
                        Some("text_delta") => self.delta("text", delta),
                        Some("thinking_delta") => self.delta("reasoning", delta),
                        _ => {}
                    }
                }
            }
            Some("message_end") if msg["message"]["role"] == "assistant" => {
                if let Some(last) = self.rows.back_mut() {
                    last["info"]["providerID"] = msg["message"]["provider"].clone();
                    last["info"]["modelID"] = msg["message"]["model"].clone();
                }
                let u = &msg["message"]["usage"];
                self.usage(&u["input"], &u["output"]);
            }
            Some("tool_execution_start") => {
                self.tool(&msg["toolCallId"], &msg["toolName"], &msg["args"])
            }
            Some("tool_execution_end") => self.result(
                &msg["toolCallId"],
                &msg["result"]["content"],
                msg["isError"] == true,
            ),
            _ => {}
        }
    }
    pub fn usage(&mut self, input: &Value, output: &Value) {
        if let Some(row) = self.rows.back_mut()
            && input.is_number()
            && output.is_number()
        {
            let tokens = &mut row["info"]["tokens"];
            for (key, n) in [("input", input), ("output", output)] {
                tokens[key] = json!(
                    tokens[key]
                        .as_u64()
                        .unwrap_or_default()
                        .saturating_add(n.as_u64().unwrap_or_default())
                );
            }
        }
    }
    pub fn omp_update(&mut self, msg: &Value, replay: bool) {
        let text = msg["content"]["text"].as_str().unwrap_or_default();
        match msg["sessionUpdate"].as_str() {
            Some("user_message_chunk") if replay && !text.is_empty() => self.replay_user(text),
            Some("agent_message_chunk") => self.delta("text", text),
            Some("agent_thought_chunk") => self.delta("reasoning", text),
            Some("tool_call") => self.tool(
                &msg["toolCallId"],
                msg.get("name").unwrap_or(&msg["title"]),
                &msg["rawInput"],
            ),
            Some("tool_call_update")
                if matches!(
                    msg["status"].as_str(),
                    Some("completed" | "failed" | "cancelled")
                ) =>
            {
                let result = msg["rawOutput"].get("content").unwrap_or(&msg["content"]);
                self.result(&msg["toolCallId"], result, msg["status"] != "completed");
            }
            _ => {}
        }
    }
}

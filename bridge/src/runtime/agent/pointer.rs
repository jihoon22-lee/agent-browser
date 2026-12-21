//! Pi names the actual provider and model in assistant message_end, and then
//! separately reports tool_execution_start. ACP v1 does not give us equivalent
//! per-call model evidence. The extension also revalidates the live turn,
//! the advertised model input, the image and the current tab before a click.
use serde_json::Value;

const TOOL: &str = "mcp__agentbrowser__browser_pointer";

#[derive(Default)]
pub(super) struct PointerProof {
    call: Option<(String, Value)>,
    running: bool,
}

impl PointerProof {
    pub fn observe_message(&mut self, message: &Value, provider: &str, model: &str, image: bool) {
        *self = Self::default();
        if !image
            || message["role"] != "assistant"
            || message["stopReason"] != "toolUse"
            || message["provider"] != provider
            || message["model"] != model
        {
            return;
        }
        let mut calls = message["content"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|part| part["type"] == "toolCall" && part["name"] == TOOL);
        let Some(part) = calls.next() else { return };
        if calls.next().is_some() {
            return;
        }
        if let Some(id) = part["id"].as_str().filter(|id| !id.is_empty())
            && part["arguments"]["captureId"].is_string()
            && part["arguments"]["x"].is_number()
            && part["arguments"]["y"].is_number()
        {
            self.call = Some((id.to_string(), part["arguments"].clone()));
        }
    }

    pub fn start(&mut self, event: &Value) {
        if let Some((id, args)) = &self.call
            && event["toolCallId"] == *id
        {
            self.running = event["toolName"] == TOOL && event["args"] == *args;
        }
    }

    pub fn end(&mut self, id: &str) {
        if self.call.as_ref().is_some_and(|(active, _)| active == id) {
            *self = Self::default();
        }
    }

    pub fn matches(&self, args: &Value) -> bool {
        self.running
            && self
                .call
                .as_ref()
                .is_some_and(|(_, expected)| expected == args)
    }
}

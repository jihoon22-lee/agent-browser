//! Native approval requests are distinct from our own one-use browser questions.
use super::*;

pub(super) struct Ask {
    pub view: Value,
    target: Target,
}
enum Target {
    Browser(oneshot::Sender<bool>),
    Pi {
        method: String,
        id: Value,
    },
    Acp {
        method: String,
        id: Value,
        options: Value,
    },
}

impl Ask {
    pub fn permission(&self) -> bool {
        self.view["kind"] == "permission"
    }
    pub(super) fn answer(self, w: &Wire, answer: &Value) -> Result<()> {
        match self.target {
            Target::Browser(tx) => tx
                .send(answer["confirm"] == true)
                .map_err(|_| invalid("The browser question expired")),
            Target::Pi { method, id } => {
                let mut reply = json!({"id":id,"type":"extension_ui_response"});
                if answer.is_null() {
                    reply["cancelled"] = json!(true);
                } else if method == "confirm" {
                    reply["confirmed"] = json!(answer["confirm"] == true);
                } else if let Some(value) = answer["value"].as_str() {
                    reply["value"] = json!(value);
                } else {
                    reply["cancelled"] = json!(true);
                }
                w.write(reply)
            }
            Target::Acp {
                method,
                id,
                options,
            } => {
                let result = if method == "session/request_permission" {
                    let kind = if answer == "once" {
                        "allow_once"
                    } else {
                        "reject_once"
                    };
                    let option = options
                        .as_array()
                        .into_iter()
                        .flatten()
                        .find(|o| o["kind"] == kind)
                        .and_then(|o| o["optionId"].as_str());
                    match option {
                        Some(key) => json!({"outcome":{"outcome":"selected","optionId":key}}),
                        None => json!({"outcome":{"outcome":"cancelled"}}),
                    }
                } else if answer.is_object() {
                    json!({"action":"accept","content":answer})
                } else {
                    json!({"action":"decline"})
                };
                w.write(json!({"jsonrpc":"2.0","id":id,"result":result}))
            }
        }
    }
}

fn choices(list: &Value) -> Value {
    Value::Array(
        list.as_array()
            .into_iter()
            .flatten()
            .filter_map(|v| v.as_str())
            .map(|s| json!({"value":s,"label":s}))
            .collect(),
    )
}
fn pi_ask(msg: &Value) -> Option<Ask> {
    let method = msg["method"].as_str()?;
    let field = match method {
        "confirm" => {
            json!({"key":"confirm","type":"boolean","title":msg["message"],"required":true})
        }
        "select" => {
            json!({"key":"value","type":"string","title":msg["title"],"options":choices(&msg["options"]),"required":true})
        }
        "input" | "editor" => {
            json!({"key":"value","type":"string","title":msg["placeholder"],"default":msg["prefill"]})
        }
        _ => return None,
    };
    Some(Ask {
        view: json!({"kind":"form","title":msg["title"],"fields":[field]}),
        target: Target::Pi {
            method: method.to_string(),
            id: msg["id"].clone(),
        },
    })
}

fn acp_ask(msg: &Value) -> Option<Ask> {
    let method = msg["method"].as_str()?;
    let p = &msg["params"];
    let view = match method {
        "session/request_permission" => {
            let tool = &p["toolCall"];
            let title = tool["title"]
                .as_str()
                .or_else(|| tool["name"].as_str())
                .unwrap_or("OMP");
            json!({"kind":"permission","permission":title,"patterns":[title],"onceOnly":true,"metadata":{},
                "source":{"type":"tool","id":tool["toolCallId"]}})
        }
        "elicitation/create" => {
            let schema = &p["requestedSchema"];
            let mut fields = vec![];
            for (name, spec) in schema["properties"].as_object()? {
                if !matches!(
                    spec["type"].as_str(),
                    Some("integer" | "number" | "string" | "boolean")
                ) {
                    return None;
                }
                fields.push(json!({"key":name,"type":spec["type"],"title":spec["title"].as_str().unwrap_or(name),
                    "description":spec["description"].as_str(),"options":choices(&spec["enum"]),
                    "required":schema["required"].as_array().is_some_and(|fields|fields.iter().any(|k|k==name))}));
            }
            json!({"kind":"form","title":p["message"],"fields":fields})
        }
        _ => return None,
    };
    Some(Ask {
        view,
        target: Target::Acp {
            method: method.to_string(),
            id: msg["id"].clone(),
            options: p["options"].clone(),
        },
    })
}

fn insert(s: &mut Session, session: &str, mut ask: Ask) -> String {
    let id = key();
    ask.view["id"] = json!(id);
    ask.view["sessionID"] = json!(session);
    s.asks.insert(id.clone(), ask);
    id
}

impl Agent {
    pub(super) fn disconnected(&self, w: &Wire) {
        let mut state = self.state.lock_or_recover();
        for s in state.live.values_mut().filter(|s| s.wire.id == w.id) {
            s.done(Some(
                "Harness connection lost. Check the browser before retrying.",
            ));
        }
        self.touch();
    }

    pub(super) fn event(&self, w: &Wire, msg: Value) {
        let mut state = self.state.lock_or_recover();
        let matched = state.live.iter_mut().find(|(_, s)| {
            s.wire.id == w.id && (self.pi() || msg["params"]["sessionId"] == s.native)
        });
        if !self.pi() && msg.get("id").is_some() {
            if let Some((id, s)) = matched
                && s.run.as_ref().is_some_and(|r| !r.cancelling)
                && let Some(ask) = acp_ask(&msg)
            {
                insert(s, id, ask);
                self.touch();
            } else {
                let _=w.write(json!({"jsonrpc":"2.0","id":msg["id"],"error":{"code":-32601,"message":"Unsupported or inactive request"}}));
            }
            return;
        }
        let Some((id, s)) = matched else { return };
        if self.pi() && msg["type"] == "extension_ui_request" {
            if let Some(ask) = pi_ask(&msg) {
                if s.run.as_ref().is_some_and(|r| !r.cancelling) {
                    insert(s, id, ask);
                    self.touch();
                } else {
                    let _ = ask.answer(w, &Value::Null);
                }
            }
            return;
        }
        if s.run.is_none() && !s.loading {
            return;
        }
        if self.pi() {
            if let Some(run) = s.run.as_mut() {
                match msg["type"].as_str() {
                    Some("message_end") if msg["message"]["role"] == "assistant" => {
                        run.pointer.observe_message(
                            &msg["message"],
                            &run.provider,
                            &run.model,
                            run.image,
                        );
                    }
                    Some("tool_execution_start") => run.pointer.start(&msg),
                    Some("tool_execution_end") => run
                        .pointer
                        .end(msg["toolCallId"].as_str().unwrap_or_default()),
                    _ => {}
                }
            }
            match msg["type"].as_str() {
                Some("agent_settled") => {
                    let error = if msg["aborted"] == true {
                        Some("The request was cancelled")
                    } else if s.failed {
                        Some("Pi could not complete the request. Check the configured model.")
                    } else {
                        None
                    };
                    let session = id.clone();
                    self.settle(&mut state, &session, error);
                    return;
                }
                Some("message_end") if msg["message"]["role"] == "assistant" => {
                    s.failed = msg["message"]["stopReason"] == "error";
                    s.history.pi_event(&msg);
                }
                Some("message_update" | "tool_execution_start" | "tool_execution_end") => {
                    s.history.pi_event(&msg)
                }
                _ => return,
            }
        } else if msg["method"] == "session/update" {
            s.history.omp_update(&msg["params"]["update"], s.loading);
        } else {
            return;
        }
        s.revision += 1;
        self.touch();
    }

    pub(super) fn reply(&self, id: &str, args: &Value, client: &str) -> Result<Value> {
        let mut state = self.state.lock_or_recover();
        let s = state.ready(id)?;
        if !s
            .run
            .as_ref()
            .is_some_and(|r| !r.cancelling && r.client == client)
        {
            return Err(invalid("That request is no longer active here"));
        }
        let ask = s
            .asks
            .remove(string(args, "questionId")?)
            .ok_or_else(|| invalid("The question is no longer pending"))?;
        self.touch();
        ask.answer(&s.wire, &args["answer"])?;
        Ok(json!({}))
    }

    pub(crate) async fn confirm(&self, owner: &Owner, message: &str) -> bool {
        let (tx, rx) = oneshot::channel();
        let question = {
            let mut state = self.state.lock_or_recover();
            let Ok(s) = state.ready(&owner.session) else {
                return false;
            };
            if !s
                .run
                .as_ref()
                .is_some_and(|r| !r.cancelling && r.request == owner.request)
            {
                return false;
            }
            let view = json!({"kind":"form","fields":[{"key":"confirm","type":"boolean"}],
                "metadata":{"kind":"browser-confirmation","message":message}});
            let id = insert(
                s,
                &owner.session,
                Ask {
                    view,
                    target: Target::Browser(tx),
                },
            );
            self.touch();
            id
        };
        let _guard = RemoveOnCancel {
            agent: self,
            session: &owner.session,
            id: question,
        };
        // Stay within both the stdio client's budget and the Bridge's outer timeout.
        matches!(
            tokio::time::timeout(Duration::from_secs(40), rx).await,
            Ok(Ok(true))
        )
    }
}

struct RemoveOnCancel<'a> {
    agent: &'a Agent,
    session: &'a str,
    id: String,
}
impl Drop for RemoveOnCancel<'_> {
    fn drop(&mut self) {
        if let Some(s) = self
            .agent
            .state
            .lock_or_recover()
            .live
            .get_mut(self.session)
            && s.asks.remove(&self.id).is_some()
        {
            self.agent.touch();
        }
    }
}

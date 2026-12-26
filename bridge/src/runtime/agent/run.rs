//! A Pi worker carries one conversation. OMP multiplexes sessions over ACP, but
//! each gets its own Bridge launch identifier in session/new and session/load.
use super::*;
use crate::rpc::{ErrorCode, Retry};
use crate::server::operation::OperationGate;

fn busy() -> RpcError {
    RpcError::new(
        ErrorCode::BrowserBusy,
        Retry::Never,
        "This session is still busy",
    )
}
const START: Duration = Duration::from_secs(15);

impl Agent {
    fn mcp(&self, launch: &str) -> Result<Value> {
        let exe =
            std::env::current_exe().map_err(|_| failure("Cannot locate the Bridge executable"))?;
        let command = local_path(&self.profile, &exe)?;
        let extra = self
            .profile
            .env
            .iter()
            .flatten()
            .map(|(key, _)| key.as_str())
            .filter(|key| std::env::var_os(key).is_none())
            .collect::<Vec<_>>();
        let env = super::super::mcp_environment(
            &self.home,
            self.port,
            Some(launch),
            &extra,
            self.profile.kind == Kind::Wsl,
            false,
        );
        if self.pi() {
            Ok(json!({"command":command,"args":["mcp"],"env":env}))
        } else {
            let vars: Vec<_> = env
                .as_object()
                .into_iter()
                .flatten()
                .map(|(name, value)| json!({"name":name,"value":value}))
                .collect();
            Ok(json!({"name":"agentbrowser","command":command,"args":["mcp"],"env":vars}))
        }
    }

    fn linked(&self, launch: &str) -> bool {
        self.links.as_ref().is_none_or(|l| l.has(launch))
    }
    async fn wait_link(&self, launch: &str) -> Result<()> {
        let start = Instant::now();
        while !self.linked(launch) {
            if start.elapsed() > START || self.stopped.load(Ordering::Acquire) {
                return Err(failure(
                    "The session's agentbrowser MCP server did not connect. Check the MCP name and WSL interop.",
                ));
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        Ok(())
    }

    async fn omp_wire(self: &Arc<Self>) -> Result<Arc<Wire>> {
        if let Some(w) = self.state.lock_or_recover().omp.clone() {
            return if w.alive() {
                Ok(w)
            } else {
                Err(failure(
                    "OMP stopped. Reconnect before sending a new request.",
                ))
            };
        }
        let args = vec![
            "acp".into(),
            "--config".into(),
            local_path(&self.profile, &self.config.path)?,
        ];
        let w = Wire::spawn(self, key(), args, None)?;
        let init=w.request("initialize",json!({"protocolVersion":1,"clientInfo":{"name":"AgentBrowser","version":env!("CARGO_PKG_VERSION")},"clientCapabilities":{"elicitation":{"form":{}}}})).await?;
        if init["agentInfo"]["name"] != "omp"
            || init["agentCapabilities"]["loadSession"] != true
            || init["protocolVersion"] != 1
        {
            w.stop();
            return Err(failure("OMP must support ACP v1 and session/load"));
        }
        self.state.lock_or_recover().omp = Some(w.clone());
        Ok(w)
    }

    async fn connect_pi(
        self: &Arc<Self>,
        id: &str,
        entry: Option<&Entry>,
        launch: &str,
    ) -> Result<Value> {
        let mut args = vec![
            "--mode".into(),
            "rpc".into(),
            "--session-dir".into(),
            local_path(&self.profile, &self.root.join("pi"))?,
            "-e".into(),
            local_path(&self.profile, &self.config.path)?,
        ];
        if let Some(entry) = entry {
            args.push(
                if entry.started {
                    "--session"
                } else {
                    "--session-id"
                }
                .into(),
            );
            args.push(entry.native.clone());
        }
        let w = Wire::spawn(self, launch.into(), args, Some(&self.mcp(launch)?))?;
        let info = w.request("get_state", json!({})).await?;
        let native = string(&info, "sessionId")?;
        if !crate::server::binding::session_id(native) || entry.is_some_and(|e| e.native != native)
        {
            return Err(failure("Pi returned a different session"));
        }
        let mut models = catalog::pi(&w.request("get_available_models", json!({})).await?);
        let current = &info["model"];
        let levels = w
            .request("get_available_thinking_levels", json!({}))
            .await
            .ok();
        let has_thinking = levels
            .as_ref()
            .and_then(|v| v["levels"].as_array())
            .is_some();
        if let Some(levels) = &levels {
            for m in models.as_array_mut().into_iter().flatten() {
                if m["providerID"] == current["provider"] && m["modelID"] == current["id"] {
                    m["variants"] = levels["levels"].clone();
                }
            }
        }
        let mut live = Session::new(w.clone(), id, launch.into(), native.into());
        if entry.is_some_and(|e| e.started) {
            live.history
                .pi_history(&w.request("get_messages", json!({})).await?["messages"]);
        }
        let mut state = self.state.lock_or_recover();
        state.capabilities = Some(json!({
            "registerMcpServer": true,
            "pointerEvidence": true,
            "models": true,
            "thinkingLevels": has_thinking,
            "forms": true,
            "permissions": true,
            "modes": false
        }));
        state.live.insert(id.into(), live);
        Ok(
            json!({"models":models,"current":format!("{}/{}",current["provider"].as_str().unwrap_or_default(),current["id"].as_str().unwrap_or_default()),"modes":[]}),
        )
    }
    async fn connect_omp(
        self: &Arc<Self>,
        id: &str,
        entry: Option<&Entry>,
        launch: &str,
    ) -> Result<Value> {
        let wire = self.omp_wire().await?;
        let mut params = json!({"cwd":self.profile.directory,"mcpServers":[self.mcp(launch)?]});
        let info = if let Some(entry) = entry {
            params["sessionId"] = json!(entry.native);
            // ACP replays messages *before* returning session/load.
            self.state.lock_or_recover().live.insert(
                id.into(),
                Session::new(wire.clone(), id, launch.into(), entry.native.clone()),
            );
            wire.request("session/load", params).await?
        } else {
            let info = wire.request("session/new", params).await?;
            let native = string(&info, "sessionId")?;
            if !crate::server::binding::session_id(native) {
                return Err(failure("Invalid OMP session identifier"));
            }
            let mut state = self.state.lock_or_recover();
            if state.entries.values().any(|e| e.native == native) {
                return Err(failure("OMP reused an existing session"));
            }
            state.live.insert(
                id.into(),
                Session::new(wire, id, launch.into(), native.into()),
            );
            info
        };
        let parsed = catalog::omp(&info);
        let options = info["configOptions"].as_array();
        let has_modes = parsed["modes"]
            .as_array()
            .is_some_and(|modes| !modes.is_empty());
        let has_thinking = options.is_some_and(|opts| {
            opts.iter().any(|opt| {
                let tag = opt["category"]
                    .as_str()
                    .or_else(|| opt["id"].as_str())
                    .unwrap_or_default()
                    .to_ascii_lowercase();
                tag.contains("thought") || tag.contains("think") || tag.contains("reason")
            })
        });
        let has_models = parsed["models"]
            .as_array()
            .is_some_and(|models| !models.is_empty())
            || options.is_some();
        self.state.lock_or_recover().capabilities = Some(json!({
            "acpV1": true,
            "loadSession": true,
            "pointerEvidence": false,
            "models": has_models,
            "modes": has_modes,
            "thinkingLevels": has_thinking,
            "forms": true,
            "permissions": true
        }));
        Ok(parsed)
    }
    pub(super) async fn connect(self: &Arc<Self>, id: &str, entry: Option<&Entry>) -> Result<()> {
        let start = async {
            // Interop can lose the first MCP process even after the CLI has
            // returned a valid catalog. Only retry the link before publication
            // and before any prompt. Never retry a user action or a model call.
            let mut attempt = 0;
            let catalog = loop {
                let launch = format!(
                    "{}{}",
                    if self.pi() { PI_PREFIX } else { PREFIX },
                    Uuid::new_v4().simple()
                );
                let catalog = if self.pi() {
                    self.connect_pi(id, entry, &launch).await?
                } else {
                    self.connect_omp(id, entry, &launch).await?
                };
                if !catalog["models"]
                    .as_array()
                    .is_some_and(|models| !models.is_empty())
                {
                    return Err(failure("No configured models available in this harness"));
                }
                match self.wait_link(&launch).await {
                    Ok(()) => break catalog,
                    Err(error) if attempt != 0 || self.stopped.load(Ordering::Acquire) => {
                        return Err(error);
                    }
                    Err(_) => {
                        self.discard_startup(id, entry).await;
                        attempt += 1;
                    }
                }
            };
            let mut state = self.state.lock_or_recover();
            let session = state
                .live
                .get_mut(id)
                .ok_or_else(|| failure("The worker stopped during startup"))?;
            if !session.wire.alive() {
                return Err(failure("The worker stopped during startup"));
            }
            session.loading = false;
            session.history.finish(None);
            if let Some(entry) = entry {
                session.history.restore_receipts(entry);
            }
            state.catalog = catalog;
            Ok(())
        };
        let result = tokio::time::timeout(Duration::from_secs(80), start)
            .await
            .unwrap_or_else(|_| Err(failure("Harness startup timed out")));
        if result.is_err() {
            self.discard_startup(id, entry).await;
        }
        result
    }

    async fn discard_startup(&self, id: &str, entry: Option<&Entry>) {
        if entry.is_some() && !self.pi() {
            // session/load replaces its MCP configuration. Closing a saved
            // but unprompted OMP conversation can delete the original stub.
            self.state.lock_or_recover().live.remove(id);
        } else {
            self.detach(id).await;
        }
    }

    pub(super) async fn detach(&self, id: &str) {
        let old = self.state.lock_or_recover().live.remove(id);
        if let Some(s) = old {
            if self.pi() {
                s.wire.close().await;
            } else {
                let _ = s
                    .wire
                    .request("session/close", json!({"sessionId":s.native}))
                    .await;
            }
        }
    }
    async fn load(self: &Arc<Self>, id: &str, for_action: bool) -> Result<()> {
        let (entry, retire) = {
            let mut state = self.state.lock_or_recover();
            let entry = state.session(id)?.clone();
            let mut retire = None;
            if let Some(s) = state.live.get_mut(id) {
                if for_action && s.run.is_some() {
                    return Err(busy());
                }
                if s.wire.alive() && !s.loading {
                    // Reading the final status of an interrupted turn must not
                    // start a new process or drop a still active prompt.
                    if !for_action || (!s.retire && self.linked(&s.launch)) {
                        s.last = Instant::now();
                        return Ok(());
                    }
                    if s.retire && !self.pi() {
                        retire = Some(s.wire.clone());
                    }
                }
            }
            (entry, retire)
        };
        if let Some(wire) = retire {
            // session/cancel is a notification. An unacknowledged prompt may
            // still send events on this ACP ID. Require close before session/load.
            wire.request("session/close", json!({"sessionId":entry.native}))
                .await
                .map_err(|_| failure("OMP stopped responding. Stop this harness and reconnect."))?;
        }
        if self.pi() {
            self.detach(id).await;
        } else {
            // A healthy OMP session/load can replace its MCP connection directly.
            // Closing an unused conversation here could delete its empty stub.
            self.state.lock_or_recover().live.remove(id);
        }
        self.connect(id, Some(&entry)).await
    }
    async fn create(self: &Arc<Self>, args: &Value) -> Result<Value> {
        let spare = self.state.lock_or_recover().spare.take();
        let id = spare.unwrap_or_else(key);
        let usable = self
            .state
            .lock_or_recover()
            .live
            .get(&id)
            .is_some_and(|s| s.wire.alive() && self.linked(&s.launch));
        if !usable {
            self.detach(&id).await;
            self.connect(&id, None).await?;
        }
        let entry = self.new_entry(&id, args);
        // Do not publish the conversation until the harness confirms its
        // configuration. Failed startup must not leave an empty list item.
        let result = self.configure(&id, args, entry).await;
        if result.is_err() {
            self.detach(&id).await;
        }
        result
    }

    fn new_entry(&self, id: &str, args: &Value) -> Entry {
        let now = now_ms();
        let state = self.state.lock_or_recover();
        let catalog = &state.catalog;
        let model = catalog["models"].as_array().and_then(|models| {
            models
                .iter()
                .find(|m| {
                    format!(
                        "{}/{}",
                        m["providerID"].as_str().unwrap_or_default(),
                        m["modelID"].as_str().unwrap_or_default()
                    ) == catalog["current"]
                })
                .or_else(|| models.first())
        });
        let title = args["title"]
            .as_str()
            .filter(|s| !s.is_empty())
            .unwrap_or("새 대화")
            .chars()
            .take(200)
            .collect();
        Entry {
            native: state.live[id].native.clone(),
            title,
            created: now,
            updated: now,
            model: model
                .map(|m| json!({"providerID":m["providerID"],"modelID":m["modelID"]}))
                .unwrap_or_default(),
            mode: catalog["mode"].as_str().unwrap_or_default().into(),
            started: false,
            receipts: Default::default(),
        }
    }

    async fn configure(&self, id: &str, args: &Value, mut entry: Entry) -> Result<Value> {
        let wire = {
            let mut state = self.state.lock_or_recover();
            catalog::validate(&state.catalog, args)?;
            let s = state.ready(id)?;
            if s.run.is_some() {
                return Err(busy());
            }
            s.wire.clone()
        };
        let model = &args["model"];
        if !model.is_null() {
            let provider = string(model, "providerID")?;
            let name = string(model, "modelID")?;
            if self.pi() {
                wire.request("set_model", json!({"provider":provider,"modelId":name}))
                    .await?;
                if let Some(level) = model["variant"].as_str() {
                    let levels = wire
                        .request("get_available_thinking_levels", json!({}))
                        .await?;
                    if !levels["levels"]
                        .as_array()
                        .is_some_and(|l| l.iter().any(|v| v == level))
                    {
                        return Err(invalid(
                            "This Pi model does not support that thinking level",
                        ));
                    }
                    wire.request("set_thinking_level", json!({"level":level}))
                        .await?;
                }
                let actual = wire.request("get_state", json!({})).await?;
                if actual["model"]["provider"] != provider
                    || actual["model"]["id"] != name
                    || model["variant"]
                        .as_str()
                        .is_some_and(|v| actual["thinkingLevel"] != v)
                {
                    return Err(invalid(
                        "Pi did not confirm the requested model or thinking level",
                    ));
                }
            } else {
                let set = |key: &str, value: &str| json!({"sessionId":entry.native,"configId":key,"value":value});
                let info = wire
                    .request(
                        "session/set_config_option",
                        set("model", &format!("{provider}/{name}")),
                    )
                    .await?;
                catalog::acknowledged(&info, "model", &format!("{provider}/{name}"))?;
                if let Some(level) = model["variant"].as_str() {
                    let actual = wire
                        .request("session/set_config_option", set("thinking", level))
                        .await?;
                    catalog::acknowledged(&actual, "thinking", level)?;
                }
            }
            entry.model = json!({"providerID":provider,"modelID":name});
            if let Some(v) = model["variant"].as_str() {
                entry.model["variant"] = json!(v);
            }
        }
        if let Some(agent) = args["agent"].as_str().filter(|v| !v.is_empty())
            && !self.pi()
        {
            let actual = wire
                .request(
                    "session/set_config_option",
                    json!({"sessionId":entry.native,"configId":"mode","value":agent}),
                )
                .await?;
            catalog::acknowledged(&actual, "mode", agent)?;
            entry.mode = agent.into();
        }
        let summary = entry.summary(id, &self.profile.directory);
        self.update(&mut self.state.lock_or_recover(), id, Some(entry))?;
        Ok(summary)
    }
}

impl Agent {
    fn index(&self, state: &State) -> Value {
        let mut list = state.entries.iter().collect::<Vec<_>>();
        list.sort_by_key(|(_, e)| std::cmp::Reverse(e.updated));
        Value::Array(
            list.into_iter()
                .map(|(id, e)| e.summary(id, &self.profile.directory))
                .collect(),
        )
    }

    pub(crate) async fn request(
        self: &Arc<Self>,
        method: &str,
        args: &Value,
        client: &str,
        ops: &OperationGate,
    ) -> Result<Value> {
        if args["instance"] != self.instance || self.stopped.load(Ordering::Acquire) {
            return Err(invalid(
                "Stale harness connection. Reconnect before continuing.",
            ));
        }
        let id = args["sessionId"].as_str().unwrap_or_default();
        match method {
            "agent.catalog" => return Ok(self.state.lock_or_recover().catalog.clone()),
            "agent.sessions" => {
                return Ok(self.index(&self.state.lock_or_recover()));
            }
            "agent.state" if args.get("messageID").is_some() => {
                let message = string(args, "messageID")?;
                return Ok(json!({"delivery":self.state.lock_or_recover().delivery(id,message)}));
            }
            "agent.state" | "agent.events" => {
                let mut rx = self.change.subscribe();
                if method == "agent.events"
                    && args["after"].as_u64() == Some(*rx.borrow_and_update())
                {
                    let _ = tokio::time::timeout(Duration::from_secs(5), rx.changed()).await;
                }
                if self.stopped.load(Ordering::Acquire) {
                    return Err(failure("This harness was stopped"));
                }
                let mut result = {
                    let state = self.state.lock_or_recover();
                    let mut snapshot = state.state(*rx.borrow());
                    // Snapshot the durable list only when it changed. Absence
                    // from the live worker map alone never means removal.
                    if method == "agent.events" {
                        snapshot["indexRevision"] = json!(state.index_revision);
                        if args["indexRevision"].as_u64() != Some(state.index_revision) {
                            snapshot["index"] = self.index(&state);
                        }
                    }
                    snapshot["mcp"] = json!(
                        state
                            .live
                            .values()
                            .any(|s| s.wire.alive() && self.linked(&s.launch))
                    );
                    snapshot
                };
                result["online"] = json!(self.healthy());
                return Ok(result);
            }
            "agent.reply" => return self.reply(id, args, client),
            "agent.cancel" => return self.cancel(id, client, None),
            _ => {}
        }
        // Serialize cold loads and model changes. Events, approval replies and cancellation
        // must remain available even while a different conversation is starting.
        let _lock = self.serial.lock().await;
        if self.stopped.load(Ordering::Acquire) {
            return Err(failure("This harness was stopped"));
        }
        if matches!(method, "agent.create" | "agent.send" | "agent.select") {
            catalog::validate(&self.state.lock_or_recover().catalog, args)?;
        }
        if method == "agent.create" {
            return self.create(args).await;
        }
        self.state.lock_or_recover().session(id)?;
        match method {
            "agent.rename" => {
                let title = string(args, "title")?.trim();
                if title.is_empty() || title.len() > 800 {
                    return Err(invalid("Enter a short conversation title"));
                }
                let mut state = self.state.lock_or_recover();
                let entry = state.session(id)?.clone();
                self.update(
                    &mut state,
                    id,
                    Some(Entry {
                        title: title.into(),
                        ..entry
                    }),
                )?;
            }
            "agent.remove" => {
                {
                    let mut state = self.state.lock_or_recover();
                    if state.live.get(id).is_some_and(|s| s.run.is_some()) {
                        return Err(busy());
                    }
                    self.update(&mut state, id, None)?;
                }
                self.detach(id).await;
            }
            "agent.messages" => {
                self.load(id, false).await?;
                return Ok(self.state.lock_or_recover().ready(id)?.history.messages());
            }
            "agent.select" => {
                self.load(id, true).await?;
                let entry = self.state.lock_or_recover().session(id)?.clone();
                self.configure(id, args, entry).await?;
            }
            "agent.send" => {
                let request = string(args, "requestId")?;
                let activity = active_run(&self.home)?;
                let check = || {
                    ops.request_binding(request).filter(|b| {
                        b.scope.session == id
                            && b.scope.profile == self.profile.id
                            && b.scope.directory == self.profile.directory
                            && b.client == client
                    })
                };
                if check().is_none() {
                    return Err(invalid(
                        "This browser request no longer belongs to the session",
                    ));
                }
                self.load(id, true).await?;
                let entry = self.state.lock_or_recover().session(id)?.clone();
                self.configure(id, args, entry).await?;
                let bound = check()
                    .ok_or_else(|| invalid("The browser request ended during model selection"))?;
                self.send(id, &bound, args, activity, ops).await?;
            }
            _ => return Err(invalid("Unknown harness request")),
        }
        Ok(json!({}))
    }

    async fn send(
        self: &Arc<Self>,
        id: &str,
        bound: &BoundRequest,
        args: &Value,
        activity: FileLock,
        ops: &OperationGate,
    ) -> Result<()> {
        let message = string(args, "messageID")?;
        if !crate::server::binding::session_id(message) {
            return Err(invalid("Invalid message ID"));
        }
        let text = string(args, "text")?;
        let instructions = args["instructions"].as_str().unwrap_or_default();
        let prompt = transcript::prompt_text(text, message, instructions);
        let images = args["images"].as_array().cloned().unwrap_or_default();
        if images.len() > 5
            || images.iter().any(|im| {
                im["type"] != "image"
                    || !im["data"].is_string()
                    || !matches!(
                        im["mimeType"].as_str(),
                        Some("image/png" | "image/jpeg" | "image/webp" | "image/gif")
                    )
            })
        {
            return Err(invalid("Unsupported image attachment"));
        }
        let (sender, retired) = oneshot::channel();
        let (wire, pending) = {
            let mut state = self.state.lock_or_recover();
            let mut entry = state.session(id)?.clone();
            let s = state.ready(id)?;
            if s.run.is_some() {
                return Err(busy());
            }
            if !self.linked(&s.launch) {
                return Err(failure(
                    "The session's browser MCP connection has closed. Reconnect.",
                ));
            }
            entry.submitted(message)?;
            if !ops.claim_harness(bound) {
                return Err(invalid("This prompt was already submitted or cancelled"));
            }
            if !entry.started && entry.title == "새 대화" {
                entry.title = text
                    .lines()
                    .next()
                    .unwrap_or(text)
                    .chars()
                    .take(48)
                    .collect();
            }
            entry.started = true;
            entry.updated = now_ms();
            self.update(&mut state, id, Some(entry.clone()))?;
            let provider = entry.model["providerID"]
                .as_str()
                .unwrap_or_default()
                .to_owned();
            let model = entry.model["modelID"]
                .as_str()
                .unwrap_or_default()
                .to_owned();
            let image = state.catalog["models"]
                .as_array()
                .into_iter()
                .flatten()
                .any(|m| {
                    m["providerID"] == provider && m["modelID"] == model && m["image"] == true
                });
            let s = state.ready(id)?;
            s.history.start(message, text, &entry.model, &entry.mode);
            s.failed = false;
            s.run = Some(Run {
                provider,
                model,
                image,
                pointer: PointerProof::default(),
                _activity: activity,
                _pending: sender,
                request: bound.id.clone(),
                client: bound.client.clone(),
                message: message.into(),
                cancelling: false,
            });
            s.revision += 1;
            self.touch();
            let sent = if self.pi() {
                s.wire
                    .begin("prompt", json!({"message":prompt,"images":images}))
            } else {
                let mut blocks = vec![json!({"type":"text","text":prompt})];
                blocks.extend(images);
                s.wire.begin(
                    "session/prompt",
                    json!({"sessionId":s.native,"prompt":blocks}),
                )
            };
            match sent {
                Ok(pending) => (s.wire.clone(), pending),
                Err(e) => {
                    s.done(Some("The harness could not accept this prompt"));
                    self.touch();
                    return Err(e);
                }
            }
        };
        if self.pi() {
            if let Err(error) = pending.wait(Duration::from_secs(40)).await {
                self.finish(
                    id,
                    message,
                    Some("Pi did not acknowledge this request"),
                    None,
                );
                wire.stop();
                return Err(error);
            }
        } else {
            let agent = self.clone();
            let (id, message) = (id.to_owned(), message.to_owned());
            tokio::spawn(async move {
                let result = tokio::select! {
                    _ = retired => return,
                    result = pending.wait(Duration::from_secs(3600)) => result,
                };
                match result {
                    Ok(r) => {
                        let error = match r["stopReason"].as_str() {
                            Some("end_turn") => None,
                            Some("cancelled") => Some("The request was cancelled"),
                            _ => Some("OMP stopped without completing the request"),
                        };
                        agent.finish(&id, &message, error, Some(&r["usage"]));
                    }
                    Err(_) => agent.finish(
                        &id,
                        &message,
                        Some("OMP could not complete the request"),
                        None,
                    ),
                }
            });
        }
        Ok(())
    }

    fn finish(&self, id: &str, message: &str, error: Option<&str>, usage: Option<&Value>) {
        let mut state = self.state.lock_or_recover();
        if let Some(s) = state.live.get_mut(id)
            && s.run.as_ref().is_some_and(|r| r.message == message)
        {
            if !self.pi() && usage.is_none() {
                s.retire = true;
            }
            if let Some(u) = usage {
                s.history.usage(&u["inputTokens"], &u["outputTokens"]);
            }
            self.settle(&mut state, id, error);
        }
    }

    pub(super) fn cancel(
        self: &Arc<Self>,
        id: &str,
        client: &str,
        expected: Option<&str>,
    ) -> Result<Value> {
        let (message, notified) = {
            let mut state = self.state.lock_or_recover();
            state.session(id)?;
            let Some(s) = state.live.get_mut(id) else {
                return Ok(json!({"cancelled":false}));
            };
            let Some(run) = &mut s.run else {
                return Ok(json!({"cancelled":false}));
            };
            if run.client != client {
                return Err(invalid(
                    "Only the owning Chrome profile may cancel this request",
                ));
            }
            if run.cancelling || expected.is_some_and(|id| id != run.request) {
                return Ok(json!({"cancelled":false}));
            }
            run.cancelling = true;
            let notified = if self.pi() {
                s.wire.notify("abort", json!({}))
            } else {
                s.wire
                    .notify("session/cancel", json!({"sessionId":s.native}))
            };
            for ask in std::mem::take(&mut s.asks).into_values() {
                let _ = ask.answer(&s.wire, &Value::Null);
            }
            self.touch();
            (run.message.clone(), notified)
        };
        let agent = Arc::downgrade(self);
        let id = id.to_string();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(10)).await;
            if let Some(a) = agent.upgrade() {
                let mut state = a.state.lock_or_recover();
                if let Some(s) = state.live.get_mut(&id)
                    && s.run
                        .as_ref()
                        .is_some_and(|r| r.message == message && r.cancelling)
                {
                    s.retire = true;
                    s.done(Some(
                        "Cancellation was not acknowledged. Check the page before continuing.",
                    ));
                    if a.pi() {
                        s.wire.stop();
                    }
                    a.touch();
                }
            }
        });
        notified?;
        Ok(json!({"cancelled":true}))
    }
}

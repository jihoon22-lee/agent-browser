//! Keep only public display fields. Native model objects can contain URLs, headers and credentials.
use serde_json::{Value, json};

fn strings(list: &Value, key: &str) -> Vec<String> {
    list.as_array()
        .into_iter()
        .flatten()
        .filter_map(|v| {
            if key.is_empty() {
                v.as_str()
            } else {
                v[key].as_str()
            }
        })
        .filter(|s| !s.is_empty())
        .map(String::from)
        .collect()
}

fn levels(model: &Value) -> Vec<String> {
    if model["reasoning"] != true {
        return Vec::new();
    }
    if model["thinkingLevels"].is_array() {
        return strings(&model["thinkingLevels"], "");
    }
    let supported = &model["thinkingLevelMap"];
    ["off", "minimal", "low", "medium", "high", "xhigh", "max"]
        .into_iter()
        .filter(|key| match supported.get(*key) {
            Some(value) => value.as_str().is_some_and(|s| !s.is_empty()),
            None => !matches!(*key, "xhigh" | "max"),
        })
        .map(String::from)
        .collect()
}

pub(super) fn pi(reply: &Value) -> Value {
    Value::Array(
        reply["models"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|m| {
                let id = m["id"].as_str()?;
                Some(json!({"providerID":m["provider"].as_str()?,"modelID":id,
            "name":m["name"].as_str().unwrap_or(id),"variants":levels(m),
            "image":strings(&m["input"],"").iter().any(|s|s=="image"),
            "context":m["contextWindow"].as_u64(),"output":m["maxTokens"].as_u64()}))
            })
            .collect(),
    )
}

fn option<'a>(reply: &'a Value, name: &str) -> &'a Value {
    reply["configOptions"]
        .as_array()
        .into_iter()
        .flatten()
        .find(|v| v["id"] == name)
        .unwrap_or(&Value::Null)
}

pub(super) fn omp(reply: &Value) -> Value {
    let models = option(reply, "model");
    let mode = option(reply, "mode");
    let variants = strings(&option(reply, "thinking")["options"], "value");
    let mut entries = Vec::new();
    for group in models["options"].as_array().into_iter().flatten() {
        for entry in group["options"]
            .as_array()
            .map(Vec::as_slice)
            .unwrap_or_else(|| std::slice::from_ref(group))
        {
            let Some((provider, id)) = entry["value"].as_str().and_then(|s| s.split_once('/'))
            else {
                continue;
            };
            entries.push(json!({"providerID":provider,"modelID":id,"name":entry["name"].as_str().unwrap_or(id),
                "variants":variants}));
        }
    }
    json!({"models":entries,"current":models["currentValue"].as_str(),
        "modes":strings(&mode["options"],"value"),"mode":mode["currentValue"].as_str()})
}

/// Validate the entire selection before mutating a session. A stale panel from
/// a different model or mode cannot silently fall back to the default model.
pub(super) fn validate(catalog: &Value, args: &Value) -> super::Result<()> {
    use super::{invalid, string};
    let requested = &args["model"];
    if !requested.is_null() {
        let provider = string(requested, "providerID")?;
        let name = string(requested, "modelID")?;
        let found = catalog["models"]
            .as_array()
            .into_iter()
            .flatten()
            .find(|m| m["providerID"] == provider && m["modelID"] == name)
            .ok_or_else(|| invalid("Choose an available model"))?;
        if !requested["variant"].is_null()
            && !found["variants"]
                .as_array()
                .is_some_and(|levels| levels.contains(&requested["variant"]))
        {
            return Err(invalid("Choose a thinking level supported by this model"));
        }
    }
    if !args["agent"].is_null()
        && args["agent"] != ""
        && !catalog["modes"]
            .as_array()
            .is_some_and(|m| m.contains(&args["agent"]))
    {
        return Err(invalid("Choose an available harness mode"));
    }
    Ok(())
}

pub(super) fn acknowledged(reply: &Value, setting: &str, value: &str) -> super::Result<()> {
    if option(reply, setting)["currentValue"] != value {
        return Err(super::invalid(
            "OMP did not confirm the requested model, mode or thinking level",
        ));
    }
    Ok(())
}

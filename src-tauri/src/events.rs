//! 内核事件 → 前端：走 Tauri `Channel`（IPC 直接回调）。
//!
//! 为什么不用 `app.emit("core-event", …)`：当前 Tauri 2.12.5 的 JS 侧事件分发依赖
//! `window.__internal_unstable_listeners_function_id__`，而 `@tauri-apps/api` 2.x 的
//! `listen` 仍走「注册回调 id」的旧链路，两边对不上——Rust 侧 emit 返回 Ok、JS 侧
//! listen 也 resolve，但回调一次都不会触发（实测启动期 8 条 LaunchProgress 全丢）。
//! `Channel` 的发送走 `window.__TAURI_INTERNALS__.runCallback`，两条链路都稳定，
//! 且不产生额外的 eval 开销，下载进度 / 启动进度 / 游戏日志全部由它承载。

use serde_json::Value;
use std::sync::Mutex;
use tauri::ipc::Channel;

/// 通道装的是「事件的 JSON 文本」：`serde_json::Value` 没有 `specta::Type` 实现，
/// 用 String 既能导出绑定，又和内核事件的原生 JSON 形状完全一致（前端 parse 一次即可）。
static CORE_EVENTS: Mutex<Option<Channel<String>>> = Mutex::new(None);

/// 前端注册内核事件通道。重复调用即换绑（页面重载后重新注册）。
#[tauri::command]
#[specta::specta]
pub fn core_event_subscribe(channel: Channel<String>) -> Result<(), String> {
    *CORE_EVENTS.lock().unwrap_or_else(|e| e.into_inner()) = Some(channel);
    tracing::info!("前端已订阅内核事件通道");
    Ok(())
}

/// 推送一条内核事件。前端还没注册时静默丢弃——启动早期的事件前端也用不上。
pub fn push(value: Value) {
    let channel = CORE_EVENTS.lock().unwrap_or_else(|e| e.into_inner()).clone();
    let Some(channel) = channel else { return };
    match serde_json::to_string(&value) {
        Ok(json) => {
            if let Err(e) = channel.send(json) {
                tracing::warn!("内核事件推送失败: {e}");
            }
        }
        Err(e) => tracing::warn!("内核事件序列化失败: {e}"),
    }
}

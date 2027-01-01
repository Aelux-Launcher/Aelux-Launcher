//! 联机运行态：EasyTier 进程托管。
//!
//! 职责边界：**房间数据仍由前端本地保存**（`.aelux/kv` 里的 `multiplayer-rooms`），
//! 这里只负责「把这台机器的 EasyTier 进程按房间参数拉起来 / 停掉 / 回传日志」，
//! 不依赖任何自建后端，所以自建房间服务以后只需要换中继地址。
//!
//! 为什么必须提权（实测，2026-12-31）：
//!   未提权跑 `easytier-core --dhcp` 时 wintun 报
//!   `Failed to create adapter（拒绝访问 0x80070005）`，进程退出码 1；
//!   加 `--use-smoltcp true` 也不行——smoltcp 只作用于子网代理，网卡照样要建。
//!   所以启动统一走 `Start-Process -Verb RunAs`（一次 UAC）。
//!
//! 日志：EasyTier 自己的 `--file-log-dir` 只在正常退出时才落盘（实测崩溃时为 0 字节），
//! 所以这里改为「把 stdout/stderr 直接接到文件句柄」——提权与否都把内核输出写进
//! `.aelux/easytier/logs/console-<room>.log`（stdout）与 `.console-<room>.err.log`
//! （stderr，实际日志基本都在这里），失败原因永远有据可查。
//! 注意别再用 `powershell ... *>` 转发：Windows PowerShell 的重定向按 UTF-16 落盘，
//! 每个字符之间夹 0 字节，读取端匹配 `Failed to create adapter` 会全部失手。

use std::fs::{self, File};
use std::path::PathBuf;
use std::process::{Command, Stdio};

use serde::{Deserialize, Serialize};

use crate::core_api;

/// 联机运行态（前端轮询用）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OnlineRuntime {
    /// 组网内核是否已就绪。
    pub installed: bool,
    /// 内核版本（未安装为空）。
    pub version: String,
    /// 内核安装目录。
    pub dir: String,
    /// 当前是否有 EasyTier 进程在跑。
    pub running: bool,
    /// 本次是否以管理员身份拉起。
    pub elevated: bool,
    /// 正在使用的虚拟网络名（房间码派生）。
    pub network_name: String,
    /// 对应房间 id（空 = 没在联机）。
    pub room_id: String,
    /// 日志文件路径（不存在为空）。
    pub log_path: String,
    /// 一行可读状态，直接显示给用户。
    pub hint: String,
    /// 失败原因（空 = 没失败）。
    pub error: String,
}

/// 启动参数：由前端按房间配置组装。
#[derive(Debug, Clone, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OnlineStartArgs {
    /// 房间 id（写进 state.json，用于回显）。
    pub room_id: String,
    /// 房间码：虚拟网络名与密钥都由它派生，双方填同一个码就进同一个网。
    pub room_code: String,
    /// 中继 / 对等节点，如 `tcp://1.2.3.4:11010`；留空则只用局域网发现。
    #[serde(default)]
    pub relay: Option<String>,
    /// `host` = 开服方（把本机局域网开放出去），`guest` = 加入方。
    pub role: String,
    /// 加入方专用：`主机虚拟IP:端口`，如 `10.126.126.1:25565`。
    #[serde(default)]
    pub target: Option<String>,
    /// 是否提权启动；默认 true。
    #[serde(default)]
    pub elevate: Option<bool>,
}

/* ------------------------------ 路径与状态 ------------------------------ */

/// `.aelux/easytier`：配置、日志、state.json 都在这。
fn online_root() -> PathBuf {
    PathBuf::from(core_api::get_data_dir()).join("easytier")
}

fn logs_dir() -> PathBuf {
    online_root().join("logs")
}

fn state_path() -> PathBuf {
    online_root().join("state.json")
}

/// 落盘的运行态（只保留重启后还要用的字段）。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct OnlineState {
    room_id: String,
    network_name: String,
    elevated: bool,
    /// 启动时刻（unix 毫秒）。EasyTier 建网卡失败要十几至三十几秒才写入日志，
    /// 用它判断「已经跑够久、没报错」才算真的起来了。
    #[serde(default)]
    started_at: u64,
}

/// 当前 unix 毫秒（够用于比较启动时长）。
fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn read_state() -> OnlineState {
    fs::read_to_string(state_path())
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}

fn write_state(state: &OnlineState) -> Result<(), String> {
    let dir = online_root();
    fs::create_dir_all(&dir).map_err(|e| format!("创建 {} 失败: {e}", dir.display()))?;
    let json = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    fs::write(state_path(), json).map_err(|e| format!("写入 state.json 失败: {e}"))
}

/// 最新的日志文件（EasyTier 按日期/序号滚动，取修改时间最晚的一个）。
fn newest_log() -> Option<PathBuf> {
    let dir = logs_dir();
    let mut best: Option<(std::time::SystemTime, PathBuf)> = None;
    for entry in fs::read_dir(dir).ok()? {
        let Ok(entry) = entry else { continue };
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        // 优先看我们自己重定向出来的 console-*.log；早期版本的 easytier.log 作兜底
        let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
        let ours = name.starts_with("console-");
        let Ok(meta) = entry.metadata() else { continue };
        let Ok(modified) = meta.modified() else { continue };
        let better = match best.as_ref() {
            None => true,
            Some((t, p)) => {
                let best_ours = p
                    .file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| n.starts_with("console-"))
                    .unwrap_or(false);
                (ours, modified) > (best_ours, *t)
            }
        };
        if better {
            best = Some((modified, path));
        }
    }
    best.map(|(_, p)| p)
}

/// 进程是否在跑（按镜像名匹配，EasyTier 只有一个实例）。
fn process_alive() -> bool {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = crate::winproc::hidden("tasklist");
        cmd.args(["/FI", "IMAGENAME eq easytier-core.exe", "/NH"]);
        hidden(&mut cmd);
        match cmd.output() {
            Ok(out) => {
                let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
                text.contains("easytier-core.exe")
            }
            Err(_) => false,
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        crate::winproc::hidden("pgrep")
            .args(["-x", "easytier-core"])
            .output()
            .map(|out| out.status.success())
            .unwrap_or(false)
    }
}

/// 组装一个对外可见的运行态。
fn snapshot(hint: &str, error: &str) -> OnlineRuntime {
    let status = core_api::easytier_status().unwrap_or_default();
    let state = read_state();
    let running = process_alive();
    // 日志路径只报「本次房间」的，别把上一次的旧文件当成当前日志
    let log_path = if state.room_id.is_empty() {
        String::new()
    } else {
        let p = logs_dir().join(format!("console-{}.log", state.room_id));
        if p.is_file() {
            p.to_string_lossy().into_owned()
        } else {
            String::new()
        }
    };
    OnlineRuntime {
        installed: status.installed,
        version: status.version,
        dir: status.dir,
        running,
        elevated: state.elevated,
        network_name: state.network_name,
        room_id: state.room_id,
        log_path,
        hint: hint.to_string(),
        error: error.to_string(),
    }
}

/* ------------------------------- 参数组装 ------------------------------- */

/// 房间码 → 虚拟网络名：统一加前缀，避免和别人的网络撞名。
fn network_name_of(room_code: &str) -> String {
    let clean: String = room_code
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    format!("aelux-{}", clean.to_lowercase())
}

/// 组装 easytier-core 的参数表（越靠前的参数越重要）。
fn build_args(args: &OnlineStartArgs) -> Vec<String> {
    let code: String = args
        .room_code
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    let mut out: Vec<String> = vec![
        "--network-name".into(),
        network_name_of(&code),
        "--network-secret".into(),
        code.clone(),
        // 用户态 TCP/IP 栈 + KCP 代理：弱网下比裸 TCP 稳，且少一条防火墙依赖
        "--use-smoltcp".into(),
        "true".into(),
        "--enable-kcp-proxy".into(),
        "true".into(),
        "--console-log-level".into(),
        "info".into(),
    ];

    // 对等节点：留空则只在同一局域网里靠 UDP 广播找（跨网必须填）
    if let Some(relay) = args.relay.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        out.push("-p".into());
        out.push(relay.to_string());
    }

    if args.role == "guest" {
        // 加入方：把本地 25565 端口转发到对方的虚拟地址，主机那边的服务就通了
        if let Some(target) = args.target.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            out.push("--port-forward".into());
            out.push(format!("tcp://127.0.0.1:25565/{target}"));
        }
        // 加入方同样分一个虚拟地址，便于主机的子网代理回路
        out.push("--dhcp".into());
    } else {
        // 开服方：分配虚拟地址 + 把本机所在局域网导出给对端
        out.push("--dhcp".into());
        if let Some(cidr) = lan_cidr() {
            out.push("--proxy-networks".into());
            out.push(cidr);
        }
    }
    out
}

/// 猜测本机局域网网段（`192.168.x.0/24` 这类），失败返回 None。
fn lan_cidr() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = crate::winproc::hidden("powershell");
        cmd.args([
            "-NoProfile",
            "-Command",
            "(Get-NetIPAddress -AddressFamily IPv4 | Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' -and $_.PrefixOrigin -eq 'Dhcp' } | Select-Object -First 1 -ExpandProperty IPAddress)",
        ]);
        hidden(&mut cmd);
        let out = cmd.output().ok()?;
        let ip = String::from_utf8_lossy(&out.stdout).trim().to_string();
        let parts: Vec<&str> = ip.split('.').collect();
        if parts.len() == 4 {
            return Some(format!("{}.{}.{}.0/24", parts[0], parts[1], parts[2]));
        }
    }
    None
}

/// PowerShell 单引号字面量（内部单引号翻倍），用于安全传参。
fn ps_quote(value: &str) -> String {
    format!("'{}'", value.replace('\'', "''"))
}

/* -------------------------------- 命令层 -------------------------------- */

/// 当前联机运行态（纯本地查询，可反复轮询）。
pub fn online_status() -> Result<OnlineRuntime, String> {
    let state = read_state();
    let fresh = if state.room_id.is_empty() {
        false
    } else {
        room_fresh(&state.room_id, 180)
    };
    if process_alive() {
        // 进程活着不等于连上了：网卡没建成时它会一直跑并反复报错。
        // 抓到这种日志就把没用的进程收掉（不提权的才收得动），界面转成失败态。
        let full = if fresh && !state.room_id.is_empty() {
            room_logs(&state.room_id)
        } else {
            Vec::new()
        };
        if fatal_in(&full) {
            if !state.elevated {
                let mut cmd = crate::winproc::hidden("taskkill");
                cmd.args(["/IM", "easytier-core.exe", "/F"]);
                hidden(&mut cmd);
                let _ = cmd.output();
                std::thread::sleep(std::time::Duration::from_millis(300));
            }
            return Ok(snapshot(
                "启动失败",
                &explain_failure(&full, false, state.elevated),
            ));
        }
        // 建网卡失败要多等几十秒才报错，没跑够就先说「等网卡」
        let age = now_ms().saturating_sub(state.started_at);
        let hint = if age < 20_000 {
            "已拉起，正在等虚拟网卡就绪"
        } else {
            "组网进程运行中"
        };
        return Ok(snapshot(hint, ""));
    }
    // 刚启动过却已经没了：把日志里的死因带回界面，而不是只留一句「未运行」
    let error = if fresh && !state.room_id.is_empty() {
        let tail = room_tail(&state.room_id, 40);
        if tail.is_empty() {
            String::new()
        } else {
            explain_failure(&tail, false, state.elevated)
        }
    } else {
        String::new()
    };
    Ok(snapshot("组网进程未运行", &error))
}

/// 日志是否在最近 `secs` 秒内写过（避免把几天前的旧错误当成本次原因）。
fn freshly_written(path: &PathBuf, secs: u64) -> bool {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.elapsed().ok())
        .map(|d| d.as_secs() <= secs)
        .unwrap_or(false)
}

/// 按房间参数拉起 EasyTier；提权失败 / 用户取消 UAC 都如实返回原因。
pub fn online_start(args: OnlineStartArgs) -> Result<OnlineRuntime, String> {
    let status = core_api::easytier_status()?;
    if !status.installed {
        return Err("还没装 EasyTier 组网内核：先在「运行环境」里点下载".into());
    }
    if process_alive() {
        return Err("组网进程已经在跑了：先停止再切换房间".into());
    }

    // 配置留档，方便排障时对照
    let root = online_root();
    fs::create_dir_all(logs_dir()).map_err(|e| format!("创建日志目录失败: {e}"))?;
    let arg_list = build_args(&args);
    let record = format!(
        "# 房间 {} · 角色 {}\n# 参数（可直接在命令行复现）\n{}\n",
        args.room_id,
        args.role,
        arg_list.join(" ")
    );
    let _ = fs::write(root.join(format!("room-{}.cmd.txt", args.room_id)), record);

    // 每次启动重写控制台日志，避免上一轮的旧错误被当成本轮原因
    let (out_log, err_log) = log_paths(&args.room_id);
    let _ = fs::write(&out_log, "");
    let _ = fs::write(&err_log, "");

    let elevated = args.elevate.unwrap_or(true);
    let spawn_result = if elevated {
        spawn_elevated(&status.core_path, &arg_list, &out_log, &err_log)
    } else {
        spawn_plain(&status.core_path, &arg_list, &out_log, &err_log)
    };

    let state = OnlineState {
        room_id: args.room_id.clone(),
        network_name: network_name_of(&args.room_code),
        elevated,
        started_at: now_ms(),
    };

    match spawn_result {
        Ok(()) => {
            // 先把「本次启动意图」落盘，status 轮询才有据可查
            write_state(&state)?;
            monitor_start(&args.room_id, elevated)
        }
        Err(e) => Ok(snapshot("启动失败", &e)),
    }
}

/// 盯启动结果：EasyTier 建网卡失败不会立刻退出，快则十几秒、慢则三四十秒才在日志里
/// 报 `Failed to create adapter`（实测两次分别是 12s 与 36s），所以命令里只做短判定：
/// 6 秒内先看进程有没有起来、日志有没有已经报错；更晚才出现的死因交给 `online_status`
/// 轮询去抓（抓到就把它收掉并转成失败态），避免一次点击卡二三十秒。
fn monitor_start(room: &str, elevated: bool) -> Result<OnlineRuntime, String> {
    const TICK_MS: u64 = 500;
    const MAX_TICKS: u32 = 12; // 6s
    let mut appeared = false;
    for _ in 0..MAX_TICKS {
        std::thread::sleep(std::time::Duration::from_millis(TICK_MS));
        let alive = process_alive();
        if alive {
            appeared = true;
        }
        let tail = room_tail(room, 60);
        // 致命错往往出现在开头，后面跟着几百行重试告警，所以判定要扫全文
        let full = room_logs(room);
        if fatal_in(&full) {
            if !elevated {
                let mut cmd = crate::winproc::hidden("taskkill");
                cmd.args(["/IM", "easytier-core.exe", "/F"]);
                hidden(&mut cmd);
                let _ = cmd.output();
            }
            return Ok(snapshot(
                "启动失败",
                &explain_failure(&full, alive, elevated),
            ));
        }
        if appeared && !tail.is_empty() {
            // 进程起来了、日志也开始写了：先算拉起成功；网卡是否真建成由轮询继续盯
            return Ok(snapshot("已拉起，正在等虚拟网卡就绪", ""));
        }
    }
    if process_alive() {
        Ok(snapshot("已拉起，正在等虚拟网卡就绪", ""))
    } else {
        Ok(snapshot(
            "启动失败",
            &explain_failure(&room_logs(room), false, elevated),
        ))
    }
}

/// 把内核输出翻译成一句能照着办的话。
fn explain_failure(tail: &[String], alive: bool, elevated: bool) -> String {
    let text = tail.join("\n");
    if text.contains("0x80070005") || text.contains("拒绝访问") {
        return if elevated {
            "建虚拟网卡被系统拒绝：管理员授权没通过（UAC 被取消或点了否），重试并点「是」".into()
        } else {
            "建虚拟网卡被系统拒绝：本次没提权，打开「以管理员身份启动」再试".into()
        };
    }
    if text.contains("Failed to create adapter") {
        return "虚拟网卡创建失败：请以管理员身份启动，或确认系统没有禁用 wintun 驱动".into();
    }
    if text.trim().is_empty() {
        return if alive {
            "进程在跑，但没有输出：检查中继地址是否可达".into()
        } else if elevated {
            "没等到组网进程：管理员授权被取消，或 UAC 弹窗还没点「是」".into()
        } else {
            "进程没有起来，也没有留下输出：确认 EasyTier 能正常运行".into()
        };
    }
    // 取最后一条 ERROR/WARN 作为原因，避免整段糊在界面上
    tail.iter()
        .rev()
        .find(|line| line.contains("ERROR") || line.contains("WARN"))
        .map(|line| {
            let text = line.trim();
            // 只保留「级别 模块: 内容」，去掉时间戳
            let cut = text.find(char::is_alphabetic).unwrap_or(0);
            text[cut..].to_string()
        })
        .unwrap_or_else(|| "组网进程启动后立即退出，原因见日志".into())
}

/// 日志里是否已经出现致命错误（进程可能还挂着但网卡已废）。
fn fatal_in(tail: &[String]) -> bool {
    tail.iter().any(|line| {
        line.contains("Failed to create adapter")
            || line.contains("0x80070005")
            || line.contains("tun device error")
    })
}

fn read_log(path: &PathBuf, lines: usize) -> Vec<String> {
    let all = read_all(path);
    all[all.len().saturating_sub(lines)..].to_vec()
}

/// 读整个文件并解码。
///
/// 先按 UTF-8 宽松解码；若发现是 UTF-16LE（早期经 `powershell *>` 重定向
/// 落盘时每个字符都夹一个 0 字节），按 UTF-16 解，否则 ASCII 关键串会被
/// 0 字节隔断，`Failed to create adapter` 永远匹配不上。
fn read_all(path: &PathBuf) -> Vec<String> {
    let Ok(bytes) = fs::read(path) else {
        return Vec::new();
    };
    let text = decode(&bytes);
    text.lines().map(|l| l.to_string()).collect()
}

fn decode(bytes: &[u8]) -> String {
    let bom = bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE;
    let sample = &bytes[..bytes.len().min(400)];
    let zeros = sample.iter().filter(|b| **b == 0).count();
    let looks_utf16 = bom || (sample.len() > 16 && zeros * 3 > sample.len());
    if looks_utf16 {
        let start = if bom { 2 } else { 0 };
        let units: Vec<u16> = bytes[start..]
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        String::from_utf16_lossy(&units)
    } else {
        String::from_utf8_lossy(bytes).into_owned()
    }
}

/// 一个房间的两份输出文件：stdout 与 stderr（EasyTier 主要写 stderr）。
fn log_paths(room: &str) -> (PathBuf, PathBuf) {
    let dir = logs_dir();
    (
        dir.join(format!("console-{room}.log")),
        dir.join(format!("console-{room}.err.log")),
    )
}

/// 某房间的完整输出（stdout + stderr 合并，用作「本次运行」的判据）。
fn room_logs(room: &str) -> Vec<String> {
    let (out, err) = log_paths(room);
    let mut all = read_all(&out);
    all.extend(read_all(&err));
    all
}

fn room_tail(room: &str, lines: usize) -> Vec<String> {
    let all = room_logs(room);
    all[all.len().saturating_sub(lines)..].to_vec()
}

/// 该房间的日志是否在最近 `secs` 秒内写过（避免把几天前的旧错误当成本次原因）。
fn room_fresh(room: &str, secs: u64) -> bool {
    let (out, err) = log_paths(room);
    [out, err]
        .iter()
        .any(|p| freshly_written(p, secs))
}

/// 停止组网进程（提权起来的进程同样要提权才能结束）。
pub fn online_stop() -> Result<OnlineRuntime, String> {
    if !process_alive() {
        let _ = fs::remove_file(state_path());
        return Ok(snapshot("组网进程未运行", ""));
    }
    #[cfg(target_os = "windows")]
    {
        let elevated = read_state().elevated;
        if elevated {
            let script = "Start-Process -FilePath 'taskkill.exe' -ArgumentList '/IM','easytier-core.exe','/F' -Verb RunAs -WindowStyle Hidden";
            let mut cmd = crate::winproc::hidden("powershell");
            cmd.args(["-NoProfile", "-Command", script]);
            hidden(&mut cmd);
            let _ = cmd.output();
        } else {
            let mut cmd = crate::winproc::hidden("taskkill");
            cmd.args(["/IM", "easytier-core.exe", "/F"]);
            hidden(&mut cmd);
            let _ = cmd.output();
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = crate::winproc::hidden("pkill").args(["-x", "easytier-core"]).output();
    }

    std::thread::sleep(std::time::Duration::from_millis(600));
    let still = process_alive();
    if still {
        Ok(snapshot(
            "停止失败",
            "进程还在跑：请用管理员身份结束 easytier-core.exe",
        ))
    } else {
        let _ = fs::remove_file(state_path());
        Ok(snapshot("组网进程已停止", ""))
    }
}

/// 读日志尾部（`lines` 行），前端在「日志」折叠里展示。
///
/// `room` 是页面当前要用的房间：和上次启动的房间不一致时返回空，
/// 免得上一轮的旧报错冒充本次输出。
pub fn online_log(lines: Option<u32>, room: Option<String>) -> Result<Vec<String>, String> {
    let lines = lines.unwrap_or(60) as usize;
    if let Some(room) = room {
        if !room.is_empty() && read_state().room_id != room {
            return Ok(Vec::new());
        }
    }
    Ok(log_tail(lines))
}

fn log_tail(lines: usize) -> Vec<String> {
    let state = read_state();
    if !state.room_id.is_empty() {
        let (out, err) = log_paths(&state.room_id);
        if out.is_file() || err.is_file() {
            return room_tail(&state.room_id, lines);
        }
    }
    match newest_log() {
        Some(path) => read_log(&path, lines),
        None => Vec::new(),
    }
}

/* ------------------------------- 进程拉起 ------------------------------- */

#[cfg(target_os = "windows")]
fn hidden(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

/// 非 Windows 平台没有「隐藏控制台窗口」这件事：留个同名空实现，
/// 免得带 cfg 的调用点散落在公共分支里时在 Linux/macOS 编不过。
#[cfg(not(target_os = "windows"))]
fn hidden(_cmd: &mut Command) {}

fn create_log(path: &PathBuf) -> Result<File, String> {
    File::create(path).map_err(|e| format!("创建日志 {} 失败: {e}", path.display()))
}

/// 普通启动：直接把 stdout/stderr 接到日志文件句柄。
///
/// 不能再用 `powershell ... *>` 转发：Windows PowerShell 的重定向按 UTF-16
/// 落盘，ASCII 之间夹 0 字节，读取端匹配 `Failed to create adapter` 会全部失手。
fn spawn_plain(exe: &str, args: &[String], out: &PathBuf, err: &PathBuf) -> Result<(), String> {
    let mut cmd = Command::new(exe);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::from(create_log(out)?))
        .stderr(Stdio::from(create_log(err)?));
    #[cfg(target_os = "windows")]
    hidden(&mut cmd);
    cmd.spawn()
        .map(|_| ())
        .map_err(|e| format!("启动 easytier-core 失败: {e}"))
}

/// 提权启动：UAC 弹一次，用户点「是」才真正开跑（建虚拟网卡必需）。
///
/// `Start-Process` 的 `-RedirectStandard*` 是把文件句柄直接交给子进程，
/// 不经过 PowerShell 的编码转换，落盘仍是内核原始输出的字节。
fn spawn_elevated(exe: &str, args: &[String], out: &PathBuf, err: &PathBuf) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        let arg_items: Vec<String> = args.iter().map(|a| ps_quote(a)).collect();
        let script = format!(
            "Start-Process -FilePath {} -ArgumentList @({}) -Verb RunAs -WindowStyle Hidden -RedirectStandardOutput {} -RedirectStandardError {}",
            ps_quote(exe),
            arg_items.join(","),
            ps_quote(&out.to_string_lossy()),
            ps_quote(&err.to_string_lossy())
        );
        let mut cmd = crate::winproc::hidden("powershell");
        cmd.args(["-NoProfile", "-NonInteractive", "-Command", &script]);
        hidden(&mut cmd);
        // 这里只负责把 UAC 弹出去，进程是否真起来由后面的轮询判定
        cmd.spawn()
            .map(|_| ())
            .map_err(|e| format!("调用提权失败: {e}"))
    }
    #[cfg(not(target_os = "windows"))]
    {
        spawn_plain(exe, args, out, err)
    }
}

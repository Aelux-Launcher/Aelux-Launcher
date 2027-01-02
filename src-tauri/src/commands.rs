//! Tauri 命令层：前端唯一入口。
//!
//! 命令本身不含业务：内核命令一律转发 `core_api`（三条链路之一），
//! 窗口 / 文件命令直接用 Tauri 能力。所有命令经 tauri-specta
//! 生成类型化 TS 绑定（`src/lib/bindings.ts`，纳入 git）。

use crate::core_api;
use crate::online::{self, OnlineRuntime, OnlineStartArgs};
use crate::frp::{self, FrpRuntime, FrpStartArgs, FrpStatus};
use crate::terracotta::{self, TcRuntime, TcStatus};
use crate::dto::{
    BedrockContentItem, BedrockDownload, BedrockMount, BedrockPackage, BedrockVersion,
    Account, AccountSession, AuthServer, ClearFolderResult, CrashReport, DeviceCodeSession,
    EasyTierStatus, ExportModpackOptionsDto, FolderScan, GameInstance, InstallResult, JavaInstallResult, JavaRuntime,
    LaunchOutcome, LauncherConfig, LocalContentItem, LogFile, ModUpdate, ModpackImportResult,
    OsInfo, RunningGame, StoredAccount, SystemMemory, UpdateCheckResult, UpdateChannelEntry,
    UpdateStatusInfo, VersionManifest,
};

/* ------------------------------ 内核命令 ------------------------------ */

#[tauri::command]
#[specta::specta]
pub fn get_data_dir() -> String {
    core_api::get_data_dir()
}

/// 游戏根目录（`.minecraft`）：版本 / 依赖库 / 资源 / 实例游戏目录。
#[tauri::command]
#[specta::specta]
pub fn get_minecraft_dir() -> String {
    core_api::get_minecraft_dir()
}

/// 检测官方启动器的 .minecraft 目录（Windows 下为 %APPDATA%\.minecraft）。
/// 只有目录里确实存在 Minecraft 数据时才返回；空目录 / 仅创建过文件夹不显示。
#[tauri::command]
#[specta::specta]
pub fn detect_official_minecraft() -> Option<String> {
    #[cfg(target_os = "windows")]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            let dir = std::path::Path::new(&appdata).join(".minecraft");
            if has_minecraft_data(&dir) {
                return Some(dir.to_string_lossy().into_owned());
            }
        }
    }
    None
}

/// 判定目录里是否存在可用的 Minecraft 数据（官方启动器配置文件 / 版本目录 / 资源索引）。
#[cfg(target_os = "windows")]
fn has_minecraft_data(dir: &std::path::Path) -> bool {
    if !dir.is_dir() {
        return false;
    }
    if dir.join("launcher_profiles.json").is_file()
        || dir.join("launcher_accounts.json").is_file()
    {
        return true;
    }
    // versions 下至少有一个带同名 JSON 的版本目录
    if let Ok(entries) = std::fs::read_dir(dir.join("versions")) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or_default();
            if path.join(format!("{name}.json")).is_file()
                || path.join(format!("{name}.jar")).is_file()
            {
                return true;
            }
        }
    }
    // 只有资源文件、尚未安装版本的官方目录也算“有数据”
    if let Ok(entries) = std::fs::read_dir(dir.join("assets").join("indexes")) {
        if entries.flatten().any(|e| e.path().is_file()) {
            return true;
        }
    }
    false
}

/// 扫描游戏文件夹里的全部 Minecraft 版本（业务逻辑在 Aelux-Core）。
#[tauri::command]
#[specta::specta]
pub async fn scan_folder_versions(path: String) -> Result<FolderScan, String> {
    tauri::async_runtime::spawn_blocking(move || core_api::scan_folder_versions(path))
        .await
        .map_err(|e| format!("文件夹扫描任务失败：{e}"))?
}

/// 把外部文件夹里扫到的版本导入成实例（版本 json/jar 复制到本启动器游戏目录）。
#[tauri::command]
#[specta::specta]
pub async fn import_scanned_version(
    folder: String,
    version_id: String,
) -> Result<GameInstance, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_api::import_scanned_version(folder, version_id)
    })
    .await
    .map_err(|e| format!("导入版本任务失败：{e}"))?
}

/// 清空游戏文件夹内容（当前 `.minecraft` 会一并清理实例描述）。
#[tauri::command]
#[specta::specta]
pub async fn clear_game_folder(path: String) -> Result<ClearFolderResult, String> {
    // 删除整目录可能涉及大量文件，放到阻塞线程池执行。
    tauri::async_runtime::spawn_blocking(move || core_api::clear_game_folder(path))
        .await
        .map_err(|e| format!("清空文件夹任务失败：{e}"))?
}

#[tauri::command]
#[specta::specta]
pub fn get_os_info() -> Result<OsInfo, String> {
    core_api::get_os_info()
}

/// 物理内存总量与当前可用量（MB）。
///
/// 设置页的内存分配条必须按真实内存计算，不能拿 `navigator.deviceMemory`
/// 这类粗粒度（且被截断到 2 的幂）的浏览器估算值冒充系统内存。
#[tauri::command]
#[specta::specta]
pub fn system_memory() -> Result<SystemMemory, String> {
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
        // SAFETY: MEMORYSTATUSEX 是 POD，长度字段按约定填好后由系统写入其余字段。
        let mut status: MEMORYSTATUSEX = unsafe { std::mem::zeroed() };
        status.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        if unsafe { GlobalMemoryStatusEx(&mut status) } == 0 {
            return Err("读取系统内存失败".into());
        }
        const MB: u64 = 1024 * 1024;
        // MB 单位下 u32 够用（上限约 4 PB），转小类型以避开 specta 的 64 位整数限制
        return Ok(SystemMemory {
            total_mb: (status.ullTotalPhys / MB) as u32,
            available_mb: (status.ullAvailPhys / MB) as u32,
        });
    }
    #[cfg(not(windows))]
    {
        // 非 Windows 开发环境：读 /proc/meminfo 的 MemTotal / MemAvailable。
        let text = std::fs::read_to_string("/proc/meminfo").map_err(|e| e.to_string())?;
        let read = |key: &str| -> Option<u64> {
            text.lines()
                .find(|l| l.starts_with(key))?
                .split_whitespace()
                .nth(1)?
                .parse::<u64>()
                .ok()
        };
        let total_kb = read("MemTotal:").ok_or("缺少 MemTotal")?;
        let avail_kb = read("MemAvailable:").unwrap_or(total_kb);
        Ok(SystemMemory {
            total_mb: (total_kb / 1024) as u32,
            available_mb: (avail_kb / 1024) as u32,
        })
    }
}

/// Adoptium 当前可下载的 Java 大版本（升序）。
///
/// 设置页的版本下拉必须来自这里，否则会列出根本下载不到的版本号。
#[tauri::command]
#[specta::specta]
pub async fn java_available_releases() -> Result<Vec<u32>, String> {
    let client = reqwest::Client::builder()
        .user_agent(crate::HTTP_USER_AGENT)
        .timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| e.to_string())?;
    let resp = client
        .get("https://api.adoptium.net/v3/info/available_releases")
        .send()
        .await
        .map_err(|e| format!("连接 Adoptium 失败：{e}"))?;
    if !resp.status().is_success() {
        return Err(format!("Adoptium 返回 HTTP {}", resp.status()));
    }
    let body: serde_json::Value = resp.json().await.map_err(|e| e.to_string())?;
    let mut majors: Vec<u32> = body
        .get("available_releases")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|v| v.as_u64().map(|n| n as u32))
                .filter(|n| *n >= 8)
                .collect()
        })
        .unwrap_or_default();
    majors.sort_unstable();
    majors.dedup();
    if majors.is_empty() {
        return Err("Adoptium 未返回可下载版本".into());
    }
    Ok(majors)
}

/// 扫描所有实例的日志：启动器捕获的 `<实例>/logs/launcher-latest.log`
/// 与实例 Minecraft 目录下的 `logs/*.log(.gz)`。
#[tauri::command]
#[specta::specta]
pub async fn list_logs() -> Result<Vec<LogFile>, String> {
    // 要遍历所有实例的日志目录，放到阻塞线程池执行。
    tauri::async_runtime::spawn_blocking(collect_logs)
        .await
        .map_err(|e| format!("日志扫描任务失败：{e}"))?
}

fn collect_logs() -> Result<Vec<LogFile>, String> {
    let data = std::path::PathBuf::from(core_api::get_data_dir());
    let mut out = Vec::new();

    for inst in core_api::list_instances()? {
        let instance_dir = std::path::PathBuf::from(core_api::get_instance_dir(inst.id.clone())?);
        let game_logs = instance_dir.join("logs");

        // 启动器捕获的启动输出（与游戏日志同目录）；旧实例回退旧路径
        let launcher_log = game_logs.join("launcher-latest.log");
        if launcher_log.is_file() {
            push_log(&mut out, &inst.id, "launcher", &launcher_log);
        } else {
            let legacy = data.join("logs").join(format!("{}-latest.log", inst.id));
            push_log(&mut out, &inst.id, "launcher", &legacy);
        }

        // 游戏自身的 logs 目录（latest.log 与按日期滚动的 .log.gz）
        if let Ok(entries) = std::fs::read_dir(&game_logs) {
            for entry in entries.flatten() {
                let path = entry.path();
                if !path.is_file() {
                    continue;
                }
                let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
                if name == "launcher-latest.log" {
                    continue;
                }
                if name.ends_with(".log") || name.ends_with(".log.gz") {
                    push_log(&mut out, &inst.id, "game", &path);
                }
            }
        }
    }

    // 最近修改的排前面
    out.sort_by(|a, b| {
        b.modified_secs
            .partial_cmp(&a.modified_secs)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(out)
}

/// 把存在且为文件的 `path` 追加为一条日志记录。
fn push_log(out: &mut Vec<LogFile>, instance_id: &str, source: &str, path: &std::path::Path) {
    use std::time::UNIX_EPOCH;
    let Ok(meta) = std::fs::metadata(path) else {
        return;
    };
    if !meta.is_file() {
        return;
    }
    let modified_secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as f64)
        .unwrap_or(0.0);
    out.push(LogFile {
        instance_id: instance_id.to_string(),
        name: path
            .file_name()
            .and_then(|n| n.to_str())
            .unwrap_or("log")
            .to_string(),
        path: path.to_string_lossy().into_owned(),
        source: source.to_string(),
        size_bytes: meta.len() as f64,
        modified_secs,
    });
}

/// 读取崩溃报告：优先最近 10 分钟内生成的 `crash-reports/*.txt`，
/// 其次游戏自身的 `logs/latest.log`，最后回退到启动器捕获日志。
#[tauri::command]
#[specta::specta]
pub fn read_crash_report(instance_id: String) -> Result<CrashReport, String> {
    use std::time::{SystemTime, UNIX_EPOCH};

    let data = std::path::PathBuf::from(core_api::get_data_dir());
    let instance_dir = std::path::PathBuf::from(core_api::get_instance_dir(instance_id.clone())?);
    let crash_dir = instance_dir.join("crash-reports");

    // 只认本次启动后产生的崩溃报告，避免展示上一次的旧文件
    let cutoff = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs().saturating_sub(10 * 60))
        .unwrap_or(0);
    let mut newest: Option<(u64, std::path::PathBuf)> = None;
    if let Ok(entries) = std::fs::read_dir(&crash_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let name = path
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("")
                .to_ascii_lowercase();
            if !name.ends_with(".txt") {
                continue;
            }
            let secs = entry
                .metadata()
                .ok()
                .and_then(|m| m.modified().ok())
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_secs())
                .unwrap_or(0);
            if secs < cutoff {
                continue;
            }
            if newest.as_ref().map(|(t, _)| secs > *t).unwrap_or(true) {
                newest = Some((secs, path));
            }
        }
    }

    let logs_dir = instance_dir.join("logs");
    let game_log = logs_dir.join("latest.log");
    let launcher_log = logs_dir.join("launcher-latest.log");
    let legacy_log = data
        .join("logs")
        .join(format!("{}-latest.log", instance_id));
    // 游戏日志也要是本次启动后更新的，否则回退到启动器捕获日志。
    let game_log_recent = std::fs::metadata(&game_log)
        .ok()
        .and_then(|m| m.modified().ok())
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() >= cutoff)
        .unwrap_or(false);

    let (path, from_game) = match newest {
        Some((_, p)) => (p, true),
        None if game_log_recent => (game_log, true),
        None if launcher_log.is_file() => (launcher_log, false),
        None if legacy_log.is_file() => (legacy_log, false),
        None => {
            return Ok(CrashReport {
                path: String::new(),
                content: "没有找到崩溃报告或日志文件，可能是启动器自身出现问题。".into(),
                from_game: false,
            })
        }
    };

    let raw = std::fs::read_to_string(&path).unwrap_or_else(|e| format!("读取日志失败：{e}"));
    // 只保留末尾 120 行，避免超长日志撑满弹窗
    let tail: Vec<&str> = raw.lines().rev().take(120).collect();
    let content = tail.into_iter().rev().collect::<Vec<_>>().join("\n");

    Ok(CrashReport {
        path: path.to_string_lossy().into_owned(),
        content,
        from_game,
    })
}

#[tauri::command]
#[specta::specta]
pub fn get_core_version() -> String {
    core_api::get_core_version()
}

#[tauri::command]
#[specta::specta]
pub async fn fetch_json(url: String) -> Result<String, String> {
    core_api::fetch_json(url).await
}

/// CurseForge API 代理（内核读取本机配置的 API Key 后转发）。
#[tauri::command]
#[specta::specta]
pub async fn curseforge_fetch(path: String) -> Result<String, String> {
    core_api::curseforge_fetch(path).await
}

#[tauri::command]
#[specta::specta]
pub async fn download_file(
    url: String,
    dest: String,
    sha1: Option<String>,
    task_id: Option<String>,
    name: Option<String>,
    version_id: Option<String>,
    mirrors: Option<Vec<String>>,
) -> Result<String, String> {
    core_api::download_file(url, dest, sha1, task_id, name, version_id, mirrors).await
}

#[tauri::command]
#[specta::specta]
pub async fn fetch_minecraft_manifest(force: Option<bool>) -> Result<VersionManifest, String> {
    core_api::fetch_minecraft_manifest(force.unwrap_or(false)).await
}

/// 联机运行环境状态：EasyTier 是否已就绪、版本、安装目录。
#[tauri::command]
#[specta::specta]
pub fn easytier_status() -> Result<EasyTierStatus, String> {
    core_api::easytier_status()
}

/// 按需下载并安装 EasyTier（`task_id` 用于任务页进度）。
#[tauri::command]
#[specta::specta]
pub async fn install_easytier(task_id: Option<String>) -> Result<EasyTierStatus, String> {
    core_api::install_easytier(task_id).await
}

/// 联机运行态：EasyTier 是否在跑、用的哪个房间、日志在哪。
#[tauri::command]
#[specta::specta]
pub async fn online_status() -> Result<OnlineRuntime, String> {
    tauri::async_runtime::spawn_blocking(online::online_status)
        .await
        .map_err(|e| format!("联机状态查询失败：{e}"))?
}

/// 按房间参数拉起 EasyTier（默认走 UAC 提权，建虚拟网卡必需）。
/// 启动判定要盯十几秒日志，放阻塞线程池执行，不拖住其他命令。
#[tauri::command]
#[specta::specta]
pub async fn online_start(args: OnlineStartArgs) -> Result<OnlineRuntime, String> {
    tauri::async_runtime::spawn_blocking(move || online::online_start(args))
        .await
        .map_err(|e| format!("联机启动任务失败：{e}"))?
}

/// 停止 EasyTier 组网进程。
#[tauri::command]
#[specta::specta]
pub async fn online_stop() -> Result<OnlineRuntime, String> {
    tauri::async_runtime::spawn_blocking(online::online_stop)
        .await
        .map_err(|e| format!("联机停止任务失败：{e}"))?
}

/// 组网日志尾部（排障用）。
#[tauri::command]
#[specta::specta]
pub async fn online_log(lines: Option<u32>, room: Option<String>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || online::online_log(lines, room))
        .await
        .map_err(|e| format!("日志读取失败：{e}"))?
}

/// FRP 客户端是否就位（自建 frps / 官方节点共用官方 frpc）。
#[tauri::command]
#[specta::specta]
pub async fn frp_status() -> Result<FrpStatus, String> {
    tauri::async_runtime::spawn_blocking(frp::frp_status)
        .await
        .map_err(|e| format!("FRP 状态查询失败：{e}"))?
}

/// 下载官方 frpc。
#[tauri::command]
#[specta::specta]
pub async fn frp_install() -> Result<FrpStatus, String> {
    frp::install().await
}

/// FRP 运行态轮询。
#[tauri::command]
#[specta::specta]
pub async fn frp_runtime() -> Result<FrpRuntime, String> {
    tauri::async_runtime::spawn_blocking(frp::frp_runtime)
        .await
        .map_err(|e| format!("FRP 状态查询失败：{e}"))?
}

/// 拉起 frpc（内部会先收掉上一个实例）。
#[tauri::command]
#[specta::specta]
pub async fn frp_start(args: FrpStartArgs) -> Result<FrpRuntime, String> {
    tauri::async_runtime::spawn_blocking(move || frp::frp_start(args))
        .await
        .map_err(|e| format!("FRP 启动任务失败：{e}"))?
}

#[tauri::command]
#[specta::specta]
pub async fn frp_stop() -> Result<FrpRuntime, String> {
    tauri::async_runtime::spawn_blocking(frp::frp_stop)
        .await
        .map_err(|e| format!("FRP 停止任务失败：{e}"))?
}

#[tauri::command]
#[specta::specta]
pub async fn frp_log(lines: Option<u32>) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || frp::frp_log(lines))
        .await
        .map_err(|e| format!("日志读取失败：{e}"))?
}

/// 打开 frpc 存放目录。
#[tauri::command]
#[specta::specta]
pub async fn frp_open_dir() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(frp::frp_open_dir)
        .await
        .map_err(|e| format!("打开目录任务失败：{e}"))?
}

/* --------------------------- 陶瓦联机（Terracotta） --------------------------- */

/// 陶瓦组件是否就位。
#[tauri::command]
#[specta::specta]
pub async fn terracotta_status() -> Result<TcStatus, String> {
    tauri::async_runtime::spawn_blocking(terracotta::terracotta_status)
        .await
        .map_err(|e| format!("陶瓦状态查询失败：{e}"))?
}

/// 下载官方陶瓦组件。
#[tauri::command]
#[specta::specta]
pub async fn terracotta_install() -> Result<TcStatus, String> {
    terracotta::install().await
}

/// 拉起陶瓦（等它把本机 HTTP 端口写进文件）。
#[tauri::command]
#[specta::specta]
pub async fn terracotta_start() -> Result<TcRuntime, String> {
    tauri::async_runtime::spawn_blocking(terracotta::terracotta_start)
        .await
        .map_err(|e| format!("陶瓦启动任务失败：{e}"))?
}

/// 陶瓦运行态（端口 + /meta 可达性）。
#[tauri::command]
#[specta::specta]
pub async fn terracotta_runtime() -> Result<TcRuntime, String> {
    terracotta::terracotta_runtime().await
}

/// 房间状态机（/state 原样 JSON）。
#[tauri::command]
#[specta::specta]
pub async fn terracotta_state() -> Result<String, String> {
    terracotta::terracotta_state().await
}

/// 开房。
#[tauri::command]
#[specta::specta]
pub async fn terracotta_host(
    room: Option<String>,
    player: Option<String>,
    nodes: Vec<String>,
) -> Result<String, String> {
    terracotta::terracotta_host(room, player, nodes).await
}

/// 加入房间。
#[tauri::command]
#[specta::specta]
pub async fn terracotta_guest(
    room: String,
    player: Option<String>,
    nodes: Vec<String>,
) -> Result<String, String> {
    terracotta::terracotta_guest(room, player, nodes).await
}

/// 回到待机。
#[tauri::command]
#[specta::specta]
pub async fn terracotta_idle() -> Result<String, String> {
    terracotta::terracotta_ide().await
}

/// 退出陶瓦。
#[tauri::command]
#[specta::specta]
pub async fn terracotta_stop() -> Result<TcRuntime, String> {
    terracotta::terracotta_stop().await
}

/// 陶瓦日志尾部。
#[tauri::command]
#[specta::specta]
pub async fn terracotta_log(lines: Option<u32>) -> Result<String, String> {
    terracotta::terracotta_log(lines).await
}

/// 打开陶瓦组件目录。
#[tauri::command]
#[specta::specta]
pub async fn terracotta_open_dir() -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(terracotta::terracotta_open_dir)
        .await
        .map_err(|e| format!("打开目录任务失败：{e}"))?
}

/* --------------------------- 联机组件卸载 --------------------------- */

/// 删除已就位的联机组件（整个安装目录）。
///
/// 三个组件各自是一个独立目录（`easytier` / `frp` / `terracotta`），只认
/// `*_status` 报出来的 `dir`，不自己拼路径。进程还在跑时 Windows 会锁住 exe，
/// 删除会失败——这时报「可能正在运行」，让用户先停再删，不做强制 kill。
#[tauri::command]
#[specta::specta]
pub async fn online_component_remove(kind: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || online_component_remove_blocking(&kind))
        .await
        .map_err(|e| format!("删除组件任务失败：{e}"))?
}

fn online_component_remove_blocking(kind: &str) -> Result<(), String> {
    let dir = match kind {
        "easytier" => core_api::easytier_status().map_err(|e| e.to_string())?.dir,
        "frp" => frp::frp_status()?.dir,
        "terracotta" => terracotta::terracotta_status()?.dir,
        other => return Err(format!("没有这个联机组件：{other}")),
    };
    let path = std::path::PathBuf::from(&dir);
    // 已经没了就当删成功：界面上的「重新下载」也走这条路
    if !path.is_dir() {
        return Ok(());
    }
    std::fs::remove_dir_all(&path)
        .map_err(|e| format!("删除失败（组件可能正在运行，先停止再试）：{e}"))
}

#[tauri::command]
#[specta::specta]
pub async fn loader_versions(loader: String, mc_version: String) -> Result<Vec<String>, String> {
    core_api::loader_versions(loader, mc_version).await
}

#[tauri::command]
#[specta::specta]
pub async fn mod_api_versions(api: String, mc_version: String) -> Result<Vec<String>, String> {
    core_api::mod_api_versions(api, mc_version).await
}

/* ------------------------------ 认证命令 ------------------------------ */

#[tauri::command]
#[specta::specta]
pub async fn auth_start_device_flow() -> Result<DeviceCodeSession, String> {
    core_api::auth_start_device_flow().await
}

#[tauri::command]
#[specta::specta]
pub async fn auth_poll_device_flow(session: DeviceCodeSession) -> Result<Account, String> {
    core_api::auth_poll_device_flow(session).await
}

#[tauri::command]
#[specta::specta]
pub fn auth_logout(msa_id: String) -> Result<(), String> {
    core_api::auth_logout(msa_id)
}

/* ----------------------- 账户 / 会话 / 认证服务器 ----------------------- */

#[tauri::command]
#[specta::specta]
pub fn accounts_list() -> Result<Vec<StoredAccount>, String> {
    core_api::accounts_list()
}

#[tauri::command]
#[specta::specta]
pub fn accounts_upsert(account: StoredAccount) -> Result<(), String> {
    core_api::accounts_upsert(account)
}

#[tauri::command]
#[specta::specta]
pub fn accounts_remove(id: String) -> Result<(), String> {
    core_api::accounts_remove(id)
}

#[tauri::command]
#[specta::specta]
pub fn account_session_get() -> Result<Option<AccountSession>, String> {
    core_api::account_session_get()
}

#[tauri::command]
#[specta::specta]
pub fn account_session_set(session: Option<AccountSession>) -> Result<(), String> {
    core_api::account_session_set(session)
}

#[tauri::command]
#[specta::specta]
pub fn account_login_offline(username: String) -> Result<StoredAccount, String> {
    core_api::account_login_offline(username)
}

#[tauri::command]
#[specta::specta]
pub fn auth_servers_list() -> Result<Vec<AuthServer>, String> {
    core_api::auth_servers_list()
}

#[tauri::command]
#[specta::specta]
pub fn auth_server_add(name: Option<String>, url: String) -> Result<AuthServer, String> {
    core_api::auth_server_add(name, url)
}

#[tauri::command]
#[specta::specta]
pub fn auth_server_remove(id: String) -> Result<(), String> {
    core_api::auth_server_remove(id)
}

#[tauri::command]
#[specta::specta]
pub async fn get_instances() -> Result<Vec<GameInstance>, String> {
    tauri::async_runtime::spawn_blocking(core_api::list_instances)
        .await
        .map_err(|e| format!("实例列表读取失败：{e}"))?
}

#[tauri::command]
#[specta::specta]
pub fn create_instance(
    name: String,
    version: String,
    loader: Option<String>,
    loader_version: Option<String>,
) -> Result<GameInstance, String> {
    core_api::create_instance(name, version, loader, loader_version)
}

#[tauri::command]
#[specta::specta]
pub fn delete_instance(id: String) -> Result<(), String> {
    core_api::delete_instance(id)
}

/// 修改版本名：内核会把版本文件夹与其中的版本文件一起改名。
#[tauri::command]
#[specta::specta]
pub fn rename_instance(id: String, name: String) -> Result<GameInstance, String> {
    core_api::rename_instance(id, name)
}

#[tauri::command]
#[specta::specta]
pub fn kv_get(key: String) -> Option<String> {
    core_api::kv_get(key)
}

#[tauri::command]
#[specta::specta]
pub fn kv_set(key: String, value: String) -> Result<(), String> {
    core_api::kv_set(key, value)
}

#[tauri::command]
#[specta::specta]
pub fn kv_remove(key: String) -> Result<(), String> {
    core_api::kv_remove(key)
}

#[tauri::command]
#[specta::specta]
pub fn get_config() -> Result<LauncherConfig, String> {
    core_api::get_config()
}

#[tauri::command]
#[specta::specta]
pub fn save_config(config: LauncherConfig) -> Result<(), String> {
    core_api::save_config(config)
}

#[tauri::command]
#[specta::specta]
pub fn cache_dir() -> String {
    core_api::cache_dir()
}

#[tauri::command]
#[specta::specta]
pub fn clear_cache() -> Result<u32, String> {
    core_api::clear_cache()
}

/* ------------------------- 窗口命令 ------------------------- */

static APP_HANDLE: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

/// 记录应用句柄（setup 时调用，供无注入参数的命令使用）。
pub fn set_app_handle(handle: tauri::AppHandle) {
    let _ = APP_HANDLE.set(handle);
}

/// 用本地 PNG 设置窗口图标（自定义启动器图标）。
#[tauri::command]
#[specta::specta]
pub fn set_window_icon(path: String) -> Result<(), String> {
    use tauri::Manager;
    let app = APP_HANDLE.get().ok_or("应用尚未初始化")?;
    let win = app.get_webview_window("main").ok_or("主窗口不存在")?;
    let image = tauri::image::Image::from_path(&path).map_err(|e| e.to_string())?;
    win.set_icon(image).map_err(|e| e.to_string())
}

/// 用内置预设图标换窗口图标（空串 = 恢复默认 Aelux 图标）。
///
/// 预设图在编译期嵌进二进制，界面只传名字：不依赖资源被装到哪个目录，
/// 也不会出现「换台机器预设图丢了」。
#[tauri::command]
#[specta::specta]
pub fn set_window_icon_preset(name: String) -> Result<(), String> {
    use tauri::Manager;
    let bytes: &[u8] = match name.as_str() {
        "" | "default" => include_bytes!("../icons/128x128.png"),
        "grass" => include_bytes!("../icons/presets/grass.png"),
        "command" => include_bytes!("../icons/presets/command.png"),
        "lamp" => include_bytes!("../icons/presets/lamp.png"),
        "gold" => include_bytes!("../icons/presets/gold.png"),
        "aelux" => include_bytes!("../icons/presets/aelux.png"),
        other => return Err(format!("没有这个预设图标：{other}")),
    };
    let app = APP_HANDLE.get().ok_or("应用尚未初始化")?;
    let win = app.get_webview_window("main").ok_or("主窗口不存在")?;
    let image = tauri::image::Image::from_bytes(bytes).map_err(|e| e.to_string())?;
    win.set_icon(image).map_err(|e| e.to_string())
}

/* ------------------------- Java / 本地内容命令 ------------------------- */

/// 扫描本机 Java 运行时。
///
/// 同步命令会在主线程执行，扫描时要起 `java -version` 子进程（本机实测 6 s 左右），
/// 期间整个窗口都点不动；改为丢到阻塞线程池，界面保持可交互。
#[tauri::command]
#[specta::specta]
pub async fn scan_java() -> Result<Vec<JavaRuntime>, String> {
    tauri::async_runtime::spawn_blocking(crate::core_api::scan_java)
        .await
        .map_err(|e| format!("Java 扫描任务失败：{e}"))?
}

#[tauri::command]
#[specta::specta]
pub fn required_java(mc_version: String) -> u32 {
    crate::core_api::required_java(mc_version)
}

/* -------------------------------- 基岩版 -------------------------------- */

#[tauri::command]
#[specta::specta]
pub async fn bedrock_list() -> Result<Vec<BedrockPackage>, String> {
    tauri::async_runtime::spawn_blocking(core_api::bedrock_list)
        .await
        .map_err(|e| format!("基岩版检测失败：{e}"))?
}

#[tauri::command]
#[specta::specta]
pub async fn bedrock_versions(force: Option<bool>) -> Result<Vec<BedrockVersion>, String> {
    core_api::bedrock_versions(force.unwrap_or(false))
        .await
        .map_err(|e| format!("基岩版版本清单获取失败：{e}"))
}

/// 启动基岩版：`local_id` 非空时启动本地版本库里的版本（必要时切换系统注册）。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_launch(
    package_family: String,
    local_id: Option<String>,
    replace: Option<bool>,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_api::bedrock_launch(package_family, local_id, replace.unwrap_or(false))
    })
    .await
    .map_err(|e| format!("基岩版启动失败：{e}"))?
}

#[tauri::command]
#[specta::specta]
pub async fn bedrock_resolve(update_id: String) -> Result<BedrockDownload, String> {
    core_api::bedrock_resolve(update_id)
        .await
        .map_err(|e| format!("取基岩版下载地址失败：{e}"))
}

/// 把下载好的基岩版安装包安装到本地版本库（不注册系统），返回 `local_id`。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_install(
    path: String,
    version: Option<String>,
    channel: Option<String>,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_api::bedrock_install(path, version, channel)
    })
    .await
    .map_err(|e| format!("安装基岩版失败：{e}"))?
}

/// 基岩版安装包目录（不存在时内核会建好），供设置页「打开目录」用。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_installer_dir() -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(core_api::bedrock_installer_dir)
        .await
        .map_err(|e| format!("读取基岩版安装包目录失败：{e}"))?
}

/// 基岩版实例列表（每实例独立存档 / 资源包目录）。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_instance_list() -> Result<Vec<GameInstance>, String> {
    tauri::async_runtime::spawn_blocking(core_api::bedrock_instance_list)
        .await
        .map_err(|e| format!("读取基岩版实例失败：{e}"))?
}

/// 用本机已安装的商店包或本地版本库的版本创建基岩版实例。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_instance_create(
    name: String,
    package_family: String,
    local_id: Option<String>,
) -> Result<GameInstance, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_api::bedrock_instance_create(name, package_family, local_id)
    })
    .await
    .map_err(|e| format!("创建基岩版实例失败：{e}"))?
}

/// 把一个已解包的 GDK 目录导入为基岩版便携实例（只登记路径，不复制文件）。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_portable_import(source: String, name: String) -> Result<GameInstance, String> {
    tauri::async_runtime::spawn_blocking(move || core_api::bedrock_portable_import(source, name))
        .await
        .map_err(|e| format!("导入 GDK 目录失败：{e}"))?
}

/// 把实例设成当前生效的数据目录（只挂载，不启动游戏）。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_instance_mount(id: String) -> Result<BedrockMount, String> {
    tauri::async_runtime::spawn_blocking(move || core_api::bedrock_instance_mount(id))
        .await
        .map_err(|e| format!("挂载基岩版实例失败：{e}"))?
}

/// 摘掉挂载，把游戏数据目录还给系统共用存档（有备份就还原原名）。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_instance_unmount(id: String) -> Result<BedrockMount, String> {
    tauri::async_runtime::spawn_blocking(move || core_api::bedrock_instance_unmount(id))
        .await
        .map_err(|e| format!("取消挂载基岩版实例失败：{e}"))?
}

/// 读实例的数据目录挂载状态（只读，不建立联接）。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_instance_status(id: String) -> Result<BedrockMount, String> {
    tauri::async_runtime::spawn_blocking(move || core_api::bedrock_instance_status(id))
        .await
        .map_err(|e| format!("读取基岩版实例状态失败：{e}"))?
}

/// 挂载后启动实例（`replace` 允许切换系统注册到实例绑定的本地版本）。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_instance_launch(
    id: String,
    replace: Option<bool>,
) -> Result<BedrockMount, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_api::bedrock_instance_launch(id, replace.unwrap_or(false))
    })
    .await
    .map_err(|e| format!("启动基岩版实例失败：{e}"))?
}

/// 删除基岩版实例（先摘数据目录联接，有备份就还原）。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_instance_delete(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || core_api::bedrock_instance_delete(id))
        .await
        .map_err(|e| format!("删除基岩版实例失败：{e}"))?
}

/// 从启动器里移除基岩版实例：只取消登记，目录和存档都留着。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_instance_forget(id: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || core_api::bedrock_instance_forget(id))
        .await
        .map_err(|e| format!("移除基岩版实例失败：{e}"))?
}

/// 基岩版实例里的内容列表（worlds / resourcepacks / behaviorpacks / mods）。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_content_list(
    instance_id: String,
    kind: String,
) -> Result<Vec<BedrockContentItem>, String> {
    tauri::async_runtime::spawn_blocking(move || core_api::bedrock_content_list(instance_id, kind))
        .await
        .map_err(|e| format!("读取基岩版内容失败：{e}"))?
}

/// 按扩展名导入内容包（.mcworld / .mcpack / .mcaddon / .mcmod）。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_content_import(
    instance_id: String,
    source: String,
) -> Result<Vec<BedrockContentItem>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_api::bedrock_content_import(instance_id, source)
    })
    .await
    .map_err(|e| format!("导入基岩版内容失败：{e}"))?
}

/// 删除一条基岩版内容。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_content_delete(
    instance_id: String,
    kind: String,
    dir_name: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_api::bedrock_content_delete(instance_id, kind, dir_name)
    })
    .await
    .map_err(|e| format!("删除基岩版内容失败：{e}"))?
}

/// 启用 / 停用一个基岩模组，返回改名后的目录名。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_content_set_enabled(
    instance_id: String,
    dir_name: String,
    enabled: bool,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        core_api::bedrock_content_set_enabled(instance_id, dir_name, enabled)
    })
    .await
    .map_err(|e| format!("切换模组状态失败：{e}"))?
}

/// 基岩版内容目录（打开目录用）。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_content_dir(instance_id: String, kind: String) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || core_api::bedrock_content_dir(instance_id, kind))
        .await
        .map_err(|e| format!("读取基岩版内容目录失败：{e}"))?
}

/// 已导入的基岩版自定义皮肤。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_skin_list(
    package_family: Option<String>,
) -> Result<Vec<crate::dto::BedrockSkin>, String> {
    tauri::async_runtime::spawn_blocking(move || core_api::bedrock_skin_list(package_family))
        .await
        .map_err(|e| format!("读取皮肤列表失败：{e}"))?
}

/// 从本地图片导入皮肤。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_skin_import_file(
    package_family: Option<String>,
    path: String,
    name: String,
    slim: bool,
) -> Result<crate::dto::BedrockSkin, String> {
    core_api::bedrock_skin_import_file(package_family, path, name, slim)
        .await
        .map_err(|e| format!("导入皮肤失败：{e}"))
}

/// 从皮肤站账户导入皮肤。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_skin_import_account(
    package_family: Option<String>,
    account_id: String,
) -> Result<crate::dto::BedrockSkin, String> {
    core_api::bedrock_skin_import_account(package_family, account_id)
        .await
        .map_err(|e| format!("从皮肤站导入失败：{e}"))
}

/// 删除一个已导入的皮肤。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_skin_remove(package_family: Option<String>, slug: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || core_api::bedrock_skin_remove(package_family, slug))
        .await
        .map_err(|e| format!("删除皮肤失败：{e}"))?
}

/// 皮肤包目录（打开目录用）。
#[tauri::command]
#[specta::specta]
pub async fn bedrock_skin_dir(package_family: Option<String>) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || core_api::bedrock_skin_dir(package_family))
        .await
        .map_err(|e| format!("读取皮肤目录失败：{e}"))?
}

#[tauri::command]
#[specta::specta]
pub fn get_instance_dir(id: String) -> Result<String, String> {
    crate::core_api::get_instance_dir(id)
}

/// 列出实例里某一类本地内容（目录遍历，模组多时也不阻塞界面）。
#[tauri::command]
#[specta::specta]
pub async fn list_content(instance_id: String, kind: String) -> Result<Vec<LocalContentItem>, String> {
    tauri::async_runtime::spawn_blocking(move || crate::core_api::list_content(instance_id, kind))
        .await
        .map_err(|e| format!("内容扫描任务失败：{e}"))?
}

#[tauri::command]
#[specta::specta]
pub fn set_content_enabled(
    instance_id: String,
    kind: String,
    file_name: String,
    enabled: bool,
) -> Result<(), String> {
    crate::core_api::set_content_enabled(instance_id, kind, file_name, enabled)
}

#[tauri::command]
#[specta::specta]
pub fn delete_content(instance_id: String, kind: String, file_name: String) -> Result<(), String> {
    crate::core_api::delete_content(instance_id, kind, file_name)
}

#[tauri::command]
#[specta::specta]
pub fn import_content(
    instance_id: String,
    kind: String,
    source: String,
) -> Result<LocalContentItem, String> {
    crate::core_api::import_content(instance_id, kind, source)
}

#[tauri::command]
#[specta::specta]
pub fn read_text(path: String) -> Result<Option<String>, String> {
    crate::core_api::read_text(path)
}

/// 放行一个用户自己挑的图片给 asset 协议显示。
///
/// asset 协议以前对整盘放开（`scope: ["**"]`），等于给页面开了任意本地读取；
/// 现在配置里作用域留空，只有用户亲手选过的头像 / 背景图在运行期逐个放行。
#[tauri::command]
#[specta::specta]
pub fn allow_asset_path(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri::Manager;
    let file = std::path::Path::new(&path);
    if !file.is_file() {
        return Err(format!("图片不存在：{path}"));
    }
    app.asset_protocol_scope()
        .allow_file(file)
        .map_err(|e| format!("放行图片失败：{e}"))
}

#[tauri::command]
#[specta::specta]
pub fn delete_path(path: String) -> Result<(), String> {
    crate::core_api::delete_path(path)
}

#[tauri::command]
#[specta::specta]
pub fn rename_path(from: String, to: String) -> Result<(), String> {
    crate::core_api::rename_path(from, to)
}

/* ---------------------------- 安装 / 启动 / 市场 ---------------------------- */

#[tauri::command]
#[specta::specta]
pub async fn install_version(
    mc_version: String,
    loader: String,
    loader_version: Option<String>,
) -> Result<InstallResult, String> {
    core_api::install_version(mc_version, loader, loader_version).await
}

#[tauri::command]
#[specta::specta]
pub async fn install_instance(id: String) -> Result<InstallResult, String> {
    core_api::install_instance(id).await
}

#[tauri::command]
#[specta::specta]
pub async fn set_instance_loader(
    id: String,
    loader: String,
    loader_version: Option<String>,
) -> Result<InstallResult, String> {
    core_api::set_instance_loader(id, loader, loader_version).await
}

#[tauri::command]
#[specta::specta]
pub fn cancel_download() -> Result<(), String> {
    core_api::cancel_download()
}

/// 取消下载任务里的某一组（任务页单个文件后面的「取消」）。
#[tauri::command]
#[specta::specta]
pub fn cancel_task(task_id: String) -> Result<(), String> {
    core_api::cancel_task(task_id)
}

#[tauri::command]
#[specta::specta]
pub async fn launch_instance(id: String) -> Result<LaunchOutcome, String> {
    core_api::launch_instance(id).await
}

#[tauri::command]
#[specta::specta]
pub fn kill_instance(id: String) -> bool {
    core_api::kill_instance(id)
}

#[tauri::command]
#[specta::specta]
pub fn cancel_launch(id: String) -> bool {
    core_api::cancel_launch(id)
}

#[tauri::command]
#[specta::specta]
pub fn running_instances() -> Result<Vec<RunningGame>, String> {
    core_api::running_instances()
}

#[tauri::command]
#[specta::specta]
pub async fn export_launch_script(id: String) -> Result<String, String> {
    core_api::export_launch_script(id).await
}

#[tauri::command]
#[specta::specta]
pub async fn backup_world(instance_id: String, file_name: String) -> Result<String, String> {
    // 备份要整目录拷贝，放到阻塞线程池执行，避免拷贝期间窗口卡住。
    tauri::async_runtime::spawn_blocking(move || core_api::backup_world(instance_id, file_name))
        .await
        .map_err(|e| format!("存档备份任务失败：{e}"))?
}

#[tauri::command]
#[specta::specta]
pub async fn authlib_login(
    server_id: String,
    username: String,
    password: String,
) -> Result<StoredAccount, String> {
    core_api::authlib_login(server_id, username, password).await
}

#[tauri::command]
#[specta::specta]
pub async fn authlib_refresh(account_id: String) -> Result<StoredAccount, String> {
    core_api::authlib_refresh(account_id).await
}

#[tauri::command]
#[specta::specta]
pub async fn refresh_microsoft_account(account_id: String) -> Result<StoredAccount, String> {
    core_api::refresh_microsoft_account(account_id).await
}

#[tauri::command]
#[specta::specta]
pub async fn install_resource(
    instance_id: String,
    kind: String,
    url: String,
    file_name: String,
    sha1: Option<String>,
) -> Result<LocalContentItem, String> {
    core_api::install_resource(instance_id, kind, url, file_name, sha1).await
}

#[tauri::command]
#[specta::specta]
pub async fn check_mod_updates(instance_id: String) -> Result<Vec<ModUpdate>, String> {
    core_api::check_mod_updates(instance_id).await
}

#[tauri::command]
#[specta::specta]
pub async fn install_mod_api(
    instance_id: String,
    api: String,
    mc_version: String,
    version: Option<String>,
) -> Result<LocalContentItem, String> {
    core_api::install_mod_api(instance_id, api, mc_version, version).await
}

#[tauri::command]
#[specta::specta]
pub async fn export_modpack(
    instance_id: String,
    options: Option<ExportModpackOptionsDto>,
) -> Result<String, String> {
    // 导出要打包整个实例，放到阻塞线程池执行，避免打包期间窗口卡住。
    tauri::async_runtime::spawn_blocking(move || core_api::export_modpack(instance_id, options))
        .await
        .map_err(|e| format!("整合包导出任务失败：{e}"))?
}

/// 默认整合包导出目录（`.minecraft/exports`）。
#[tauri::command]
#[specta::specta]
pub fn default_modpack_export_dir() -> String {
    core_api::default_modpack_export_dir()
}

#[tauri::command]
#[specta::specta]
pub async fn import_modpack(
    source: String,
    name: Option<String>,
) -> Result<ModpackImportResult, String> {
    core_api::import_modpack(source, name).await
}

#[tauri::command]
#[specta::specta]
pub async fn import_modpack_url(
    url: String,
    name: Option<String>,
) -> Result<ModpackImportResult, String> {
    core_api::import_modpack_url(url, name).await
}

#[tauri::command]
#[specta::specta]
pub async fn install_java(
    major: u32,
    vendor: Option<String>,
) -> Result<JavaInstallResult, String> {
    core_api::install_java(major, vendor).await
}

#[tauri::command]
#[specta::specta]
pub async fn probe_java(path: String) -> Result<JavaRuntime, String> {
    tauri::async_runtime::spawn_blocking(move || core_api::probe_java(path))
        .await
        .map_err(|e| format!("Java 探测任务失败：{e}"))?
}

/* ------------------------------ 窗口命令 ------------------------------ */

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};

use tauri::{PhysicalSize, WebviewWindow};

/// 上一次窗口是否处于最大化（用于识别「贴顶最大化 → 还原」）。
static WAS_MAXIMIZED: AtomicBool = AtomicBool::new(false);
/// 最近一次「非最大化 / 非全屏」的窗口尺寸（物理像素）。
static NORMAL_W: AtomicU32 = AtomicU32::new(960);
static NORMAL_H: AtomicU32 = AtomicU32::new(580);

const MIN_VALID: u32 = 200;
/// 还原后延迟通知 WebView2 重排的等待时间（毫秒），避开系统拖拽动画。
const RESTORE_DELAY_MS: u64 = 150;

/// 启动时记录初始尺寸，并同步最大化状态。
pub(crate) fn init_window_tracking(window: &WebviewWindow) {
    WAS_MAXIMIZED.store(window.is_maximized().unwrap_or(false), Ordering::SeqCst);
    if let Ok(size) = window.outer_size() {
        remember_normal(window, size);
    }
}

/// 记录「正常状态」下的窗口几何；最大化 / 全屏 / 贴边尺寸不记录。
fn remember_normal(window: &WebviewWindow, size: PhysicalSize<u32>) {
    if size.width < MIN_VALID || size.height < MIN_VALID {
        return;
    }
    if let Ok(Some(monitor)) = window.current_monitor() {
        let screen = monitor.size();
        // 贴顶 / 拖到屏幕边缘时系统会先改尺寸再置最大化，此时尺寸已等于屏幕，
        // 不能当作「还原尺寸」保存。
        if size.width >= screen.width || size.height >= screen.height {
            return;
        }
    }
    NORMAL_W.store(size.width, Ordering::SeqCst);
    NORMAL_H.store(size.height, Ordering::SeqCst);
}

/// 把窗口恢复到记录的正常尺寸。
///
/// 只在尺寸确实不同才设置，避免每次还原都多触发一次重排导致画面抖动/错乱。
fn apply_normal_size(window: &WebviewWindow) {
    let w = NORMAL_W.load(Ordering::SeqCst);
    let h = NORMAL_H.load(Ordering::SeqCst);
    if w < MIN_VALID || h < MIN_VALID {
        return;
    }
    let current = window.outer_size().unwrap_or(PhysicalSize::new(0, 0));
    if current.width != w || current.height != h {
        let _ = window.set_size(PhysicalSize::new(w, h));
    }
}

/// 还原后显示 / 聚焦。延迟执行，避免和系统拖拽（Aero Snap 还原）打架。
fn schedule_restore(window: WebviewWindow) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(RESTORE_DELAY_MS));
        if window.is_maximized().unwrap_or(false)
            || window.is_fullscreen().unwrap_or(false)
            || window.is_minimized().unwrap_or(false)
        {
            return;
        }
        let _ = window.show();
        apply_normal_size(&window);
        let _ = window.set_focus();
    });
}

/// 窗口尺寸变化：跟踪最大化状态，识别「最大化 → 还原」并修复不显示。
pub(crate) fn on_window_resized(window: &WebviewWindow) {
    let is_max = window.is_maximized().unwrap_or(false);
    let is_full = window.is_fullscreen().unwrap_or(false);
    let was = WAS_MAXIMIZED.swap(is_max, Ordering::SeqCst);

    if !is_max && !is_full {
        if was {
            // 从最大化还原（包括贴顶吸附后拖走 / 点击还原按钮）：
            // WebView2 可能停留在最大化尺寸或不再重绘，表现为窗口不可见。
            schedule_restore(window.clone());
        } else if let Ok(size) = window.outer_size() {
            remember_normal(window, size);
        }
    }
}

#[tauri::command]
#[specta::specta]
pub fn minimize_window(window: tauri::WebviewWindow) {
    let _ = window.minimize();
}

/// 设置启动器窗口可见性（启动器可见性策略使用：游戏启动后隐藏 / 游戏退出后重新显示）。
#[tauri::command]
#[specta::specta]
pub fn set_window_visible(window: tauri::WebviewWindow, visible: bool) {
    let _ = if visible {
        window.show().and_then(|_| window.set_focus())
    } else {
        window.hide()
    };
}

#[tauri::command]
#[specta::specta]
pub fn close_window(window: tauri::WebviewWindow) {
    let _ = window.close();
}

#[tauri::command]
#[specta::specta]
pub fn toggle_maximize_window(window: tauri::WebviewWindow) -> bool {
    if window.is_maximized().unwrap_or(false) {
        // 先取当前（最大化）尺寸不合适，使用正常状态记录值。
        let _ = window.unmaximize();
        schedule_restore(window);
        false
    } else {
        if let Ok(size) = window.outer_size() {
            remember_normal(&window, size);
        }
        let _ = window.maximize();
        window.is_maximized().unwrap_or(true)
    }
}

#[tauri::command]
#[specta::specta]
pub fn set_fullscreen_window(window: tauri::WebviewWindow, fullscreen: bool) -> bool {
    let _ = window.set_fullscreen(fullscreen);
    if !fullscreen {
        // 退出全屏后同样可能出现「窗口存在但内容不显示」，统一走一次恢复。
        let _ = window.show();
        schedule_restore(window.clone());
        let _ = window.set_focus();
    }
    window.is_fullscreen().unwrap_or(fullscreen)
}

#[tauri::command]
#[specta::specta]
pub fn window_state(window: tauri::WebviewWindow) -> (bool, bool) {
    (
        window.is_maximized().unwrap_or(false),
        window.is_fullscreen().unwrap_or(false),
    )
}

/* ---------------------------- 文件 / 外链 ----------------------------- */

#[tauri::command]
#[specta::specta]
pub fn open_external(app: tauri::AppHandle, url: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_url(url, None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
pub fn open_folder_in_explorer(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

/// 打开版本设置 → 快捷方式对应的目录；目录不存在时由内核先自动创建再打开。
///
/// `sub`：`version`（版本文件夹）/ `saves` / `mods` / `screenshots` …
#[tauri::command]
#[specta::specta]
pub fn open_instance_folder(app: tauri::AppHandle, id: String, sub: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let path = core_api::instance_folder(id, sub)?;
    app.opener()
        .open_path(path, None::<&str>)
        .map_err(|e| e.to_string())
}

#[tauri::command]
#[specta::specta]
pub fn write_text(path: String, content: String) -> Result<(), String> {
    crate::core_api::write_text(path, content)
}

/// 读取随包公告（src-tauri/resources/announcements.json）。
#[tauri::command]
#[specta::specta]
pub fn read_bundled_announcements(app: tauri::AppHandle) -> String {
    use tauri::Manager;
    app.path()
        .resolve(
            "resources/announcements.json",
            tauri::path::BaseDirectory::Resource,
        )
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .unwrap_or_else(|| "[]".into())
}

/// 拉取服务器公告（`<base>/announcements.json`，与更新源同一台服务器）。
///
/// 失败 / 超时 / 返回非 200 时给空串，由前端回退到随包公告：
/// 公告源不可用只能导致「看不到新公告」，不能挡住启动。
#[tauri::command]
#[specta::specta]
pub async fn fetch_announcements(base: String) -> String {
    let base = base.trim().trim_end_matches('/');
    if base.is_empty() {
        return String::new();
    }
    let client = match reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(6))
        .build()
    {
        Ok(c) => c,
        Err(_) => return String::new(),
    };
    match client.get(format!("{base}/announcements.json")).send().await {
        Ok(resp) if resp.status().is_success() => resp.text().await.unwrap_or_default(),
        Ok(resp) => {
            tracing::debug!(status = %resp.status(), "公告源返回非 200");
            String::new()
        }
        Err(e) => {
            tracing::debug!(error = %e, "公告源不可达");
            String::new()
        }
    }
}

/* ------------------------------ 自动更新 ------------------------------ */

/// 检查启动器更新（按渠道 + 更新源；auto 模式并发测速择优）。
#[tauri::command]
#[specta::specta]
pub async fn update_check(
    channel: String,
    source: String,
    self_base: Option<String>,
    r2_base: Option<String>,
) -> Result<UpdateCheckResult, String> {
    crate::updater::check(&channel, &source, self_base.as_deref(), r2_base.as_deref()).await
}

/// 下载更新包并校验、解压暂存（进度经内核下载任务推送，任务面板可见）。
#[tauri::command]
#[specta::specta]
pub async fn update_download(entry: UpdateChannelEntry, task_id: String) -> Result<String, String> {
    crate::updater::download(&entry, &task_id).await
}

/// 立即应用暂存的更新并重启（换身替换 exe/dll）。
#[tauri::command]
#[specta::specta]
pub fn update_apply_restart() -> Result<(), String> {
    crate::updater::apply_restart()
}

/// 当前版本与暂存版本状态。
#[tauri::command]
#[specta::specta]
pub fn update_status() -> UpdateStatusInfo {
    crate::updater::status()
}

//! 陶瓦联机（Terracotta）托管。
//!
//! 陶瓦是一个独立的官方程序（AGPL-3.0，作者 burningtnt），内置 EasyTier 与
//! Minecraft 大厅扫描。这里只做三件事：按需下载官方发行包、拉起进程、通过它的
//! 本机 HTTP API（`http://127.0.0.1:<port>`）创建/加入房间并读状态。
//!
//! 协议依据官方 `sites/docs/http-api.md`（v0.4.2）：
//! - 启动用 `--hmcl <file>`，HTTP 端口以 `{"port":N}` 写进该文件；
//! - `GET /state` 返回状态机（waiting / host-scanning / host-starting / host-ok /
//!   guest-connecting / guest-starting / guest-ok / exception），`index` 单调递增；
//! - `GET /state/scanning` 开房、`GET /state/guesting` 加入、`GET /state/ide` 回待机；
//! - `GET /panic?peaceful=true` 退出；`GET /log?fetch=true` 取日志。
//!
//! 界面按 AGPL 例外第 2 条，在联机页标注「Powered by Terracotta」版权信息。

use std::fs;
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/* ------------------------------- 类型 ------------------------------- */

/// 陶瓦组件是否就位。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TcStatus {
    pub installed: bool,
    /// 组件目录。
    pub dir: String,
    /// 可执行文件路径（未就位为空串）。
    pub exe_path: String,
    /// 已下载的版本（未就位为空串）。
    pub version: String,
    /// 未就位时该怎么做。
    pub hint: String,
}

/// 运行态。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct TcRuntime {
    pub installed: bool,
    /// 进程/HTTP 服务是否可达。
    pub running: bool,
    /// 本机 HTTP 端口（0 = 没拿到）。
    pub port: u16,
    /// 陶瓦版本（来自 /meta）。
    pub version: String,
    /// 内置 EasyTier 版本（来自 /meta）。
    pub easytier_version: String,
    pub hint: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TcState {
    port: u16,
    started_at: u64,
}

/* ------------------------------- 路径 ------------------------------- */

fn root() -> PathBuf {
    PathBuf::from(crate::core_api::get_data_dir()).join("terracotta")
}

fn exe_name() -> String {
    if cfg!(windows) {
        "terracotta.exe".into()
    } else {
        "terracotta".into()
    }
}

fn exe_path() -> PathBuf {
    root().join(exe_name())
}

fn port_path() -> PathBuf {
    root().join("port.json")
}

fn state_path() -> PathBuf {
    root().join("state.json")
}

fn log_path() -> PathBuf {
    root().join("terracotta.log")
}

/* ------------------------------- 就位与下载 ------------------------------- */

/// 找可执行文件：固定名优先，其次目录里任意 `terracotta*.exe`（用户手动放的）。
fn find_exe() -> Option<PathBuf> {
    let fixed = exe_path();
    if fixed.is_file() {
        return Some(fixed);
    }
    let dir = root();
    let entries = fs::read_dir(&dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = path.file_name()?.to_string_lossy().to_lowercase();
        if name.starts_with("terracotta") && name.ends_with(".exe") {
            return Some(path);
        }
    }
    None
}

pub fn status() -> TcStatus {
    let found = find_exe();
    let version = fs::read_to_string(root().join("version.txt"))
        .ok()
        .map(|v| v.trim().to_string())
        .unwrap_or_default();
    let hint = if found.is_some() {
        String::new()
    } else {
        "点「下载」手动获取官方陶瓦组件（约 10 MB）。".into()
    };
    TcStatus {
        installed: found.is_some(),
        dir: root().to_string_lossy().into_owned(),
        exe_path: found
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
        version,
        hint,
    }
}

/// 下载官方发行包。版本不写死：问 GitHub 要当前最新 release。
pub async fn install() -> Result<TcStatus, String> {
    let dir = root();
    fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败: {e}"))?;

    let client = reqwest::Client::builder()
        .user_agent(crate::HTTP_USER_AGENT)
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("网络初始化失败: {e}"))?;

    let meta: serde_json::Value = client
        .get("https://api.github.com/repos/burningtnt/Terracotta/releases/latest")
        .send()
        .await
        .map_err(|e| format!("查询陶瓦最新版本失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析陶瓦发布信息失败: {e}"))?;

    let tag = meta
        .get("tag_name")
        .and_then(|v| v.as_str())
        .ok_or("陶瓦发布信息里没有 tag_name")?
        .to_string();

    // 发行包形态：Windows 是 `terracotta-<ver>-windows-<arch>-pkg.tar.gz`（内含
    // exe 与 VCRUNTIME140.DLL，必须同目录）；个别版本直接给裸 exe。两种都认。
    let arch_tag = if cfg!(target_arch = "aarch64") {
        "windows-arm64"
    } else {
        "windows-x86_64"
    };
    let assets = meta
        .get("assets")
        .and_then(|v| v.as_array())
        .ok_or("陶瓦发布信息里没有 assets")?;
    let asset = assets
        .iter()
        .find(|a| {
            let name = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
            name.contains(arch_tag) && (name.ends_with(".tar.gz") || name.ends_with(".exe"))
        })
        .ok_or_else(|| format!("最新版本里没有 {arch_tag} 的发行包"))?;
    let asset_name = asset
        .get("name")
        .and_then(|v| v.as_str())
        .ok_or("发行包没有文件名")?
        .to_string();
    let url = asset
        .get("browser_download_url")
        .and_then(|v| v.as_str())
        .ok_or("下载地址缺失")?;

    let bytes = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("下载陶瓦失败: {e}"))?
        .error_for_status()
        .map_err(|e| format!("下载陶瓦失败: {e}"))?
        .bytes()
        .await
        .map_err(|e| format!("读取陶瓦下载内容失败: {e}"))?;

    // 先写临时文件再落地，避免下到一半留下个坏包。
    let archive = dir.join(&asset_name);
    let tmp = dir.join(format!("{asset_name}.tmp"));
    fs::write(&tmp, &bytes).map_err(|e| format!("写入陶瓦组件失败: {e}"))?;
    fs::rename(&tmp, &archive).map_err(|e| format!("就位陶瓦组件失败: {e}"))?;

    if asset_name.ends_with(".tar.gz") {
        unpack_package(&archive, &dir)?;
        let _ = fs::remove_file(&archive);
    } else {
        fs::rename(&archive, exe_path()).map_err(|e| format!("就位陶瓦组件失败: {e}"))?;
    }
    fs::write(dir.join("version.txt"), format!("{tag}\n")).ok();

    let s = status();
    if !s.installed {
        return Err("陶瓦组件下载完成但没找到可执行文件".into());
    }
    Ok(s)
}

/// 解开 tar.gz 发行包，并把里面的 exe 统一成 `terracotta.exe`。
///
/// 用系统自带的 `tar`（Windows 10+ / macOS / Linux 都有）：为解一个包引入
/// tar + flate2 两个依赖不值得。
fn unpack_package(archive: &PathBuf, dir: &PathBuf) -> Result<(), String> {
    let mut cmd = crate::winproc::hidden("tar");
    cmd.arg("-xzf").arg(archive).arg("-C").arg(dir);
    hidden(&mut cmd);
    let out = cmd
        .output()
        .map_err(|e| format!("调用系统 tar 失败: {e}"))?;
    if !out.status.success() {
        let msg = String::from_utf8_lossy(&out.stderr).trim().to_string();
        return Err(if msg.is_empty() {
            "解压陶瓦发行包失败".to_string()
        } else {
            format!("解压陶瓦发行包失败: {msg}")
        });
    }

    // 包里的 exe 名带版本号，统一成固定名，方便启动与杀进程。
    let mixed = find_named_exe(dir).ok_or("发行包里没有 terracotta 可执行文件")?;
    if mixed != exe_path() {
        fs::copy(&mixed, exe_path()).map_err(|e| format!("就位陶瓦组件失败: {e}"))?;
        let _ = fs::remove_file(&mixed);
    }
    Ok(())
}

/// 在目录里找名字像 terracotta 的 exe（不递归，发行包是平铺的）。
fn find_named_exe(dir: &PathBuf) -> Option<PathBuf> {
    let entries = fs::read_dir(dir).ok()?;
    for entry in entries.flatten() {
        let path = entry.path();
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if name.starts_with("terracotta") && name.ends_with(".exe") && path.is_file() {
            return Some(path);
        }
    }
    None
}

/* ------------------------------- 端口发现 ------------------------------- */

fn read_port_file() -> Option<u16> {
    let text = fs::read_to_string(port_path()).ok()?;
    let value: serde_json::Value = serde_json::from_str(text.trim()).ok()?;
    value.get("port").and_then(|v| v.as_u64()).map(|v| v as u16)
}

/// 陶瓦自己写在系统临时目录的锁文件：2 字节大端端口（用于复用已有实例）。
fn read_lock_port() -> Option<u16> {
    let path = std::env::temp_dir().join("terracotta").join("terracotta.lock");
    let bytes = fs::read(path).ok()?;
    if bytes.len() < 2 {
        return None;
    }
    Some(u16::from_be_bytes([bytes[0], bytes[1]]))
}

fn current_port() -> Option<u16> {
    read_port_file().or_else(|| {
        // 端口文件可能被清过（例如进程是新起的），退回锁文件
        read_state().map(|s| s.port).filter(|p| *p > 0)
    })
    .or_else(read_lock_port)
}

fn read_state() -> Option<TcState> {
    let text = fs::read_to_string(state_path()).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_state(state: &TcState) -> Result<(), String> {
    fs::create_dir_all(root()).map_err(|e| format!("创建目录失败: {e}"))?;
    let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    fs::write(state_path(), text).map_err(|e| format!("写状态失败: {e}"))
}

/* ------------------------------- HTTP ------------------------------- */

fn http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(Duration::from_secs(8))
        .build()
        .map_err(|e| format!("HTTP 初始化失败: {e}"))
}

async fn get(port: u16, path: &str) -> Result<String, String> {
    let client = http_client()?;
    let url = format!("http://127.0.0.1:{port}{path}");
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("陶瓦没响应（{path}）：{e}"))?;
    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("{}（{status}）", text.trim()));
    }
    Ok(text)
}

/// 官方公共节点里实测可用的一台（2026-12-31 返回 `tcp://183.66.27.22:39409`）。
///
/// 陶瓦自带的节点表里还有已失效的条目（如 `/node2` 目前 302 到空地址，
/// EasyTier 会报 `Invalid Url: no valid connector url found`，整局落到 exception），
/// 所以开房/加入时先把自己实测能用的这台排在最前面，让选路优先拿到活节点。
const DEFAULT_PUBLIC_NODES: &[&str] = &["https://etnode.zkitefly.eu.org/node1"];

/// 默认节点在前、用户自定义节点在后，按字符串去重。
fn with_default_nodes(nodes: &[String]) -> Vec<String> {
    let mut out: Vec<String> = DEFAULT_PUBLIC_NODES.iter().map(|n| (*n).to_string()).collect();
    for node in nodes {
        let node = node.trim();
        if node.is_empty() || out.iter().any(|n| n == node) {
            continue;
        }
        out.push(node.to_string());
    }
    out
}

/// 把 `public_nodes` 拼成查询串（可重复传入，与陶瓦内置公共节点合并）。
fn nodes_query(nodes: &[String]) -> String {
    let mut out = String::new();
    for node in nodes {
        let node = node.trim();
        if node.is_empty() {
            continue;
        }
        let encoded = urlencode(node);
        out.push_str(&format!("&public_nodes={encoded}"));
    }
    out
}

/// 只转义会让查询串断掉的字符；节点地址是 URL 或 host:port，够用。
fn urlencode(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for b in input.bytes() {
        match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                out.push(b as char)
            }
            _ => out.push_str(&format!("%{b:02X}")),
        }
    }
    out
}

/* ------------------------------- 进程 ------------------------------- */

#[cfg(target_os = "windows")]
fn hidden(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

#[cfg(not(target_os = "windows"))]
fn hidden(_cmd: &mut Command) {}

fn kill_running() {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = crate::winproc::hidden("taskkill");
        cmd.args(["/IM", &exe_name(), "/F"]);
        cmd.stdout(Stdio::null()).stderr(Stdio::null());
        hidden(&mut cmd);
        let _ = cmd.status();
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = crate::winproc::hidden("pkill").args(["-f", "terracotta"]).status();
    }
}

/// 进程是否还在。端口文件与锁文件在陶瓦退出后可能残留，判断运行态要先看进程。
fn proc_alive() -> bool {
    #[cfg(target_os = "windows")]
    {
        let mut cmd = crate::winproc::hidden("tasklist");
        cmd.args(["/FI", &format!("IMAGENAME eq {}", exe_name()), "/NH"]);
        hidden(&mut cmd);
        return match cmd.output() {
            Ok(out) => String::from_utf8_lossy(&out.stdout)
                .to_lowercase()
                .contains(&exe_name().to_lowercase()),
            Err(_) => false,
        };
    }
    #[cfg(not(target_os = "windows"))]
    {
        match crate::winproc::hidden("pgrep").arg("-x").arg("terracotta").output() {
            Ok(out) => out.status.success(),
            Err(_) => false,
        }
    }
}

pub fn terracotta_status() -> Result<TcStatus, String> {
    Ok(status())
}


/// 拉起陶瓦：`--hmcl <port.json>`，等它把端口写进文件。
pub fn terracotta_start() -> Result<TcRuntime, String> {
    let st = status();
    if !st.installed {
        return Ok(TcRuntime {
            installed: false,
            running: false,
            port: 0,
            version: String::new(),
            easytier_version: String::new(),
            hint: String::new(),
            error: st.hint,
        });
    }

    // 只有进程确实在跑、且我们自己记过端口，才算「复用」。
    // 陶瓦退出后 %TEMP% 下的锁文件会残留，不能拿它当运行证据。
    if proc_alive() {
        if let Some(port) = read_port_file().or_else(|| read_state().map(|s| s.port)) {
            if port > 0 {
                return Ok(TcRuntime {
                    installed: true,
                    running: true,
                    port,
                    version: String::new(),
                    easytier_version: String::new(),
                    hint: "陶瓦已在运行".into(),
                    error: String::new(),
                });
            }
        }
    }

    let dir = root();
    fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败: {e}"))?;
    let _ = fs::remove_file(port_path());
    let _ = fs::remove_file(state_path());

    let mut cmd = Command::new(&st.exe_path);
    cmd.arg("--hmcl")
        .arg(port_path())
        .stdin(Stdio::null())
        .stdout(Stdio::from(
            fs::File::create(log_path()).map_err(|e| format!("创建日志失败: {e}"))?,
        ))
        .stderr(Stdio::from(
            fs::OpenOptions::new()
                .create(true)
                .append(true)
                .open(log_path())
                .map_err(|e| format!("创建日志失败: {e}"))?,
        ));
    hidden(&mut cmd);
    let child = match cmd.spawn() {
        Ok(child) => child,
        Err(e) => {
            let text = e.to_string().to_lowercase();
            let msg = if text.contains("os error 5") || text.contains("拒绝访问") {
                format!(
                    "Windows Defender 把陶瓦组件拦了：请手动打开「Windows 安全中心 → 病毒和威胁防护 → 管理设置 → 排除项」，把 {} 目录加进去再试（启动器不会自动添加排除项）。",
                    root().display()
                )
            } else {
                format!("启动陶瓦失败：{e}")
            };
            return Ok(TcRuntime {
                installed: true,
                running: false,
                port: 0,
                version: String::new(),
                easytier_version: String::new(),
                hint: String::new(),
                error: msg,
            });
        }
    };

    // Windows 下引导进程会 fork 出真正的工作进程随后退出，所以只等端口文件。
    let _ = child;
    let mut port = 0u16;
    for _ in 0..60 {
        std::thread::sleep(Duration::from_millis(250));
        if let Some(p) = read_port_file() {
            if p > 0 {
                port = p;
                break;
            }
        }
    }
    if port == 0 {
        return Ok(TcRuntime {
            installed: true,
            running: false,
            port: 0,
            version: String::new(),
            easytier_version: String::new(),
            hint: String::new(),
            error: "陶瓦进程起了，但 15 秒内没拿到本机接口端口；看客户端日志。".into(),
        });
    }

    write_state(&TcState {
        port,
        started_at: now_ms(),
    })?;

    Ok(TcRuntime {
        installed: true,
        running: true,
        port,
        version: String::new(),
        easytier_version: String::new(),
        hint: "陶瓦已启动".into(),
        error: String::new(),
    })
}

/// 运行态：进程在 + `/meta` 可达。进程没在跑就算没启动，不报错。
pub async fn terracotta_runtime() -> Result<TcRuntime, String> {
    let st = status();
    if !proc_alive() {
        // 进程已退：清掉可能残留的端口/状态，界面回到「未启动」。
        let _ = fs::remove_file(state_path());
        let _ = fs::remove_file(port_path());
        return Ok(TcRuntime {
            installed: st.installed,
            running: false,
            port: 0,
            version: String::new(),
            easytier_version: String::new(),
            hint: "未启动".into(),
            error: String::new(),
        });
    }
    let Some(port) = current_port() else {
        return Ok(TcRuntime {
            installed: st.installed,
            running: false,
            port: 0,
            version: String::new(),
            easytier_version: String::new(),
            hint: "未启动".into(),
            error: String::new(),
        });
    };

    match get(port, "/meta").await {
        Ok(text) => {
            let meta: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
            Ok(TcRuntime {
                installed: st.installed,
                running: true,
                port,
                version: meta
                    .get("version")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string(),
                easytier_version: meta
                    .get("easytier_version")
                    .and_then(|v| v.as_str())
                    .unwrap_or_default()
                    .to_string(),
                hint: "陶瓦已就绪".into(),
                error: String::new(),
            })
        }
        // 进程还在但接口没应答：多半正在启动，不是错误。
        Err(_) => Ok(TcRuntime {
            installed: st.installed,
            running: true,
            port,
            version: String::new(),
            easytier_version: String::new(),
            hint: "陶瓦正在启动".into(),
            error: String::new(),
        }),
    }
}

/// 房间状态机原样返回（前端解析 state / index / room / profiles）。
pub async fn terracotta_state() -> Result<String, String> {
    let port = current_port().ok_or("陶瓦没在运行")?;
    get(port, "/state").await
}

/// 以房主身份开房：room 留空则陶瓦随机生成邀请码。
pub async fn terracotta_host(
    room: Option<String>,
    player: Option<String>,
    nodes: Vec<String>,
) -> Result<String, String> {
    let port = current_port().ok_or("陶瓦没在运行")?;
    let mut query = String::from("/state/scanning?");
    if let Some(r) = room.map(|r| r.trim().to_string()).filter(|r| !r.is_empty()) {
        query.push_str(&format!("room={}&", urlencode(&r)));
    }
    if let Some(p) = player.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
        query.push_str(&format!("player={}", urlencode(&p)));
    }
    query.push_str(&nodes_query(&with_default_nodes(&nodes)));
    get(port, &query).await.map_err(|e| {
        if e.contains("400") {
            "邀请码格式不对，或当前不在待机状态".into()
        } else {
            e
        }
    })?;
    get(port, "/state").await
}

/// 以加入方身份加入房间。
pub async fn terracotta_guest(
    room: String,
    player: Option<String>,
    nodes: Vec<String>,
) -> Result<String, String> {
    let room = room.trim().to_string();
    let valid = room.len() >= 6
        && room
            .chars()
            .all(|c| c.is_ascii_uppercase() || c.is_ascii_digit() || c == '/' || c == '-');
    if !valid {
        return Err("邀请码形如 U/XXXX-XXXX-XXXX-XXXX".into());
    }
    let port = current_port().ok_or("陶瓦没在运行")?;
    let mut query = format!("/state/guesting?room={}", urlencode(&room));
    if let Some(p) = player.map(|p| p.trim().to_string()).filter(|p| !p.is_empty()) {
        query.push_str(&format!("&player={}", urlencode(&p)));
    }
    query.push_str(&nodes_query(&with_default_nodes(&nodes)));
    get(port, &query).await.map_err(|e| {
        if e.contains("400") {
            "邀请码无效，或当前不在待机状态".into()
        } else {
            e
        }
    })?;
    get(port, "/state").await
}

/// 回到待机（返回主页）。
pub async fn terracotta_ide() -> Result<String, String> {
    let port = current_port().ok_or("陶瓦没在运行")?;
    get(port, "/state/ide").await?;
    get(port, "/state").await
}

/// 退出陶瓦：先请求优雅退出，再兜底收进程。
pub async fn terracotta_stop() -> Result<TcRuntime, String> {
    if let Some(port) = current_port() {
        let _ = get(port, "/panic?peaceful=true").await;
    }
    std::thread::sleep(Duration::from_millis(400));
    kill_running();
    let _ = fs::remove_file(state_path());
    let _ = fs::remove_file(port_path());
    Ok(TcRuntime {
        installed: status().installed,
        running: false,
        port: 0,
        version: String::new(),
        easytier_version: String::new(),
        hint: "已关闭陶瓦".into(),
        error: String::new(),
    })
}

/// 客户端日志尾部（陶瓦自己的 application.log，经 `GET /log`）。
pub async fn terracotta_log(lines: Option<u32>) -> Result<String, String> {
    let port = current_port().ok_or("陶瓦没在运行")?;
    let text = get(port, "/log?fetch=true").await?;
    let all: Vec<&str> = text.lines().collect();
    let take = lines.unwrap_or(80) as usize;
    let start = all.len().saturating_sub(take);
    Ok(all[start..].join("\n"))
}

pub fn terracotta_open_dir() -> Result<(), String> {
    let dir = root();
    fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败: {e}"))?;
    #[cfg(target_os = "windows")]
    let mut cmd = Command::new("explorer");
    #[cfg(target_os = "macos")]
    let mut cmd = Command::new("open");
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let mut cmd = Command::new("xdg-open");
    cmd.arg(&dir);
    hidden(&mut cmd);
    cmd.spawn().map_err(|e| format!("打开目录失败: {e}"))?;
    Ok(())
}

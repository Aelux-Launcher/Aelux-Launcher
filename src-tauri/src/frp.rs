//! 隧道联机（FRP）宿主。
//!
//! 只有一种形态：标准 frps 服务端 + 官方 frpc 客户端。服务端要么是用户自己的
//! 服务器（自建 frps），要么是本项目作者维护的官方节点——对客户端来说两者完全
//! 一样，差别只在地址、端口、令牌这些配置值。
//!
//! 不接入第三方 FRP 平台（SakuraFrp / OpenFrp 等）：它们要求用自家定制版 frpc，
//! 还要在平台面板里先建隧道、绑实名，客户端这边只能跳转浏览器，体验反而更绕。

use std::fs;
use std::path::{Path, PathBuf};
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

/// frpc 是否就位。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FrpStatus {
    pub installed: bool,
    /// 客户端所在目录（给界面展示与「打开文件夹」）。
    pub dir: String,
    /// 实际用到的可执行文件路径（未就位时为空串）。
    pub frpc_path: String,
    /// 客户端版本（读 version.txt，未就位为空串）。
    pub version: String,
    /// 没就位时告诉用户该做什么。
    pub hint: String,
}

/// 启动参数：一个标准 frps 连接。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FrpStartArgs {
    /// frps 地址（域名或 IP）。
    pub server: String,
    /// frps 控制端口，默认 7000。
    pub server_port: Option<u16>,
    /// 服务端暴露给玩家的端口（玩家用「server:remotePort」进来）。
    pub remote_port: Option<u16>,
    /// 本地 Minecraft 端口，默认 25565。
    pub local_port: Option<u16>,
    /// frps 的 auth.token；服务端没设就留空。
    pub token: String,
}

/// 运行态。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FrpRuntime {
    pub installed: bool,
    pub running: bool,
    /// 展示用的「地址:端口」摘要。
    pub target: String,
    pub log_path: String,
    pub hint: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FrpState {
    pid: u32,
    target: String,
    started_at: u64,
}

/* ------------------------------- 路径 ------------------------------- */

fn root() -> PathBuf {
    PathBuf::from(crate::core_api::get_data_dir()).join("frp")
}

fn logs_dir() -> PathBuf {
    root().join("logs")
}

fn state_path() -> PathBuf {
    root().join("state.json")
}

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_string()
    }
}

fn read_state() -> Option<FrpState> {
    let text = fs::read_to_string(state_path()).ok()?;
    serde_json::from_str(&text).ok()
}

fn write_state(state: &FrpState) -> Result<(), String> {
    fs::create_dir_all(root()).map_err(|e| format!("创建目录失败: {e}"))?;
    let text = serde_json::to_string_pretty(state).map_err(|e| e.to_string())?;
    fs::write(state_path(), text).map_err(|e| format!("写状态失败: {e}"))
}

/* ------------------------------- 客户端就位 ------------------------------- */

/// 找 frpc：优先 `.aelux/frp/frpc.exe`，兼容旧版按服务商分目录留下的
/// `.aelux/frp/<xxx>/frpc.exe`（不做搬移，直接认）。
fn find_frpc() -> Option<PathBuf> {
    let fixed = root().join(exe("frpc"));
    if fixed.is_file() {
        return Some(fixed);
    }
    let mut stack = vec![root()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
                continue;
            }
            let name = path
                .file_name()
                .map(|n| n.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            if name.starts_with("frpc") && name.ends_with(".exe") {
                return Some(path);
            }
        }
    }
    None
}

fn status() -> FrpStatus {
    let found = find_frpc();
    let version = fs::read_to_string(root().join("version.txt"))
        .or_else(|_| fs::read_to_string(root().join("upstream").join("version.txt")))
        .ok()
        .map(|v| v.trim().to_string())
        .unwrap_or_default();
    let hint = if found.is_some() {
        String::new()
    } else {
        "点「下载」手动获取官方 frpc（约 15 MB）。".into()
    };
    FrpStatus {
        installed: found.is_some(),
        dir: root().to_string_lossy().into_owned(),
        frpc_path: found
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
        version,
        hint,
    }
}

/// 下载官方 frpc（fatedier/frp）。返回安装后的状态。
pub async fn install() -> Result<FrpStatus, String> {
    let dir = root();
    fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败: {e}"))?;

    // 版本不写死：问 GitHub 要当前最新 tag，接口不通就直接报错，不猜版本号。
    let client = reqwest::Client::builder()
        .user_agent(crate::HTTP_USER_AGENT)
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|e| format!("网络初始化失败: {e}"))?;
    let meta: serde_json::Value = client
        .get("https://api.github.com/repos/fatedier/frp/releases/latest")
        .send()
        .await
        .map_err(|e| format!("查询 frp 最新版本失败: {e}"))?
        .json()
        .await
        .map_err(|e| format!("解析 frp 版本信息失败: {e}"))?;
    let tag = meta
        .get("tag_name")
        .and_then(|v| v.as_str())
        .ok_or("frp 发布信息里没有 tag_name")?
        .trim_start_matches('v')
        .to_string();

    let arch = match std::env::consts::ARCH {
        "x86_64" => "amd64",
        "aarch64" => "arm64",
        "x86" => "386",
        other => other,
    };
    let os = if cfg!(windows) {
        "windows"
    } else {
        std::env::consts::OS
    };
    let asset = format!("frp_{tag}_{os}_{arch}.zip");
    let url = format!("https://github.com/fatedier/frp/releases/download/v{tag}/{asset}");

    let archive = root().join(asset.clone());
    let bytes = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("下载 frpc 失败: {e}"))?
        .error_for_status()
        .map_err(|e| format!("下载 frpc 失败: {e}"))?
        .bytes()
        .await
        .map_err(|e| format!("读取下载内容失败: {e}"))?;
    fs::write(&archive, &bytes).map_err(|e| format!("写入压缩包失败: {e}"))?;

    // 解压只取 frpc，其余（frps / 示例配置）不落地。
    let mut zip = zip::ZipArchive::new(fs::File::open(&archive).map_err(|e| e.to_string())?)
        .map_err(|e| format!("压缩包损坏: {e}"))?;
    let mut extracted = false;
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(|e| e.to_string())?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().to_string();
        let base = name.rsplit('/').next().unwrap_or(&name);
        if base != exe("frpc") {
            continue;
        }
        let out = dir.join(exe("frpc"));
        let mut target = fs::File::create(&out).map_err(|e| format!("写出 frpc 失败: {e}"))?;
        std::io::copy(&mut entry, &mut target).map_err(|e| format!("解压 frpc 失败: {e}"))?;
        extracted = true;
        break;
    }
    let _ = fs::remove_file(&archive);
    if !extracted {
        return Err(format!("{asset} 里没找到 frpc"));
    }
    fs::write(dir.join("version.txt"), format!("{tag}\n")).ok();

    let s = status();
    if !s.installed {
        return Err("frpc 解压完成但没找到可执行文件".into());
    }
    Ok(s)
}

/* ------------------------------- 配置 ------------------------------- */

fn write_frpc_config(args: &FrpStartArgs) -> Result<PathBuf, String> {
    let server = args.server.trim();
    if server.is_empty() {
        return Err("要填 frps 服务器地址（自建写自己的域名/IP，官方节点写节点地址）".into());
    }
    let server_port = args.server_port.unwrap_or(7000);
    let remote_port = args.remote_port.unwrap_or(25565);
    let local_port = args.local_port.unwrap_or(25565);
    let token = args.token.trim();

    // 用 TOML 文本直接拼：字段就这几项，没必要为写配置引一个序列化器。
    let mut text = format!(
        "serverAddr = \"{}\"\nserverPort = {}\n",
        escape(server),
        server_port
    );
    if !token.is_empty() {
        text.push_str(&format!("auth.token = \"{}\"\n", escape(token)));
    }
    text.push_str(&format!(
        "\n[[proxies]]\nname = \"aelux-mc\"\ntype = \"tcp\"\nlocalIP = \"127.0.0.1\"\nlocalPort = {local_port}\nremotePort = {remote_port}\n"
    ));

    let path = root().join("frpc.toml");
    fs::write(&path, text).map_err(|e| format!("写 frpc.toml 失败: {e}"))?;
    Ok(path)
}

/// TOML 字符串里只需要挡掉反斜杠和双引号。
fn escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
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

fn pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(target_os = "windows")]
    {
        let mut cmd = crate::winproc::hidden("tasklist");
        cmd.args(["/FI", &format!("PID eq {pid}"), "/NH"]);
        hidden(&mut cmd);
        match cmd.output() {
            Ok(o) => String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()),
            Err(_) => false,
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        Path::new(&format!("/proc/{pid}")).exists()
    }
}

fn log_paths() -> (PathBuf, PathBuf) {
    let dir = logs_dir();
    (dir.join("frpc.log"), dir.join("frpc.err.log"))
}

fn decode(bytes: &[u8]) -> String {
    let bom = bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xFE;
    let sample = &bytes[..bytes.len().min(400)];
    let zeros = sample.iter().filter(|b| **b == 0).count();
    if bom || (sample.len() > 16 && zeros * 3 > sample.len()) {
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

fn read_all(path: &Path) -> Vec<String> {
    let Ok(bytes) = fs::read(path) else {
        return Vec::new();
    };
    decode(&bytes).lines().map(|l| l.to_string()).collect()
}

fn logs() -> Vec<String> {
    let (out, err) = log_paths();
    let mut all = read_all(&out);
    all.extend(read_all(&err));
    all
}

fn tail(lines: usize) -> Vec<String> {
    let all = logs();
    all[all.len().saturating_sub(lines)..].to_vec()
}

/// frpc 的失败关键词。
const FAIL_PATTERNS: [&str; 5] = [
    "login to server failed",
    "connect to server error",
    "start error",
    "authorization failed",
    "令牌无效",
];

/// 成功关键词：隧道真的挂上了。
const OK_PATTERNS: [&str; 4] = [
    "start proxy success",
    "login to server success",
    "隧道启动成功",
    "隧道连接成功",
];

fn has_any(lines: &[String], pats: &[&str]) -> bool {
    lines
        .iter()
        .any(|l| pats.iter().any(|p| l.to_lowercase().contains(&p.to_lowercase())))
}

fn explain(lines: &[String]) -> String {
    let text = lines.join("\n").to_lowercase();
    if text.contains("login to server failed") || text.contains("authorization failed") {
        "服务端拒绝登录：令牌不对，或这个端口没放开".into()
    } else if text.contains("connect to server error") {
        "连不上服务端：地址或控制端口写错，或本地网络拦了出站".into()
    } else if text.contains("port already used") || text.contains("port unavailable") {
        "远程端口被占用：换一个远程端口再试".into()
    } else if text.contains("start error") {
        "隧道启动失败，原因见进程日志".into()
    } else if lines.is_empty() {
        defender_hint()
    } else {
        "frpc 已退出，原因见进程日志".into()
    }
}

/// Windows 上 frpc 被拦时的手动处理说明：Defender 把 frpc 判成「潜在不受欢迎应用」，
/// 直接拒绝执行。排除项只交给用户自己在系统安全中心里手动添加，
/// 启动器不会自动调用系统安全设置接口，也不主动申请管理员权限去改防护配置。
fn defender_hint() -> String {
    format!(
        "Windows Defender 把 frpc 判成「潜在不受欢迎应用」并拦了运行：请手动打开「Windows 安全中心 → 病毒和威胁防护 → 管理设置 → 排除项」，把 {} 目录加进去，再点启动（启动器不会自动添加排除项）。",
        root().display()
    )
}

/// 把 `Command::spawn` 的 I/O 错误翻译成用户能照着做的中文。
fn spawn_hint(e: &std::io::Error) -> String {
    let text = e.to_string().to_lowercase();
    if text.contains("os error 5") || text.contains("access is denied") || text.contains("拒绝访问") {
        defender_hint()
    } else if text.contains("os error 2") || text.contains("not found") || text.contains("找不到") {
        "找不到 frpc 可执行文件：重新点一次下载，或把客户端放进目录。".into()
    } else {
        format!("启动 frpc 失败：{e}")
    }
}

fn snapshot(running: bool, target: &str, hint: &str, error: &str) -> FrpRuntime {
    let (out, _) = log_paths();
    FrpRuntime {
        installed: status().installed,
        running,
        target: target.to_string(),
        log_path: if out.is_file() {
            out.to_string_lossy().into_owned()
        } else {
            String::new()
        },
        hint: hint.to_string(),
        error: error.to_string(),
    }
}

/* ------------------------------- 对外命令 ------------------------------- */

pub fn frp_status() -> Result<FrpStatus, String> {
    Ok(status())
}

pub fn frp_runtime() -> Result<FrpRuntime, String> {
    let Some(state) = read_state() else {
        return Ok(snapshot(false, "", "未启动", ""));
    };
    let running = pid_alive(state.pid);
    let tail = tail(200);
    if !running {
        let error = if tail.is_empty() {
            String::new()
        } else {
            explain(&tail)
        };
        return Ok(snapshot(false, &state.target, "未启动", &error));
    }
    if has_any(&tail, &FAIL_PATTERNS) {
        // 连不上但进程还在重试：既不收进程（用户可能想再试），也不谎报成功
        return Ok(snapshot(
            true,
            &state.target,
            "隧道没连上，正在重试",
            &explain(&tail),
        ));
    }
    let ok = has_any(&tail, &OK_PATTERNS);
    let age = now_ms().saturating_sub(state.started_at);
    let hint = if ok {
        "隧道已就绪"
    } else if age < 15_000 {
        "正在连接服务端…"
    } else {
        "frpc 运行中，暂时没拿到隧道状态"
    };
    Ok(snapshot(true, &state.target, hint, ""))
}

pub fn frp_start(args: FrpStartArgs) -> Result<FrpRuntime, String> {
    let st = status();
    if !st.installed {
        return Ok(snapshot(false, "", "未启动", &st.hint));
    }
    let cfg = match write_frpc_config(&args) {
        Ok(path) => path,
        Err(e) => return Ok(snapshot(false, "", "未启动", &e)),
    };
    let target = format!(
        "{}:{}",
        args.server.trim(),
        args.remote_port.unwrap_or(25565)
    );

    // 同一时间只跑一个 frpc：先把上一个收掉
    if let Some(old) = read_state() {
        if pid_alive(old.pid) {
            let mut kill = crate::winproc::hidden("taskkill");
            kill.args(["/PID", &old.pid.to_string(), "/F"]);
            hidden(&mut kill);
            let _ = kill.output();
            std::thread::sleep(Duration::from_millis(300));
        }
    }

    fs::create_dir_all(logs_dir()).map_err(|e| format!("创建日志目录失败: {e}"))?;
    let (out, err) = log_paths();
    let _ = fs::write(&out, "");
    let _ = fs::write(&err, "");

    let mut cmd = Command::new(&st.frpc_path);
    cmd.arg("-c")
        .arg(&cfg)
        .stdin(Stdio::null())
        .stdout(Stdio::from(
            fs::File::create(&out).map_err(|e| format!("创建日志失败: {e}"))?,
        ))
        .stderr(Stdio::from(
            fs::File::create(&err).map_err(|e| format!("创建日志失败: {e}"))?,
        ));
    hidden(&mut cmd);
    let child = match cmd.spawn() {
        Ok(child) => child,
        // 杀软拦执行时 spawn 直接失败：如实回一条能照着排除的中文，不抛 IPC 异常
        Err(e) => return Ok(snapshot(false, "", "未启动", &spawn_hint(&e))),
    };

    let state = FrpState {
        pid: child.id(),
        target: target.clone(),
        started_at: now_ms(),
    };
    write_state(&state)?;

    // 短判定：最多等 8 秒，拿到 OK / 失败关键词就收手，剩下的交给轮询
    for _ in 0..16 {
        std::thread::sleep(Duration::from_millis(500));
        let recent = tail(300);
        if has_any(&recent, &OK_PATTERNS) {
            return Ok(snapshot(true, &target, "隧道已就绪", ""));
        }
        if has_any(&recent, &FAIL_PATTERNS) {
            return Ok(snapshot(
                pid_alive(state.pid),
                &target,
                "隧道没连上，正在重试",
                &explain(&recent),
            ));
        }
        if !pid_alive(state.pid) {
            return Ok(snapshot(false, &target, "未启动", &explain(&recent)));
        }
    }
    Ok(snapshot(true, &target, "正在连接服务端…", ""))
}

pub fn frp_stop() -> Result<FrpRuntime, String> {
    if let Some(state) = read_state() {
        if pid_alive(state.pid) {
            let mut kill = crate::winproc::hidden("taskkill");
            kill.args(["/PID", &state.pid.to_string(), "/F"]);
            hidden(&mut kill);
            let _ = kill.output();
            std::thread::sleep(Duration::from_millis(300));
        }
    }
    Ok(snapshot(false, "", "未启动", ""))
}

pub fn frp_log(lines: Option<u32>) -> Result<Vec<String>, String> {
    Ok(tail(lines.unwrap_or(80) as usize))
}

pub fn frp_open_dir() -> Result<(), String> {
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

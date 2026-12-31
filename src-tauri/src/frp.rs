//! FRP 隧道联机：frpc 进程托管。
//!
//! 三种服务商共用同一个 frpc 客户端，差别只在「怎么认证」：
//!
//! | provider   | 启动命令                                   | 谁提供 frpc |
//! | ---------- | ------------------------------------------ | ----------- |
//! | `upstream` | `frpc -c frpc.toml`（配置由本模块生成）     | 本模块下载 fatedier/frp 官方包 |
//! | `sakura`   | `frpc -f <访问密钥>:<隧道ID>`（服务器拉配置） | SakuraFrp 管理面板「软件下载」 |
//! | `openfrp`  | `frpc -u <用户密钥> -p <隧道ID>`            | OpenFrp 管理面板「软件下载」 |
//!
//! 后两家的定制 frpc 没有公开直链（GitHub 上也没有对应 release），所以不代下，
//! 只检测「有没有放进来」并给下载页入口——放一次之后永久可用。
//!
//! 进程存活判定按 PID（用户放进来的 frpc 文件名五花八门，不能按映像名猜）。

use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// 服务商枚举值（前端也按这三个取值）。
const UPSTREAM: &str = "upstream";
const SAKURA: &str = "sakura";
const OPENFRP: &str = "openfrp";

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/* ------------------------------- 类型 ------------------------------- */

/// frpc 客户端是否就位。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FrpStatus {
    pub provider: String,
    /// 找到可执行的 frpc。
    pub installed: bool,
    /// 客户端所在目录（给界面展示与「打开文件夹」）。
    pub dir: String,
    /// 实际用到的可执行文件路径（未就位时为空串）。
    pub frpc_path: String,
    /// 没就位时告诉用户该做什么。
    pub hint: String,
}

/// 启动参数。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FrpStartArgs {
    pub provider: String,
    /// SakuraFrp 访问密钥 / OpenFrp 用户密钥 / 自建 frps 的 auth.token。
    pub key: String,
    /// 隧道 ID（第三方平台）；自建时留空。
    pub tunnel: String,
    /// 自建：服务器地址。
    pub server: String,
    /// 自建：服务器端口（默认 7000）。
    pub server_port: Option<u16>,
    /// 自建：远程端口（玩家用「服务器地址:这个端口」连进来）。
    pub remote_port: Option<u16>,
    /// 本地端口（Minecraft 局域网端口，默认 25565）。
    pub local_port: Option<u16>,
}

/// 运行态。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FrpRuntime {
    pub provider: String,
    pub installed: bool,
    pub running: bool,
    /// 展示用的「隧道/节点」摘要。
    pub target: String,
    pub log_path: String,
    pub hint: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct FrpState {
    provider: String,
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

fn provider_dir(provider: &str) -> PathBuf {
    root().join(probe(provider))
}

fn normalize(provider: &str) -> &str {
    match provider {
        SAKURA => SAKURA,
        OPENFRP => OPENFRP,
        _ => UPSTREAM,
    }
}

/// provider 值只用来拼目录，先挡掉奇怪输入。
fn probe(provider: &str) -> &str {
    match provider {
        SAKURA | OPENFRP | UPSTREAM => provider,
        _ => UPSTREAM,
    }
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

/// 在服务商目录里找 frpc：优先本模块下载的固定名，其次任意名字像 frpc 的可执行文件。
fn find_frpc(dir: &Path) -> Option<PathBuf> {
    let fixed = dir.join(exe("frpc"));
    if fixed.is_file() {
        return Some(fixed);
    }
    let entries = fs::read_dir(dir).ok()?;
    let mut best: Option<PathBuf> = None;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_lowercase())
            .unwrap_or_default();
        if !name.contains("frpc") {
            continue;
        }
        if cfg!(windows) && !name.ends_with(".exe") {
            continue;
        }
        best = Some(path);
        break;
    }
    best
}

pub fn status(provider: &str) -> FrpStatus {
    let provider = normalize(provider);
    let dir = provider_dir(provider);
    let found = find_frpc(&dir);
    let hint = match (provider, found.is_some()) {
        (_, true) => String::new(),
        (UPSTREAM, false) => "点「下载 frpc」自动获取官方客户端（约 15 MB）。".into(),
        (SAKURA, false) => {
            "SakuraFrp 的 frpc 只在管理面板提供下载：服务 → 软件下载 → frpc → Windows amd64，\
             下好把 exe 放进下面的目录。"
                .into()
        }
        (OPENFRP, false) => {
            "OpenFrp 的 frpc 只在管理面板提供下载：软件下载 → Windows x64，\
             下好把 exe 放进下面的目录。"
                .into()
        }
        _ => "没找到 frpc，把客户端放进下面的目录。".into(),
    };
    FrpStatus {
        provider: provider.to_string(),
        installed: found.is_some(),
        dir: dir.to_string_lossy().into_owned(),
        frpc_path: found
            .as_ref()
            .map(|p| p.to_string_lossy().into_owned())
            .unwrap_or_default(),
        hint,
    }
}

/// 下载官方 frpc（仅 upstream）。返回安装后的状态。
pub async fn install(provider: &str) -> Result<FrpStatus, String> {
    let provider = normalize(provider);
    if provider != UPSTREAM {
        let s = status(provider);
        return if s.installed {
            Ok(s)
        } else {
            Err(s.hint)
        };
    }

    let dir = provider_dir(provider);
    fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败: {e}"))?;

    // 版本不写死：问 GitHub 要当前最新 tag，接口不通就直接报错，不猜版本号。
    let client = reqwest::Client::builder()
        .user_agent("aelux-launcher")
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
    let os = if cfg!(windows) { "windows" } else { std::env::consts::OS };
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
    let mut zip = zip::ZipArchive::new(File::open(&archive).map_err(|e| e.to_string())?)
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
        let mut target = File::create(&out).map_err(|e| format!("写出 frpc 失败: {e}"))?;
        std::io::copy(&mut entry, &mut target).map_err(|e| format!("解压 frpc 失败: {e}"))?;
        extracted = true;
        break;
    }
    let _ = fs::remove_file(&archive);
    if !extracted {
        return Err(format!("{asset} 里没找到 frpc"));
    }
    fs::write(dir.join("version.txt"), format!("{tag}\n")).ok();

    let s = status(provider);
    if !s.installed {
        return Err("frpc 解压完成但没找到可执行文件".into());
    }
    Ok(s)
}

/* ------------------------------- 参数与配置 ------------------------------- */

fn write_frpc_config(args: &FrpStartArgs) -> Result<PathBuf, String> {
    let server = args.server.trim();
    if server.is_empty() {
        return Err("自建 frps 要填服务器地址或域名".into());
    }
    let server_port = args.server_port.unwrap_or(7000);
    let remote_port = args.remote_port.unwrap_or(25565);
    let local_port = args.local_port.unwrap_or(25565);
    let token = args.key.trim();
    let name = if args.tunnel.trim().is_empty() {
        "aelux-mc".to_string()
    } else {
        args.tunnel.trim().to_string()
    };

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
        "\n[[proxies]]\nname = \"{}\"\ntype = \"tcp\"\nlocalIP = \"127.0.0.1\"\nlocalPort = {}\nremotePort = {}\n",
        escape(&name),
        local_port,
        remote_port
    ));

    let path = root().join("frpc.toml");
    fs::write(&path, text).map_err(|e| format!("写 frpc.toml 失败: {e}"))?;
    Ok(path)
}

/// TOML 字符串里只需要挡掉反斜杠和双引号。
fn escape(s: &str) -> String {
    s.replace('\\', "\\\\").replace('"', "\\\"")
}

fn build_args(args: &FrpStartArgs) -> Result<(Vec<String>, String), String> {
    let provider = normalize(&args.provider);
    let key = args.key.trim();
    match provider {
        SAKURA => {
            if key.is_empty() {
                return Err("填 SakuraFrp 访问密钥（管理面板 → 用户信息 → 访问密钥）".into());
            }
            if args.tunnel.trim().is_empty() {
                return Err("填 SakuraFrp 隧道 ID（隧道列表里那串数字）".into());
            }
            let target = args.tunnel.trim().to_string();
            Ok((
                vec!["-f".into(), format!("{}:{}", key, target)],
                format!("SakuraFrp · 隧道 {target}"),
            ))
        }
        OPENFRP => {
            if key.is_empty() {
                return Err("填 OpenFrp 用户密钥（管理面板 → 账户 → 用户密钥）".into());
            }
            if args.tunnel.trim().is_empty() {
                return Err("填 OpenFrp 隧道 ID".into());
            }
            let target = args.tunnel.trim().to_string();
            Ok((
                vec!["-u".into(), key.to_string(), "-p".into(), target.clone()],
                format!("OpenFrp · 隧道 {target}"),
            ))
        }
        _ => {
            let cfg = write_frpc_config(args)?;
            let target = format!(
                "{}:{}",
                args.server.trim(),
                args.remote_port.unwrap_or(25565)
            );
            Ok((
                vec!["-c".into(), cfg.to_string_lossy().into_owned()],
                target,
            ))
        }
    }
}

/* ------------------------------- 进程 ------------------------------- */

#[cfg(target_os = "windows")]
fn hidden(cmd: &mut Command) {
    use std::os::windows::process::CommandExt;
    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    cmd.creation_flags(CREATE_NO_WINDOW);
}

fn pid_alive(pid: u32) -> bool {
    if pid == 0 {
        return false;
    }
    #[cfg(target_os = "windows")]
    {
        let out = Command::new("tasklist")
            .args(["/FI", &format!("PID eq {pid}"), "/NH"])
            .output();
        match out {
            Ok(o) => String::from_utf8_lossy(&o.stdout).contains(&pid.to_string()),
            Err(_) => false,
        }
    }
    #[cfg(not(target_os = "windows"))]
    {
        Path::new(&format!("/proc/{pid}")).exists()
    }
}

fn log_paths(provider: &str) -> (PathBuf, PathBuf) {
    let dir = logs_dir();
    (
        dir.join(format!("frpc-{provider}.log")),
        dir.join(format!("frpc-{provider}.err.log")),
    )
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

fn read_all(path: &PathBuf) -> Vec<String> {
    let Ok(bytes) = fs::read(path) else {
        return Vec::new();
    };
    decode(&bytes).lines().map(|l| l.to_string()).collect()
}

fn provider_logs(provider: &str) -> Vec<String> {
    let (out, err) = log_paths(provider);
    let mut all = read_all(&out);
    all.extend(read_all(&err));
    all
}

fn provider_tail(provider: &str, lines: usize) -> Vec<String> {
    let all = provider_logs(provider);
    all[all.len().saturating_sub(lines)..].to_vec()
}

/// frpc 的失败关键词（三家客户端都是同一份代码改的，报错文案一致）。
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
        "服务端拒绝登录：密钥/令牌不对，或隧道不属于这个账号".into()
    } else if text.contains("connect to server error") {
        "连不上服务端：地址或端口写错，或本地网络拦了出站".into()
    } else if text.contains("port already used") || text.contains("port unavailable") {
        "远程端口被占用：换一个远程端口再试".into()
    } else if text.contains("start error") {
        "隧道启动失败，原因见进程日志".into()
    } else if lines.is_empty() {
        DEFENDER_HINT.into()
    } else {
        "frpc 已退出，原因见进程日志".into()
    }
}

/// Windows 上 frpc 被拦的固定文案：Defender 把 frpc 判成 PUA，直接拒绝执行。
const DEFENDER_HINT: &str =
    "Windows Defender 把 frpc 判成「潜在不受欢迎应用」并拦了运行：打开「Windows 安全中心 → 病毒和威胁防护 → 管理设置 → 排除项」，把 .aelux/frp 目录加进去，再点启动。";

/// 把 `Command::spawn` 的 I/O 错误翻译成用户能照着做的中文。
fn spawn_hint(e: &std::io::Error) -> String {
    let text = e.to_string().to_lowercase();
    if text.contains("os error 5") || text.contains("access is denied") || text.contains("拒绝访问") {
        DEFENDER_HINT.into()
    } else if text.contains("os error 2") || text.contains("not found") || text.contains("找不到") {
        "找不到 frpc 可执行文件：重新点一次下载，或把客户端放进目录。".into()
    } else {
        format!("启动 frpc 失败：{e}")
    }
}

fn snapshot(
    provider: &str,
    running: bool,
    target: &str,
    hint: &str,
    error: &str,
) -> FrpRuntime {
    let (out, _) = log_paths(provider);
    FrpRuntime {
        provider: provider.to_string(),
        installed: status(provider).installed,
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

pub fn frp_status(provider: &str) -> Result<FrpStatus, String> {
    Ok(status(provider))
}

pub fn frp_runtime(provider: &str) -> Result<FrpRuntime, String> {
    let provider = normalize(provider);
    let Some(state) = read_state() else {
        return Ok(snapshot(provider, false, "", "未启动", ""));
    };
    if state.provider != provider {
        return Ok(snapshot(provider, false, "", "未启动", ""));
    }
    let running = pid_alive(state.pid);
    let tail = provider_tail(provider, 200);
    if !running {
        let error = if tail.is_empty() {
            String::new()
        } else {
            explain(&tail)
        };
        return Ok(snapshot(provider, false, &state.target, "未启动", &error));
    }
    if has_any(&tail, &FAIL_PATTERNS) {
        // 连不上但进程还在重试：既不收进程（用户可能想再试），也不谎报成功
        return Ok(snapshot(
            provider,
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
    Ok(snapshot(provider, true, &state.target, hint, ""))
}

pub fn frp_start(args: FrpStartArgs) -> Result<FrpRuntime, String> {
    let provider = normalize(&args.provider).to_string();
    let st = status(&provider);
    if !st.installed {
        return Ok(snapshot(&provider, false, "", "未启动", &st.hint));
    }
    let (argv, target) = match build_args(&args) {
        Ok(v) => v,
        Err(e) => return Ok(snapshot(&provider, false, "", "未启动", &e)),
    };

    // 同一时间只跑一个 frpc：换服务商前先把上一个收掉
    if let Some(old) = read_state() {
        if pid_alive(old.pid) {
            let _ = Command::new("taskkill")
                .args(["/PID", &old.pid.to_string(), "/F"])
                .output();
            std::thread::sleep(Duration::from_millis(300));
        }
    }

    fs::create_dir_all(logs_dir()).map_err(|e| format!("创建日志目录失败: {e}"))?;
    let (out, err) = log_paths(&provider);
    let _ = fs::write(&out, "");
    let _ = fs::write(&err, "");

    let mut cmd = Command::new(&st.frpc_path);
    cmd.args(&argv)
        .stdin(Stdio::null())
        .stdout(Stdio::from(
            File::create(&out).map_err(|e| format!("创建日志失败: {e}"))?,
        ))
        .stderr(Stdio::from(
            File::create(&err).map_err(|e| format!("创建日志失败: {e}"))?,
        ));
    #[cfg(target_os = "windows")]
    hidden(&mut cmd);
    let child = match cmd.spawn() {
        Ok(child) => child,
        // 杀软拦执行时 spawn 直接失败：如实回一条能照着排除的中文，不抛 IPC 异常
        Err(e) => return Ok(snapshot(&provider, false, "", "未启动", &spawn_hint(&e))),
    };

    let state = FrpState {
        provider: provider.clone(),
        pid: child.id(),
        target: target.clone(),
        started_at: now_ms(),
    };
    write_state(&state)?;

    // 短判定：最多等 8 秒，拿到 OK / 失败关键词就收手，剩下的交给轮询
    for _ in 0..16 {
        std::thread::sleep(Duration::from_millis(500));
        let tail = provider_tail(&provider, 300);
        if has_any(&tail, &OK_PATTERNS) {
            return Ok(snapshot(&provider, true, &target, "隧道已就绪", ""));
        }
        if has_any(&tail, &FAIL_PATTERNS) {
            return Ok(snapshot(
                &provider,
                pid_alive(state.pid),
                &target,
                "隧道没连上，正在重试",
                &explain(&tail),
            ));
        }
        if !pid_alive(state.pid) {
            return Ok(snapshot(&provider, false, &target, "未启动", &explain(&tail)));
        }
    }
    Ok(snapshot(&provider, true, &target, "正在连接服务端…", ""))
}

pub fn frp_stop() -> Result<FrpRuntime, String> {
    let provider = read_state()
        .map(|s| s.provider)
        .unwrap_or_else(|| UPSTREAM.to_string());
    if let Some(state) = read_state() {
        if pid_alive(state.pid) {
            let _ = Command::new("taskkill")
                .args(["/PID", &state.pid.to_string(), "/F"])
                .output();
            std::thread::sleep(Duration::from_millis(300));
        }
    }
    Ok(snapshot(&provider, false, "", "未启动", ""))
}

pub fn frp_log(lines: Option<u32>, provider: Option<String>) -> Result<Vec<String>, String> {
    let provider = normalize(provider.as_deref().unwrap_or(UPSTREAM));
    Ok(provider_tail(provider, lines.unwrap_or(80) as usize))
}

//! 壳层 DTO：启动器侧拥有的数据契约。
//!
//! 这些类型是 tauri-specta 导出 TS 绑定的**唯一来源**：
//! - dev-path 链路：aelux-core 的同名结构序列化成 JSON 后落进这里；
//! - release-ffi 链路：cdylib 返回的 JSON 直接反序列化到这里；
//! - mock 链路：直接构造。
//!
//! 字段与 aelux-core 的 serde 形状保持一致（camelCase）。

use serde::{Deserialize, Serialize};

/// 联机运行环境（EasyTier）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct EasyTierStatus {
    pub installed: bool,
    pub version: String,
    pub dir: String,
    pub core_path: String,
    pub cli_path: String,
}

/// 运行环境信息。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct OsInfo {
    pub name: String,
    pub version: String,
    pub arch: String,
}

/// 物理内存信息（MB）：系统总内存与当前可用内存。
///
/// 用 u32 而不是 u64：specta 禁止把 64 位整数导出到 TS（BigInt 精度问题），
/// 而 MB 单位下 u32 上限约 4 PB，物理内存不可能触及。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SystemMemory {
    pub total_mb: u32,
    pub available_mb: u32,
}

/// Minecraft 版本清单里的一条版本。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VersionEntry {
    pub id: String,
    /// 内核内部统一叫 `kind`；同时兼容 Mojang 原始清单的 `type` 字段。
    #[serde(rename = "kind", alias = "type")]
    pub kind: String,
    pub url: String,
    pub time: String,
    pub release_time: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha1: Option<String>,
}

/// 各渠道最新版本。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LatestVersions {
    pub release: String,
    #[serde(default)]
    pub snapshot: String,
}

/// Minecraft 版本清单。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct VersionManifest {
    pub latest: LatestVersions,
    pub versions: Vec<VersionEntry>,
}

/// 游戏实例。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct GameInstance {
    pub id: String,
    pub name: String,
    pub version: String,
    pub loader: String,
    /// 实例所属平台：java / bedrock（旧描述没有该字段时按 java）
    #[serde(default = "default_instance_kind")]
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loader_version: Option<String>,
    /// 实际安装的版本目录名（加载器安装后可能与 `version` 不同）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version_id: Option<String>,
    /// 基岩版实例目录名（`.aelux/bedrock/instances/<dirName>`）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dir_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    pub created_at: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_played_at: Option<String>,
    /// 累计游玩秒数（u32：specta 禁止导出 BigInt 类型）
    #[serde(default)]
    pub playtime_secs: u32,
}

/// 启动器全局配置。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(default, rename_all = "camelCase")]
pub struct LauncherConfig {
    pub theme: String,
    pub language: String,
    pub java_path: String,
    pub memory_min_mb: u32,
    pub memory_max_mb: u32,
    pub jvm_args: Vec<String>,
    pub game_args: Vec<String>,
    pub game_width: u32,
    pub game_height: u32,
    pub game_fullscreen: bool,
    pub download_concurrency: u32,
    /// 全局限速（KB/s，0 = 不限制）
    #[serde(default)]
    pub download_speed_limit: u32,
    pub file_source: String,
    pub version_source: String,
    /// 游戏启动后启动器行为：keep / minimize / close / hide-close / hide-reopen
    pub launcher_visibility: String,
    /// 游戏进程优先级：normal / high / low
    pub process_priority: String,
    /// 全局垃圾回收策略：none / g1 / zgc / generational_zgc / tuned_g1
    pub gc_mode: String,
    /// 快速游玩目标：none / singleplayer / multiplayer / realms
    pub quick_play: String,
    /// 快速游玩目标值（存档名 / host:port / Realms ID）
    pub quick_play_target: String,
    /// 自定义游戏窗口标题（空 = 不改写；支持 {date} / {time} 占位符）
    pub game_title: String,
    /// 自定义信息：写入 --versionType，显示在旧版游戏标题里
    pub game_info: String,
    /// 启动游戏前执行的命令（空 = 不执行）
    pub pre_launch_command: String,
    pub cache_dir: String,
    /// 禁用 Java Launch Wrapper（非 GBK 代码页下 Java 18+ 中文参数乱码的垫片）
    pub disable_jlw: bool,
    /// 禁用 LWJGL Unsafe Agent（lwjgl 3.4.1 的性能修复）
    pub disable_lua: bool,
    /// 跳过启动前的文件完整性检查
    pub skip_file_check: bool,
    /// 使用高性能显卡（给 java.exe 登记 Windows 图形首选项）
    pub high_perf_gpu: bool,
    /// 正版登录时校验 SSL 证书
    pub verify_ssl_on_login: bool,
    /// 启动游戏前整理内存
    pub memory_optimize: bool,
}

impl Default for LauncherConfig {
    fn default() -> Self {
        Self {
            theme: "light".into(),
            language: "zh-CN".into(),
            java_path: String::new(),
            memory_min_mb: 512,
            memory_max_mb: 4096,
            jvm_args: Vec::new(),
            game_args: Vec::new(),
            game_width: 854,
            game_height: 480,
            game_fullscreen: false,
            download_concurrency: 64,
            download_speed_limit: 0,
            file_source: "auto".into(),
            version_source: "auto".into(),
            launcher_visibility: "keep".into(),
            process_priority: "normal".into(),
            gc_mode: "none".into(),
            quick_play: "none".into(),
            quick_play_target: String::new(),
            game_title: String::new(),
            game_info: String::new(),
            pre_launch_command: String::new(),
            cache_dir: String::new(),
            disable_jlw: false,
            disable_lua: false,
            skip_file_check: false,
            high_perf_gpu: true,
            verify_ssl_on_login: true,
            memory_optimize: false,
        }
    }
}

/// 设备码登录会话（轮询时原样回传）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct DeviceCodeSession {
    pub user_code: String,
    pub verification_uri: String,
    pub interval: u32,
    pub expires_in: u32,
    pub device_code: String,
}

/// 已登录的微软 Minecraft 账户。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct Account {
    /// 微软账户标识（XBL user hash，多账户主键）
    pub msa_id: String,
    pub username: String,
    /// Minecraft UUID（无横线）
    pub uuid: String,
    /// 登录时间（Unix 秒，仅展示）
    pub logged_in_at: String,
}

/// 本地账户列表条目（微软 / 离线多账户并存）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct StoredAccount {
    /// 微软账户为 msaId，离线账户为离线 UUID
    pub id: String,
    #[serde(rename = "type")]
    pub kind: String,
    pub username: String,
    pub uuid: String,
    /// 登录时间（Unix 秒，仅展示）
    pub logged_in_at: String,
}

/// 当前登录会话。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AccountSession {
    #[serde(rename = "type")]
    pub kind: String,
    pub username: String,
    pub uuid: String,
}

/// 外置登录认证服务器（authlib-injector）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct AuthServer {
    pub id: String,
    pub name: String,
    pub url: String,
}

/// 本机 Java 运行时。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct JavaRuntime {
    pub path: String,
    pub version: String,
    pub major: u32,
    pub vendor: String,
    pub arch: String,
}

/// 一条日志文件（启动器捕获的启动输出，或实例 Minecraft 目录下的游戏日志）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LogFile {
    /// 所属实例 id
    pub instance_id: String,
    /// 文件名
    pub name: String,
    /// 绝对路径（用于打开文件夹与删除）
    pub path: String,
    /// 来源：launcher（启动器捕获）/ game（游戏自身 logs 目录）
    pub source: String,
    /// 文件大小（字节）
    pub size_bytes: f64,
    /// 最后修改时间（Unix 秒）
    pub modified_secs: f64,
}

/// 崩溃报告：游戏非正常退出时用于弹窗展示的日志片段。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct CrashReport {
    /// 报告或日志文件的绝对路径（空 = 未找到文件）
    pub path: String,
    /// 末尾日志片段（供弹窗预览）
    pub content: String,
    /// 是否来自游戏的 crash-reports（false = 启动器捕获日志）
    pub from_game: bool,
}

/// 实例内的一件本地内容（Mod / 资源包 / 光影包 / 存档 / 原理图）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LocalContentItem {
    pub file_name: String,
    pub path: String,
    pub kind: String,
    pub name: String,
    pub enabled: bool,
    pub size_bytes: f64,
    pub modified_secs: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loader: Option<String>,
    /// 内容自带图标（jar 内 icon / 资源包 pack.png），data URI
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
    /// 存档游戏模式（仅 saves 有值）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub world_game_mode: Option<String>,
    /// 存档难度（仅 saves 有值）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub world_difficulty: Option<String>,
    /// 存档版本（仅 saves 有值）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub world_version: Option<String>,
}

/* ---------------------------- 安装 / 启动 / 市场 ---------------------------- */

/// 版本安装结果。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct InstallResult {
    /// 版本目录名（启动时按此解析）
    pub version_id: String,
    pub mc_version: String,
    pub loader: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub loader_version: Option<String>,
    /// 安装的文件数
    pub files: u32,
}

/// 启动结果。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct LaunchOutcome {
    pub pid: u32,
    pub version_id: String,
}

/// 正在运行的实例。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct RunningGame {
    pub instance_id: String,
    pub pid: u32,
}

/// 一条可用的 Mod 更新。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ModUpdate {
    pub file_name: String,
    pub project_id: String,
    pub project_title: String,
    pub current_version: String,
    pub latest_version: String,
    pub download_url: String,
    pub new_file_name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sha1: Option<String>,
    pub file_size: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub changelog: Option<String>,
}

/// 整合包导入结果。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ModpackImportResult {
    pub instance: GameInstance,
    pub files: u32,
}

/// 导出整合包的表单选项（名称 / 版本 / 格式 / 勾选内容 / 自定义导出目录）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ExportModpackOptionsDto {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub include: Vec<String>,
    #[serde(default)]
    pub dest_dir: Option<String>,
}

/// 在线安装 Java 的结果。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct JavaInstallResult {
    pub runtime: JavaRuntime,
    pub install_dir: String,
}

/* ------------------------------ 游戏文件夹 ------------------------------ */

/// 文件夹里扫描到的一个 Minecraft 版本（只读展示，不写入磁盘）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ScannedVersion {
    /// 版本目录名 / 版本 JSON 里的 id
    pub id: String,
    /// 对应的 Minecraft 版本（modded 版本取 inheritsFrom）
    pub version: String,
    /// vanilla / fabric / forge / neoforge / quilt
    pub loader: String,
    /// 加载器版本（可能为空）
    pub loader_version: Option<String>,
    /// release / snapshot / old_beta / old_alpha
    pub kind: String,
    /// 版本目录绝对路径
    pub path: String,
    /// 最后修改时间（Unix 毫秒）
    pub last_modified: f64,
}

/// 文件夹扫描结果（root = 实际识别出的游戏根目录）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct FolderScan {
    pub root: String,
    pub versions: Vec<ScannedVersion>,
}

/// 清空文件夹的结果。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct ClearFolderResult {
    /// 删除的顶层条目数
    pub removed: u32,
    /// 一并清理的实例描述数量（仅当前 `.minecraft` 会非 0）
    pub instances_removed: u32,
}

/* ------------------------------- 自动更新 ------------------------------- */

/// 更新清单里的一个渠道条目（GitHub 单渠道清单直接使用；镜像聚合清单按渠道取键）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateChannelEntry {
    pub version: String,
    pub pub_date: String,
    pub notes: String,
    /// 包文件名（各更新源文件名一致，客户端按源拼接下载地址）
    pub file: String,
    /// 包 sha256（空 = 不校验，仅旧清单兼容）
    pub sha256: String,
    /// 文件大小（字节；未知为 0）
    pub size: f64,
    /// 裸 exe 文件名（空 = 该发布只提供 ZIP，旧客户端继续用 `file`）
    #[serde(default)]
    pub exe_file: String,
    /// 裸 exe sha256（空 = 不校验）
    #[serde(default)]
    pub exe_sha256: String,
    /// 裸 exe 文件大小（字节；未知为 0）
    #[serde(default)]
    pub exe_size: f64,
    /// 已解析的下载地址（ZIP，按更新源拼接）
    pub download_url: String,
    /// 已解析的裸 exe 下载地址（空 = 不提供）
    #[serde(default)]
    pub exe_download_url: String,
    /// 客户端应优先使用的文件名（内核已按“exe 优先、ZIP 回退”算好）
    #[serde(default)]
    pub preferred_file: String,
    /// 客户端应优先使用的下载地址
    #[serde(default)]
    pub preferred_download_url: String,
    /// 来源标识（github / self / r2）
    pub source: String,
}

/// 更新检查结果。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    /// available / up-to-date / staged / no-channel
    pub status: String,
    pub current_version: String,
    pub channel: String,
    /// 实际使用的更新源
    pub source_used: String,
    /// 已暂存待应用的版本（空 = 无）
    pub staged_version: String,
    /// 当前渠道最新条目（no-channel 时 version 为空）
    pub entry: UpdateChannelEntry,
}

/// 当前版本与暂存状态。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct UpdateStatusInfo {
    pub current_version: String,
    pub staged_version: String,
}

/// 一个可下载 / 可安装的基岩版版本。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BedrockVersion {
    pub version: String,
    /// release / preview
    pub channel: String,
    /// 商店更新 ID（下载 / 安装链路用）
    pub update_id: String,
    /// 1.21.120 起为 GDK 包
    pub gdk: bool,
}

/// 一个已导入的自定义皮肤（写在游戏 `development_skin_packs` 里的包）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BedrockSkin {
    /// 包内唯一键（文件名 / skins.json 里的 id 都由它生成）
    pub slug: String,
    /// 显示名
    pub name: String,
    /// 来源：file（本地图片）/ account（皮肤站账户）
    pub source: String,
    /// true = 纤细（Alex）手臂模型
    pub slim: bool,
}

/// 本机已安装 / 本地版本库里的一个基岩版版本。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BedrockPackage {
    /// 前端选择用的唯一键（系统包 `system:<包族>:<版本>`；本地版本 `local:<local_id>`）
    #[serde(default)]
    pub id: String,
    /// 本地版本库里的版本 id；系统注册的外部包为空
    #[serde(default)]
    pub local_id: String,
    /// 是否由启动器下载并保存到本地版本库（可多个版本共存）
    #[serde(default)]
    pub managed: bool,
    /// Windows 当前注册的是否正是这个版本
    #[serde(default)]
    pub registered: bool,
    /// 包名（Microsoft.MinecraftUWP / Microsoft.MinecraftWindowsBeta）
    pub name: String,
    /// 展示版本（1.21.114.1 这类四段号）
    pub version: String,
    /// Windows 包清单版本（1.21.11401.0 这类包版本）
    #[serde(default)]
    pub package_version: String,
    /// 完整包名
    #[serde(default)]
    pub full_name: String,
    /// 安装位置（本地版本是解包目录 / msixvc 所在目录；读不到时为空）
    pub install_location: String,
    /// 包族名，启动与存档挂载用
    pub package_family: String,
    /// 这个包的系统共用存档目录（LocalState）；内核读不到时为空
    #[serde(default)]
    pub local_state: String,
    /// release / preview / beta
    pub channel: String,
    /// 1.21.120 起为 GDK（MSIXVC）包
    pub gdk: bool,
}

/// 一个基岩版实例当前的数据目录挂载状态。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BedrockMount {
    pub instance_id: String,
    pub package_family: String,
    /// 实例目录（数据根下）
    pub instance_dir: String,
    /// 该包的游戏数据目录（LocalState）
    pub local_state: String,
    /// 存档目录是否已指向本实例
    pub worlds_linked: bool,
    /// 资源包 / 配置目录是否已指向本实例
    pub games_linked: bool,
    /// 两个挂载点都指向本实例
    pub active: bool,
    /// 是否为 GDK 便携版实例（直接跑解包目录里的 exe）
    #[serde(default)]
    pub portable: bool,
    /// 便携版主程序路径（目录被挪走时为 None）
    #[serde(default)]
    pub game_exe: Option<String>,
    /// 便携版启动后的进程 id
    #[serde(default)]
    pub pid: Option<u32>,
    /// 基岩版是否正在运行
    #[serde(default)]
    pub running: bool,
}

/// 旧实例描述没有 kind 字段时的默认值。
fn default_instance_kind() -> String {
    "java".to_string()
}

/// 基岩版实例里的一条内容（世界 / 资源包 / 行为包 / 模组）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BedrockContentItem {
    /// 磁盘上的目录名（删除 / 启停按它定位）
    pub dir_name: String,
    /// 展示名（manifest 的 header.name、世界的 levelname.txt）
    pub name: String,
    /// worlds / resourcepacks / behaviorpacks / mods
    pub kind: String,
    pub path: String,
    /// 目录字节数（用 f64：specta 不导出 64 位整数，与实际内容大小精度无损）
    pub size_bytes: f64,
    pub modified_secs: f64,
    /// 是否启用（只有模组能停用）
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// 内容自带图标（已编码成 data URI）
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub icon: Option<String>,
}

/// 基岩版安装包直链（CDN 带签名，会过期，每次下载前现取）。
#[derive(Debug, Clone, Serialize, Deserialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BedrockDownload {
    pub url: String,
    /// 同一份文件的其它 CDN 入口（按实测速度排好，首条失败时按序回退）
    #[serde(default)]
    pub mirrors: Vec<String>,
    /// sha1（十六进制）；投递接口给 sha256 时为空
    pub sha1: Option<String>,
}

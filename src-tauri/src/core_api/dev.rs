//! dev-path 链路：path 依赖 aelux-core，Rust 直调（源码联调，IDE 跳转/断点可用）。
//!
//! 内核方法返回 core 侧类型，这里统一走 `serde_json` 转成壳层 DTO，
//! 与 ffi / mock 链路的数据形状保持一致。

use aelux_core::CoreApi;
use serde_json::Value;

use crate::dto::{
    BedrockContentItem, BedrockDownload, BedrockMount, BedrockPackage, BedrockSkin, BedrockVersion,
    Account, AccountSession, AuthServer, ClearFolderResult, DeviceCodeSession, EasyTierStatus,
    FolderScan, GameInstance, InstallResult, JavaInstallResult, JavaRuntime, LaunchOutcome,
    LauncherConfig, LocalContentItem, ModUpdate, ModpackImportResult, OsInfo, RunningGame,
    StoredAccount, VersionManifest,
};

use super::CoreError;

static CORE: std::sync::OnceLock<CoreApi> = std::sync::OnceLock::new();

/// 取全局内核实例（首个调用方触发初始化：建目录 + 开日志）。
fn core() -> &'static CoreApi {
    CORE.get_or_init(CoreApi::new)
}

/// 初始化：把内核事件流转发到前端 Channel（下载进度 / 日志 / 启动进度）。
///
/// 走 `crate::events::push` 而不是 Tauri 事件总线：后者在 Tauri 2 + WebView2 上
/// 因 JS 侧分发函数缺失而静默失效（详见 `events.rs` 顶部说明）。
pub fn init(_app: &tauri::AppHandle) {
    let rx = core().events().subscribe();
    tauri::async_runtime::spawn(async move {
        let mut rx = rx;
        loop {
            match rx.recv().await {
                Ok(event) => match serde_json::to_value(&event) {
                    Ok(value) => crate::events::push(value),
                    Err(e) => tracing::warn!("内核事件序列化失败: {e}"),
                },
                Err(tokio::sync::broadcast::error::RecvError::Lagged(n)) => {
                    tracing::warn!("内核事件订阅落后，丢弃 {n} 条");
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => break,
            }
        }
    });
}

pub fn get_data_dir() -> String {
    core().get_data_dir().to_string_lossy().into_owned()
}

pub fn get_minecraft_dir() -> String {
    core().get_minecraft_dir().to_string_lossy().into_owned()
}

/* ------------------------------ 游戏文件夹 ------------------------------ */

pub fn scan_folder_versions(path: String) -> Result<FolderScan, CoreError> {
    let value = serde_json::to_value(
        core()
            .scan_folder_versions(&path)
            .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn import_scanned_version(
    folder: String,
    version_id: String,
) -> Result<GameInstance, CoreError> {
    let value = serde_json::to_value(
        core()
            .import_scanned_version(&folder, &version_id)
            .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn clear_game_folder(path: String) -> Result<ClearFolderResult, CoreError> {
    let value = serde_json::to_value(
        core()
            .clear_game_folder(&path)
            .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn get_os_info() -> Result<OsInfo, CoreError> {
    let value = serde_json::to_value(core().get_os_info()).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn get_core_version() -> String {
    aelux_core::CORE_VERSION.into()
}

pub async fn fetch_json(url: String) -> Result<String, CoreError> {
    core().fetch_json(&url).await.map_err(|e| e.to_string())
}

pub async fn curseforge_fetch(path: String) -> Result<String, CoreError> {
    core()
        .curseforge_fetch(&path)
        .await
        .map_err(|e| e.to_string())
}

pub async fn download_file(
    url: String,
    dest: String,
    sha1: Option<String>,
    task_id: Option<String>,
    name: Option<String>,
    version_id: Option<String>,
    mirrors: Option<Vec<String>>,
) -> Result<String, CoreError> {
    let req = aelux_core::api::DownloadRequest {
        url,
        dest,
        sha1,
        task_id,
        name,
        version_id,
        mirrors: mirrors.unwrap_or_default(),
    };
    core()
        .download_file(&req)
        .await
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(|e| e.to_string())
}

/* ------------------------------ 联机：EasyTier ------------------------------ */

pub fn easytier_status() -> Result<EasyTierStatus, CoreError> {
    let value =
        serde_json::to_value(core().easytier_status()).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub async fn install_easytier(task_id: Option<String>) -> Result<EasyTierStatus, CoreError> {
    let value = serde_json::to_value(
        core()
            .install_easytier(task_id)
            .await
            .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub async fn fetch_minecraft_manifest(force: bool) -> Result<VersionManifest, CoreError> {
    let value = serde_json::to_value(
        core()
            .fetch_minecraft_manifest(force)
            .await
            .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub async fn loader_versions(loader: String, mc_version: String) -> Result<Vec<String>, CoreError> {
    core()
        .loader_versions(&loader, &mc_version)
        .await
        .map_err(|e| e.to_string())
}

pub async fn mod_api_versions(api: String, mc_version: String) -> Result<Vec<String>, CoreError> {
    core()
        .mod_api_versions(&api, &mc_version)
        .await
        .map_err(|e| e.to_string())
}

pub async fn auth_start_device_flow() -> Result<DeviceCodeSession, CoreError> {
    let value = serde_json::to_value(
        core()
            .start_microsoft_login()
            .await
            .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub async fn auth_poll_device_flow(session: DeviceCodeSession) -> Result<Account, CoreError> {
    let session: aelux_core::auth::DeviceCodeSession =
        serde_json::from_value(serde_json::to_value(session).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    let value = serde_json::to_value(
        core()
            .poll_microsoft_login(&session)
            .await
            .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn auth_logout(msa_id: String) -> Result<(), CoreError> {
    core().logout_microsoft(&msa_id).map_err(|e| e.to_string())
}

pub async fn refresh_microsoft_account(account_id: String) -> Result<StoredAccount, CoreError> {
    let account = core()
        .refresh_microsoft_account(&account_id)
        .await
        .map_err(|e| e.to_string())?;
    to_dto(account)
}

pub fn list_instances() -> Result<Vec<GameInstance>, CoreError> {
    let value = Value::Array(
        core()
            .list_instances()
            .map_err(|e| e.to_string())?
            .into_iter()
            .map(|i| serde_json::to_value(i).map_err(|e| e.to_string()))
            .collect::<Result<Vec<_>, _>>()?,
    );
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn create_instance(
    name: String,
    version: String,
    loader: Option<String>,
    loader_version: Option<String>,
) -> Result<GameInstance, CoreError> {
    let inst = core()
        .create_instance(
            &name,
            &version,
            loader.as_deref(),
            loader_version.as_deref(),
        )
        .map_err(|e| e.to_string())?;
    serde_json::from_value(serde_json::to_value(inst).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

pub fn delete_instance(id: String) -> Result<(), CoreError> {
    core().delete_instance(&id).map_err(|e| e.to_string())
}

pub fn rename_instance(id: String, name: String) -> Result<GameInstance, CoreError> {
    let inst = core()
        .rename_instance(&id, &name)
        .map_err(|e| e.to_string())?;
    serde_json::from_value(serde_json::to_value(inst).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())
}

/* ----------------------- 账户 / 会话 / 认证服务器 ----------------------- */

pub fn accounts_list() -> Result<Vec<StoredAccount>, CoreError> {
    let value = Value::Array(
        core()
            .list_accounts()
            .map_err(|e| e.to_string())?
            .into_iter()
            .map(|a| serde_json::to_value(a).map_err(|e| e.to_string()))
            .collect::<Result<Vec<_>, _>>()?,
    );
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn accounts_upsert(account: StoredAccount) -> Result<(), CoreError> {
    let core_account: aelux_core::accounts::StoredAccount =
        serde_json::from_value(serde_json::to_value(account).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    core()
        .upsert_account(&core_account)
        .map_err(|e| e.to_string())
}

pub fn accounts_remove(id: String) -> Result<(), CoreError> {
    core().remove_account(&id).map_err(|e| e.to_string())
}

pub fn account_session_get() -> Result<Option<AccountSession>, CoreError> {
    let value = serde_json::to_value(core().get_account_session()).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn account_session_set(session: Option<AccountSession>) -> Result<(), CoreError> {
    let core_session: Option<aelux_core::accounts::AccountSession> =
        serde_json::from_value(serde_json::to_value(session).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    core()
        .set_account_session(core_session)
        .map_err(|e| e.to_string())
}

pub fn account_login_offline(username: String) -> Result<StoredAccount, CoreError> {
    let value = serde_json::to_value(core().login_offline(&username).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn auth_servers_list() -> Result<Vec<AuthServer>, CoreError> {
    let value = Value::Array(
        core()
            .list_auth_servers()
            .map_err(|e| e.to_string())?
            .into_iter()
            .map(|s| serde_json::to_value(s).map_err(|e| e.to_string()))
            .collect::<Result<Vec<_>, _>>()?,
    );
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn auth_server_add(name: Option<String>, url: String) -> Result<AuthServer, CoreError> {
    let value = serde_json::to_value(
        core()
            .add_auth_server(name, &url)
            .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn auth_server_remove(id: String) -> Result<(), CoreError> {
    core().remove_auth_server(&id).map_err(|e| e.to_string())
}

pub fn kv_get(key: String) -> Option<String> {
    core().kv_get(&key)
}

pub fn kv_set(key: String, value: String) -> Result<(), CoreError> {
    core().kv_set(&key, &value).map_err(|e| e.to_string())
}

pub fn kv_remove(key: String) -> Result<(), CoreError> {
    core().kv_remove(&key).map_err(|e| e.to_string())
}

pub fn get_config() -> Result<LauncherConfig, CoreError> {
    let value = serde_json::to_value(core().get_config()).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn save_config(config: LauncherConfig) -> Result<(), CoreError> {
    let core_cfg: aelux_core::config::LauncherConfig =
        serde_json::from_value(serde_json::to_value(config).map_err(|e| e.to_string())?)
            .map_err(|e| e.to_string())?;
    core().save_config(&core_cfg).map_err(|e| e.to_string())
}

pub fn cache_dir() -> String {
    core().cache_dir().to_string_lossy().into_owned()
}

pub fn clear_cache() -> Result<u32, CoreError> {
    core().clear_cache().map_err(|e| e.to_string())
}

/* --------------------------- Java / 本地内容 --------------------------- */

pub fn scan_java() -> Result<Vec<JavaRuntime>, CoreError> {
    let value = serde_json::to_value(core().scan_java()).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn required_java(mc_version: String) -> u32 {
    core().required_java(&mc_version)
}

/* ------------------------------ 基岩版 ------------------------------ */

pub fn bedrock_list() -> Result<Vec<BedrockPackage>, CoreError> {
    let value = serde_json::to_value(core().bedrock_list()).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub async fn bedrock_versions(force: bool) -> Result<Vec<BedrockVersion>, CoreError> {
    // 注意先 `?` 把 Result 拆开再序列化：直接 to_value(Result) 会得到 {"Ok": [...]}，
    // 反序列化回 Vec 时报 "invalid type: map, expected a sequence"。
    let list = core().bedrock_versions(force).await.map_err(|e| e.to_string())?;
    let value = serde_json::to_value(list).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn bedrock_launch(
    package_family: String,
    local_id: Option<String>,
    replace: bool,
) -> Result<(), CoreError> {
    core()
        .bedrock_launch(&package_family, local_id.as_deref(), replace)
        .map_err(|e| e.to_string())
}

pub async fn bedrock_resolve(update_id: String) -> Result<BedrockDownload, CoreError> {
    let download = core().bedrock_resolve(&update_id).await.map_err(|e| e.to_string())?;
    let value = serde_json::to_value(download).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn bedrock_install(
    path: String,
    version: Option<String>,
    channel: Option<String>,
) -> Result<String, CoreError> {
    core()
        .bedrock_install(&path, version.as_deref(), channel.as_deref())
        .map_err(|e| e.to_string())
}

pub fn bedrock_installer_dir() -> Result<String, CoreError> {
    core()
        .bedrock_installer_dir()
        .map_err(|e| e.to_string())
}

/* ---------------------- 基岩版实例（数据目录隔离） ---------------------- */

pub fn bedrock_instance_list() -> Result<Vec<GameInstance>, CoreError> {
    let list = core()
        .bedrock_instance_list()
        .map_err(|e| e.to_string())?;
    let value = serde_json::to_value(list).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn bedrock_instance_create(
    name: String,
    package_family: String,
    local_id: Option<String>,
) -> Result<GameInstance, CoreError> {
    let inst = core()
        .bedrock_instance_create(&name, &package_family, local_id.as_deref())
        .map_err(|e| e.to_string())?;
    let value = serde_json::to_value(inst).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn bedrock_portable_import(source: String, name: String) -> Result<GameInstance, CoreError> {
    let inst = core()
        .bedrock_portable_import(&source, &name)
        .map_err(|e| e.to_string())?;
    let value = serde_json::to_value(inst).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn bedrock_instance_mount(id: String) -> Result<BedrockMount, CoreError> {
    let state = core()
        .bedrock_instance_mount(&id)
        .map_err(|e| e.to_string())?;
    let value = serde_json::to_value(state).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn bedrock_instance_unmount(id: String) -> Result<BedrockMount, CoreError> {
    let state = core()
        .bedrock_instance_unmount(&id)
        .map_err(|e| e.to_string())?;
    let value = serde_json::to_value(state).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn bedrock_instance_status(id: String) -> Result<BedrockMount, CoreError> {
    let state = core()
        .bedrock_instance_status(&id)
        .map_err(|e| e.to_string())?;
    let value = serde_json::to_value(state).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn bedrock_instance_launch(id: String, replace: bool) -> Result<BedrockMount, CoreError> {
    let state = core()
        .bedrock_instance_launch(&id, replace)
        .map_err(|e| e.to_string())?;
    let value = serde_json::to_value(state).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn bedrock_instance_delete(id: String) -> Result<(), CoreError> {
    core()
        .bedrock_instance_delete(&id)
        .map_err(|e| e.to_string())
}

pub fn bedrock_instance_forget(id: String) -> Result<(), CoreError> {
    core()
        .bedrock_instance_forget(&id)
        .map_err(|e| e.to_string())
}

/* ------------------- 基岩版内容（世界 / 资源包 / 模组） ------------------- */

pub fn bedrock_content_list(
    instance_id: String,
    kind: String,
) -> Result<Vec<BedrockContentItem>, CoreError> {
    let list = core()
        .bedrock_content_list(&instance_id, &kind)
        .map_err(|e| e.to_string())?;
    let value = serde_json::to_value(list).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn bedrock_content_import(
    instance_id: String,
    source: String,
) -> Result<Vec<BedrockContentItem>, CoreError> {
    let list = core()
        .bedrock_content_import(&instance_id, &source)
        .map_err(|e| e.to_string())?;
    let value = serde_json::to_value(list).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn bedrock_content_delete(
    instance_id: String,
    kind: String,
    dir_name: String,
) -> Result<(), CoreError> {
    core()
        .bedrock_content_delete(&instance_id, &kind, &dir_name)
        .map_err(|e| e.to_string())
}

pub fn bedrock_content_set_enabled(
    instance_id: String,
    dir_name: String,
    enabled: bool,
) -> Result<String, CoreError> {
    core()
        .bedrock_content_set_enabled(&instance_id, &dir_name, enabled)
        .map_err(|e| e.to_string())
}

pub fn bedrock_content_dir(instance_id: String, kind: String) -> Result<String, CoreError> {
    core()
        .bedrock_content_dir(&instance_id, &kind)
        .map_err(|e| e.to_string())
}

fn bedrock_skin_from_core<T: serde::Serialize>(skin: T) -> Result<BedrockSkin, CoreError> {
    let value = serde_json::to_value(skin).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

fn empty_to_none(value: Option<String>) -> Option<String> {
    value.and_then(|v| if v.trim().is_empty() { None } else { Some(v) })
}

pub fn bedrock_skin_list(package_family: Option<String>) -> Result<Vec<BedrockSkin>, CoreError> {
    let list = core()
        .bedrock_skin_list(empty_to_none(package_family))
        .map_err(|e| e.to_string())?;
    let value = serde_json::to_value(list).map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub async fn bedrock_skin_import_file(
    package_family: Option<String>,
    path: String,
    name: String,
    slim: bool,
) -> Result<BedrockSkin, CoreError> {
    let skin = core()
        .bedrock_skin_import_file(empty_to_none(package_family), &path, &name, slim)
        .await
        .map_err(|e| e.to_string())?;
    bedrock_skin_from_core(skin)
}

pub async fn bedrock_skin_import_account(
    package_family: Option<String>,
    account_id: String,
) -> Result<BedrockSkin, CoreError> {
    let skin = core()
        .bedrock_skin_import_account(empty_to_none(package_family), &account_id)
        .await
        .map_err(|e| e.to_string())?;
    bedrock_skin_from_core(skin)
}

pub fn bedrock_skin_remove(package_family: Option<String>, slug: String) -> Result<(), CoreError> {
    core()
        .bedrock_skin_remove(empty_to_none(package_family), &slug)
        .map_err(|e| e.to_string())
}

pub fn bedrock_skin_dir(package_family: Option<String>) -> Result<String, CoreError> {
    core()
        .bedrock_skin_dir(empty_to_none(package_family))
        .map_err(|e| e.to_string())
}

pub fn get_instance_dir(id: String) -> Result<String, CoreError> {
    core()
        .get_instance_dir(&id)
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(|e| e.to_string())
}

pub fn instance_folder(id: String, sub: String) -> Result<String, CoreError> {
    core()
        .get_instance_folder(&id, &sub)
        .map(|p| p.to_string_lossy().into_owned())
        .map_err(|e| e.to_string())
}

pub fn list_content(instance_id: String, kind: String) -> Result<Vec<LocalContentItem>, CoreError> {
    let value = serde_json::to_value(
        core()
            .list_content(&instance_id, &kind)
            .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn set_content_enabled(
    instance_id: String,
    kind: String,
    file_name: String,
    enabled: bool,
) -> Result<(), CoreError> {
    core()
        .set_content_enabled(&instance_id, &kind, &file_name, enabled)
        .map_err(|e| e.to_string())
}

pub fn delete_content(
    instance_id: String,
    kind: String,
    file_name: String,
) -> Result<(), CoreError> {
    core()
        .delete_content(&instance_id, &kind, &file_name)
        .map_err(|e| e.to_string())
}

pub fn import_content(
    instance_id: String,
    kind: String,
    source: String,
) -> Result<LocalContentItem, CoreError> {
    let value = serde_json::to_value(
        core()
            .import_content(&instance_id, &kind, &source)
            .map_err(|e| e.to_string())?,
    )
    .map_err(|e| e.to_string())?;
    serde_json::from_value(value).map_err(|e| e.to_string())
}

pub fn read_text(path: String) -> Result<Option<String>, CoreError> {
    core().read_text(&path).map_err(|e| e.to_string())
}

pub fn write_text(path: String, content: String) -> Result<(), CoreError> {
    core()
        .write_text(&path, &content)
        .map_err(|e| e.to_string())
}

pub fn delete_path(path: String) -> Result<(), CoreError> {
    core().delete_path(&path).map_err(|e| e.to_string())
}

pub fn rename_path(from: String, to: String) -> Result<(), CoreError> {
    core().rename_path(&from, &to).map_err(|e| e.to_string())
}

/* ---------------------------- 安装 / 启动 / 市场 ---------------------------- */

/// 内核类型 → 壳层 DTO（JSON 中转，保持三链路一致）。
fn to_dto<T: serde::de::DeserializeOwned, S: serde::Serialize>(value: S) -> Result<T, CoreError> {
    let json = serde_json::to_value(value).map_err(|e| e.to_string())?;
    serde_json::from_value(json).map_err(|e| e.to_string())
}

pub async fn install_version(
    mc_version: String,
    loader: String,
    loader_version: Option<String>,
) -> Result<InstallResult, CoreError> {
    let result = core()
        .install_version(&mc_version, &loader, loader_version.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    to_dto(result)
}

pub async fn install_instance(id: String) -> Result<InstallResult, CoreError> {
    let result = core()
        .install_instance(&id)
        .await
        .map_err(|e| e.to_string())?;
    to_dto(result)
}

pub async fn set_instance_loader(
    id: String,
    loader: String,
    loader_version: Option<String>,
) -> Result<InstallResult, CoreError> {
    let result = core()
        .set_instance_loader(&id, &loader, loader_version.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    to_dto(result)
}

pub async fn launch_instance(id: String) -> Result<LaunchOutcome, CoreError> {
    let result = core()
        .launch_instance(&id)
        .await
        .map_err(|e| e.to_string())?;
    to_dto(result)
}

pub fn kill_instance(id: String) -> bool {
    core().kill_instance(&id)
}

pub fn cancel_launch(id: String) -> bool {
    core().cancel_launch(&id)
}

pub fn running_instances() -> Result<Vec<RunningGame>, CoreError> {
    to_dto(core().running_instances())
}

pub async fn export_launch_script(id: String) -> Result<String, CoreError> {
    core()
        .export_launch_script(&id)
        .await
        .map_err(|e| e.to_string())
}

pub fn backup_world(instance_id: String, file_name: String) -> Result<String, CoreError> {
    core()
        .backup_world(&instance_id, &file_name)
        .map_err(|e| e.to_string())
}

pub async fn authlib_login(
    server_id: String,
    username: String,
    password: String,
) -> Result<StoredAccount, CoreError> {
    let account = core()
        .authlib_login(&server_id, &username, &password)
        .await
        .map_err(|e| e.to_string())?;
    to_dto(account)
}

pub async fn authlib_refresh(account_id: String) -> Result<StoredAccount, CoreError> {
    let account = core()
        .authlib_refresh(&account_id)
        .await
        .map_err(|e| e.to_string())?;
    to_dto(account)
}

pub async fn install_resource(
    instance_id: String,
    kind: String,
    url: String,
    file_name: String,
    sha1: Option<String>,
) -> Result<LocalContentItem, CoreError> {
    let item = core()
        .install_resource(&instance_id, &kind, &url, &file_name, sha1.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    to_dto(item)
}

pub async fn check_mod_updates(instance_id: String) -> Result<Vec<ModUpdate>, CoreError> {
    let updates = core()
        .check_mod_updates(&instance_id)
        .await
        .map_err(|e| e.to_string())?;
    to_dto(updates)
}

pub async fn install_mod_api(
    instance_id: String,
    api: String,
    mc_version: String,
    version: Option<String>,
) -> Result<LocalContentItem, CoreError> {
    let item = core()
        .install_mod_api(&instance_id, &api, &mc_version, version.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    to_dto(item)
}

pub fn export_modpack(
    instance_id: String,
    options: Option<crate::dto::ExportModpackOptionsDto>,
) -> Result<String, CoreError> {
    let opts = options
        .map(|o| aelux_core::modpack::ExportModpackOptions {
            name: o.name,
            version: o.version,
            format: o.format,
            include: o.include,
            dest_dir: o.dest_dir,
        })
        .unwrap_or_default();
    core()
        .export_modpack_with_options(&instance_id, opts)
        .map_err(|e| e.to_string())
}

pub fn default_modpack_export_dir() -> String {
    core().default_modpack_export_dir()
}

pub async fn import_modpack(
    source: String,
    name: Option<String>,
) -> Result<ModpackImportResult, CoreError> {
    let result = core()
        .import_modpack(&source, name.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    to_dto(result)
}

pub async fn import_modpack_url(
    url: String,
    name: Option<String>,
) -> Result<ModpackImportResult, CoreError> {
    let result = core()
        .import_modpack_url(&url, name.as_deref())
        .await
        .map_err(|e| e.to_string())?;
    to_dto(result)
}

pub fn cancel_download() -> Result<(), CoreError> {
    core().cancel_download();
    Ok(())
}

pub fn cancel_task(task_id: String) -> Result<(), CoreError> {
    core().cancel_task(&task_id);
    Ok(())
}

pub async fn install_java(major: u32, vendor: Option<String>) -> Result<JavaInstallResult, CoreError> {
    let result = core()
        .install_java(major, vendor)
        .await
        .map_err(|e| e.to_string())?;
    to_dto(result)
}

pub fn probe_java(path: String) -> Result<JavaRuntime, CoreError> {
    let runtime = core().probe_java(&path).map_err(|e| e.to_string())?;
    to_dto(runtime)
}

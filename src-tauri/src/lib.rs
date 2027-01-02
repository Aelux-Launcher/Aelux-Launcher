//! 应用入口库：specta 绑定导出 + 插件注册 + 内核链路初始化。

mod commands;
mod core_api;
mod dialog;
mod dto;
mod events;
mod frp;
mod terracotta;
mod online;
mod updater;
mod winproc;

use tauri_specta::{collect_commands, Builder};

/// 对外 HTTP 请求统一 UA：BMCLAPI / Bugg / MCIM 等镜像按「启动器名 + 版本号」识别接入方。
pub(crate) const HTTP_USER_AGENT: &str = concat!(
    "AeluxLauncher/",
    env!("CARGO_PKG_VERSION"),
    " (+https://github.com/Aelux-Launcher/Aelux-Launcher)"
);

/// specta 构建器：命令清单 + TS 绑定导出（run 与测试共用同一份）。
fn specta_builder() -> Builder<tauri::Wry> {
    Builder::<tauri::Wry>::new().commands(collect_commands![
        dialog::save_file_dialog,
        dialog::pick_file_dialog,
        commands::get_data_dir,
        commands::get_minecraft_dir,
        commands::detect_official_minecraft,
        commands::scan_folder_versions,
        commands::import_scanned_version,
        commands::clear_game_folder,
        commands::get_os_info,
        commands::system_memory,
        commands::java_available_releases,
        commands::list_logs,
        commands::read_crash_report,
        commands::get_core_version,
        events::core_event_subscribe,
        commands::fetch_json,
        commands::curseforge_fetch,
        commands::download_file,
        commands::fetch_minecraft_manifest,
        commands::easytier_status,
        commands::install_easytier,
        commands::online_status,
        commands::online_start,
        commands::online_stop,
        commands::online_log,
        commands::frp_status,
        commands::frp_install,
        commands::frp_runtime,
        commands::frp_start,
        commands::frp_stop,
        commands::frp_log,
        commands::frp_open_dir,
        commands::terracotta_status,
        commands::terracotta_install,
        commands::terracotta_start,
        commands::terracotta_runtime,
        commands::terracotta_state,
        commands::terracotta_host,
        commands::terracotta_guest,
        commands::terracotta_idle,
        commands::terracotta_stop,
        commands::terracotta_log,
        commands::terracotta_open_dir,
        commands::online_component_remove,
        commands::loader_versions,
        commands::mod_api_versions,
        commands::auth_start_device_flow,
        commands::auth_poll_device_flow,
        commands::auth_logout,
        commands::accounts_list,
        commands::accounts_upsert,
        commands::accounts_remove,
        commands::account_session_get,
        commands::account_session_set,
        commands::account_login_offline,
        commands::auth_servers_list,
        commands::auth_server_add,
        commands::auth_server_remove,
        commands::get_instances,
        commands::create_instance,
        commands::delete_instance,
        commands::rename_instance,
        commands::kv_get,
        commands::kv_set,
        commands::kv_remove,
        commands::get_config,
        commands::save_config,
        commands::cache_dir,
        commands::clear_cache,
        commands::set_window_icon,
        commands::set_window_icon_preset,
        commands::scan_java,
        commands::bedrock_list,
        commands::bedrock_versions,
        commands::bedrock_launch,
        commands::bedrock_resolve,
        commands::bedrock_install,
        commands::bedrock_installer_dir,
        commands::bedrock_instance_list,
        commands::bedrock_instance_create,
        commands::bedrock_portable_import,
        commands::bedrock_instance_mount,
        commands::bedrock_instance_unmount,
        commands::bedrock_instance_status,
        commands::bedrock_instance_launch,
        commands::bedrock_instance_delete,
        commands::bedrock_instance_forget,
        commands::bedrock_content_list,
        commands::bedrock_content_import,
        commands::bedrock_content_delete,
        commands::bedrock_content_set_enabled,
        commands::bedrock_content_dir,
        commands::bedrock_skin_list,
        commands::bedrock_skin_import_file,
        commands::bedrock_skin_import_account,
        commands::bedrock_skin_remove,
        commands::bedrock_skin_dir,
        commands::required_java,
        commands::get_instance_dir,
        commands::list_content,
        commands::set_content_enabled,
        commands::delete_content,
        commands::import_content,
        commands::install_version,
        commands::install_instance,
        commands::set_instance_loader,
        commands::cancel_download,
        commands::cancel_task,
        commands::launch_instance,
        commands::kill_instance,
        commands::cancel_launch,
        commands::running_instances,
        commands::export_launch_script,
        commands::backup_world,
        commands::authlib_login,
        commands::authlib_refresh,
        commands::refresh_microsoft_account,
        commands::install_resource,
        commands::check_mod_updates,
        commands::install_mod_api,
        commands::export_modpack,
        commands::default_modpack_export_dir,
        commands::import_modpack,
        commands::import_modpack_url,
        commands::install_java,
        commands::probe_java,
        commands::read_text,
        commands::allow_asset_path,
        commands::delete_path,
        commands::rename_path,
        commands::minimize_window,
        commands::set_window_visible,
        commands::close_window,
        commands::toggle_maximize_window,
        commands::set_fullscreen_window,
        commands::window_state,
        commands::open_external,
        commands::open_folder_in_explorer,
        commands::open_instance_folder,
        commands::write_text,
        commands::read_bundled_announcements,
        commands::fetch_announcements,
        commands::update_check,
        commands::update_download,
        commands::update_apply_restart,
        commands::update_status,
    ])
}

/// 首帧窗口底色：读 `.aelux/config/launcher.json` 里的 theme。
///
/// 必须和 `index.html` 的遮幕底色一致（浅 `#f6f6f7` / 深 `#111112`），
/// 否则窗口刚出现那一瞬会是另一种颜色（深色用户先看到白，浅色用户先看到黑）。
/// 读不到（首次启动 / dev 构建目录里没有配置）时按浅色。
fn boot_background_color() -> (u8, u8, u8, u8) {
    let dark = std::env::current_exe()
        .ok()
        .and_then(|exe| exe.parent().map(|dir| dir.to_path_buf()))
        .map(|dir| dir.join(".aelux").join("config").join("launcher.json"))
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|value| {
            value
                .get("theme")
                .and_then(|theme| theme.as_str())
                .map(|theme| theme == "dark")
        })
        .unwrap_or(false);
    if dark {
        (17, 17, 18, 255)
    } else {
        (246, 246, 247, 255)
    }
}

pub fn run() {    // 无痕更新第一步：完成上次会话遗留的换身 / 应用暂存更新 / 清理 `.old`。
    // 必须在窗口与内核初始化之前执行——此时内核 dll 尚未加载，文件未被锁。
    updater::boot_swap_or_cleanup();

    let builder = specta_builder();

    // 调试构建导出 TS 绑定；文件纳入 git，CI diff 非空即 IPC schema 漂移
    #[cfg(debug_assertions)]
    {
        use specta_typescript::Typescript;
        builder
            .export(Typescript::default(), "../src/lib/bindings.ts")
            .expect("导出 TS 绑定失败");
    }

    tauri::Builder::default()
        // 单实例必须最先注册：第二个进程走到这里就会退出，后面的窗口/内核初始化
        // 都不会执行（否则会出现两个进程抢同一个 .aelux、双份任务队列）。
        // 已有实例被唤醒时把窗口提到前台即可，用户视角就是「又点了一次图标」。
        .plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            use tauri::Manager;
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.unminimize();
                let _ = win.show();
                let _ = win.set_focus();
            }
        }))
        // 只留 opener：外部链接/目录都用它打开，shell 插件没有任何调用点，
        // 去掉能少一份进程启动与命令桥代码（发布体积优先）。
        .plugin(tauri_plugin_opener::init())
        .invoke_handler(builder.invoke_handler())
        .setup(move |app| {
            builder.mount_events(app);
            commands::set_app_handle(app.handle().clone());

            // 窗口形态：不透明铺满 + 系统圆角（Win11 DWM）+ 系统阴影（tao undecorated
            // shadow，conf 里 shadow:true）。不关系统圆角——圆角由 DWM 裁剪，
            // 与内容边缘重合，无空气边；Win10 无 DWM 圆角则呈现方角。
            use tauri::Manager;
            if let Some(win) = app.get_webview_window("main") {
                // 窗口尺寸固定 960×580：默认 = 最小，
                // 想要更大由用户手动拖大；不做屏幕自适应放大。
                let _ = win.set_min_size(Some(tauri::LogicalSize::new(960.0, 580.0)));
                // 双保险：conf 的 center:true 之外显式居中一次
                let _ = win.center();

                commands::init_window_tracking(&win);

                // 窗口图标不再用 set_icon 覆盖：EXE 里嵌的 ICO 已含
                // 16/24/32/48/64/256 六档方形帧，系统按档位各取所需，比例正常。
                // 之前塞一张 512 PNG 当窗口图标，任务管理器展开分组后
                // 叶子项会把这个 HICON 当小图标用，被压成细长条，越看越歪。

                // 首帧：立刻把窗口显出来，底色先用配置里的主题色铺满。
                //
                // 之前是等前端首帧渲染完再 show，WebView2 冷启动那 1~2 秒里
                // 用户双击图标后完全看不到动静（以为没启动）。现在反过来：
                // 窗口先出（纯主题色）→ 前端遮幕接管 → 首屏就绪淡出，
                // 视觉上是一条连续的启动动画，而不是「黑屏/白屏/没反应」。
                let (r, g, b, a) = boot_background_color();
                let _ = win.set_background_color(Some(tauri::window::Color(r, g, b, a)));
                let _ = win.show();

                // 可调试便捷包（--features debug-tools）：release 构建也启用
                // WebView2 DevTools，启动即自动展开，右键「检查」/ F12 均可用。
                #[cfg(feature = "debug-tools")]
                win.open_devtools();

                let handle = win.clone();
                win.on_window_event(move |event| {
                    // 「贴顶最大化 → 还原」时 WebView2 可能停留在最大化尺寸或不再
                    // 重绘，表现为窗口不可见；统一交给窗口命令层处理。
                    if matches!(event, tauri::WindowEvent::Resized(_)) {
                        commands::on_window_resized(&handle);
                    }
                });
            }

            core_api::init(&app.handle().clone());
            // 预热内核：立刻跑一次最轻的命令，把 `.aelux` / `.minecraft` 目录、
            // 日志文件、HTTP 连接池都建起来。之前要等前端首屏发完第一串 IPC 才开始，
            // 用户看到的是「窗口出来了但数据目录还没生成」。放在线程里做，
            // 不占 setup 的时间。
            std::thread::spawn(|| {
                let _ = core_api::get_data_dir();
            });
            // 预热原生文件对话框线程（创建线程 + 初始化 STA 套间），
            // 避免首次点击「另存为」时才付出这部分启动开销。
            dialog::warm_up();
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("Aelux Launcher 运行失败");
}

/// CI 绑定漂移检查：重新导出 bindings.ts，diff 非空即失败。
/// 仅在 Linux CI 上跑（Windows 下链接 tauri 的测试二进制存在系统清单问题，
/// 本地 Windows 由 `cargo tauri dev` 的 debug 启动钩子导出）。
#[cfg(all(debug_assertions, not(target_os = "windows")))]
#[test]
fn export_bindings() {
    use specta_typescript::Typescript;
    specta_builder()
        .export(Typescript::default(), "../src/lib/bindings.ts")
        .expect("导出 TS 绑定失败");
}

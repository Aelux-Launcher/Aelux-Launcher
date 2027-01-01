//! 系统子进程的创建入口。
//!
//! 启动器是 GUI 程序，自身没有控制台：直接 `Command::new("powershell")` /
//! `tasklist` / `taskkill` / `tar` 会各自弹一个黑框闪一下，用户看到的就是
//! 「启动器启动时会闪 cmd 窗口」。所有这类工具命令都走这里创建。
//!
//! 游戏本体、frpc、easytier 这类**需要自己界面或控制台**的进程不要用这里。

/// 创建带 `CREATE_NO_WINDOW` 的子进程（非 Windows 平台原样返回）。
pub fn hidden<S: AsRef<std::ffi::OsStr>>(program: S) -> std::process::Command {
    #[allow(unused_mut)]
    let mut cmd = std::process::Command::new(program);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        /// 不创建控制台窗口（winbase.h 的 CREATE_NO_WINDOW）
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    cmd
}

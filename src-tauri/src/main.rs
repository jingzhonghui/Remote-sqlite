// 阻止 Windows 发行版弹出额外的控制台窗口
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    remote_sqlite_lib::run()
}
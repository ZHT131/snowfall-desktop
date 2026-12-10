use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use tauri::{
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
    Emitter, Manager, PhysicalPosition, PhysicalSize, State, WebviewUrl, WebviewWindowBuilder,
};

#[derive(Clone, Deserialize)]
pub struct HitBox {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

pub struct AppState {
    pub hit_boxes: Arc<Mutex<Vec<HitBox>>>,
    pub ghost_hit_boxes: Arc<Mutex<Vec<HitBox>>>,
    pub ghost_mode: Arc<AtomicBool>,
    pub snow_density: Arc<Mutex<(usize, f64)>>,
}

#[tauri::command]
fn set_snow_density(count: usize, scale: f64, state: State<AppState>) {
    if let Ok(mut density) = state.snow_density.lock() { *density = (count, scale); }
}

#[tauri::command]
fn get_snow_density(state: State<AppState>) -> (usize, f64) {
    state.snow_density.lock().map(|value| *value).unwrap_or((90, 1.0))
}

#[derive(Clone, Serialize)]
pub struct TaskbarBase {
    pub x1: f64,
    pub x2: f64,
    pub y: f64,
}

#[derive(Clone, Serialize)]
struct MonitorRect {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[cfg(target_os = "windows")]
mod taskbar_probe {
    use windows_sys::Win32::Foundation::{LPARAM, RECT};
    use windows_sys::Win32::Graphics::Gdi::{
        EnumDisplayMonitors, GetMonitorInfoW, HMONITOR, HDC, MONITORINFO,
    };
    use windows_sys::Win32::UI::WindowsAndMessaging::{EnumWindows, GetClassNameW, GetWindowRect, IsWindowVisible};

    pub struct Segment {
        pub x1: i32,
        pub x2: i32,
        pub top: i32,
        pub bottom: i32,
        pub work_bottom: i32,
    }

    unsafe extern "system" fn taskbar_cb(hwnd: windows_sys::Win32::Foundation::HWND, data: LPARAM) -> i32 {
        let bars = &mut *(data as *mut Vec<RECT>);
        let mut class = [0u16; 64];
        let len = GetClassNameW(hwnd, class.as_mut_ptr(), class.len() as i32);
        if len > 0 && IsWindowVisible(hwnd) != 0 {
            let name = String::from_utf16_lossy(&class[..len as usize]);
            if name == "Shell_TrayWnd" || name == "Shell_SecondaryTrayWnd" {
                let mut rect = RECT::default();
                if GetWindowRect(hwnd, &mut rect) != 0 { bars.push(rect); }
            }
        }
        1
    }

    fn taskbar_rects() -> Vec<RECT> {
        let mut bars = Vec::new();
        unsafe { EnumWindows(Some(taskbar_cb), &mut bars as *mut Vec<RECT> as LPARAM); }
        bars
    }

    unsafe extern "system" fn enum_cb(
        monitor: HMONITOR,
        _hdc: HDC,
        _clip: *mut RECT,
        data: LPARAM,
    ) -> i32 {
        let segments = &mut *(data as *mut Vec<Segment>);
        let mut info = MONITORINFO {
            cbSize: std::mem::size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
        if GetMonitorInfoW(monitor, &mut info) != 0 {
            let base_bottom = if info.rcWork.bottom < info.rcMonitor.bottom { info.rcWork.bottom } else { info.rcMonitor.bottom };
            segments.push(Segment {
                x1: info.rcMonitor.left,
                x2: info.rcMonitor.right,
                top: info.rcMonitor.top,
                bottom: info.rcMonitor.bottom,
                work_bottom: base_bottom,
            });
        }
        1
    }

    pub fn segments() -> Vec<Segment> {
        let mut segments: Vec<Segment> = Vec::new();
        unsafe {
            EnumDisplayMonitors(
                std::ptr::null_mut(),
                std::ptr::null(),
                Some(enum_cb),
                &mut segments as *mut Vec<Segment> as LPARAM,
            );
        }
        let bars = taskbar_rects();
        for segment in &mut segments {
            if let Some(bar) = bars.iter().find(|bar| {
                let overlap = (bar.right.min(segment.x2) - bar.left.max(segment.x1)).max(0);
                let screen_width = segment.x2 - segment.x1;
                overlap > screen_width / 2 && bar.top < segment.bottom && bar.bottom >= segment.bottom - 4
                    && bar.top >= segment.top + (segment.bottom - segment.top) / 2
            }) {
                segment.work_bottom = bar.top;
            }
        }
        segments
    }
}

#[tauri::command]
fn get_monitor_rects(app: tauri::AppHandle) -> Vec<MonitorRect> {
    let win = match app.get_webview_window("snow-overlay") {
        Some(w) => w,
        None => return Vec::new(),
    };
    let (wx, wy, scale) = match (win.outer_position(), win.scale_factor()) {
        (Ok(p), Ok(s)) => (p.x as f64, p.y as f64, s),
        _ => return Vec::new(),
    };
    #[cfg(target_os = "windows")]
    {
        taskbar_probe::segments().into_iter().map(|s| MonitorRect {
            x: (s.x1 as f64 - wx) / scale,
            y: (s.top as f64 - wy) / scale,
            width: (s.x2 - s.x1) as f64 / scale,
            height: (s.bottom - s.top) as f64 / scale,
        }).collect()
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (wx, wy, scale);
        Vec::new()
    }
}

/// 读取每块显示器任务栏上沿，换算成当前窗口的 CSS 坐标。
fn taskbar_bases(app: &tauri::AppHandle) -> Vec<TaskbarBase> {
    // The interactive hit regions live in christmas-pet's webview.
    let win = match app.get_webview_window("christmas-pet") {
        Some(w) => w,
        None => return Vec::new(),
    };
    let (wx, wy, scale) = match (win.outer_position(), win.scale_factor()) {
        (Ok(p), Ok(s)) => (p.x as f64, p.y as f64, s),
        _ => return Vec::new(),
    };
    #[cfg(target_os = "windows")]
    {
        taskbar_probe::segments()
            .into_iter()
            .map(|s| TaskbarBase {
                x1: (s.x1 as f64 - wx) / scale,
                x2: (s.x2 as f64 - wx) / scale,
                y: (s.work_bottom as f64 - wy) / scale,
            })
            .collect()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Vec::new()
    }
}

#[tauri::command]
fn get_taskbar_bases(app: tauri::AppHandle) -> Vec<TaskbarBase> {
    taskbar_bases(&app)
}

#[derive(Clone, Serialize)]
struct SnowScreen {
    y: f64,
}

#[tauri::command]
fn get_snow_screen(window: tauri::WebviewWindow) -> Option<SnowScreen> {
    let position = window.outer_position().ok()?;
    let scale = window.scale_factor().ok()?;
    #[cfg(target_os = "windows")]
    {
        let screen = taskbar_probe::segments().into_iter().find(|s| s.x1 == position.x && s.top == position.y)?;
        Some(SnowScreen { y: (screen.work_bottom - position.y) as f64 / scale })
    }
    #[cfg(not(target_os = "windows"))]
    { let _ = (position, scale); None }
}

fn fit_snow_windows(app: &tauri::AppHandle) {
    #[cfg(target_os = "windows")]
    {
        let screens = taskbar_probe::segments();
        for (i, screen) in screens.iter().enumerate() {
            let label = format!("snow-screen-{i}");
            let win = if let Some(w) = app.get_webview_window(&label) { w } else {
                match WebviewWindowBuilder::new(app, &label, WebviewUrl::App("snow.html".into()))
                    .transparent(true).decorations(false).always_on_top(true).skip_taskbar(true)
                    .shadow(false).resizable(false).focused(false).visible(false).build() {
                    Ok(w) => w, Err(_) => continue,
                }
            };
            let _ = win.set_position(PhysicalPosition::new(screen.x1, screen.top));
            let _ = win.set_size(PhysicalSize::new((screen.x2 - screen.x1) as u32, (screen.bottom - screen.top) as u32));
            let _ = win.set_ignore_cursor_events(true);
            let _ = win.show();
        }
        for i in screens.len()..8 {
            if let Some(win) = app.get_webview_window(&format!("snow-screen-{i}")) { let _ = win.hide(); }
        }
    }
}

/// 计算所有显示器拼成的“虚拟桌面”物理像素边界。
fn virtual_desktop_bounds(app: &tauri::AppHandle) -> Option<(i32, i32, u32, u32)> {
    let monitors = app.available_monitors().ok()?;
    if monitors.is_empty() {
        return None;
    }
    let (mut min_x, mut min_y) = (i32::MAX, i32::MAX);
    let (mut max_x, mut max_y) = (i32::MIN, i32::MIN);
    for monitor in monitors {
        let pos = monitor.position();
        let size = monitor.size();
        min_x = min_x.min(pos.x);
        min_y = min_y.min(pos.y);
        max_x = max_x.max(pos.x.saturating_add(size.width as i32));
        max_y = max_y.max(pos.y.saturating_add(size.height as i32));
    }
    Some((
        min_x,
        min_y,
        (max_x - min_x).max(1) as u32,
        (max_y - min_y).max(1) as u32,
    ))
}

/// 把两个透明层铺满整个虚拟桌面。
fn fit_overlays(app: &tauri::AppHandle, bounds: (i32, i32, u32, u32)) {
    let (x, y, width, height) = bounds;
    for label in ["christmas-pet"] {
        if let Some(win) = app.get_webview_window(label) {
            let _ = win.set_position(PhysicalPosition::new(x, y));
            let _ = win.set_size(PhysicalSize::new(width, height));
        }
    }
}

#[tauri::command]
fn update_hit_boxes(boxes: Vec<HitBox>, state: State<AppState>) {
    if let Ok(mut guard) = state.hit_boxes.lock() {
        *guard = boxes;
    }
}

#[tauri::command]
fn set_ghost_mode(enabled: bool, state: State<AppState>) {
    state.ghost_mode.store(enabled, Ordering::Relaxed);
}

/// 穿透模式下仍可点击的控件（操作栏、显示按钮）。
#[tauri::command]
fn update_ghost_hit_boxes(boxes: Vec<HitBox>, state: State<AppState>) {
    if let Ok(mut guard) = state.ghost_hit_boxes.lock() {
        *guard = boxes;
    }
}

#[derive(Clone, Serialize)]
struct BarAnchor {
    x: f64,
    y: f64,
}

/// 返回主显示器底部中央在当前窗口 CSS 坐标系中的位置，供操作栏默认落点使用。
#[tauri::command]
fn get_bar_anchor(app: tauri::AppHandle) -> Option<BarAnchor> {
    let win = app.get_webview_window("christmas-pet")?;
    let primary = app.primary_monitor().ok().flatten()?;
    let mpos = primary.position();
    let msize = primary.size();
    let wpos = win.outer_position().ok()?;
    let scale = win.scale_factor().ok()?;
    Some(BarAnchor {
        x: ((mpos.x as f64 + msize.width as f64 / 2.0) - wpos.x as f64) / scale,
        y: (mpos.y as f64 - wpos.y as f64) / scale + 12.0,
    })
}

#[tauri::command]
fn get_tree_anchor(app: tauri::AppHandle) -> Option<BarAnchor> {
    let win = app.get_webview_window("christmas-pet")?;
    let primary = app.primary_monitor().ok().flatten()?;
    let mpos = primary.position();
    let msize = primary.size();
    let wpos = win.outer_position().ok()?;
    let scale = win.scale_factor().ok()?;
    #[cfg(target_os = "windows")]
    let taskbar_top = taskbar_probe::segments().into_iter()
        .find(|s| s.x1 == mpos.x && s.top == mpos.y)
        .map(|s| s.work_bottom as f64)
        .unwrap_or((mpos.y + msize.height as i32) as f64 - 56.0);
    #[cfg(not(target_os = "windows"))]
    let taskbar_top = (mpos.y + msize.height as i32) as f64 - 56.0;
    Some(BarAnchor {
        x: (mpos.x as f64 + msize.width as f64 - wpos.x as f64) / scale - 273.0,
        y: (taskbar_top - wpos.y as f64) / scale - 322.0,
    })
}

pub fn run() {
    let hit_boxes = Arc::new(Mutex::new(Vec::<HitBox>::new()));
    let ghost_hit_boxes = Arc::new(Mutex::new(Vec::<HitBox>::new()));
    let ghost_mode = Arc::new(AtomicBool::new(false));

    tauri::Builder::default()
        .manage(AppState {
            hit_boxes: Arc::clone(&hit_boxes),
            ghost_hit_boxes: Arc::clone(&ghost_hit_boxes),
            ghost_mode: Arc::clone(&ghost_mode),
            snow_density: Arc::new(Mutex::new((90, 1.0))),
        })
        .invoke_handler(tauri::generate_handler![
            update_hit_boxes,
            update_ghost_hit_boxes,
            set_ghost_mode,
            get_bar_anchor,
            get_tree_anchor,
            get_taskbar_bases,
            get_monitor_rects,
            get_snow_screen,
            set_snow_density,
            get_snow_density,
        ])
        .setup(move |app| {
            // 0. 两个透明层默认隐藏，先按多显示器虚拟桌面定位再显示，避免闪一下小窗口
            let initial_bounds = virtual_desktop_bounds(app.handle());
            if let Some(bounds) = initial_bounds {
                fit_overlays(app.handle(), bounds);
            }
            fit_snow_windows(app.handle());
            for label in ["christmas-pet"] {
                if let Some(win) = app.get_webview_window(label) {
                    let _ = win.show();
                }
            }
            let _ = app.emit("taskbar-bases-changed", &taskbar_bases(app.handle()));
            let _ = app.emit("monitor-rects-changed", monitor_rects(app.handle()));

            // 1. 飘雪背景层永久开启鼠标穿透

            // 2. macOS 隐藏 Dock 图标
            #[cfg(target_os = "macos")]
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);

            // 3. 系统托盘：显示/隐藏操作栏、切换纯观赏穿透模式 & 退出
            let toggle_bar = MenuItem::with_id(app, "toggle_bar", "显示/隐藏操作栏", true, None::<&str>)?;
            let toggle_ghost = MenuItem::with_id(app, "toggle_ghost", "开启/关闭纯观赏穿透模式", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "退出雪落桌面", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&toggle_bar, &toggle_ghost, &quit_item])?;

            let ghost_for_tray = Arc::clone(&ghost_mode);
            let tray_icon = app.default_window_icon().cloned()
                .expect("default application icon is required for the system tray");
            TrayIconBuilder::new()
                .icon(tray_icon)
                .tooltip("雪落桌面")
                .menu(&menu)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "toggle_bar" => {
                        let _ = app.emit("toggle-control-bar", ());
                    }
                    "toggle_ghost" => {
                        let next = !ghost_for_tray.load(Ordering::Relaxed);
                        ghost_for_tray.store(next, Ordering::Relaxed);
                        let _ = app.emit("ghost-mode-toggled", next);
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .build(app)?;

            // 4. 后台轮询全局光标位置，实现“仅在互动元素上取消穿透，空白处完全穿透”
            let handle = app.handle().clone();
            let boxes_for_thread = Arc::clone(&hit_boxes);
            let ghost_boxes_for_thread = Arc::clone(&ghost_hit_boxes);
            let ghost_for_thread = Arc::clone(&ghost_mode);
            let mut last_bounds = initial_bounds;
            let mut ticks = 0u32;

            std::thread::spawn(move || {
                let mut currently_ignored = false;
                loop {
                    std::thread::sleep(std::time::Duration::from_millis(40));
                    ticks = ticks.wrapping_add(1);

                    // 每秒检查一次显示器/分辨率变化，接屏或拔屏后自动重新铺满
                    if ticks % 25 == 0 {
                        if let Some(bounds) = virtual_desktop_bounds(&handle) {
                            if Some(bounds) != last_bounds {
                                fit_overlays(&handle, bounds);
                                fit_snow_windows(&handle);
                                last_bounds = Some(bounds);
                                let _ = handle.emit("taskbar-bases-changed", &taskbar_bases(&handle));
                                let _ = handle.emit("monitor-rects-changed", monitor_rects(&handle));
                            }
                        }
                    }

                    let ghost = ghost_for_thread.load(Ordering::Relaxed);
                    let active_boxes = if ghost { &ghost_boxes_for_thread } else { &boxes_for_thread };

                    if let Some(win) = handle.get_webview_window("christmas-pet") {
                        if let (Ok(cursor), Ok(outer), Ok(scale)) = (
                            win.cursor_position(),
                            win.outer_position(),
                            win.scale_factor(),
                        ) {
                            let lx = (cursor.x - outer.x as f64) / scale;
                            let ly = (cursor.y - outer.y as f64) / scale;

                            let hit = active_boxes
                                .lock()
                                .map(|list| {
                                    list.iter().any(|b| {
                                        lx >= b.x && lx <= b.x + b.width && ly >= b.y && ly <= b.y + b.height
                                    })
                                })
                                .unwrap_or(false);

                            let should_ignore = !hit;
                            if should_ignore != currently_ignored {
                                let _ = win.set_ignore_cursor_events(should_ignore);
                                currently_ignored = should_ignore;
                            }
                        }
                    }
                }
            });

            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

fn monitor_rects(app: &tauri::AppHandle) -> Vec<MonitorRect> {
    let win = match app.get_webview_window("snow-overlay") { Some(w) => w, None => return Vec::new() };
    let (wx, wy, scale) = match (win.outer_position(), win.scale_factor()) { (Ok(p), Ok(s)) => (p.x as f64, p.y as f64, s), _ => return Vec::new() };
    #[cfg(target_os = "windows")]
    { taskbar_probe::segments().into_iter().map(|s| MonitorRect { x: (s.x1 as f64 - wx) / scale, y: (s.top as f64 - wy) / scale, width: (s.x2 - s.x1) as f64 / scale, height: (s.bottom - s.top) as f64 / scale }).collect() }
    #[cfg(not(target_os = "windows"))]
    { let _ = (wx, wy, scale); Vec::new() }
}

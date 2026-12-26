# Windows 测试与兼容性

## 自动验证

在仓库根目录执行以下命令。涉及桌面注册的测试请在没有运行 RustPaste 时单独运行。

```powershell
bun install --frozen-lockfile
bun run build:web
cargo fmt --check
cargo test --locked
cargo clippy --locked --all-features --all-targets -- -D warnings
bun run test
cargo run --locked --features ui-verification --example verify_ui -- --first-run
cargo run --locked --features ui-verification --example verify_ui
cargo test --locked --lib native_registration -- --ignored
```

- Rust 测试覆盖文件列表、Unicode 和富文本编码、图像转换、本地 PDF 翻页、历史去重和过期、收藏与撤销、粘贴栈、加密存储、双库同步与共享、更新间隔、稳定版判断和独立程序替换失败后的恢复。
- 界面测试运行于单独的无头 Edge 配置中，使用测试专用的本地数据。WebView2 集成测试在临时数据库里运行，不启用系统剪贴板监听或键盘注入。
- 首次启动测试从空资料库开始，确认完成设置后记录数和收藏板数仍为零，再次加载资料库时直接打开历史面板，保留更新、声音与历史设置。
- 界面测试模拟检查失败、下载、签名拒绝、就绪、安装受阻和重试，检查搜索焦点、选择、声音、菜单小圆点与主动安装操作。真实分发文件和公开更新入口按[发布步骤](RELEASING.md)单独验证。
- 原生注册测试只注册并释放快捷键和剪贴板变化通知，不能替代应用之间的回贴测试。
- 面板测试在 2560 × 1366、1280 × 720、720 × 480 和 390 × 600 逻辑像素下验证首末卡片的预览、重命名和编辑弹窗。还会检查切换链接时过期的网页加载结果、出错重试、关闭预览以及隐私开关。

### WebView2 在线检查

可选运行 `cargo run --locked --features ui-verification --example verify_ui -- --web-page`。这个独立测试使用临时资料库及固定的 [RustPaste 发布页](https://github.com/icimence/RustPaste/releases)，不访问系统剪贴板。系统合成器会隐藏测试窗口，测试进程在不激活窗口的情况下重复显示及收起，检查原生窗口边界、透明空隙和毛玻璃属性。测试还检查浏览器子窗口的可见性、层级、位置、权限及关闭后的面板恢复。页面滚动前后的实际渲染结果只写入 `target/screens/web-live.png` 与 `target/screens/web-scrolled.png`。

可在允许创建非交互窗口站的 Windows 测试环境运行 `cargo test --locked --test private_clipboard -- --ignored --nocapture`。独立测试进程先确认新建的窗口站和桌面身份以及不可见状态，再用两个临时编辑框执行 Win32 复制、回贴和格式检查。系统拒绝创建时测试会直接失败并退出，绝不切换到当前桌面剪贴板。[Windows 窗口站说明](https://learn.microsoft.com/en-us/windows/win32/winstation/window-stations)

请勿在日常电脑上直接运行所有忽略项。另一个可选的 `windows_empty_clipboard_roundtrip` 仅应在专用的空白测试桌面运行，非空时会跳过。

### 检查毛玻璃和焦点切换

`cargo run --locked --offline --features ui-verification --example observe_motion` 会短暂显示一个独立的彩色条纹窗口和减速运行的测试面板。按 F8 重播，按 Esc 退出。窗口最多持续 40 秒。该测试只用临时数据，既不注册全局快捷键也不订阅系统剪贴板。测试代码不会随正式程序打包。

观察首帧、稳定画面和失焦状态。背景色应能透过面板，细条纹应柔化，边缘不应出现额外的方形色块。标题栏和外框不能在焦点切换时重新出现。动画开始到结束应保持卡片与窗口尺寸不变。原生测试还会检查空白首帧的可见区域、多个进度点的物理窗口大小和过期动画消息。

## 手动验收

在自己的测试环境准备一份无敏感信息的文档。粘贴操作会覆盖系统剪贴板。

| 场景 | 期望结果 |
| --- | --- |
| 记事本、浏览器输入框、VS Code | 在目标输入框内唤起面板，选择一条记录，按回车后焦点和内容都回到原处 |
| 富文本编辑器 | 常规回贴保留应用支持的格式，Shift + Enter 只粘贴文字 |
| 资源管理器 | 复制文件后能作为文件组回贴。单独复制像素时显示尺寸并可旋转 |
| 粘贴栈 | 在多个输入框之间逐个粘贴，最后一条弹出后恢复普通 Ctrl + V |
| 多屏与缩放 | 在不同缩放比例的显示器切换，面板保持在工作区内，外部透明区域可点击 |
| 密码与屏幕保护 | 排除应用后，后续从该应用复制的内容不出现。Windows Hello 可用时可验证锁定和重新上锁 |
| 目录同步 | 在两个独立 Windows 账户间验证存储服务同步、冲突、离线及权限策略 |
| 后台更新 | 网络不可用时仍能搜索和回贴。版本就绪后，在“关于”中确认安装。验证新版本重新启动并保留原资料库、声音和快捷键设置 |

Windows 对 [切换前台](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setforegroundwindow) 和 [模拟按键](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput) 有系统限制。发送按键成功不代表目标一定会接收。文件路径、Windows Hello、OCR 语言包、屏幕捕获保护和桌面透明效果也取决于运行环境。

# Windows 测试与兼容性

## 自动验证

在仓库根目录执行以下命令。涉及桌面注册的测试请在没有运行 RustPaste 时单独运行。

```powershell
cargo fmt --check
cargo test --locked
cargo clippy --locked --all-features --all-targets -- -D warnings
node --test tests/core.test.cjs
.\tests\run-ui.ps1
.\tests\run-ui.ps1 -Scene onboarding
.\tests\run-ui.ps1 -Scene paused
cargo run --locked --features ui-verification --example verify_ui -- --first-run
cargo run --locked --features ui-verification --example verify_ui
cargo test --locked --lib native_registration -- --ignored
```

- Rust 测试覆盖文件列表、Unicode 和富文本编码、图片转换、历史去重和过期、收藏与撤销、粘贴栈、加密存储以及双库共享。
- 界面测试运行于单独的无头 Edge 配置中，使用测试专用的本地数据。WebView2 集成测试在临时数据库里运行，不启用系统剪贴板监听或键盘注入。
- 首次启动测试从空资料库开始，确认完成设置后记录数和收藏板数仍为零，再次加载资料库时直接打开历史面板。
- 原生注册测试只注册并释放快捷键和剪贴板变化通知，不能替代应用之间的回贴测试。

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

Windows 对 [切换前台](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setforegroundwindow) 和 [模拟按键](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput) 有系统限制。发送按键成功不代表目标一定会接收。文件路径、Windows Hello、OCR 语言包、屏幕捕获保护和桌面透明效果也取决于运行环境。

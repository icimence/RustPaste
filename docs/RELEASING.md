# Windows x64 版本发布

发布需要 Windows、PowerShell 7、README 列出的构建环境和有权发布的 GitHub 账户。普通开发、构建和校验均无需私钥。以下命令在仓库根目录运行。

## 版本与密钥

- 发行号使用 `X.Y.Z`，同步修改 `Cargo.toml`、`Cargo.lock` 和 `package.json`。确认 Tauri 生成的两个文件都具有对应的产品版本。每次发布使用递增的新版本号，保持已发布附件不变。
- [Tauri 更新插件](https://v2.tauri.app/plugin/updater/)读取仓库的 [latest.json](https://github.com/icimence/RustPaste/releases/latest/download/latest.json)。安装版与独立版共用公钥，分别使用 `windows-x86_64` 和 `windows-x86_64-portable`。签名同时绑定程序内容、目标文件名和版本号。不要对签名后的程序做任何改写。
- 正式项目已经配置公钥。发布机将私钥以 Windows DPAPI 当前用户范围保护，存放在 `%USERPROFILE%\.tauri\RustPaste\updater.dpapi`。保留该账户、原用户配置文件及安全备份。只复制密文到另一台机器通常不足以解密。丢失私钥后，原客户端不能自动信任新密钥。
- 发布独立分支时先更换应用标识、私钥文件目录、GitHub 仓库及更新源。同步检查 `tauri.conf.json`、`src/updates.rs`、`scripts/New-UpdaterKey.ps1` 和 `scripts/Sign-Release.ps1`。在自己的分支移除原公钥后，才可用 `New-UpdaterKey.ps1` 一次性初始化独立密钥。切勿覆盖已有密钥、提交私钥或使用来源不明的构建脚本签名。
- 如另有 Windows Authenticode 证书，请在生成更新签名之前完成 Windows 签名及打包。两种签名面向不同的验证场景。

## 本地构建

按[测试说明](VERIFICATION.md)进行检查。确认源码来自计划发布的提交，前端和 Rust 依赖均已锁定。

```powershell
bun install --frozen-lockfile
.\scripts\Build-Release.ps1
.\scripts\Sign-Release.ps1
cargo run --locked --offline --example verify_release -- dist
```

依赖已缓存时构建脚本可带 `-Offline`。构建脚本会重映射本机源码路径，检查 x64 架构、Windows 控件清单、版本、资源文件和安装包引用的可执行文件。签名脚本只在签名子进程运行时提供私钥，随后验证两个目标的签名，测试篡改字节、错文件、错版本均被拒绝，最后生成 SHA-256 清单。签名脚本不会向 GitHub 上传文件。

## 公开发布

1. 推送发行提交并确认 GitHub 上的 SHA。创建指向该提交的 Release 草稿，标签为 `vX.Y.Z`，包含安装说明和变更摘要。
2. 从 `dist` 只上传 `RustPaste-Setup-x64.exe`、`RustPaste.exe`、`SHA256SUMS` 和 `latest.json`。两个签名已包含在 JSON 中。不要上传整个目录或发布机配置。
3. 核对草稿的附件名、字节数、SHA-256 和目标提交。确认无误后将其发布为 Latest 正式版。
4. 检查 [GitHub 最新版本入口](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases) 和下载文件的 SHA-256。执行以下命令，使用与程序相同的 Tauri 客户端核对线上版本、两个平台的实际下载、签名和本地文件。此命令不启动下载的程序，也不安装更新。

```powershell
cargo run --locked --offline --example verify_feed -- dist
```

不带版本号时，先验证当前客户端不会收到重复更新，再下载当前发行文件核对签名和字节。可在末尾追加旧版号，例如 `cargo run --locked --offline --example verify_feed -- dist 1.0.2`。这样会使用旧版本号和实际更新判断规则，核对两类客户端能否收到新的正式版。测试不执行下载文件。

这里的 `--offline` 仅约束 Cargo 下载依赖。校验程序仍需访问 GitHub。初次公开发布后若 CDN 尚未刷新，稍后重新检查即可。

直接检出 `v1.0.0` 标签时，以上最后一条命令需加 `--features ui-verification`，让独立校验工具链接 [TaskDialogIndirect 所需的 Windows 控件清单](https://learn.microsoft.com/en-us/windows/win32/api/commctrl/nf-commctrl-taskdialogindirect)。正式应用已包含该清单，后续提交也将其默认链接到校验工具。

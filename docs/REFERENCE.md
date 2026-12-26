# RustPaste 的 Mac 版对照笔记

对照 [Paste 官网](https://pasteapp.io/)、[Mac 版手册](https://pasteapp.io/help/paste-on-mac) 与 [版本更新](https://pasteapp.io/updates)。本文描述设计和验收目标。实际支持范围和测试结果见 [README](../README.md)。官网未公开像素标注，以下比例来自对宣传图的观察，用于适配 Windows 逻辑像素。

## 外观基准

- [首页的历史面板](https://pasteapp.io/img/card-1-media.f14d79fb.avif) 和 [多选菜单图](https://pasteapp.io/img/img-2.90ec1c24.avif) 中，面板在屏幕下沿内缩约 8 px。以 1280 px 宽的后者为例，底座约高 315 px，卡片边长约 229 px，水平间距约 23 px。选择态是紧贴边缘的系统蓝描边，底座透出桌面。工具栏中央依次为搜索、剪贴板、彩色收藏板和加号，更多菜单位于右端。
- 历史卡片上方约 22% 是来源色条，左侧上下两行显示类型或标题和时间，右侧是裁切到边缘的来源图标。[收藏视图](https://pasteapp.io/img/card-3-bg.849c19cd.avif) 切换为统一的板色标题栏。文字下方居中显示字符数，图片底部用透明深色标签显示尺寸，链接由封面、标题和灰色地址组成。[色卡](https://pasteapp.io/img/designers.6090eadf.avif) 将整个内容区填满，色值居中。
- [紧凑模式](https://pasteapp.io/img/img-2.ddc3c2a7.avif) 把标题、短时间和小来源图标叠加到内容上。通过拖动面板上沿调节尺寸。
- [搜索进行时](https://pasteapp.io/img/img-5.af2939ca.avif)，搜索框扩展为圆角输入，已选条件变为行内标签，候选条件从当前输入处向下弹出，各板收为图标。[编辑器](https://pasteapp.io/img/img-4.c947ddc9.avif) 出现在卡片上方。[粘贴栈](https://pasteapp.io/img/img-1.449638a6.avif) 则是可独立悬浮的纵向队列。
- 应用仅显示实际记录，优先使用 Windows 上的来源程序图标。界面自动化测试使用独立的临时资料库。

## 行为基准

| 依据 | 验收操作 |
| --- | --- |
| [保存的内容](https://pasteapp.io/help/what-paste-captures) | 剪贴板变化后识别文字、链接、图像、文件和颜色。独立的六位十六进制色值需要带 # 或包含 A 到 F，六位纯数字保持文本。复制图片文件与复制其像素分别归档。 |
| [快捷键](https://pasteapp.io/help/keyboard-shortcuts) 和 [快速粘贴](https://pasteapp.io/help/quick-paste-with-numbered-shortcuts) | 用方向键移动、扩选、首末跳转、全选，按住修饰键显示 1 至 9，按数字回贴。可改唤起、粘贴栈、切换板的快捷键及纯文本与快速粘贴修饰键。 |
| [回贴](https://pasteapp.io/help/paste-directly-to-other-applications) 和 [纯文本模式](https://pasteapp.io/help/paste-as-plain-text) | 双击或回车回到原应用。多选可合并。默认保留格式，Shift 临时去格式，可在设置里设为总是纯文本。无法自动回贴时保留手动复制路径。 |
| [搜索](https://pasteapp.io/help/search-and-filters) | 直接键入搜索，类型、应用、日期、设备和收藏板可以叠加。结果包含未锁定收藏，覆盖标题、正文、图片识别文本。Tab 在搜索和结果间切换。第一次回车选中结果，下一次粘贴。可跳回原列表。 |
| [预览和编辑](https://pasteapp.io/help/edit-items-before-pasting) | 空格预览，编辑文字格式、旋转图片、修改颜色、改标题或直接新建文本。 |
| [收藏板](https://pasteapp.io/help/organize-with-pinboards) | 彩色命名，右键或拖入，拖动改变板及板内顺序。记录可以同时出现在历史和一个普通板中，换板会移动。删除板内条目不抹掉仍在的历史，清空历史保留固定条目。 |
| [锁定收藏板](https://pasteapp.io/help/locked-pinboards) | 锁定项不进入历史和搜索，锁定板不共享。加入时可复制或移动，重新认证后可访问。离开 3 分钟、睡眠或锁屏后重新锁定。 |
| [粘贴栈](https://pasteapp.io/help/using-paste-stack) | 从选择创建或连续收集，逐条弹出、一键全部、倒序、拖排、撤销、移除和指定粘贴。用尽时自动关闭。 |
| [保留期限](https://pasteapp.io/help/control-history-retention) 和 [忽略应用](https://pasteapp.io/help/exclude-apps) | 1 天、1 周、1 个月、1 年和永久。默认 30 天，固定不受影响。临时暂停、忽略敏感或临时内容、按来源排除，设置变化仅针对以后的复制。 |
| [共享](https://pasteapp.io/help/shared-pinboards) 与 [数据迁移](https://pasteapp.io/help/where-paste-stores-your-data) | 个人多设备同步、指定板共享与备份迁移。Paste 使用 Apple 的 iCloud，Windows 实现需要明确兼容边界。 |

## 平台适配

Windows 把 Mac 常用的 Command 对应到 Ctrl，提供可调全局热键，避免覆盖应用中的复制和粘贴操作。玻璃由系统窗口合成与 WebView2 共同呈现。字体、主题、缩放、系统动画、焦点权限和硬件认证可能影响最终观感及行为。此次不实现智能推荐、智能改写和 MCP。

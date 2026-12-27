# beUI

These components and interface sounds come from [beUI](https://beui.dev) by Saurabh Chauhan. See the original [MIT license](LICENSE) and [upstream project](https://github.com/starc007/ui-components). The files are distributed as source through the official [beUI registry](https://beui.dev/r).

RustPaste uses the React components, Motion transitions and the local Web Audio sound engine. Theme integration and Windows window composition are handled separately. Components are bundled at build time. The running application never requests components or audio from a registry.

The popover has a local opt-in adjustment for viewport edges. RustPaste uses it when the selected card is near a screen edge or moves on the virtualized rail. Other menus and selectors keep the original positioning behavior.

The color picker anchors its thumb to a point on the rail. Its spring can move to either edge without expanding the editor's scroll area.

Registry entries used in this directory

- [button-base](https://beui.dev/r/button-base.json)
- [switch](https://beui.dev/r/switch.json)
- [tabs](https://beui.dev/r/tabs.json)
- [input](https://beui.dev/r/input.json)
- [select](https://beui.dev/r/select.json)
- [dropdown-menu](https://beui.dev/r/dropdown-menu.json)
- [context-menu](https://beui.dev/r/context-menu.json)
- [popover](https://beui.dev/r/popover.json)
- [center-morph-modal](https://beui.dev/r/center-morph-modal.json)
- [card](https://beui.dev/r/card.json)
- [sortable-stack](https://beui.dev/r/sortable-stack.json)
- [animated-toast-stack](https://beui.dev/r/animated-toast-stack.json)
- [tooltip](https://beui.dev/r/tooltip.json)
- [color-selector](https://beui.dev/r/color-selector.json)
- [range-slider-inline](https://beui.dev/r/range-slider-inline.json)
- [pin-button](https://beui.dev/r/pin-button.json)
- [mute-toggle](https://beui.dev/r/mute-toggle.json)
- [animated-badge](https://beui.dev/r/animated-badge.json)
- [color-picker](https://beui.dev/r/color-picker.json)
- [loader](https://beui.dev/r/loader.json)
- [sound-kit](https://beui.dev/r/sound-kit.json)

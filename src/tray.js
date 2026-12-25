// Menu bar (Tray) for blbe: every control that used to live on the panel.
// buildTrayMenuTemplate / trayIconName / statusLabel and the can* guards are pure so
// they can be tested without Electron; createTray is the thin Electron adapter.

const path = require('path');

const SHORTCUTS = {
  // ⇧⌘P belongs to VS Code's command palette and macOS Page Setup.
  pause: 'CommandOrControl+Alt+P',
  panel: 'CommandOrControl+Shift+/',
  answer: 'CommandOrControl+Shift+Return',
  history: 'CommandOrControl+Shift+H',
  mockInterview: 'CommandOrControl+Shift+M',
  settings: 'CommandOrControl+,'
};

// Same precedence as the card (panel-state.js panelMode): paused wins over error.
const STATUS = [
  { when: (v) => !v.ready, label: '还没连接 AI', icon: 'idle', dot: 'gray' },
  { when: (v) => v.paused, label: '已暂停', icon: 'paused', dot: 'gray' },
  { when: (v) => !!v.error, label: '出错了', icon: 'error', dot: 'amber' },
  { when: (v) => v.capturing, label: '收听中', icon: 'listening', dot: 'green' },
  { when: () => true, label: '未开始', icon: 'idle', dot: 'gray' }
];

function status(view) {
  return STATUS.find((entry) => entry.when(view));
}

function statusLabel(view) {
  return status(view).label;
}

function trayIconName(view) {
  return status(view).icon;
}

// Shared by the menu items and the global shortcuts so both refuse the same things.
function canTogglePause(view) {
  return view.ready;
}

function canAnswerNow(view) {
  return view.capturing;
}

function buildTrayMenuTemplate(view, actions, iconDir) {
  const current = status(view);
  return [
    { label: current.label, enabled: false, icon: path.join(iconDir, `dot-${current.dot}.png`) },
    { type: 'separator' },
    { label: view.paused ? '继续收听' : '暂停收听', accelerator: SHORTCUTS.pause, enabled: canTogglePause(view), click: actions.togglePause },
    { label: '开始新面试', click: actions.startNewInterview },
    { label: view.panelVisible ? '隐藏面板' : '显示面板', accelerator: SHORTCUTS.panel, click: actions.togglePanel },
    { label: '立即回答', accelerator: SHORTCUTS.answer, enabled: canAnswerNow(view), click: actions.answerNow },
    { type: 'separator' },
    { label: '设置…', accelerator: SHORTCUTS.settings, click: actions.openSettings },
    { label: '退出 blbe', accelerator: 'CommandOrControl+Q', click: actions.quit }
  ];
}

function createTray({ iconDir, platform, actions }) {
  const { Tray, Menu, nativeImage } = require('electron');
  const imageFor = (name) => {
    // Template images recolor with the macOS menu bar; Windows gets a light glyph.
    const file = platform === 'darwin' ? `${name}Template.png` : 'listening-win.png';
    const image = nativeImage.createFromPath(path.join(iconDir, file));
    if (platform === 'darwin') image.setTemplateImage(true);
    return image;
  };
  const tray = new Tray(imageFor('idle'));
  tray.setToolTip('blbe');
  return {
    update(view) {
      tray.setImage(imageFor(trayIconName(view)));
      tray.setContextMenu(Menu.buildFromTemplate(buildTrayMenuTemplate(view, actions, iconDir)));
    },
    destroy() {
      tray.destroy();
    }
  };
}

module.exports = { SHORTCUTS, buildTrayMenuTemplate, trayIconName, statusLabel, canTogglePause, canAnswerNow, createTray };

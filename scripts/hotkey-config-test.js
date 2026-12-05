'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { normalizeAccelerator, mergeHotkeys, prepareHotkeyUpdate } = require('../src/hotkey-config');
const mainSource = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');

let passed = 0;
function check(label, callback) {
  callback();
  passed += 1;
  console.log('PASS  ' + label);
}

check('修饰键别名归一化并按 Ctrl Alt Shift Super 排序', () => {
  for (const alias of ['Ctrl', 'Control', 'CmdOrCtrl', 'CommandOrControl']) {
    assert.equal(normalizeAccelerator(alias + '+j'), 'Ctrl+J');
  }
  for (const alias of ['Meta', 'Super', 'Win', 'Windows', 'Command', 'Cmd']) {
    assert.equal(normalizeAccelerator(alias + '+j'), 'Super+J');
  }
  assert.equal(normalizeAccelerator('Option+j'), 'Alt+J');
  assert.equal(normalizeAccelerator('super+SHIFT+option+control+j'), 'Ctrl+Alt+Shift+Super+J');
  assert.equal(normalizeAccelerator(' Alt + Ctrl + j '), 'Ctrl+Alt+J');
  assert.equal(normalizeAccelerator('j+Control'), 'Ctrl+J');
});

check('字母、方向、Escape、Return 和鼠标侧键规范化', () => {
  assert.equal(normalizeAccelerator('k'), 'K');
  for (const direction of ['Left', 'Right', 'Up', 'Down']) {
    assert.equal(normalizeAccelerator('Control+arrow' + direction.toLowerCase()), 'Ctrl+' + direction);
  }
  assert.equal(normalizeAccelerator('escape'), 'Esc');
  assert.equal(normalizeAccelerator('Alt+Return'), 'Alt+Enter');
  assert.equal(normalizeAccelerator('mOuSe4'), 'Mouse4');
  assert.equal(normalizeAccelerator('ctrl+MOUSE5'), 'Ctrl+Mouse5');
  assert.equal(normalizeAccelerator('shift+space'), 'Shift+Space');
  assert.equal(normalizeAccelerator('ctrl+pageup'), 'Ctrl+PageUp');
});

check('RMB 仅能作为 Mouse4/5 的前缀，支持空格和大小写', () => {
  assert.equal(normalizeAccelerator('rmb+moUse4'), 'RMB+Mouse4');
  assert.equal(normalizeAccelerator(' RMB + mouse5 '), 'RMB+Mouse5');
  for (const invalid of ['RMB', 'RMB+', '+RMB', 'RMB+Mouse6', 'RMB+Ctrl', 'RMB+Ctrl+Mouse4',
    'Ctrl+RMB+Mouse5', 'Mouse5+RMB', 'RMB+RMB+Mouse5', 'RMB++Mouse4', 'RMB+Mouse4+']) {
    assert.equal(normalizeAccelerator(invalid), '', invalid);
  }
});

check('F1 至 F24 规范化，未知主键保留供运行时校验', () => {
  for (let number = 1; number <= 24; number += 1) {
    assert.equal(normalizeAccelerator('alt+f' + number), 'Alt+F' + number);
  }
  assert.equal(normalizeAccelerator('f01'), 'F1');
  assert.equal(normalizeAccelerator('Ctrl+UnrecognizedKey'), 'Ctrl+UnrecognizedKey');
  assert.equal(normalizeAccelerator('Ctrl+f25'), 'Ctrl+f25');
  assert.equal(normalizeAccelerator('NumAdd'), 'NumAdd');
});

check('常用标点保留，加号主键统一为 Electron Plus', () => {
  for (const punctuation of ['-', '=', '[', ']', ';', "'", ',', '.', '/', '\\', '`']) {
    assert.equal(normalizeAccelerator('Control+' + punctuation), 'Ctrl+' + punctuation);
  }
  assert.equal(normalizeAccelerator('+'), 'Plus');
  assert.equal(normalizeAccelerator('Ctrl++'), 'Ctrl+Plus');
  assert.equal(normalizeAccelerator('Control+plus'), 'Ctrl+Plus');
});

check('空值、重复修饰键、多主键和缺主键拒绝', () => {
  for (const invalid of [undefined, null, 42, {}, [], '', ' ', 'Ctrl+', '+J', 'Ctrl++J',
    'Ctrl+Control+J', 'CmdOrCtrl+Control+J', 'Alt+Option+J', 'Meta+Win+J',
    'Ctrl+Shift', 'Alt+Ctrl', 'J+K', 'Ctrl+J+K', 'Ctrl+Ctrl', 'Ctrl+++']) {
    assert.equal(normalizeAccelerator(invalid), '', String(invalid));
  }
});

check('老设置的单独修饰键保留规范名', () => {
  assert.equal(normalizeAccelerator('control'), 'Ctrl');
  assert.equal(normalizeAccelerator('CmdOrCtrl'), 'Ctrl');
  assert.equal(normalizeAccelerator('option'), 'Alt');
  assert.equal(normalizeAccelerator('shift'), 'Shift');
  assert.equal(normalizeAccelerator('cmd'), 'Super');
});

check('重复绑定保留所有动作并规范化组合键', () => {
  const previous = Object.freeze({ first: 'J', second: 'Control+k', third: 'L' });
  assert.deepEqual(prepareHotkeyUpdate(previous, { first: 'Ctrl+K', third: 'ctrl+k' }), {
    hotkeys: { first: 'Ctrl+K', second: 'Ctrl+K', third: 'Ctrl+K' }, rejected: []
  });
  assert.deepEqual(mergeHotkeys({ first: 'J', second: 'Ctrl+K', third: 'L' }, { first: 'control+k', third: '' }),
    { first: 'Ctrl+K', second: 'Ctrl+K', third: '' });
});

check('双击绑定支持组合键、侧键和旧设置；长按动作拒绝双击', () => {
  assert.equal(normalizeAccelerator('double: alt + control + j'), 'Double:Ctrl+Alt+J');
  assert.equal(normalizeAccelerator('Double:RMB + mouse5'), 'Double:RMB+Mouse5');
  assert.equal(normalizeAccelerator('Double:Double:J'), '');
  assert.equal(normalizeAccelerator('Double:'), '');
  assert.deepEqual(mergeHotkeys({ first: 'J', second: 'J' }, { first: 'double:j' }),
    { first: 'Double:J', second: 'J' });
  assert.deepEqual(prepareHotkeyUpdate({ holdSpeed: 'F8', togglePlay: 'Space' }, {
    holdSpeed: 'Double:F9', togglePlay: 'Double:space', unknown: 'J'
  }), { hotkeys: { holdSpeed: 'F8', togglePlay: 'Double:Space' }, rejected: ['holdSpeed'] });
});

check('旧配置保留显式空绑定，忽略继承和未知动作，无效类型回退默认', () => {
  const defaults = Object.freeze({ first: 'control+j', second: 'Alt+ArrowLeft', third: 'F9' });
  const saved = Object.assign(Object.create({ second: 'K' }), { first: null, third: '', unknown: 'F8' });
  const result = mergeHotkeys(defaults, saved);
  assert.deepEqual(result, { first: 'Ctrl+J', second: 'Alt+Left', third: '' });
  assert.deepEqual(mergeHotkeys(defaults, result), result);
});

function plain(value) {
  return JSON.parse(JSON.stringify(value));
}

function extractRegisterIpc() {
  const declaration = /^function registerIpc\s*\(\)\s*\{/m.exec(mainSource);
  assert.ok(declaration, '找不到真实 registerIpc 函数');
  let cursor = declaration.index + declaration[0].length;
  let depth = 1;
  while (depth > 0 && cursor < mainSource.length) {
    const character = mainSource[cursor];
    if (character === '{') depth += 1;
    else if (character === '}') depth -= 1;
    cursor += 1;
  }
  assert.equal(depth, 0, 'registerIpc 函数括号不完整');
  return mainSource.slice(declaration.index, cursor);
}

function createMainHarness(previous, failuresFor = () => []) {
  const handlers = new Map();
  const attempts = [];
  const persisted = [];
  const broadcasts = [];
  const settings = { hotkeys: plain(previous) };
  const context = vm.createContext({
    DEFAULT_HOTKEYS: plain(previous),
    settings,
    prepareHotkeyUpdate,
    ipcMain: {
      on() {},
      handle: (channel, callback) => handlers.set(channel, callback)
    },
    registerHotkeys() {
      const candidate = plain(settings.hotkeys);
      attempts.push(candidate);
      return failuresFor(candidate);
    },
    persist: () => persisted.push(plain(settings.hotkeys)),
    broadcast: (channel, payload) => broadcasts.push({ channel, payload: plain(payload) }),
    hookHotkeys: { isRunning: () => true }
  });
  vm.runInContext(extractRegisterIpc() + '\nregisterIpc();', context, { filename: 'hotkey-main-harness.js' });
  assert.ok(handlers.has('hotkeys:update'), '真实主进程应注册 hotkeys:update');
  return {
    update: (patch) => plain(handlers.get('hotkeys:update')({}, patch)),
    current: () => plain(settings.hotkeys),
    attempts,
    persisted,
    broadcasts
  };
}

check('空白快捷键通过 IPC 清空并在重载后保留', () => {
  const harness = createMainHarness({ togglePlay: 'Double:F9', holdSpeed: 'F8' });
  const result = harness.update({ togglePlay: '', holdSpeed: '' });
  assert.deepEqual(result.hotkeys, { togglePlay: '', holdSpeed: '' });
  assert.deepEqual(result.rejected, []);
  assert.deepEqual(mergeHotkeys({ togglePlay: 'F9', holdSpeed: 'F8' }, result.hotkeys), result.hotkeys);
});

check('真实 main：重复键位一次注册，完整保存和广播', () => {
  const previous = { togglePlay: 'Ctrl+J', seekBack: 'Alt+K', cycleSpeed: 'F9' };
  const candidate = { togglePlay: 'Alt+K', seekBack: 'Alt+K', cycleSpeed: 'Alt+K' };
  const harness = createMainHarness(previous);
  assert.deepEqual(harness.update({ togglePlay: 'Option+k', cycleSpeed: 'Alt+K' }), {
    hotkeys: candidate, failed: [], rejected: [], hookRunning: true
  });
  assert.deepEqual(harness.attempts, [candidate]);
  assert.deepEqual(harness.persisted, [candidate]);
  assert.deepEqual(harness.broadcasts, [{ channel: 'settings:changed', payload: { hotkeys: candidate } }]);
});

check('真实 main：不支持的键保留原配置', () => {
  const previous = { togglePlay: 'Ctrl+J', seekBack: 'Alt+K' };
  const candidate = { togglePlay: 'Double:Unknown', seekBack: 'Alt+K' };
  const harness = createMainHarness(previous, (hotkeys) => hotkeys.togglePlay === candidate.togglePlay
    ? [{ key: 'togglePlay', accelerator: candidate.togglePlay, unsupported: true }] : []);
  assert.deepEqual(harness.update({ togglePlay: candidate.togglePlay }), {
    hotkeys: previous, failed: [], rejected: ['togglePlay'], hookRunning: true
  });
  assert.deepEqual(harness.attempts, [candidate, previous]);
  assert.deepEqual(harness.persisted, [previous]);
});

check('真实 main：无浮窗时动作无效，隐藏但未关闭时仍可触发', () => {
  const actions = [];
  const context = vm.createContext({
    win: null, capturingHotkey: false, typingInField: false, loginWin: null, immersion: false,
    settings: { clickThrough: false, opacity: 1 }, createWindow: () => actions.push('create'),
    cyclePlaybackRate: () => actions.push('cycleSpeed'), setImmersion: () => actions.push('toggleImmersion'),
    setPass: () => actions.push('togglePass'), setOpacity: () => actions.push('toggleOpacity'),
    setHoldSpeed: (down) => { if (down) actions.push('holdSpeed'); }
  });
  const start = mainSource.indexOf('function sendPlayerAction(');
  const end = mainSource.indexOf('function setPass(', start);
  vm.runInContext(mainSource.slice(start, end), context);
  const triggerAll = () => {
    for (const key of ['togglePlay', 'cycleSpeed', 'toggleImmersion', 'togglePass', 'toggleOpacity', 'toggleVisible', 'holdSpeed']) {
      context.handleHotkey(key, key === 'holdSpeed' ? 'down' : undefined);
    }
  };
  triggerAll();
  context.win = { isDestroyed: () => true };
  triggerAll();
  assert.deepEqual(actions, []);
  context.applyPin = () => {};
  context.win = {
    isDestroyed: () => false, isMinimized: () => false, isVisible: () => false,
    showInactive: () => actions.push('show'),
    webContents: { send: (channel, action) => actions.push(action) }
  };
  triggerAll();
  assert.deepEqual(actions, ['togglePlay', 'cycleSpeed', 'toggleImmersion', 'togglePass', 'toggleOpacity', 'show', 'holdSpeed']);
});

check('播放器内拦下已绑定的 Space，避免浏览器本地暂停抢先执行', () => {
  const { DOUBLE_PREFIX } = require('../src/hotkey-config');
  const context = vm.createContext({
    hookHotkeys: { isRunning: () => true }, typingInField: false, capturingHotkey: false,
    normalizeAccelerator, DOUBLE_PREFIX, settings: { hotkeys: { togglePlay: 'Space', holdSpeed: 'Space' } }
  });
  const start = mainSource.indexOf('function suppressPlayerHotkey(');
  const end = mainSource.indexOf('function sendPlayerAction(', start);
  vm.runInContext(mainSource.slice(start, end), context);
  let prevented = 0;
  const event = { preventDefault: () => { prevented += 1; } };
  context.suppressPlayerHotkey(event, { type: 'keyDown', code: 'Space', key: ' ' });
  context.suppressPlayerHotkey(event, { type: 'keyUp', code: 'Space', key: ' ' });
  context.suppressPlayerHotkey(event, { type: 'keyDown', code: 'Space', key: ' ', alt: true });
  context.typingInField = true;
  context.suppressPlayerHotkey(event, { type: 'keyDown', code: 'Space', key: ' ' });
  assert.equal(prevented, 2);
});

console.log('\n' + passed + ' PASS / 0 FAIL');

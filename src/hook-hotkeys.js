'use strict';

const { RMB_PART, RMB_SIDE_KEY, DOUBLE_PREFIX } = require('./hotkey-config');

// 通过系统钩子被动监听，键鼠事件照常传给前台程序。
const MOUSE_ACC = /^Mouse([45])$/i;
const DOUBLE_TAP_MS = 300;
const HOLD_THRESHOLD_MS = 250;
const HOLD_ACTIONS = new Set(['holdSpeed', 'holdSlow']);
const HOOK_ACTIONS = new Set([...HOLD_ACTIONS, 'cycleSpeed']);
const MODIFIER_OF = {
  ctrl: 1, control: 1, commandorcontrol: 1, cmdorctrl: 1,
  alt: 2, option: 2, shift: 4,
  super: 8, meta: 8, command: 8, cmd: 8, win: 8, windows: 8
};
const MODIFIER_KEYS = {
  1: ['Ctrl', 'CtrlRight'],
  2: ['Alt', 'AltRight'],
  4: ['Shift', 'ShiftRight'],
  8: ['Meta', 'MetaRight']
};

/** uiohook 的 button 编码：1=左 2=右 3=中 4=侧键后退 5=侧键前进 */
const RIGHT_MOUSE_TOKEN = 'mouse:2';

/** Electron 加速器名 → uiohook 键名（其余同名直接用） */
const KEY_ALIAS = {
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
  Esc: 'Escape',
  Return: 'Enter',
  Plus: 'Equal',
  Scrolllock: 'ScrollLock',
  Capslock: 'CapsLock',
  Numlock: 'NumLock',
  numadd: 'NumpadAdd',
  numsub: 'NumpadSubtract',
  nummult: 'NumpadMultiply',
  numdiv: 'NumpadDivide',
  numdec: 'NumpadDecimal',
  '-': 'Minus',
  '=': 'Equal',
  '[': 'BracketLeft',
  ']': 'BracketRight',
  ';': 'Semicolon',
  ',': 'Comma',
  '.': 'Period',
  '/': 'Slash',
  '`': 'Backquote',
  '\\': 'Backslash',
  "'": 'Quote'
};

let uiohook = null;
let UiohookKey = null;
let loaded = false;
let available = false;
let running = false;
let onTrigger = null;
let shouldIgnore = null;

const bindings = new Map();
const pressed = new Set();
const pendingTaps = new Map();
const blocked = new Set();
const activeHolds = new Map();

function load() {
  if (loaded) return available;
  loaded = true;
  try {
    const mod = require('uiohook-napi');
    uiohook = mod.uIOhook || null;
    UiohookKey = mod.UiohookKey || null;
    available = !!uiohook && !!UiohookKey &&
      ['on', 'off', 'start', 'stop'].every((method) => typeof uiohook[method] === 'function');
  } catch (err) {
    console.warn('[hook] 全局钩子不可用：', err.message);
    available = false;
    uiohook = null;
    UiohookKey = null;
  }
  return available;
}

function isHookAccelerator(acc) {
  return typeof acc === 'string' && !!acc.trim();
}

/** 单键 → uiohook keycode；认不出来返回 0 */
function keycodeOf(acc) {
  const raw = String(acc || '').trim();
  if (!raw || !UiohookKey) return 0;
  const modifier = MODIFIER_OF[raw.toLowerCase()];
  const numpad = /^num([0-9])$/i.exec(raw);
  const name = (Object.hasOwn(KEY_ALIAS, raw) && KEY_ALIAS[raw]) ||
    (Object.hasOwn(KEY_ALIAS, raw.toLowerCase()) && KEY_ALIAS[raw.toLowerCase()]) ||
    (numpad && `Numpad${numpad[1]}`) ||
    (Number.isInteger(modifier) && MODIFIER_KEYS[modifier][0]) || raw;
  const norm = name.length === 1 ? name.toUpperCase() : name;
  const code = UiohookKey[norm];
  return Number.isFinite(code) ? code : 0;
}

function modifierOfCode(code) {
  for (const [modifier, names] of Object.entries(MODIFIER_KEYS)) {
    if (names.some((name) => UiohookKey[name] === code)) return Number(modifier);
  }
  return 0;
}

function modifiersOf(event) {
  return (event.ctrlKey ? 1 : 0) | (event.altKey ? 2 : 0) |
    (event.shiftKey ? 4 : 0) | (event.metaKey ? 8 : 0);
}

function bindingOf(accelerator, action) {
  if (RMB_PART.test(accelerator)) {
    const mouse = RMB_SIDE_KEY.exec(accelerator);
    if (!mouse) return null;
    return {
      action,
      token: `mouse:${mouse[1]}`,
      modifiers: HOOK_ACTIONS.has(action) ? 0 : 'any',
      rmb: true
    };
  }

  const parts = accelerator.split('+').map((part) => part.trim());
  const key = parts.pop();
  let modifiers = 0;
  for (const part of parts) {
    const modifier = MODIFIER_OF[part.toLowerCase()];
    if (!Number.isInteger(modifier) || (modifiers & modifier)) return null;
    modifiers |= modifier;
  }
  const mouse = key.match(MOUSE_ACC);
  if (mouse) {
    return {
      action,
      token: `mouse:${mouse[1]}`,
      modifiers: modifiers || (HOOK_ACTIONS.has(action) ? 0 : 'any')
    };
  }
  const code = keycodeOf(key);
  if (!code) return null;
  if (key === 'Plus') modifiers |= 4;
  modifiers |= modifierOfCode(code);
  return { action, token: `key:${code}`, modifiers };
}

function fire(action, token, phase) {
  if (!action || typeof onTrigger !== 'function') return;
  console.log(`[hook] ${token} → ${action}${phase ? ` (${phase})` : ''}`);
  try {
    if (phase) onTrigger(action, phase);
    else onTrigger(action);
  } catch (err) {
    console.warn('[hook] 触发失败', err);
  }
}

function finishHeld(held, released = false) {
  if (!activeHolds.delete(held.token)) return false;
  if (held.timer) clearTimeout(held.timer);
  if (held.started) fire(held.action, held.token, 'up');
  else if (released && !(shouldIgnore && shouldIgnore())) held.tap();
  return true;
}

function cancelHeld() {
  const any = activeHolds.size > 0;
  for (const held of activeHolds.values()) finishHeld(held);
  return any;
}

function bindingKey(token, modifiers, rmb) {
  return `${rmb ? 'rmb+' : ''}${token}:${modifiers}`;
}

function lookupBinding(token, modifiers, rmb) {
  const exact = bindings.get(bindingKey(token, modifiers, rmb));
  const fallback = bindings.get(bindingKey(token, 'any', rmb));
  return modifiers === 0 && exact && fallback ? [...exact, ...fallback] : exact || fallback;
}

function cancelPending() {
  for (const { timer } of pendingTaps.values()) clearTimeout(timer);
  pendingTaps.clear();
}

function fireTaps(taps, token) {
  for (const { action } of taps) {
    if (shouldIgnore && shouldIgnore()) break;
    fire(action, token);
  }
}

function onDown(token, event, withRightButton = false) {
  if (blocked.has(token) || pressed.has(token)) return;
  pressed.add(token);
  if (shouldIgnore && shouldIgnore()) return;

  const modifiers = modifiersOf(event) | (event.keycode ? modifierOfCode(event.keycode) : 0);
  const right = withRightButton && lookupBinding(token, modifiers, true);
  const matches = right || lookupBinding(token, modifiers, false);
  if (!matches) return;

  const hold = matches.find(({ action }) => HOLD_ACTIONS.has(action));
  const single = matches.filter(({ action, double }) => !HOLD_ACTIONS.has(action) && !double);
  const double = matches.filter((binding) => binding.double);
  const key = bindingKey(token, modifiers, !!right);
  const tap = () => dispatchTaps(key, token, single, double);

  if (hold) {
    const held = { ...hold, tap, started: false };
    activeHolds.set(token, held);
    const start = () => {
      if (activeHolds.get(token) !== held || (shouldIgnore && shouldIgnore())) return;
      held.started = true;
      fire(held.action, token, 'down');
    };
    if (single.length || double.length) {
      held.timer = setTimeout(start, HOLD_THRESHOLD_MS);
      return;
    }
    start();
  }
  tap();
}

function dispatchTaps(key, token, single, double) {
  if (!double.length) {
    fireTaps(single, token);
    return;
  }

  const pending = pendingTaps.get(key);
  if (pending) {
    clearTimeout(pending.timer);
    pendingTaps.delete(key);
    if (Date.now() - pending.started <= DOUBLE_TAP_MS) {
      fireTaps(double, token);
      return;
    }
    pending.finish();
  }
  const finish = () => fireTaps(single, token);
  const timer = setTimeout(() => {
    pendingTaps.delete(key);
    finish();
  }, DOUBLE_TAP_MS);
  pendingTaps.set(key, { timer, started: Date.now(), finish });
}

function onMouseDown(event) {
  const { button } = event;
  const withRightButton = (button === 4 || button === 5) && pressed.has(RIGHT_MOUSE_TOKEN);
  onDown(`mouse:${button}`, event, withRightButton);
}

function onKeyDown(event) {
  onDown(`key:${event.keycode}`, event);
}

function onMouseUp(event) {
  const token = `mouse:${event.button}`;
  pressed.delete(token);
  blocked.delete(token);
  for (const held of activeHolds.values()) {
    if (held.token === token || (held.rmb && token === RIGHT_MOUSE_TOKEN)) finishHeld(held, true);
  }
}

function onKeyUp(event) {
  const token = `key:${event.keycode}`;
  pressed.delete(token);
  blocked.delete(token);
  if (!activeHolds.size) return;
  const key = activeHolds.get(token);
  if (key) finishHeld(key, true);
  const modifier = modifierOfCode(event.keycode);
  if (!modifier) return;
  const stillPressed = MODIFIER_KEYS[modifier].some((name) => {
    const modifierToken = `key:${UiohookKey[name]}`;
    return pressed.has(modifierToken) || blocked.has(modifierToken);
  });
  if (!stillPressed && !(modifiersOf(event) & modifier)) {
    for (const held of activeHolds.values()) if (held.modifiers & modifier) finishHeld(held, true);
  }
}

const HOOK_LISTENERS = {
  mousedown: onMouseDown,
  mouseup: onMouseUp,
  keydown: onKeyDown,
  keyup: onKeyUp
};

function detachListeners() {
  for (const [event, listener] of Object.entries(HOOK_LISTENERS)) {
    try {
      uiohook.off(event, listener);
    } catch (err) {
      console.warn('[hook] 移除监听失败', err);
    }
  }
}

function start() {
  if (running) return true;
  if (!available) return false;
  try {
    for (const [event, listener] of Object.entries(HOOK_LISTENERS)) uiohook.on(event, listener);
    if (uiohook.start() === false) throw new Error('原生钩子未启动');
    running = true;
    console.log(
      '[hook] 全局钩子已启动，已绑定：',
      [...bindings.values()].flat().map((binding) => `${binding.token}→${binding.action}`).join(' ') || '（无）'
    );
    return true;
  } catch (err) {
    console.warn('[hook] 启动钩子失败', err.message);
    detachListeners();
    try {
      uiohook.stop();
    } catch (stopError) {
      console.warn('[hook] 停止钩子出错', stopError);
    }
    cancelHeld();
    pressed.clear();
    running = false;
    return false;
  }
}

function stop() {
  cancelPending();
  cancelHeld();
  pressed.clear();
  blocked.clear();
  if (!running) return;
  running = false;
  detachListeners();
  try {
    uiohook.stop();
  } catch (err) {
    console.warn('[hook] 停止钩子出错', err);
  }
}

/**
 * 重新挂载钩子（保留已有映射）。
 *
 * Windows 在进程被降级成「后台/效率模式」时可能把低级钩子悄悄摘掉，
 * 这时 `running` 仍是 true，界面也显示「监听已启动」，但按键再也进不来。
 * 窗口恢复/浮窗重新显示时补挂一次，成本只有几十毫秒，比让用户重启程序划算。
 */
function rearm() {
  const shouldRestart = running && available;
  const blockedTokens = new Set([...blocked, ...pressed]);
  for (const token of activeHolds.keys()) blockedTokens.add(token);
  stop();
  for (const token of blockedTokens) blocked.add(token);
  if (!shouldRestart) return false;
  const restarted = start();
  if (restarted) console.log('[hook] 全局钩子已重新挂载');
  return restarted;
}

/**
 * 按最新热键配置重建映射。
 * @param {object} hotkeys 动作 → 加速器
 * @param {(action:string, phase?:string)=>void} trigger 触发回调
 * @param {()=>boolean} ignore 返回 true 时忽略新的按下事件
 * @returns {{ needed: boolean, ok: boolean, keys: string[] }}
 *          needed=是否有钩子类绑定；ok=钩子启动是否成功；keys=认不出的键位
 */
function apply(hotkeys, trigger, ignore) {
  cancelPending();
  cancelHeld();
  for (const token of pressed) blocked.add(token);
  pressed.clear();
  if (trigger) onTrigger = trigger;
  if (ignore) shouldIgnore = ignore;
  bindings.clear();

  const nativeAvailable = load();
  const unknown = [];
  let needHook = false;

  for (const [action, acc] of Object.entries(hotkeys || {})) {
    if (!isHookAccelerator(acc)) continue;
    needHook = true;
    if (!nativeAvailable) continue;
    const accelerator = acc.trim();
    const double = DOUBLE_PREFIX.test(accelerator);
    const binding = double && HOLD_ACTIONS.has(action)
      ? null
      : bindingOf(accelerator.replace(DOUBLE_PREFIX, ''), action);
    if (!binding) {
      unknown.push(accelerator);
      continue;
    }
    const key = bindingKey(binding.token, binding.modifiers, binding.rmb);
    if (!bindings.has(key)) bindings.set(key, []);
    bindings.get(key).push({ ...binding, double });
  }

  if (!needHook) {
    stop();
    return { needed: false, ok: true, keys: unknown };
  }
  if (!nativeAvailable) {
    stop();
    return { needed: true, ok: false, keys: unknown };
  }
  if (!bindings.size) {
    stop();
    return { needed: true, ok: true, keys: unknown };
  }

  return { needed: true, ok: start(), keys: unknown };
}

/** 给界面用的可读名称 */
function describe(acc) {
  if (typeof acc !== 'string') return acc;
  const accelerator = acc.trim();
  if (DOUBLE_PREFIX.test(accelerator)) return `双击 ${describe(accelerator.replace(DOUBLE_PREFIX, ''))}`;
  const combo = RMB_SIDE_KEY.exec(accelerator);
  const mouse = combo || MOUSE_ACC.exec(accelerator);
  if (!mouse) return acc;
  return `${combo ? '右键+侧键' : '鼠标侧键'}（${mouse[1] === '4' ? '后退' : '前进'}）`;
}

function isRunning() {
  return running;
}

module.exports = { apply, isHookAccelerator, describe, isRunning, rearm, cancelHeld, cancelPending };

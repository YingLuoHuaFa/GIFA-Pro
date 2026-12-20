'use strict';

const DOUBLE_PREFIX = /^Double:/i;
const RMB_PART = /(?:^|\+)\s*RMB\s*(?:\+|$)/i;
const RMB_SIDE_KEY = /^RMB\s*\+\s*Mouse([45])$/i;
const MODIFIER_ORDER = ['Ctrl', 'Alt', 'Shift', 'Super'];
const MODIFIER_ALIASES = new Map([
  ['ctrl', 'Ctrl'],
  ['control', 'Ctrl'],
  ['cmdorctrl', 'Ctrl'],
  ['commandorcontrol', 'Ctrl'],
  ['alt', 'Alt'],
  ['option', 'Alt'],
  ['shift', 'Shift'],
  ['meta', 'Super'],
  ['super', 'Super'],
  ['win', 'Super'],
  ['windows', 'Super'],
  ['command', 'Super'],
  ['cmd', 'Super']
]);
const KEY_ALIASES = new Map([
  ['arrowleft', 'Left'],
  ['left', 'Left'],
  ['arrowright', 'Right'],
  ['right', 'Right'],
  ['arrowup', 'Up'],
  ['up', 'Up'],
  ['arrowdown', 'Down'],
  ['down', 'Down'],
  ['escape', 'Esc'],
  ['esc', 'Esc'],
  ['return', 'Enter'],
  ['enter', 'Enter'],
  ['space', 'Space'],
  ['spacebar', 'Space'],
  ['tab', 'Tab'],
  ['backspace', 'Backspace'],
  ['delete', 'Delete'],
  ['del', 'Delete'],
  ['insert', 'Insert'],
  ['ins', 'Insert'],
  ['home', 'Home'],
  ['end', 'End'],
  ['pageup', 'PageUp'],
  ['pagedown', 'PageDown'],
  ['capslock', 'Capslock'],
  ['numlock', 'Numlock'],
  ['scrolllock', 'Scrolllock'],
  ['printscreen', 'PrintScreen'],
  ['plus', 'Plus']
]);

function normalizeAccelerator(value) {
  if (typeof value !== 'string') return '';
  const accelerator = value.trim();
  if (!accelerator) return '';

  if (DOUBLE_PREFIX.test(accelerator)) {
    const key = accelerator.slice('Double:'.length).trim();
    if (DOUBLE_PREFIX.test(key)) return '';
    const normalized = normalizeAccelerator(key);
    return normalized ? `Double:${normalized}` : '';
  }

  if (RMB_PART.test(accelerator)) {
    const mouse = RMB_SIDE_KEY.exec(accelerator);
    return mouse ? `RMB+Mouse${mouse[1]}` : '';
  }

  const parts = accelerator === '+' ? ['Plus'] : accelerator.split('+').map((part) => part.trim());
  if (parts.length > 1 && parts.at(-1) === '' && parts.at(-2) === '') {
    parts.splice(-2, 2, 'Plus');
  }
  if (parts.some((part) => !part)) return '';

  const modifiers = new Set();
  let primaryKey = '';
  for (const part of parts) {
    const modifier = MODIFIER_ALIASES.get(part.toLowerCase());
    if (modifier) {
      if (modifiers.has(modifier)) return '';
      modifiers.add(modifier);
      continue;
    }
    if (primaryKey) return '';
    primaryKey = KEY_ALIASES.get(part.toLowerCase()) || part;
    if (/^[a-z]$/i.test(primaryKey)) primaryKey = primaryKey.toUpperCase();
    const mouseKey = /^mouse([45])$/i.exec(primaryKey);
    if (mouseKey) primaryKey = 'Mouse' + mouseKey[1];
    const functionKey = /^f(\d{1,2})$/i.exec(primaryKey);
    if (functionKey && Number(functionKey[1]) >= 1 && Number(functionKey[1]) <= 24) {
      primaryKey = 'F' + Number(functionKey[1]);
    }
  }

  const orderedModifiers = MODIFIER_ORDER.filter((modifier) => modifiers.has(modifier));
  if (!primaryKey) return parts.length === 1 ? orderedModifiers[0] || '' : '';
  return [...orderedModifiers, primaryKey].join('+');
}

function mergeHotkeys(defaults, saved) {
  return Object.fromEntries(Object.entries(defaults || {}).map(([action, accelerator]) => {
    const value = Object.hasOwn(saved || {}, action) && typeof saved[action] === 'string'
      ? saved[action]
      : accelerator;
    return [action, normalizeAccelerator(value)];
  }));
}

function prepareHotkeyUpdate(previous, patch) {
  const hotkeys = Object.fromEntries(Object.entries(previous || {}).map(([action, accelerator]) =>
    [action, normalizeAccelerator(accelerator)]));
  const rejected = [];
  for (const [action, accelerator] of Object.entries(patch || {})) {
    if (!Object.hasOwn(hotkeys, action)) continue;
    if (accelerator === '') {
      hotkeys[action] = '';
      continue;
    }
    const normalized = normalizeAccelerator(accelerator);
    if (!normalized || (['holdSpeed', 'holdSlow'].includes(action) && DOUBLE_PREFIX.test(normalized))) {
      rejected.push(action);
      continue;
    }
    hotkeys[action] = normalized;
  }
  if (hotkeys.holdSlow && hotkeys.holdSlow === hotkeys.holdSpeed) {
    for (const key of ['holdSpeed', 'holdSlow']) {
      if (hotkeys[key] === previous[key]) continue;
      hotkeys[key] = previous[key];
      rejected.push(key);
    }
  }
  return { hotkeys, rejected };
}

module.exports = { normalizeAccelerator, mergeHotkeys, prepareHotkeyUpdate, RMB_PART, RMB_SIDE_KEY, DOUBLE_PREFIX };

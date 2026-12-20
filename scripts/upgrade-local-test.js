'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { normalizeMarker } = require('../src/overlay/marker-style');
const { prepareSettings, backupSettings } = require('../src/settings-backup');
const { stepChord, mergeGamepadSettings } = require('../src/gamepad-config');

function load(file, names, globals) {
  const source = fs.readFileSync(path.join(__dirname, '../src', file), 'utf8').replaceAll('\r\n', '\n');
  const context = vm.createContext(globals);
  for (const name of names) {
    const start = source.indexOf('function ' + name + '(');
    assert.notEqual(start, -1, name);
    vm.runInContext(source.slice(start, source.indexOf('\n}', start) + 2), context);
  }
  return context;
}

test('备份按日期轮换，跳过损坏的快照，保留原件并恢复丢失的设置', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gifa-settings-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  const backups = path.join(dir, 'backups');
  assert.equal(prepareSettings(file), '');
  for (let i = 1; i <= 9; i++) {
    fs.writeFileSync(file, JSON.stringify({ bearing: {}, routeBookmarks: [i] }));
    assert.equal(backupSettings(file, new Date(2026, 10, i, 12)), true);
  }
  assert.equal(fs.readdirSync(backups).length, 7);
  fs.writeFileSync(path.join(backups, 'settings-2026-11-09.json'), '[]');
  fs.writeFileSync(file, '{invalid');
  assert.equal(backupSettings(file), false);
  assert.match(prepareSettings(file), /2026-11-08/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)).routeBookmarks, [8]);
  const parked = fs.readdirSync(backups).find(n => n.startsWith('damaged-'));
  assert.equal(fs.readFileSync(path.join(backups, parked), 'utf8'), '{invalid');
  fs.unlinkSync(file);
  assert.match(prepareSettings(file), /2026-11-08/);
});

test('外观设置校验颜色、边界和可选项', () => {
  assert.deepEqual(normalizeMarker({ arrow: 'bad', view: '#1177aa', smoothing: 'other', rate: 0, thickness: 1, opacity: 300 }),
    { arrow: '#ff2f2f', view: '#1177aa', smoothing: 'balanced', rate: 'auto', thickness: 65, opacity: 100 });
});

test('限制取样频率，暂停跳过相同画面，定心时不降频', () => {
  let now = 0, count = 0;
  const BEARING = { rate: 'auto', auto: {} };
  const ctx = load('webview-preload.js', ['bearingSampler'], { BEARING, performance: { now: () => now }, tickBearing: () => count++ });
  const video = { paused: false, currentTime: 0 };
  const sample = ctx.bearingSampler(video);
  const run = () => {
    count = 0;
    const start = now;
    for (let frame = 0; frame < 60; frame++) { now = start + frame * 1000 / 60; sample(); }
    now = start + 1000;
    return count;
  };
  assert.equal(run(), 30);
  BEARING.rate = 'economy';
  assert.equal(run(), 15);
  BEARING.mapReportedMissing = true;
  assert.equal(run(), 5);
  BEARING.storyHidden = true;
  assert.equal(run(), 3);
  BEARING.auto.active = true;
  assert.equal(run(), 60);
  BEARING.auto.active = false;
  BEARING.rate = 'full';
  assert.equal(run(), 60);
  video.paused = true;
  assert.equal(run(), 0);
  video.currentTime = 15;
  assert.equal(run(), 1);
});

test('手柄力度调整保留回中执行与摇杆映射', () => {
  const cfg = mergeGamepadSettings(undefined, { map: { e: 'seekFwd' }, disc: { radius: 148, x: -20 } });
  for (const [value, expected] of [[0.4, 'seekFwd'], [0.8, '']]) {
    const tuned = mergeGamepadSettings(cfg, { stick: { threshold: value } });
    assert.deepEqual(tuned.disc, cfg.disc);
    let result;
    for (const x of [0, 0.5, 0]) {
      const buttons = Array(11).fill(false);
      buttons[10] = true;
      result = stepChord(result?.state, { buttons, axes: [0, 0, x, 0] }, tuned);
    }
    assert.equal(result.fired, expected);
  }
});

test('游戏切出与恢复尊重纯方向和鼠标穿透，放置标记时可见', () => {
  const layer = () => ({ isDestroyed: () => false, setOpacity(n) { this.opacity = n; } });
  const win = { ...layer(), setIgnoreMouseEvents(on) { this.clickThrough = on; } };
  const arrow = layer();
  const context = load('main.js', ['applyWindowPresentation', 'setGameInactive'], {
    win, immersion: false, settings: { clickThrough: false }, effectiveOpacity: () => 0.8,
    notifyFloatState() {}, storyWindows: () => [['overlay', arrow]], overlayPlacing: false
  });
  context.setGameInactive(true);
  assert.equal(win.opacity, 0);
  assert.equal(win.clickThrough, true);
  assert.equal(arrow.opacity, 0);
  context.overlayPlacing = true;
  context.setGameInactive(true);
  assert.equal(arrow.opacity, 1);
  context.setGameInactive(false);
  assert.equal(win.opacity, 0.8);
  assert.equal(win.clickThrough, false);
  win.directionOnly = true;
  context.setGameInactive(true);
  context.setGameInactive(false);
  assert.equal(win.opacity, 0);
  assert.equal(win.clickThrough, true);
});

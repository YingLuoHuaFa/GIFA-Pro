'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const guest = fs.readFileSync(path.join(__dirname, '../src/webview-preload.js'), 'utf8');

function control(name, context) {
  const start = guest.indexOf('function ' + name + '(');
  assert.notEqual(start, -1);
  return vm.runInNewContext('(' + guest.slice(start, guest.indexOf('\n}', start) + 2) + ')', context);
}

test('暂停回退按时长选择，一次播放只回退一次，支持关闭和区间下限', () => {
  let now = 0;
  const resume = control('createResumeControl', { Date: { now: () => now } })();
  const media = { readyState: 4 };
  function run(ms, change, min = 0) {
    media.currentTime = 10;
    resume.handle('playing', media, 'P1');
    media.paused = true;
    resume.handle('pause', media, 'P1');
    now += ms;
    if (change === 'seek') resume.handle('seeking', media, 'P1');
    if (change === 'reload') resume.reset();
    media.paused = false;
    resume.handle('play', media, change === 'part' ? 'P2' : 'P1', min);
    resume.handle('play', media, 'P1');
    return media.currentTime;
  }
  resume.configure({ pauseRewind: 2, longPauseRewind: 5 });
  assert.equal(run(29999), 8);
  assert.equal(run(30000), 5);
  assert.equal(run(60000, null, 9), 9);
  for (const action of ['seek', 'part', 'reload']) assert.equal(run(5000, action), 10);
  resume.configure({ pauseRewind: 0, longPauseRewind: 0 });
  assert.equal(run(100), 10);
  assert.equal(run(90000), 10);
});

test('区间循环按播放倍率计时，暂停、拖出范围和切 P 不遗留定时器', () => {
  let key = 'one';
  let timer = null;
  const notices = [];
  const loop = control('createSectionLoop', {
    clearTimeout: () => { timer = null; },
    setTimeout: (callback, delay) => { timer = { callback, delay }; return 1; }
  })(() => key, point => notices.push(point));
  const media = { isConnected: true, currentTime: 10, duration: 90, readyState: 4, playbackRate: 2 };
  loop.mark(media);
  assert.equal(notices.at(-1).start, 10);
  media.currentTime = 10.2;
  loop.mark(media);
  assert.match(notices.at(-1).reason, /1 秒/);
  media.currentTime = 14;
  loop.mark(media);
  assert.equal(media.currentTime, 10);
  assert.equal(loop.lowerBound(), 10);
  assert.equal(timer.delay, 1990);
  media.currentTime = 14;
  timer.callback();
  assert.equal(media.currentTime, 10);
  media.paused = true;
  loop.update(media, 'pause');
  assert.equal(timer, null);
  media.paused = false;
  media.playbackRate = 0.5;
  loop.update(media, 'playing');
  assert.equal(timer.delay, 7990);
  media.currentTime = 24;
  loop.update(media, 'seeking');
  assert.equal(timer, null);
  assert.equal(loop.lowerBound(), 0);
  loop.mark(media);
  media.currentTime = 30;
  loop.mark(media);
  key = 'two';
  timer.callback();
  assert.equal(loop.lowerBound(), 0);
  assert.equal(timer, null);
  loop.mark(media);
  media.currentTime = 40;
  loop.mark(media);
  loop.mark(media);
  assert.equal(timer, null);
  assert.match(notices.at(-1).reason, /取消/);
});

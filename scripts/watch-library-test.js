'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { identifyVideo, upsertVideo, restoreLibrary, clearWatchHistory } = require('../src/watch-library');
const { startBrowserBridge } = require('../src/browser-bridge');
const first = 'BV1xx411c7mD';
const second = 'BV1GJ411x7h7';

test('识别分享文案、分 P，短链只跟随白名单内的跳转', async () => {
  assert.deepEqual(await identifyVideo(`【攻略】 https://www.bilibili.com/video/${first}/?p=4&share_source=copy`),
    { id: first, part: 4 });
  assert.deepEqual(await identifyVideo('av123'), { id: 'av123', part: 1 });
  const calls = [];
  const fetchUrl = async (url) => {
    calls.push(url.hostname);
    return { status: 302, headers: { get: () => 'https://other.example/video/' + first } };
  };
  assert.equal(await identifyVideo('https://b23.tv/example', fetchUrl), null);
  assert.deepEqual(calls, ['b23.tv']);
  assert.deepEqual(await identifyVideo('https://b23.tv/example', async () => ({
    status: 302, headers: { get: () => `https://www.bilibili.com/video/${first}/?p=5` }
  })), { id: first, part: 5 });
});

test('视频和分 P 的进度独立，移出清单仍保留历史，旧版最近视频可迁移', () => {
  const items = restoreLibrary([], { lastVideoId: first, lastPart: 2, lastTitle: '旧攻略', lastWatchedAt: 1 });
  upsertVideo(items, { id: first, part: 2, watchedAt: 2, seconds: 42, duration: 90, saved: true });
  upsertVideo(items, { id: second, part: 1, watchedAt: 3, seconds: 9, duration: 50 });
  upsertVideo(items, { id: first, part: 3, watchedAt: 4, seconds: 71, duration: 300 });
  upsertVideo(items, { id: first, part: 1, saved: false });
  const [a, b] = restoreLibrary(JSON.parse(JSON.stringify(items)));
  assert.equal(a.title, '旧攻略');
  assert.equal(a.saved, false);
  assert.equal(a.part, 3);
  assert.deepEqual(a.positions, { 2: { seconds: 42, duration: 90 }, 3: { seconds: 71, duration: 300 } });
  assert.equal(b.positions[1].seconds, 9);
});

test('旧版清单已有条目时，用最近观看补齐历史和分 P，清空后不会重新迁入', () => {
  const legacy = { lastVideoId: first, lastPart: 2, lastTitle: '旧攻略', lastWatchedAt: 50 };
  const library = restoreLibrary([{ id: first, title: '旧攻略', part: 1, saved: true }], legacy);
  assert.equal(library[0].inHistory, true);
  assert.equal(library[0].part, 2);
  upsertVideo(library, { id: first, part: 2, watchedAt: 50, seconds: 20, duration: 90 });
  upsertVideo(library, { id: second, part: 1, watchedAt: 30, inHistory: true });
  const restored = restoreLibrary(clearWatchHistory(library), { ...legacy, watchHistoryCleared: true });
  assert.equal(restored.length, 1);
  assert.equal(restored[0].inHistory, false);
  assert.equal(restored[0].saved, true);
  assert.equal(restored[0].positions[2].seconds, 20);
});

test('浏览器桥接需要令牌，正确转交是否加入清单，安装脚本可解析', async (t) => {
  const calls = [];
  const token = 'a'.repeat(64);
  const source = fs.readFileSync(path.join(__dirname, '../src/GIFA.user.js'), 'utf8');
  const bridge = await startBrowserBridge({
    port: 32180, token, source,
    push: async (input) => { calls.push(input); return { ok: true }; }
  });
  t.after(bridge.close);
  const install = await fetch(bridge.installUrl);
  assert.equal(install.status, 200);
  const script = await install.text();
  assert.ok(script.includes(token));
  assert.ok(!script.includes('GIFA_LOCAL_PAIRING'));
  assert.ok(script.includes('"endpoint":"http://127.0.0.1:32180"'));
  assert.ok(!source.includes(token));
  assert.match(script, /@updateURL\s+https:\/\/raw\.githubusercontent\.com\/YingLuoHuaFa\/GIFA-Pro\/current\/src\/GIFA\.user\.js/);
  assert.doesNotThrow(() => new vm.Script(script));
  const endpoint = new URL('/push', bridge.installUrl);
  const body = { url: `https://www.bilibili.com/video/${first}/?p=4`, save: false };
  const send = (key, input) => fetch(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GIFA-Token': key }, body: JSON.stringify(input)
  });
  assert.equal((await send('', body)).status, 403);
  assert.equal((await send(token, { ...body, save: 'false' })).status, 400);
  assert.equal((await send(token, body)).status, 200);
  assert.equal((await send(token, { ...body, save: true })).status, 200);
  assert.deepEqual(calls, [body, { ...body, save: true }]);
});

test('分类可折叠、移动、重命名和删除，历史与播放进度保留', () => {
  const { restoreLibraryCategories, editLibraryCategory } = require('../src/watch-library');
  const categories = restoreLibraryCategories();
  const list = [{ id: first, saved: true, watchedAt: 10, positions: { 1: { seconds: 42, duration: 90 } } }];
  assert.equal(editLibraryCategory(categories, list, { action: 'create', name: '地图攻略' }), true);
  assert.equal(editLibraryCategory(categories, list, { action: 'create', name: ' 地图攻略 ' }), false);
  const { id } = categories[1];
  assert.equal(editLibraryCategory(categories, list, { action: 'move', id, video: first }), true);
  assert.equal(editLibraryCategory(categories, list, { action: 'rename', id, name: '宝箱' }), true);
  assert.equal(editLibraryCategory(categories, list, { action: 'collapse', id, collapsed: true }), true);
  assert.equal(restoreLibraryCategories(JSON.parse(JSON.stringify(categories)))[1].collapsed, true);
  assert.equal(restoreLibrary(JSON.parse(JSON.stringify(list)))[0].categoryId, id);
  assert.equal(editLibraryCategory(categories, list, { action: 'remove', id }), true);
  assert.equal(list[0].categoryId, '');
  assert.equal(list[0].positions[1].seconds, 42);
  assert.equal(list[0].watchedAt, 10);
});

'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');
const { identifyVideo, upsertVideo, restoreLibrary, clearWatchHistory } = require('../src/watch-library');
const { startBrowserBridge } = require('../src/browser-bridge');
const { addBookmark, restoreBookmarks } = require('../src/route-bookmarks');
const { addCreator, restoreCreators, applyProfile } = require('../src/favorite-creators');
const first = 'BV1xx411c7mD';
const second = 'BV1GJ411x7h7';

test('昵称自动补全不覆盖备注，布局选择在重启后保留', () => {
  const list = restoreCreators();
  assert.deepEqual(list.map(item => item.layoutId), ['builtin', 'pangolin', 'hanqing', '']);
  list[0].layoutId = '';
  list[2].layoutId = 'my-layout';
  addCreator(list, '123');
  addCreator(list, '456', '自定义');
  const card = { mid: '123', name: '测试', face: 'http://i0.hdslb.com/bfs/face/test.jpg' };
  assert.equal(applyProfile(list[4], card), true);
  assert.equal(list[4].name, '测试');
  assert.equal(list[4].avatar, 'https://i0.hdslb.com/bfs/face/test.jpg');
  assert.equal(applyProfile(list[5], card), false);
  assert.equal(applyProfile(list[5], { ...card, mid: '456' }), true);
  assert.equal(list[5].name, '自定义');
  assert.deepEqual(restoreCreators(JSON.parse(JSON.stringify(list))), list);
});

test('书签按视频、分 P、秒数去重，保留备注与解决状态', () => {
  const list = [];
  const point = { video: first, seconds: 17.6, part: 3, duration: 77 };
  assert.equal(addBookmark(list, point, '视频'), true);
  list[0].note = '宝箱';
  list[0].done = true;
  assert.equal(addBookmark(list, point, '视频'), true);
  assert.equal(addBookmark(list, { ...point, part: 2 }, '视频'), true);
  assert.equal(addBookmark(list, { ...point, seconds: -1 }, '视频'), false);
  assert.equal(list.length, 2);
  assert.equal(list[1].seconds, 17);
  assert.deepEqual(restoreBookmarks([...list, list[1], null, { video: 'no' }]), list);
});

test('合集按分 P 计算总进度，置顶与分 P 标题可恢复', () => {
  const library = [];
  const item = upsertVideo(library, { id: first, part: 1, watchedAt: 100, duration: 100, seconds: 95,
    saved: true, ownerUid: '123', pageCount: 3, partTitles: ['开头', '宝箱', '结尾'], pinned: true });
  upsertVideo(library, { id: first, part: 2, watchedAt: 123, duration: 100, seconds: 50 });
  const source = fs.readFileSync(path.join(__dirname, '../src/console/console.js'), 'utf8');
  const stats = vm.runInNewContext('(' + source.match(/^function guideStats\(item\) \{[\s\S]*?^\}/m)[0] + ')');
  assert.deepEqual({ ...stats(item) }, { count: 3, watched: 1, percent: 50 });
  assert.deepEqual(restoreLibrary(library), library);
});

test('常用 UP 主按 UID 去重，保留自定义名称、长 UID 和空列表', () => {
  const list = restoreCreators();
  assert.deepEqual(list.map(item => item.uid), ['431073645', '484281260', '3546597013064142', '356433080']);
  assert.match(addCreator(list, 'https://space.bilibili.com/431073645/video'), /已在/);
  assert.equal(addCreator(list, ' https://m.bilibili.com/space/123?from=share ', ' 示例 '), '');
  assert.equal(addCreator(list, '9007199254740993'), '');
  assert.deepEqual(list.slice(-2).map(({ uid, name }) => ({ uid, name })), [
    { uid: '123', name: '示例' }, { uid: '9007199254740993', name: 'UID 9007199254740993' }
  ]);
  assert.deepEqual(restoreCreators(JSON.parse(JSON.stringify(list))), list);
  assert.deepEqual(restoreCreators([]), []);
  for (const bad of ['0', 'https://space.bilibili.com.example.com/123', 'file:///123', 'https://www.bilibili.com/video/BV123']) {
    assert.match(addCreator(list, bad), /请输入/);
  }
  assert.equal(list.length, 6);
});

test('只有启动器可以打开已保存的主页，移除后不可再打开', async () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
  const handler = source.match(/ipcMain\.handle\('library:creator',[\s\S]*?^  \}\);/m)[0];
  const opened = [];
  let invoke, saves = 0;
  vm.runInNewContext(handler, {
    ipcMain: { handle: (_, fn) => { invoke = fn; } },
    updateSender: event => event.console,
    shell: { openExternal: async url => opened.push(url) },
    settings: { favoriteCreators: [] }, addCreator, persist: () => saves++
  });
  const sender = { console: true };
  const command = { action: 'open', uid: '123' };
  invoke(sender, { action: 'add', input: 'https://space.bilibili.com/123/video?foo=bar' });
  assert.equal(await invoke({}, command), false);
  assert.equal(await invoke(sender, command), true);
  invoke(sender, { action: 'remove', uid: '123' });
  assert.equal(await invoke(sender, command), false);
  assert.deepEqual(opened, ['https://space.bilibili.com/123']);
  assert.equal(saves, 2);
});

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

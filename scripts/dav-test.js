'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { EventEmitter, once } = require('node:events');
const { createSync } = require('../src/dav-sync');
const { credentials, DEFAULT_SERVER } = require('../src/dav-client');
const { watchData, mergeWatch, applyWatch, exportPreferences, importPreferences } = require('../src/dav-data');
const { loginBackup, loginRestore } = require('../src/dav-login');
const { upsertVideo } = require('../src/watch-library');
const { restoreCreators } = require('../src/favorite-creators');

const defaults = { volume: 100, bearing: {}, gamepad: {}, hotkeys: {}, lastTitle: '',
  watchLibrary: [], favoriteCreators: [], watchClipboardLinks: false, autoCheckUpdates: false };
const empty = () => ({ ...defaults, volume: 55, watchLibrary: [], routeBookmarks: [],
  libraryCategories: [{ id: '', name: '未分类', collapsed: false }], favoriteCreators: restoreCreators() });
function video(s, id = 'av123', seconds = 20, part = 1, watchedAt = 100) {
  return upsertVideo(s.watchLibrary, { id, saved: true, title: '测试攻略', watchedAt, inHistory: true,
    part, seconds, duration: 100 });
}
const fakeStorage = { isEncryptionAvailable: () => true,
  encryptString: text => Buffer.from(text).reverse(), decryptString: buf => Buffer.from(buf).reverse().toString() };

async function mock(t) {
  const files = new Map(), requests = [];
  const state = { offline: false, conflict: false };
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks).toString();
    const name = req.url.split('/').pop();
    requests.push({ method: req.method, name, body });
    const send = (code, text = '') => { res.statusCode = code; res.end(text); };
    if (state.offline) return send(503);
    if (req.headers.authorization !== 'Basic ' + Buffer.from('demo:abc-123').toString('base64')) return send(401);
    if (req.method === 'PROPFIND') return send(207, '<multistatus/>');
    if (req.method === 'MKCOL') return send(405);
    if (!req.url.startsWith('/dav/GIFA-Pro/')) return send(404);
    const old = files.get(name);
    if (req.method === 'GET') {
      if (!old) return send(404);
      res.setHeader('ETag', old.tag);
      return send(200, old.text);
    }
    if (req.method === 'PUT') {
      if (state.conflict) { state.conflict = false; return send(412); }
      if (old ? req.headers['if-match'] !== old.tag : req.headers['if-none-match'] !== '*') return send(412);
      files.set(name, { text: body, tag: '"' + requests.length + '"' });
      return send(201);
    }
    send(405);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const login = { server: 'http://127.0.0.1:' + server.address().port + '/dav', user: 'demo', password: 'abc-123', enabled: true };
  async function device() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gifa-webdav-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const device = { s: empty(), dir, confirms: true };
    device.start = () => createSync({ dir, safeStorage: fakeStorage, defaults,
      settings: () => device.s, applyWatch: data => applyWatch(device.s, data),
      canRestore: () => true, confirm: () => device.confirms, restore: next => { device.s = next; } });
    device.api = device.start();
    const result = await device.api.execute('save', login);
    assert.equal(result.ok, true, result.message);
    return device;
  }
  return { requests, files, state, login, device };
}

test('默认坚果云，拒绝不安全的服务器和跨地址复用应用密码', () => {
  assert.equal(DEFAULT_SERVER, 'https://dav.jianguoyun.com/dav/');
  const old = credentials({ server: DEFAULT_SERVER, user: 'x', password: 'private' });
  for (const server of ['http://example.com/', 'https://x:y@example.com/', 'https://example.com/?key=x', 'file:///tmp/']) {
    assert.throws(() => credentials({ server, user: 'x', password: 'password' }));
  }
  assert.throws(() => credentials({ server: 'https://other.example', user: 'x' }, old));
  assert.throws(() => credentials({ server: DEFAULT_SERVER, user: 'someone' }, old));
});

test('首次启动不上传，退出只写一次观看数据，第二台机器自动拉取进度、分类、书签和 UP 主', async t => {
  const { files, requests, device } = await mock(t);
  const a = await device();
  video(a.s, 'av123', 42, 3).categoryId = 'cat';
  a.s.libraryCategories.push({ id: 'cat', name: '宝箱', collapsed: true });
  a.s.routeBookmarks.push({ id: 'mark', video: 'av123', part: 3, seconds: 21, note: '回看', title: '攻略', done: false });
  a.s.favoriteCreators.push({ uid: '123', name: '测试', customName: true, layoutId: 'private-layout' });
  assert.equal((await a.api.startup()).ok, true);
  assert.equal(files.size, 0);
  assert.equal(JSON.stringify(a.api.status()).includes('abc-123'), false);
  const app = new EventEmitter();
  app.quit = () => app.emit('done');
  a.api.installExit(app);
  const done = once(app, 'done');
  let prevented = 0;
  app.emit('will-quit', { preventDefault() { prevented++; } });
  app.emit('will-quit', { preventDefault() { prevented++; } });
  await done;
  assert.equal(prevented, 2);
  assert.equal(requests.filter(r => r.method === 'PUT').length, 1);
  assert.deepEqual([...files.keys()], ['watch-v1.json']);
  assert.doesNotMatch(files.get('watch-v1.json').text, /abc-123|volume|private-layout|cookie|hotkeys|layoutId|gamepad|markerStyle/i);
  const b = await device();
  b.s.volume = 77;
  const restart = b.start();
  assert.equal((await restart.startup()).ok, true);
  assert.equal(b.s.lastPart, 3);
  assert.equal(b.s.watchLibrary[0].positions[3].seconds, 42);
  assert.equal(b.s.routeBookmarks[0].note, '回看');
  assert.equal(b.s.libraryCategories[1].name, '宝箱');
  assert.equal(b.s.favoriteCreators.at(-1).name, '测试');
  assert.equal(b.s.volume, 77);
  assert.equal(requests.filter(r => r.method === 'PUT').length, 1);
});

test('两端修改不同分 P、清空历史、取消收藏、移除书签和冲突重试', async t => {
  const { device, state } = await mock(t);
  const a = await device(), b = await device();
  video(a.s);
  a.s.routeBookmarks.push({ id: 'mark', video: 'av123', part: 1, seconds: 15, title: 't' });
  await a.api.execute('sync');
  await b.api.startup();
  video(a.s, 'av123', 51, 2, 200);
  a.s.watchLibrary[0].saved = false;
  a.s.routeBookmarks = [];
  await a.api.execute('exit');
  video(b.s, 'av123', 7, 1, 300);
  state.conflict = true;
  assert.equal((await b.api.execute('sync')).ok, true);
  assert.equal(b.s.watchLibrary[0].saved, false);
  assert.equal(b.s.watchLibrary[0].positions[2].seconds, 51);
  assert.equal(b.s.watchLibrary[0].positions[1].seconds, 7);
  assert.deepEqual(b.s.routeBookmarks, []);
  b.s.watchLibrary = [];
  await b.api.execute('exit');
  await a.api.startup();
  assert.equal(a.s.watchLibrary.length, 0);
  assert.equal(a.s.lastText, '');
});

test('损坏、断网、认证失败不清空本地，禁用后不自动联网，移除连接不删除网盘文件', async t => {
  const { files, state, requests, device, login } = await mock(t);
  const a = await device();
  video(a.s);
  const saved = structuredClone(a.s);
  assert.equal((await a.api.execute('test', { ...login, password: 'wrong' })).ok, false);
  state.offline = true;
  assert.equal((await a.api.execute('exit')).ok, false);
  assert.deepEqual(a.s, saved);
  state.offline = false;
  assert.equal((await a.api.execute('exit')).ok, true);
  const f = files.get('watch-v1.json');
  f.text = '{broken';
  const prev = structuredClone(a.s);
  assert.equal((await a.api.startup()).ok, false);
  assert.equal((await a.api.execute('exit')).ok, false);
  assert.equal(f.text, '{broken');
  assert.deepEqual(a.s, prev);
  await a.api.execute('auto', { enabled: false });
  const length = requests.length;
  await a.start().startup();
  assert.equal(requests.length, length);
  await a.api.execute('forget');
  assert.equal(a.start().status().configured, false);
  assert.equal(files.size, 1);
});

test('手动设置备份、取消、恢复均不改变观看数据或 WebDAV 密码', async t => {
  const { files, device } = await mock(t);
  const a = await device(), b = await device();
  video(a.s);
  video(b.s, 'av55');
  a.s.volume = 72;
  a.s.bearing = { radius: 110 };
  a.s.markerStyle = { arrow: '#118811' };
  a.s.webdavPassword = 'never-export';
  assert.equal((await a.api.execute('settings-push')).ok, true);
  assert.doesNotMatch(files.get('settings-v1.json').text, /av123|never-export|watchLibrary|abc-123/);
  b.confirms = false;
  await b.api.execute('settings-pull');
  assert.equal(b.s.volume, 55);
  b.confirms = true;
  assert.equal((await b.api.execute('settings-pull')).ok, true);
  assert.equal(b.s.volume, 72);
  assert.equal(b.s.watchLibrary[0].id, 'av55');
  assert.equal(b.s.markerStyle.arrow, '#118811');
  assert.equal(files.size, 1);
  const data = exportPreferences(a.s, defaults);
  data.values.watchLibrary = [];
  assert.throws(() => importPreferences(b.s, data, defaults));
});

test('分类重名合并，清单保持归类，覆盖布局的只有手动设置', () => {
  const a = empty(), b = empty();
  a.libraryCategories.push({ id: 'x', name: '宝箱' });
  b.libraryCategories.push({ id: 'y', name: '宝箱' });
  video(b, 'av123').categoryId = 'y';
  const merged = mergeWatch(null, watchData(a), watchData(b));
  assert.equal(merged.libraryCategories.length, 2);
  assert.equal(merged.watchLibrary[0].categoryId, 'x');
});

test('模拟 GIFA 会话，密文不含登录值，错误口令和无效登录均保留原会话', async () => {
  const pass = 'fake encrypted passphrase';
  const item = value => ({ name: 'SESSDATA', domain: '.bilibili.com', path: '/', value, expirationDate: Date.now() / 1000 + 3600 });
  let items = [item('test-session-only')];
  const mockSession = { cookies: { get: async () => [...items], set: async c => items.push(c),
    remove: async (_, name) => { items = items.filter(c => c.name !== name); }, flushStore: async () => {} } };
  const nav = { mid: 11, ok: true, loggedIn: true };
  const box = await loginBackup(mockSession, nav, pass);
  assert.doesNotMatch(JSON.stringify(box), /test-session-only|SESSDATA|fake encrypted/);
  items = [item('before')];
  await assert.rejects(loginRestore(mockSession, async () => nav, box, 'wrong password'));
  assert.equal(items[0].value, 'before');
  await assert.rejects(loginRestore(mockSession, async () => ({ loggedIn: false }), box, pass));
  assert.equal(items[0].value, 'before');
  await loginRestore(mockSession, async () => nav, box, pass);
  assert.equal(items[0].value, 'test-session-only');
});

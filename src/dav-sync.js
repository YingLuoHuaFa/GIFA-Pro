'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { randomUUID, createHash } = require('node:crypto');
const { createClient, credentials, DEFAULT_SERVER } = require('./dav-client');
const { validateWatch, watchData, mergeWatch, exportPreferences, importPreferences } = require('./dav-data');
const { checkPassphrase, loginBackup, loginRestore } = require('./dav-login');

function replaceFile(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, data, { flag: 'wx', flush: true, mode: 0o600 });
    fs.renameSync(temp, file);
  } finally {
    try { fs.unlinkSync(temp); } catch {}
  }
}

function createSync(host) {
  const file = path.join(host.dir, 'webdav.bin');
  const stateFile = path.join(host.dir, 'webdav-state.json');
  let config = null;
  let state = {};
  let busy = null;
  let locked = false;
  const storage = host.safeStorage;
  const scope = () => createHash('sha256').update(JSON.stringify([config.server, config.user])).digest('hex');
  if (fs.existsSync(file)) {
    try {
      const stored = JSON.parse(storage.decryptString(fs.readFileSync(file)));
      config = credentials(stored);
    } catch { locked = true; }
  }
  if (config && fs.existsSync(stateFile)) {
    try {
      const saved = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (saved.scope === scope()) {
        if (saved.base) saved.base = validateWatch(saved.base);
        state = saved;
      }
    } catch { state = { error: '上次同步记录损坏，将按首次同步合并' }; }
  }
  function saveState() {
    if (config) replaceFile(stateFile, JSON.stringify({ ...state, scope: scope() }));
  }

  function status() {
    return { server: config?.server || DEFAULT_SERVER, user: config?.user || '',
      configured: !!config, enabled: config ? config.enabled : true,
      pulled: state.pulled || 0, pushed: state.pushed || 0, lastMessage: state.message || '',
      error: locked ? '无法解锁本机凭据，请重新输入账号和应用密码' : state.error || '' };
  }

  async function syncWatch(client, write) {
    for (let retry = 0; retry < 2; retry++) {
      const cloud = await client.get('watch');
      if (!cloud && !write) return '云端还没有观看记录，首次退出时将创建备份';
      const remote = cloud ? validateWatch(cloud.data) : null;
      const local = watchData(host.settings());
      const merged = mergeWatch(state.base, local, remote);
      if (write) {
        try { await client.put('watch', merged, cloud); }
        catch (err) {
          if (!retry && err.status === 412) continue;
          throw err;
        }
      }
      // PUT 期间可能仍有播放进度和界面操作，不能用请求发出前的快照覆盖。
      const latest = write ? mergeWatch(local, watchData(host.settings()), merged) : merged;
      host.applyWatch(latest);
      state.base = write ? merged : remote;
      if (cloud) state.pulled = Date.now();
      if (write) state.pushed = Date.now();
      return (write ? '观看数据已合并并备份' : '已合并云端观看数据') +
        ' · 清单 ' + latest.watchLibrary.filter(x => x.saved).length + ' 条 · 书签 ' + latest.routeBookmarks.length + ' 条';
    }
  }

  async function manual(client, action, input) {
    const kind = action.startsWith('login-') ? 'login' : 'settings';
    const upload = action.endsWith('-push');
    if (kind === 'login') checkPassphrase(input.passphrase, config);
    if (!host.canRestore(kind, upload)) throw new Error('请先关闭跟跑浮窗和登录窗口，再进行此操作');
    const previous = await client.get(kind);
    if (!previous && !upload) throw new Error('云端还没有这项备份');
    const ok = await host.confirm({ kind, upload, server: config.server, user: config.user, time: previous?.time });
    if (!ok) return '已取消，数据未更改';
    if (!host.canRestore(kind, upload)) throw new Error('请先关闭跟跑浮窗和登录窗口');
    // 原生确认框停留的时间不占用后续上传的网络超时。
    if (kind === 'login') {
      const session = host.biliSession();
      if (upload) {
        const box = await loginBackup(session, await host.fetchNav(), input.passphrase);
        await createClient(config, AbortSignal.timeout(10000)).put(kind, box, previous);
        return 'B 站登录状态已加密备份';
      }
      const nav = await loginRestore(session, host.fetchNav, previous.data, input.passphrase);
      host.onLogin(nav);
      return 'B 站登录状态已恢复并验证';
    }
    if (upload) {
      const values = exportPreferences(host.settings(), host.defaults);
      await createClient(config, AbortSignal.timeout(10000)).put(kind, values, previous);
      return '软件设置已单独备份';
    }
    host.restore(importPreferences(host.settings(), previous.data, host.defaults));
    return '软件设置已恢复，即将重启 GIFA';
  }

  async function run(action, input) {
    if (action === 'forget') {
      if (fs.existsSync(file)) fs.unlinkSync(file);
      config = null;
      locked = false;
      state = {};
      if (fs.existsSync(stateFile)) fs.unlinkSync(stateFile);
      return '已移除本机连接，云端文件不受影响';
    }
    if (action === 'test' || action === 'save') {
      const next = credentials(input, config);
      await createClient(next, AbortSignal.timeout(8000)).test();
      if (action === 'test') return 'WebDAV 连接成功，账号可访问该目录';
      if (!storage.isEncryptionAvailable()) throw new Error('系统凭据保护不可用，未保存密码');
      const switched = next.server !== config?.server || next.user !== config?.user;
      replaceFile(file, storage.encryptString(JSON.stringify(next)));
      config = next;
      locked = false;
      if (switched) state = {};
      return config.enabled ? '已保存，下次启动和退出时自动同步观看数据' : '已保存，仅手动同步';
    }
    if (!config) throw new Error('请先保存 WebDAV 连接');
    if (action === 'auto') {
      const next = { ...config, enabled: input.enabled === true };
      replaceFile(file, storage.encryptString(JSON.stringify(next)));
      config = next;
      return config.enabled ? '已开启启动和退出自动同步' : '自动同步已关闭';
    }
    const client = createClient(config, AbortSignal.timeout(action === 'start' ? 4500 : 10000));
    if (['start', 'exit', 'sync'].includes(action)) return syncWatch(client, action !== 'start');
    if (['settings-push', 'settings-pull', 'login-push', 'login-pull'].includes(action))
      return manual(client, action, input);
    throw new Error('未知的同步操作');
  }

  async function execute(action, input = {}) {
    if (action === 'status') return { ok: true, status: status() };
    if (busy) return { ok: false, message: '已有同步操作正在执行', status: status() };
    busy = run(action, input);
    try {
      const message = await busy;
      if (!['test', 'forget'].includes(action)) {
        state.message = message;
        if (action === 'sync' || action === 'exit') state.pending = false;
        state.error = state.pending ? '上次退出备份失败，本地变更仍待上传。可点击「立即同步」重试。' : '';
        saveState();
      }
      return { ok: true, message, status: status() };
    } catch (err) {
      const message = /[\u4e00-\u9fff]/.test(err.message) && !err.code ? err.message : '同步失败，请检查本机数据目录和连接配置';
      if (action === 'start' || action === 'exit' || action === 'sync') {
        state.error = message;
        if (action !== 'start') state.pending = true;
        try { saveState(); } catch {}
      }
      return { ok: false, message, status: status() };
    } finally { busy = null; }
  }

  async function startup() {
    if (!config?.enabled) return;
    const result = await execute('start');
    if (result.ok && state.pending) return { ...result, ok: false, message: state.error };
    return result;
  }

  function installExit(app) {
    let waiting = false, finished = false;
    app.prependListener('will-quit', event => {
      if (finished || !config?.enabled) return;
      event.preventDefault();
      if (waiting) return;
      waiting = true;
      // 退出时窗口已经关闭，最多等待一次网络超时，断网不阻止退出。
      const finish = () => {
        if (finished) return;
        finished = true;
        clearTimeout(deadline);
        app.quit();
      };
      const deadline = setTimeout(finish, 12500);
      const pending = busy;
      Promise.resolve(pending).catch(() => {}).then(() => execute('exit')).finally(finish);
    });
  }

  return { status, execute, startup, installExit };
}

module.exports = { createSync, replaceFile };

'use strict';

const DEFAULT_SERVER = 'https://dav.jianguoyun.com/dav/';
const LIMIT = 12 * 1024 * 1024;
const names = { watch: 'watch-v1.json', settings: 'settings-v1.json', login: 'login-v1.json' };

function normalizeServer(value) {
  let url;
  try { url = new URL(String(value || '').trim()); }
  catch { throw new Error('请输入完整的 WebDAV 地址'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback))
    throw new Error('请使用 HTTPS 地址，只有本机回环地址允许 HTTP');
  if (url.username || url.password || url.search || url.hash)
    throw new Error('地址中不能包含账号、密码、查询参数或锚点');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url.href;
}

function credentials(input, previous) {
  const server = normalizeServer(input.server);
  const user = typeof input.user === 'string' ? input.user.trim() : '';
  if (!user || user.length > 320 || /[:\r\n]/.test(user)) throw new Error('请填写有效的 WebDAV 账号');
  const unchanged = server === previous?.server && user === previous.user;
  // 改地址或账号时不复用原密码，避免误发给其他服务器。
  const password = input.password || (unchanged && previous.password);
  if (typeof password !== 'string' || !password.length || password.length > 2048)
    throw new Error('请填写应用密码，修改账号或地址后需要重新输入');
  return { server, user, password, enabled: input.enabled === true };
}

function errorFor(status) {
  if (status === 401 || status === 403) return '账号、应用密码或文件夹权限不正确';
  if (status === 404 || status === 409) return '找不到目录，请检查 WebDAV 地址和写入权限';
  if (status === 412 || status === 423) return '另一台设备正在更新备份，请稍后重试';
  if (status === 429) return '服务器限制了请求频率，请稍后再试';
  if (status === 507) return '网盘空间不足';
  if (status >= 300 && status < 400) return '服务器要求重定向，请直接填写最终的 WebDAV 地址';
  return 'WebDAV 请求失败（HTTP ' + status + '）';
}

async function readBody(response) {
  const chunks = [];
  let length = 0;
  for await (const piece of response.body) {
    length += piece.length;
    if (length > LIMIT) throw new Error('云端文件超过 12 MB，已停止读取');
    chunks.push(piece);
  }
  return Buffer.concat(chunks).toString('utf8');
}

function createClient(config, signal) {
  const base = normalizeServer(config.server);
  const headers = { Authorization: 'Basic ' + Buffer.from(config.user + ':' + config.password).toString('base64') };
  async function request(method, suffix, extra = {}, body, accept = []) {
    let response;
    try {
      response = await fetch(base + suffix, {
        method, headers: { ...headers, ...extra }, body, redirect: 'manual', signal,
        cache: 'no-store'
      });
      if (method !== 'GET' || !response.ok) await response.body?.cancel();
    } catch {
      throw new Error(signal.aborted ? '连接超时，已保留本地数据' : '连接失败，请检查网络、证书和服务器地址');
    }
    if (!response.ok && !accept.includes(response.status)) {
      const error = new Error(errorFor(response.status));
      error.status = response.status;
      throw error;
    }
    return response;
  }

  async function test() {
    const res = await request('PROPFIND', '', { Depth: '0', 'Content-Type': 'application/xml; charset=utf-8' },
      '<?xml version="1.0" encoding="utf-8"?><d:propfind xmlns:d="DAV:"><d:prop><d:resourcetype/></d:prop></d:propfind>');
    if (res.status !== 207) throw new Error('未收到 WebDAV 目录响应，请检查服务器地址');
  }

  async function get(kind) {
    const res = await request('GET', 'GIFA-Pro/' + names[kind], {}, undefined, [404]);
    if (res.status === 404) return null;
    let raw;
    try { raw = await readBody(res); }
    catch (err) { throw new Error(err.message.includes('12 MB') ? err.message : '下载中断，请重试'); }
    let doc;
    try { doc = JSON.parse(raw); } catch { throw new Error('云端文件损坏或不是 GIFA 备份'); }
    if (doc?.format !== 'GIFA/1' || doc.kind !== kind || !Number.isFinite(doc.time) || !doc.data)
      throw new Error('云端备份类型或版本不匹配，未覆盖任何数据');
    return { ...doc, tag: res.headers.get('etag'), modified: res.headers.get('last-modified') };
  }

  async function put(kind, data, previous) {
    const text = JSON.stringify({ format: 'GIFA/1', kind, time: Date.now(), data });
    if (Buffer.byteLength(text) > LIMIT) throw new Error('备份超过 12 MB，未上传');
    if (!previous) await request('MKCOL', 'GIFA-Pro/', {}, undefined, [405]);
    const guard = {};
    if (!previous) guard['If-None-Match'] = '*';
    else if (previous.tag && !previous.tag.startsWith('W/')) guard['If-Match'] = previous.tag;
    else if (previous.modified) guard['If-Unmodified-Since'] = previous.modified;
    else {
      const check = await get(kind);
      if (!check || check.time !== previous.time || JSON.stringify(check.data) !== JSON.stringify(previous.data))
        throw Object.assign(new Error(errorFor(412)), { status: 412 });
    }
    await request('PUT', 'GIFA-Pro/' + names[kind], { ...guard, 'Content-Type': 'application/json; charset=utf-8' }, text);
  }

  return { get, put, test };
}

module.exports = { createClient, credentials, DEFAULT_SERVER };

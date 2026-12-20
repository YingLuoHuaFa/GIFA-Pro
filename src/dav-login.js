'use strict';

// 仅在用户单独授权的手动操作中使用 GIFA 的 B 站分区。口令只存在于这次操作中。
const { randomBytes, createCipheriv, createDecipheriv, scrypt } = require('node:crypto');
const derive = require('node:util').promisify(scrypt);
const context = Buffer.from('GIFA/1:manual-bili-session');
const allowed = new Set(['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid']);

function checkPassphrase(passphrase, config) {
  if (typeof passphrase !== 'string' || passphrase.trim().length < 12 || passphrase.length > 256)
    throw new Error('请使用至少 12 位的独立加密口令');
  if (passphrase === config.password) throw new Error('加密口令不能与 WebDAV 应用密码相同');
}

async function keyFor(passphrase, salt) {
  return derive(passphrase, salt, 32, { N: 65536, r: 8, p: 1, maxmem: 96 * 1024 * 1024 });
}

async function seal(value, passphrase) {
  const salt = randomBytes(16), iv = randomBytes(12);
  const key = await keyFor(passphrase, salt);
  try {
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(context);
    const data = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
    return { salt: salt.toString('base64'), iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'), sealed: data.toString('base64') };
  } finally { key.fill(0); }
}

async function open(box, passphrase) {
  try {
    const unpack = (value, length) => {
      if (typeof value !== 'string' || value.length > 65536) throw new Error();
      const bytes = Buffer.from(value, 'base64');
      if (length && bytes.length !== length) throw new Error();
      return bytes;
    };
    const salt = unpack(box.salt, 16), iv = unpack(box.iv, 12);
    const tag = unpack(box.tag, 16), ciphertext = unpack(box.sealed);
    const key = await keyFor(passphrase, salt);
    try {
      const cipher = createDecipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(context);
      cipher.setAuthTag(tag);
      return JSON.parse(Buffer.concat([cipher.update(ciphertext), cipher.final()]).toString('utf8'));
    } finally { key.fill(0); }
  } catch { throw new Error('加密口令不正确或登录备份已损坏'); }
}

function valid(entry) {
  return entry && allowed.has(entry.name) && entry.domain === '.bilibili.com' && entry.path === '/' &&
    typeof entry.value === 'string' && entry.value.length > 0 && entry.value.length <= 4096 &&
    Number.isFinite(entry.expirationDate) && entry.expirationDate > Date.now() / 1000;
}

async function loginBackup(session, nav, passphrase) {
  if (!nav?.ok || !nav.loggedIn || !nav.mid) throw new Error('请先在 GIFA 内登录 B 站');
  const items = (await session.cookies.get({ url: 'https://www.bilibili.com/' })).filter(valid);
  if (!items.some(c => c.name === 'SESSDATA')) throw new Error('当前登录状态不可备份，请重新登录');
  return seal({ mid: String(nav.mid), items }, passphrase);
}

async function loginRestore(session, checkLogin, box, passphrase) {
  const data = await open(box, passphrase);
  const items = data?.items;
  if (!Array.isArray(items) || items.length > allowed.size || !items.some(x => valid(x) && x.name === 'SESSDATA') ||
      !/^[1-9][0-9]{0,18}$/.test(data.mid)) throw new Error('登录状态已过期或无效，请在 GIFA 内重新登录');
  const url = 'https://www.bilibili.com/';
  const store = session.cookies;
  const prior = (await store.get({ url })).filter(c => allowed.has(c.name) && c.domain === '.bilibili.com' && c.path === '/');
  async function replace(current, next) {
    for (const item of current) await store.remove(url, item.name);
    for (const c of next) {
      await store.set({ url, name: c.name, value: c.value, domain: '.bilibili.com', path: '/',
        secure: true, httpOnly: c.name === 'SESSDATA' || !!c.httpOnly,
        ...(Number.isFinite(c.expirationDate) ? { expirationDate: c.expirationDate } : {}) });
    }
    await store.flushStore();
  }
  const next = items.filter(valid);
  try {
    await replace(prior, next);
    const nav = await checkLogin();
    if (!nav?.loggedIn || String(nav.mid) !== data.mid) throw new Error();
    return nav;
  } catch {
    try { await replace(next, prior); }
    catch { throw new Error('登录恢复失败，请在 GIFA 内重新登录'); }
    throw new Error('B 站未确认本次登录，已回退。请检查网络或重新扫码登录');
  }
}

module.exports = { checkPassphrase, loginBackup, loginRestore };

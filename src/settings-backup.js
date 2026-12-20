'use strict';

const fs = require('node:fs');
const path = require('node:path');

function readSettings(file) {
  try {
    const contents = fs.readFileSync(file, 'utf8');
    const value = JSON.parse(contents);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const objects = ['bearing', 'bounds', 'hotkeys', 'gamepad'];
    const lists = ['watchLibrary', 'routeBookmarks', 'favoriteCreators', 'libraryCategories'];
    if (objects.some(k => k in value && (!value[k] || typeof value[k] !== 'object' || Array.isArray(value[k])))) return null;
    if (lists.some(k => k in value && !Array.isArray(value[k]))) return null;
    if ([...objects, ...lists].some(k => k in value)) return contents;
  } catch (err) {
    if (!(err instanceof SyntaxError) && err.code !== 'ENOENT') throw err;
  }
  return null;
}

function snapshots(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).filter(name => /^settings-\d{4}-\d\d-\d\d\.json$/.test(name)).sort().reverse();
}

function atomicWrite(file, contents) {
  const tmp = fs.mkdtempSync(path.join(path.dirname(file), '.backup-'));
  const pending = path.join(tmp, 'settings.json');
  try {
    fs.writeFileSync(pending, contents, { flag: 'wx', flush: true });
    fs.renameSync(pending, file);
  } finally {
    try { fs.unlinkSync(pending); } catch {}
    try { fs.rmdirSync(tmp); } catch {}
  }
}

// 每个本地日期一个快照，只轮换自己创建的文件。备份不包含浏览器会话。
function backupSettings(file, now = new Date()) {
  const contents = readSettings(file);
  if (!contents) return false;
  const dir = path.join(path.dirname(file), 'backups');
  fs.mkdirSync(dir, { recursive: true });
  const day = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const target = path.join(dir, 'settings-' + day + '.json');
  if (readSettings(target) !== contents) atomicWrite(target, contents);
  for (const name of snapshots(dir).slice(7)) fs.unlinkSync(path.join(dir, name));
  return true;
}

function prepareSettings(file) {
  try {
    if (readSettings(file)) {
      backupSettings(file);
      return '';
    }
    const dir = path.join(path.dirname(file), 'backups');
    for (const name of snapshots(dir)) {
      const contents = readSettings(path.join(dir, name));
      if (!contents) continue;
      if (fs.existsSync(file)) fs.copyFileSync(file, path.join(dir, 'damaged-' + Date.now() + '.json'), fs.constants.COPYFILE_EXCL);
      atomicWrite(file, contents);
      return '已从 ' + name.slice(9, 19) + ' 的备份恢复设置和跟跑记录';
    }
    if (fs.existsSync(file)) {
      fs.mkdirSync(dir, { recursive: true });
      fs.copyFileSync(file, path.join(dir, 'damaged-' + Date.now() + '.json'), fs.constants.COPYFILE_EXCL);
      return '设置文件异常，已在 backups 目录保留原文件';
    }
  } catch (err) {
    console.warn('[settings] 备份或恢复失败', err.message);
    return '无法备份或恢复设置，请检查数据目录权限和剩余空间';
  }
  return '';
}

module.exports = { backupSettings, prepareSettings };

'use strict';

const { isDeepStrictEqual: same } = require('node:util');
const { restoreLibrary, restoreLibraryCategories, normalizedId } = require('./watch-library');
const { restoreBookmarks } = require('./route-bookmarks');
const { restoreCreators } = require('./favorite-creators');

const lists = ['watchLibrary', 'libraryCategories', 'routeBookmarks', 'favoriteCreators'];
function watchData(s) {
  return {
    watchLibrary: restoreLibrary(s.watchLibrary),
    libraryCategories: restoreLibraryCategories(s.libraryCategories),
    routeBookmarks: restoreBookmarks(s.routeBookmarks),
    // 只共享 UP 主列表。头像缓存和布局关联不属于观看记录。
    favoriteCreators: restoreCreators(s.favoriteCreators || []).map(({uid, name, customName}) =>
      ({ uid, name, customName: !!customName }))
  };
}

function validateWatch(data) {
  const invalid = () => { throw new Error('云端观看记录格式异常，未覆盖本地和云端数据'); };
  if (!data || lists.some(key => !Array.isArray(data[key]) || data[key].length > 10000)) invalid();
  for (const row of data.watchLibrary) {
    if (!normalizedId(row?.id) || typeof row.saved !== 'boolean' || typeof row.inHistory !== 'boolean' ||
        !Number.isFinite(row.watchedAt) || !row.positions || typeof row.positions !== 'object' ||
        Array.isArray(row.positions) || !Number.isSafeInteger(row.part) || row.part <= 0 || row.part > 100000 ||
        Object.keys(row.positions).length > 100000 ||
        (row.pageCount != null && (!Number.isSafeInteger(row.pageCount) || row.pageCount > 100000))) invalid();
  }
  if (!data.libraryCategories.some(g => g?.id === '') || data.libraryCategories.some(g =>
    !g || typeof g.id !== 'string' || g.id.length > 128 || typeof g.name !== 'string')) invalid();
  const clean = watchData(data);
  if (lists.some(key => clean[key].length !== data[key].length)) invalid();
  clean.watchLibrary.forEach((row, i) => {
    if (Object.keys(row.positions).length !== Object.keys(data.watchLibrary[i].positions).length) invalid();
    if (row.cover && !/^https:\/\/[a-z0-9-]+\.(hdslb|biliimg)\.com\//i.test(row.cover)) delete row.cover;
  });
  return clean;
}

// 基线始终是上次成功读取或写入的云端版本。离线期间的本地修改不会被当作已上传。
function mergeRows(base, local, remote, key, combine) {
  const index = rows => new Map(rows.map(row => [row[key], row]));
  const before = index(base);
  const here = index(local);
  const there = index(remote);
  const rows = [];
  for (const id of new Set([...here.keys(), ...there.keys()])) {
    const b = before.get(id), l = here.get(id), r = there.get(id);
    if (!l || !r) {
      // 一侧删除、另一侧未修改，保留删除。两边都有修改时保留新内容。
      const value = l || r;
      if (!b || !same(value, b)) rows.push(value);
    } else if (same(l, r) || same(r, b)) rows.push(l);
    else if (same(l, b)) rows.push(r);
    else rows.push(combine ? combine(b, l, r) : b ? l : r);
  }
  return rows;
}

function mergeVideo(b, l, r) {
  const newer = l.watchedAt > r.watchedAt ? l : r;
  const result = { ...l, ...r, ...newer, positions: {} };
  for (const key of ['saved', 'pinned', 'categoryId', 'completed', 'inHistory']) {
    const value = b && l[key] !== b[key] && r[key] === b[key] ? l[key]
      : b && r[key] !== b[key] && l[key] === b[key] ? r[key]
      : !b && key !== 'categoryId' ? !!(l[key] || r[key])
      : key === 'categoryId' ? (l[key] || r[key]) : newer[key];
    if (value === undefined) delete result[key];
    else result[key] = value;
  }
  // 同一集允许主动回看，按修改方和最近播放时间处理，不固定取最大秒数。
  for (const p of new Set([...Object.keys(l.positions), ...Object.keys(r.positions)])) {
    const lp = l.positions[p], rp = r.positions[p], old = b?.positions[p];
    result.positions[p] = !lp ? rp : !rp ? lp : same(lp, old) ? rp : same(rp, old) ? lp : newer.positions[p];
  }
  return result;
}

function mergeWatch(base, local, remote) {
  if (!remote) return local;
  const out = {};
  for (const name of lists) {
    out[name] = mergeRows(base?.[name] || [], local[name], remote[name],
      name === 'favoriteCreators' ? 'uid' : 'id', name === 'watchLibrary' ? mergeVideo : null);
  }
  // 两端各自新建了同名分类时合并到同一个 ID，避免视频落入不存在的分类。
  const names = new Map(), redirects = new Map();
  for (const group of out.libraryCategories) {
    const name = group.name.toLowerCase();
    if (!names.has(name)) names.set(name, group.id);
    redirects.set(group.id, names.get(name));
  }
  out.watchLibrary = out.watchLibrary.map(row => {
    if (!row.categoryId) return row;
    return { ...row, categoryId: redirects.get(row.categoryId) || '' };
  });
  return watchData(out);
}

function applyWatch(settings, data, playing = false) {
  const previous = new Map(settings.favoriteCreators.map(item => [item.uid, item]));
  const creators = data.favoriteCreators.map(item => ({ ...previous.get(item.uid), ...item }));
  Object.assign(settings, data, { favoriteCreators: restoreCreators(creators) });
  if (playing) return;
  const last = data.watchLibrary.filter(row => row.inHistory && row.watchedAt)
    .sort((a, b) => b.watchedAt - a.watchedAt)[0];
  if (last) {
    Object.assign(settings, {
      lastVideoId: last.id, lastText: last.id, lastPart: last.part, lastTitle: last.title,
      lastCover: last.cover || '', lastPageCount: last.pageCount || 0,
      lastWatchedAt: last.watchedAt, watchHistoryCleared: false
    });
  } else if (settings.lastVideoId) {
    Object.assign(settings, { lastVideoId: '', lastText: '', lastTitle: '', lastPart: 1,
      lastCover: '', lastPageCount: 0, lastWatchedAt: 0, watchHistoryCleared: true });
  }
}

// 仅手动导入/导出。通过出厂字段白名单隔离本机凭据、浏览器配对和观看数据。
const localKeys = new Set([...lists, 'lastText', 'lastPart', 'lastTitle', 'lastCover', 'lastVideoId',
  'lastPageCount', 'lastWatchedAt', 'watchHistoryCleared', 'watchClipboardLinks', 'autoCheckUpdates']);
function preferences(s, defaults) {
  const output = {};
  const available = { ...defaults, markerStyle: {}, followGame: false };
  for (const key of Object.keys(available)) {
    if (localKeys.has(key) || !Object.hasOwn(s, key)) continue;
    const value = s[key], standard = available[key];
    if (value == null && standard === null) output[key] = null;
    else if (standard === null && (Number.isFinite(value) || (key.endsWith('Bounds') && isObject(value)))) output[key] = value;
    else if (standard !== null && typeof value === typeof standard &&
      (typeof value !== 'object' || isObject(value))) output[key] = value;
  }
  return output;
}

function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value); }

function exportPreferences(settings, defaults) {
  return { values: preferences(settings, defaults),
    layouts: settings.favoriteCreators.map(({uid, layoutId}) => ({ uid, layoutId })) };
}

function importPreferences(settings, data, defaults) {
  if (!isObject(data?.values) || !Array.isArray(data.layouts)) throw new Error('设置备份格式不正确');
  const selected = preferences(data.values, defaults);
  if (!Object.keys(selected).length || Object.keys(selected).length !== Object.keys(data.values).length)
    throw new Error('云端设置含未知或无效字段，请检查软件版本');
  const mapping = new Map(data.layouts.filter(x => typeof x?.layoutId === 'string').map(x => [x.uid, x.layoutId]));
  const creators = settings.favoriteCreators.map(item => mapping.has(item.uid)
    ? { ...item, layoutId: mapping.get(item.uid) } : item);
  return { ...settings, ...selected, favoriteCreators: creators };
}

module.exports = { watchData, validateWatch, mergeWatch, applyWatch, exportPreferences, importPreferences };

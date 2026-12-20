'use strict';

const { randomUUID } = require('node:crypto');

const VIDEO_ID = /^(?:BV[0-9A-Za-z]{10}|av\d{1,16})$/i;
const SHORT_HOSTS = new Set(['b23.tv', 'bili2233.cn']);

function normalizedId(value) {
  if (typeof value !== 'string' || !VIDEO_ID.test(value)) return '';
  return /^(?:bv)/i.test(value) ? 'BV' + value.slice(2) : 'av' + value.slice(2);
}

function partNumber(value) {
  const n = Number(value);
  return Number.isSafeInteger(n) && n > 0 ? n : 1;
}

function videoLink(id, part = 1) {
  return `https://www.bilibili.com/video/${id}/?p=${partNumber(part)}`;
}

function parseVideoUrl(url) {
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['www.bilibili.com', 'bilibili.com', 'm.bilibili.com'].includes(url.hostname)) return null;
  const id = normalizedId(/^\/video\/([^/]+)\/?$/.exec(url.pathname)?.[1]);
  return id ? { id, part: partNumber(url.searchParams.get('p') || url.searchParams.get('page')) } : null;
}

async function identifyVideo(text, fetchUrl = fetch) {
  if (typeof text !== 'string' || text.length > 4096) return null;
  const match = text.match(/https?:\/\/[^\s<>"'，。；）】]+/gi) || [];
  for (const link of match) {
    let url;
    try { url = new URL(link.replace(/[),;.!]+$/, '')); } catch { continue; }
    if (url.protocol === 'http:') url.protocol = 'https:';
    let direct = parseVideoUrl(url);
    if (direct) return direct;
    for (let i = 0; i < 4 && SHORT_HOSTS.has(url.hostname) && url.protocol === 'https:' &&
         !url.username && !url.password && !url.port; i += 1) {
      try {
        const response = await fetchUrl(url, { redirect: 'manual', signal: AbortSignal.timeout(5000) });
        await response.body?.cancel();
        const location = response.headers.get('location');
        if (response.status < 300 || response.status >= 400 || !location) break;
        url = new URL(location, url);
        direct = parseVideoUrl(url);
        if (direct) return direct;
      } catch { break; }
    }
  }
  const id = normalizedId(text.trim()) ||
    normalizedId(/(?:^|[\s【（(])((?:BV[0-9A-Za-z]{10}|av\d{1,16}))(?=$|[\s】）),，。])/i.exec(text)?.[1]);
  return id ? { id, part: 1 } : null;
}

// One record per video. Removing a saved item keeps its viewing history.
function upsertVideo(library, { id, part, title, saved, watchedAt, inHistory, seconds, duration, categoryId, completed, cover, owner, pageCount, ownerUid, partTitles, pinned }) {
  id = normalizedId(id);
  if (!id) return null;
  let item = library.find((entry) => entry.id === id);
  if (!item) {
    item = { id, part: partNumber(part), title: id, saved: false, watchedAt: 0, inHistory: false, positions: {} };
    library.push(item);
  }
  if (typeof title === 'string' && title.trim()) item.title = title.trim().slice(0, 300);
  if (typeof categoryId === 'string') item.categoryId = categoryId;
  if (typeof completed === 'boolean') item.completed = completed;
  if (typeof cover === 'string' && cover.startsWith('https://')) item.cover = cover;
  if (typeof owner === 'string' && owner) item.owner = owner;
  if (Number.isSafeInteger(pageCount) && pageCount > 0) item.pageCount = pageCount;
  if (typeof ownerUid === 'string' && /^[1-9]\d{0,18}$/.test(ownerUid)) item.ownerUid = ownerUid;
  if (Array.isArray(partTitles) && partTitles.length) {
    item.partTitles = partTitles.slice(0, 3000).map(title => typeof title === 'string' ? title.slice(0, 200) : '');
  }
  if (typeof pinned === 'boolean') item.pinned = pinned;
  if (typeof saved === 'boolean') item.saved = saved;
  if (typeof inHistory === 'boolean') item.inHistory = inHistory;
  if (Number.isFinite(watchedAt) && watchedAt > 0) {
    item.part = partNumber(part);
    item.watchedAt = watchedAt;
    if (Number.isFinite(seconds) && seconds >= 0 &&
        Number.isFinite(duration) && duration > 0 && seconds <= duration + 1) {
      item.positions[item.part] = { seconds: Math.floor(seconds), duration: Math.ceil(duration) };
    }
  }
  return item;
}

function restoreLibrary(raw, legacy) {
  const items = [];
  if (Array.isArray(raw)) {
    for (const record of raw) {
      if (!record || !normalizedId(record.id)) continue;
      const item = upsertVideo(items, { ...record, inHistory: record.inHistory ?? !!record.watchedAt,
        seconds: undefined, duration: undefined });
      if (Number.isFinite(record.addedAt)) item.addedAt = record.addedAt;
      for (const [part, position] of Object.entries(record.positions || {})) {
        if (String(partNumber(part)) !== part || !Number.isFinite(position?.seconds) ||
            !Number.isFinite(position?.duration) || position.seconds < 0 ||
            position.duration <= 0 || position.seconds > position.duration) continue;
        item.positions[part] = { seconds: position.seconds, duration: position.duration };
      }
    }
  }
  const lastId = normalizedId(legacy?.lastVideoId);
  const existing = items.find(({ id }) => id === lastId);
  if (!legacy?.watchHistoryCleared && lastId &&
      Number.isFinite(legacy.lastWatchedAt) && legacy.lastWatchedAt > (existing?.watchedAt || 0)) {
    upsertVideo(items, { id: lastId, part: legacy.lastPart,
      title: legacy.lastTitle, watchedAt: legacy.lastWatchedAt, inHistory: true });
  }
  return items;
}

function clearWatchHistory(items) {
  return items.filter(({ saved }) => saved).map((item) => ({ ...item, inHistory: false }));
}

function restoreLibraryCategories(raw) {
  const groups = [{ id: '', name: '未分类', collapsed: Array.isArray(raw) &&
    raw.some((group) => group?.id === '' && group.collapsed === true) }];
  for (const group of Array.isArray(raw) ? raw : []) {
    const name = typeof group?.name === 'string' ? group.name.trim() : '';
    if (!name || name.length > 40 || typeof group.id !== 'string' || !group.id ||
        groups.some((g) => g.id === group.id || g.name.toLowerCase() === name.toLowerCase())) continue;
    groups.push({ id: group.id, name, collapsed: group.collapsed === true });
  }
  return groups;
}

function editLibraryCategory(groups, items, { action, id, name, video, collapsed } = {}) {
  const group = groups.find((g) => g.id === id);
  if (action === 'create' || action === 'rename') {
    const label = typeof name === 'string' ? name.trim() : '';
    if (!label || label.length > 40 ||
        groups.some((g) => (action === 'create' || g !== group) && g.name.toLowerCase() === label.toLowerCase())) return false;
    if (action === 'create') groups.push({ id: randomUUID(), name: label, collapsed: false });
    else if (group?.id) group.name = label;
    else return false;
    return true;
  }
  if (!group) return false;
  if (action === 'collapse') group.collapsed = collapsed === true;
  else if (action === 'move') {
    const item = items.find((entry) => entry.saved && entry.id === video);
    if (!item) return false;
    item.categoryId = id;
  } else if (action === 'remove' && group.id) {
    groups.splice(groups.indexOf(group), 1);
    for (const item of items) if (item.categoryId === id) item.categoryId = '';
  } else return false;
  return true;
}

module.exports = { identifyVideo, normalizedId, partNumber, videoLink, upsertVideo, restoreLibrary, clearWatchHistory, restoreLibraryCategories, editLibraryCategory };

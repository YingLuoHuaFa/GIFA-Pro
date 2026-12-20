'use strict';

const { randomUUID } = require('node:crypto');
const { normalizedId } = require('./watch-library');

function validPoint(point) {
  return point && normalizedId(point.video) && Number.isSafeInteger(point.part) && point.part > 0 &&
    Number.isFinite(point.seconds) && point.seconds >= 0 && point.seconds <= Number.MAX_SAFE_INTEGER;
}

function restoreBookmarks(raw) {
  const records = [];
  const ids = new Set();
  for (const mark of Array.isArray(raw) ? raw : []) {
    if (!validPoint(mark) || typeof mark.id !== 'string' || !mark.id || ids.has(mark.id)) continue;
    ids.add(mark.id);
    records.push({ id: mark.id, video: normalizedId(mark.video), part: mark.part,
      seconds: Math.floor(mark.seconds), title: typeof mark.title === 'string' ? mark.title.slice(0, 300) : '',
      note: typeof mark.note === 'string' ? mark.note.slice(0, 160) : '', done: mark.done === true });
  }
  return records;
}

function addBookmark(list, point, title) {
  if (!validPoint(point) || !Number.isFinite(point.duration) || point.duration <= 0 ||
      point.seconds > point.duration + 1) return false;
  const video = normalizedId(point.video);
  const seconds = Math.floor(point.seconds);
  if (list.some(mark => mark.video === video && mark.part === point.part && mark.seconds === seconds)) return true;
  list.unshift({ id: randomUUID(), video, part: point.part, seconds, title: title || video, note: '', done: false });
  return true;
}

module.exports = { addBookmark, restoreBookmarks };

'use strict';

const defaults = [
  { uid: '431073645', name: '你的影月月' },
  { uid: '484281260', name: '提瓦特高级特工穿山甲' },
  { uid: '3546597013064142', name: '汉卿导航' },
  { uid: '356433080', name: '蒸汽鸟报' }
];

function creatorUid(input) {
  if (typeof input !== 'string') return null;
  const value = input.trim();
  if (/^[1-9]\d{0,18}$/.test(value)) return value;
  return /^(?:https?:\/\/)?(?:space\.bilibili\.com\/|m\.bilibili\.com\/space\/)([1-9]\d{0,18})(?:[/?#]\S*)?$/i.exec(value)?.[1] || null;
}

function defaultLayout(uid) {
  if (uid === '431073645') return 'builtin';
  if (uid === '484281260') return 'pangolin';
  if (uid === '3546597013064142') return 'hanqing';
  return '';
}

function avatarUrl(value) {
  return typeof value === 'string' && /^https?:\/\/i\d+\.hdslb\.com\/bfs\/face\//i.test(value)
    ? value.replace(/^http:/i, 'https:') : '';
}

function applyProfile(item, card) {
  if (!item || String(card?.mid) !== item.uid || !card?.name?.trim()) return false;
  if (!item.customName) item.name = card.name.trim().slice(0, 40);
  item.avatar = avatarUrl(card.face);
  item.checkedAt = Date.now();
  return true;
}

function addCreator(list, input, name) {
  const uid = creatorUid(input);
  if (!uid) return '请输入 B 站个人主页链接或数字 UID';
  if (list.some(item => item.uid === uid)) return '这位 UP 主已在常用列表中';
  const label = typeof name === 'string' ? name.trim().slice(0, 40) : '';
  list.push({ uid, name: label || 'UID ' + uid, customName: !!label, avatar: '', layoutId: defaultLayout(uid) });
  return '';
}

function restoreCreators(saved) {
  const list = [];
  for (const item of Array.isArray(saved) ? saved : defaults) {
    if (addCreator(list, item?.uid, item?.name)) continue;
    const creator = list.at(-1);
    const preset = defaults.find(entry => entry.uid === creator.uid);
    creator.customName = item.customName ?? (creator.name !== preset?.name && creator.name !== 'UID ' + creator.uid);
    if (typeof item.layoutId === 'string') creator.layoutId = item.layoutId;
    creator.avatar = avatarUrl(item.avatar);
    if (creator.avatar && Number.isFinite(item.checkedAt)) creator.checkedAt = item.checkedAt;
  }
  return list;
}

module.exports = { addCreator, restoreCreators, applyProfile };

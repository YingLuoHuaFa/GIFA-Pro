'use strict';

/**
 * 启动器 —— 所有设置都在这里改。
 * 浮窗只负责播放和方位箭头，本身不带任何设置界面。
 */

const $ = (id) => document.getElementById(id);
const FOLLOW_OPTIONS = ['pauseRewind', 'longPauseRewind', 'reopenRewind', 'slowPlaybackRate'];
const HOLD_RATES = [1.25, 1.5, 2, 2.5, 3];
const GAMEPAD_NAMES = new Map([
  ['xinput', 'Xbox / XInput'],
  ['dualshock4', 'PS4 DualShock 4'],
  ['dualsense', 'PS5 DualSense'],
  ['dualsense-edge', 'PS5 DualSense Edge']
]);

const state = {
  boot: null,
  video: null, // 当前载入的 { text, id, pages, p, title }
  floatRunning: false,
  immersion: false,
  hoverFaded: false,
  placing: false, // 方位红圈是否处于「可拖动」状态，只由主进程返回值驱动
  toastTimer: null
};

/** 自动定心失败的原因 → 给用户看的话 */
const AUTO_CENTER_FAIL = {
  paused: '请先播放一段有小地图的画面',
  timeout: '没能对准：请播放一段小地图清楚、角色有转向的画面再试',
  disabled: '先打开「显示方位箭头」',
  'no-roi': '没有可用的视频小地图布局',
  'no-video': '浮窗里还没载入视频，先启动跟跑',
  'save-failed': '布局已切换或修改，本次结果未保存'
};

const LAYOUT_FAIL = {
  name: '请填写布局名称',
  duplicate: '已有同名布局，请换个名字',
  invalid: '布局已变更，请重新选择'
};

/* ------------------------------------------------------------------ 启动 */

document.addEventListener('DOMContentLoaded', init);

async function init() {
  const prompt = $('clipDialog');
  window.api.onClipboardGuide((data) => {
    if (!data) {
      prompt.onclose = null;
      if (prompt.open) prompt.close();
      return;
    }
    const cover = $('clipCover');
    cover.hidden = !data.cover;
    cover.onerror = () => { cover.hidden = true; };
    if (data.cover) cover.src = data.cover;
    $('clipTitle').textContent = data.title;
    $('clipMeta').textContent = [data.owner, 'P' + data.part, data.page?.part, data.page?.duration && watchClock(data.page.duration), data.existing ? '已在清单中，可调整分类' : ''].filter(Boolean).join(' · ');
    $('clipUrl').textContent = data.url;
    fillLibraryCategorySelect($('clipCategory'), data.categories, data.categoryId);
    $('clipConfirm').textContent = data.existing ? '保存分类' : '加入清单';
    const name = $('clipName');
    const error = $('clipError');
    const category = $('clipCategory');
    name.hidden = error.hidden = true;
    name.value = '';
    category.disabled = false;
    $('clipNew').textContent = '新建分类';
    $('clipNew').onclick = () => {
      name.hidden = !name.hidden;
      category.disabled = !name.hidden;
      $('clipNew').textContent = name.hidden ? '新建分类' : '选择已有';
      error.hidden = true;
      if (!name.hidden) name.focus();
    };
    let answer = null;
    prompt.onclose = () => window.api.answerClipboardGuide(data.token, answer);
    $('clipIgnore').onclick = $('clipClose').onclick = () => prompt.close();
    $('clipPlay').textContent = data.existing ? '保存并跟跑' : '加入并跟跑';
    $('clipConfirm').onclick = $('clipPlay').onclick = event => {
      const label = name.value.trim();
      if (!name.hidden && (!label || data.categories.some(group => group.name.toLowerCase() === label.toLowerCase()))) {
        error.hidden = false;
        error.textContent = '请输入有效且未使用的分类名称';
        return;
      }
      answer = { id: category.value, name: name.hidden ? '' : label, play: event.currentTarget.id === 'clipPlay' };
      prompt.close();
    };
    prompt.showModal();
    $('clipCategory').focus();
  });
  let initialGamepadModels;
  window.api.onGamepadDevices((models) => {
    if (!state.boot) initialGamepadModels = models;
    else {
      state.boot.gamepadModels = models;
      renderGamepadDevices(state.boot.settings);
    }
  });
  state.boot = await window.api.boot();
  if (initialGamepadModels) state.boot.gamepadModels = initialGamepadModels;
  const s = state.boot.settings;

  let statusTimer;
  const refreshStatus = () => {
    if ($('tab-media').checked) void pollSubtitleStatus();
    if ($('tab-bearing').checked) void pollHealth();
  };
  const syncStatusPolling = () => {
    clearInterval(statusTimer);
    if (document.hidden || (!$('tab-media').checked && !$('tab-bearing').checked)) return;
    refreshStatus();
    statusTimer = setInterval(refreshStatus, 1000);
  };
  document.addEventListener('visibilitychange', syncStatusPolling);
  for (const tab of document.querySelectorAll('.nav-radio')) tab.addEventListener('change', syncStatusPolling);
  if (state.boot.settingsNotice) toast(state.boot.settingsNotice);
  syncStatusPolling();

  $('ver').textContent = 'v' + (state.boot.version || '').replace(/-dev(\d*)$/, 'dev$1');

  // 滑块拖动时同步左侧的填充；程序改值（fillSettings）那条路在 fillSettings 里单独调
  document.addEventListener('input', (e) => {
    if (e.target && e.target.type === 'range') paintRange(e.target);
  });

  setFloatState(state.boot.floatState);
  fillSettings(s);
  renderHotkeys();
  renderGamepad();
  const hotkeysTab = $('tab-hotkeys');
  if (hotkeysTab.checked) paintGamepadDisc();
  else hotkeysTab.addEventListener('change', paintGamepadDisc, { once: true });
  let loginRevision = 0;
  window.api.onLogin((nav) => {
    loginRevision += 1;
    applyNav(nav);
  });
  void window.api.nav().then((nav) => {
    if (loginRevision === 0) applyNav(nav);
  }, () => {
    if (loginRevision === 0) applyNav({ ok: false });
  });


  wireVideo();
  wireCreators(s.favoriteCreators || []);
  wireWatchLibrary({ items: s.watchLibrary || [], categories: s.libraryCategories || [] });
  wireSettings();
  wireBearing();
  wireHotkeys();

  // 启动器窗口可能被关掉再打开，此刻主进程的放置状态未必是初始值，
  // 按钮文案必须对齐主进程，否则「显示 ② 拖到…」却一点就变成锁定。
  syncPlaceButton();

  // 只有在输入框里真的打字时才让单键热键让路。以前是「本程序窗口在前台就全忽略」，
  // 结果用户在启动器里按 J 想试试热键，一律被吞掉，看起来就像热键没接上。
  const isField = (el) =>
    !!el && /^(INPUT|TEXTAREA)$/.test(el.tagName) && !['checkbox', 'radio', 'range'].includes(el.type);
  document.addEventListener('focusin', (e) => window.api.typing(isField(e.target)));
  document.addEventListener('focusout', () => window.api.typing(false));

  window.api.onFloatState(setFloatState);
  window.api.onNotice((text) => toast(text));
  window.api.onAutoCenterResult((result) => {
    if (!result) return;
    if (result.ok) toast('圆心已对准，布局已更新');
    else toast(AUTO_CENTER_FAIL[result.reason] || '没能对准圆心，请稍后再试', true);
  });
  // 浮窗改了设置（比如按热键切了穿透）就同步回界面
  window.api.onSettingsChanged((next) => {
    state.boot.settings = next;
    fillSettings(next);
  });
}

/* ------------------------------------------------------------ 视频与浮窗 */

function wireVideo() {
  for (const button of document.querySelectorAll('[data-open-pane]')) {
    button.addEventListener('click', () => {
      const tab = $(button.dataset.openPane);
      tab.click();
      tab.focus({ preventScroll: true });
    });
  }

}

function wireCreators(initial) {
  const dialog = $('creatorDialog');
  const form = $('creatorForm');
  const error = $('creatorError');
  const links = $('creatorLinks');
  const list = $('creatorList');
  let creators = initial;
  const requested = new Set();
  window.api.onDavCreators?.(items => {
    creators = items;
    renderLinks();
    if (dialog.open) renderManager();
    for (const item of creators) refreshProfile(item);
  });

  async function refreshProfile(item) {
    if ((item.avatar && Date.now() - item.checkedAt < 86400000) || requested.has(item.uid)) return;
    requested.add(item.uid);
    const profile = await window.api.creatorProfile(item.uid).catch(() => null);
    const current = creators.find(entry => entry.uid === item.uid);
    if (!profile || !current) return;
    Object.assign(current, { name: profile.name, avatar: profile.avatar, checkedAt: profile.checkedAt });
    renderLinks();
    if (dialog.open) renderManager();
  }

  async function change(command) {
    const result = await window.api.libraryCreator(command).catch(() => null);
    if (!result?.creators) {
      error.textContent = result?.error || '无法更新常用 UP 主';
      renderManager();
      return;
    }
    creators = result.creators;
    error.textContent = '';
    if (command.action === 'add') form.reset();
    if (command.action === 'remove') requested.delete(command.uid);
    renderLinks();
    renderManager();
    if (command.action === 'add') {
      $('creatorInput').focus();
      refreshProfile(creators.at(-1));
    }
  }

  function avatar(item, area) {
    const key = area + ':' + item.avatar;
    const cached = takeThumbnail(key);
    const badge = document.createElement('span');
    badge.className = 'creator-avatar';
    badge.setAttribute('aria-hidden', 'true');
    badge.textContent = Array.from(item.name)[0];
    if (item.avatar) {
      if (cached) {
        badge.replaceChildren(cached);
        return badge;
      }
      const image = document.createElement('img');
      image.alt = '';
      image.referrerPolicy = 'no-referrer';
      image.onload = () => {
        image.onload = null;
        badge.replaceChildren(image);
        rememberThumbnail(key, image);
      };
      image.src = item.avatar + '@64w_64h_1c.webp';
    }
    return badge;
  }

  function renderLinks() {
    links.replaceChildren();
    for (const item of creators) {
      const link = document.createElement('button');
      link.type = 'button';
      link.className = 'small';
      const name = document.createElement('span');
      name.textContent = item.name;
      link.append(avatar(item, 'link'), name);
      link.title = item.name + ' · 在浏览器打开 https://space.bilibili.com/' + item.uid;
      link.onclick = async () => {
        const opened = await window.api.libraryCreator({ action: 'open', uid: item.uid }).catch(() => false);
        if (!opened) toast('无法打开 UP 主主页', true);
      };
      links.append(link);
    }
  }

  function renderManager() {
    list.replaceChildren();
    const layouts = state.boot.settings.bearing.layouts;
    for (const item of creators) {
      const row = document.createElement('div');
      const label = document.createElement('span');
      label.textContent = item.name;
      label.title = 'UID ' + item.uid;
      const uid = document.createElement('small');
      uid.textContent = 'UID ' + item.uid;
      if (item.name !== uid.textContent) label.append(uid);
      const select = document.createElement('select');
      select.className = 'sel';
      select.setAttribute('aria-label', item.name + ' 的方位布局');
      select.append(new Option('不自动切换', ''), ...layouts.map(layout => new Option(layout.name, layout.id)));
      select.value = layouts.some(layout => layout.id === item.layoutId) ? item.layoutId : '';
      select.onchange = () => change({ action: 'layout', uid: item.uid, id: select.value });
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'small ghost';
      remove.textContent = '移除';
      remove.setAttribute('aria-label', '移除 ' + item.name);
      remove.onclick = () => change({ action: 'remove', uid: item.uid });
      row.append(avatar(item, 'manager'), label, select, remove);
      list.append(row);
    }
  }

  $('creatorManage').onclick = () => {
    form.reset();
    error.textContent = '';
    renderManager();
    dialog.showModal();
  };
  $('creatorClose').onclick = () => dialog.close();
  form.onsubmit = (event) => {
    event.preventDefault();
    change({ action: 'add', input: $('creatorInput').value, name: $('creatorName').value });
  };
  renderLinks();
  // 逐个补全账号，避免同时请求大量个人资料。
  (async () => {
    for (const item of initial) await refreshProfile(item);
  })();
}

function wireBookmarks(initial) {
  const dialog = $('bookmarkDialog');
  const list = $('bookmarkList');
  const query = $('bookmarkQuery');
  const pending = $('bookmarkPending');
  const trigger = $('showBookmarks');
  let marks = initial;
  const drafts = new Map();

  async function change(mark, action, note) {
    const ok = await window.api.libraryBookmark({ action, id: mark.id, note }).catch(() => false);
    if (!ok) {
      $('bookmarkHint').textContent = '书签操作失败，请重试';
      return;
    }
    if (action === 'play') dialog.close();
    if (action === 'edit' || action === 'remove') drafts.delete(mark.id);
    if (action === 'edit') $('bookmarkHint').textContent = '备注已保存';
  }

  function render() {
    const term = query.value.trim().toLowerCase();
    const rows = marks.filter(mark => (!pending.checked || !mark.done) &&
      [mark.title, mark.video, mark.note, 'P' + mark.part].some(value => value.toLowerCase().includes(term)));
    const focus = list.contains(document.activeElement) ? document.activeElement : null;
    const scroll = list.scrollTop;
    list.replaceChildren();
    for (const mark of rows) {
      const row = document.createElement('form');
      row.className = 'bookmark-entry';
      row.classList.toggle('resolved', mark.done);
      const jump = document.createElement('button');
      jump.className = 'text-action';
      jump.type = 'button';
      jump.textContent = '▶  P' + mark.part + ' · ' + watchClock(mark.seconds);
      jump.onclick = () => change(mark, 'play');
      const title = document.createElement('strong');
      title.textContent = mark.title || mark.video;
      title.title = title.textContent;
      const toggle = document.createElement('button');
      toggle.type = 'button';
      toggle.className = 'small ghost';
      toggle.textContent = mark.done ? '已解决 ✓' : '标记解决';
      toggle.onclick = () => change(mark, 'toggle');
      const note = document.createElement('input');
      note.type = 'text';
      note.maxLength = 160;
      note.dataset.id = mark.id;
      note.placeholder = '添加备注，例如缺少前置任务';
      note.setAttribute('aria-label', '书签备注');
      note.value = drafts.get(mark.id) ?? mark.note;
      note.oninput = () => drafts.set(mark.id, note.value);
      const save = document.createElement('button');
      save.type = 'submit';
      save.className = 'small';
      save.textContent = '保存';
      row.onsubmit = event => {
        event.preventDefault();
        change(mark, 'edit', note.value);
      };
      const remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'small ghost danger';
      remove.textContent = '删除';
      remove.onclick = () => {
        if (window.confirm('确定删除这条书签和备注？')) change(mark, 'remove');
      };
      row.append(jump, title, toggle, note, save, remove);
      list.append(row);
      if (focus?.dataset.id === mark.id) {
        note.focus({preventScroll: true});
        note.setSelectionRange(focus.selectionStart, focus.selectionEnd);
      }
    }
    list.scrollTop = scroll;
    const hotkey = state.boot.settings.hotkeys.bookmark;
    $('bookmarkHint').textContent = (!rows.length && marks.length ? '没有匹配的书签。' : '') +
      '播放时点击浮窗书签按钮' + (hotkey ? '或按 ' + hotkey : '') + ' 记录位置，点击时间跳转。';
  }

  trigger.onclick = () => {
    query.value = '';
    pending.checked = false;
    render();
    dialog.showModal();
  };
  $('bookmarkClose').onclick = () => dialog.close();
  query.oninput = render;
  pending.onchange = render;
  function update(next) {
    marks = next;
    trigger.textContent = '跟跑书签' + (marks.length ? ' · ' + marks.filter(mark => !mark.done).length + ' 未解决' : '');
    if (dialog.open) render();
  }
  update(initial);
  return update;
}

function wireWatchLibrary(initial) {
  const input = $('libraryUrl');
  const addButton = $('libraryAdd');
  const pasteButton = $('libraryPaste');
  const install = $('btnInstallBrowserScript');
  const clearHistory = $('libraryClearHistory');
  let library = initial;
  const updateBookmarks = wireBookmarks(state.boot.settings.routeBookmarks || []);
  let renderPending = false;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden || !renderPending) return;
    renderPending = false;
    renderWatchLibrary(library);
  });
  const historyPanel = $('libraryHistory').closest('details');
  historyPanel.addEventListener('toggle', () => {
    if (historyPanel.open) renderWatchLibrary(library);
  });
  document.querySelector('.library-status').addEventListener('change', () => renderWatchLibrary(library));
  $('librarySort').onchange = () => renderWatchLibrary(library);
  const search = $('librarySearch');
  window.api.onGuideProgress(({id, part, position}) => {
    const entry = library.items.find(item => item.id === id);
    if (!entry || !position) return;
    const switched = entry.part !== part;
    entry.part = part;
    entry.positions[part] = position;
    if (document.hidden) { renderPending = true; return; }
    if (switched || $('librarySort').value === 'progress') return renderWatchLibrary(library);
    const row = document.querySelector('.guide-select[data-id="' + CSS.escape(id) + '"]');
    if (row) paintGuideProgress(row, entry);
    if (selectedGuideId === id) {
      updateGuidePosition(entry);
      if (!$('partGrid').hidden) {
        const button = $('partGrid').querySelector('button[value="' + part + '"]');
        if (button && button.classList.contains('watched') !== (position.seconds >= position.duration * 0.95)) renderPartGrid(entry);
      }
    }
    const history = $('libraryHistory');
    if (history.closest('details').open) {
      const meta = history.querySelector('li[data-id="' + CSS.escape(id) + '"] .watch-progress');
      if (meta) {
        meta.textContent = 'P' + part + ' · ' + watchClock(position.seconds) + ' / ' + watchClock(position.duration) + ' · ' + fmtWatchedAt(entry.watchedAt);
        const meter = meta.nextElementSibling;
        meter.hidden = false;
        meter.max = position.duration;
        meter.value = position.seconds;
      }
    }
  });
  window.api.onLibraryChanged((next) => {
    library = next;
    updateBookmarks(next.bookmarks || []);
    if (document.hidden) renderPending = true;
    else renderWatchLibrary(library);
  });
  search.addEventListener('input', () => renderWatchLibrary(library));
  $('libraryNewCategory').addEventListener('click', () => openLibraryCategoryDialog());
  const dialog = $('libraryCategoryDialog');
  $('libraryCategoryCancel').addEventListener('click', () => dialog.close());
  $('libraryCategoryForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const save = $('libraryCategorySave');
    save.disabled = true;
    const id = dialog.dataset.categoryId;
    try {
      const ok = await window.api.libraryCategory({
        action: id ? 'rename' : 'create', id, name: $('libraryCategoryName').value
      });
      if (ok) dialog.close();
      else $('libraryCategoryError').textContent = '请输入有效且未使用的分类名称。';
    } catch {
      $('libraryCategoryError').textContent = '保存分类失败，请重试。';
    } finally {
      save.disabled = false;
    }
  });
  renderWatchLibrary(library);

  async function add(text) {
    if (addButton.disabled) return;
    addButton.disabled = pasteButton.disabled = true;
    try {
      const result = await window.api.libraryAdd(text, $('libraryAddCategory').value);
      if (!result.ok) {
        toast(result.message || '无法加入跟跑清单', true);
        return;
      }
      input.value = '';
      toast('已加入跟跑清单');
    } catch {
      toast('添加失败，请重试', true);
    } finally {
      addButton.disabled = pasteButton.disabled = false;
    }
  }
  $('libraryForm').addEventListener('submit', (event) => {
    event.preventDefault();
    add(input.value);
  });
  pasteButton.addEventListener('click', () => add(null));
  clearHistory.addEventListener('click', async () => {
    clearHistory.disabled = true;
    try {
      if (await window.api.libraryClearHistory()) toast('已清空观看历史');
    } catch {
      toast('无法清空观看历史，请重试', true);
    } finally {
      clearHistory.disabled = false;
    }
  });
  install.addEventListener('click', async () => {
    install.disabled = true;
    try {
      const result = await window.api.installBrowserScript();
      if (!result.ok) toast(result.message || '无法打开脚本安装页', true);
    } catch {
      toast('无法打开脚本安装页', true);
    } finally {
      install.disabled = false;
    }
  });
}

function openLibraryCategoryDialog(group) {
  const dialog = $('libraryCategoryDialog');
  dialog.dataset.categoryId = group?.id || '';
  $('libraryCategoryTitle').textContent = group ? '重命名分类' : '新建分类';
  $('libraryCategoryName').value = group?.name || '';
  $('libraryCategoryError').textContent = '';
  dialog.showModal();
}

async function changeLibraryCategory(command) {
  try {
    if (await window.api.libraryCategory(command)) return true;
  } catch { /* Report failure in the launcher. */ }
  toast('无法更新分类，请重试', true);
  return false;
}

const categoryOptionSignatures = new WeakMap();

function fillLibraryCategorySelect(select, categories, selection) {
  let signature = categoryOptionSignatures.get(categories);
  if (signature === undefined) {
    signature = JSON.stringify(categories.map(({ id, name }) => [id, name]));
    categoryOptionSignatures.set(categories, signature);
  }
  if (select.dataset.options !== signature) {
    select.replaceChildren(...categories.map(({ id, name }) => new Option(name, id)));
    select.dataset.options = signature;
  }
  select.value = categories.some((group) => group.id === selection) ? selection : '';
}

let selectedGuideId = '';

function guideStats(item) {
  const count = Math.max(item.pageCount || 1, item.part);
  let watched = 0;
  let sum = 0;
  for (const [part, position] of Object.entries(item.positions)) {
    if (Number(part) > count || !position.duration) continue;
    const fraction = position.seconds / position.duration;
    if (fraction >= 0.95) watched++;
    sum += fraction >= 0.95 ? 1 : fraction;
  }
  const percent = item.completed || watched === count ? 100 : Math.min(99, Math.round(sum * 100 / count));
  return { count, watched, percent };
}

function guidePercent(item) {
  return guideStats(item).percent;
}

function paintGuideProgress(button, item) {
  const { count, watched, percent } = guideStats(item);
  button.lastElementChild.textContent = item.completed ? '已看完' : percent + '%';
  button.lastElementChild.title = '已看完 ' + watched + ' / ' + count + ' 集';
  button.querySelector('progress').value = percent;
}

function renderPartGrid(item) {
  const trigger = $('guidePart');
  const grid = $('partGrid');
  const search = $('partSearch');
  const count = Math.max(item.pageCount || 1, item.part);
  const selected = Number(trigger.value);
  const title = item.partTitles?.[selected - 1];
  trigger.textContent = 'P' + selected + ' / ' + count + (title ? ' · ' + title : '') + (grid.hidden ? '  ▾' : '  ▴');
  trigger.title = title || '选择分 P';
  trigger.setAttribute('aria-expanded', String(!grid.hidden));
  search.hidden = grid.hidden;
  if (grid.hidden) return;
  const term = search.value.trim().toLowerCase();
  const matches = [];
  for (let part = 1; part <= Math.min(count, 3000); part++) {
    const name = item.partTitles?.[part - 1] || '';
    if (term && !('p' + part + ' ' + name.toLowerCase()).includes(term)) continue;
    matches.push(part);
  }
  const pageSize = 50;
  const last = Math.max(0, Math.ceil(matches.length / pageSize) - 1);
  const page = Math.min(last, Math.max(0, Number(grid.dataset.page)));
  const entries = document.createDocumentFragment();
  for (const part of matches.slice(page * pageSize, (page + 1) * pageSize)) {
    const button = document.createElement('button');
    button.type = 'button';
    const name = item.partTitles?.[part - 1];
    button.value = String(part);
    const progress = item.positions[part];
    const watched = progress?.duration > 0 && progress.seconds >= progress.duration * 0.95;
    button.textContent = (watched ? '✓ ' : '') + 'P' + part + (name ? ' · ' + name : '');
    button.classList.toggle('watched', watched);
    button.setAttribute('aria-pressed', String(selected === part));
    button.title = button.textContent + (watched ? ' · 已看完' : progress ? ' · ' + watchClock(progress.seconds) : ' · 未观看');
    button.setAttribute('aria-label', button.title);
    entries.append(button);
  }
  if (!matches.length) entries.append('没有匹配的分 P');
  if (last) {
    const nav = document.createElement('div');
    for (const step of [-1, 1]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.disabled = page + step < 0 || page + step > last;
      button.dataset.step = step;
      button.textContent = step < 0 ? '上一页' : '下一页';
      nav.append(button);
      if (step < 0) nav.append((page + 1) + ' / ' + (last + 1));
    }
    entries.append(nav);
  }
  grid.replaceChildren(entries);
}

const requestedDetails = new Set();

function wirePartPicker(item) {
  const trigger = $('guidePart');
  const grid = $('partGrid');
  const search = $('partSearch');
  if (trigger.dataset.id !== item.id || trigger.dataset.current !== String(item.part)) {
    trigger.dataset.id = item.id;
    trigger.dataset.current = String(item.part);
    trigger.value = String(item.part);
    grid.hidden = true;
  }
  trigger.hidden = (item.pageCount || 1) < 2 && item.part === 1;
  if (!item.partTitles?.length && !requestedDetails.has(item.id)) {
    requestedDetails.add(item.id);
    window.api.libraryDetails(item.id).catch(() => false);
  }
  function close() {
    grid.hidden = true;
    renderPartGrid(item);
    trigger.focus({preventScroll: true});
  }
  trigger.onclick = () => {
    if (!grid.hidden) return close();
    grid.hidden = false;
    search.value = '';
    grid.dataset.page = Math.floor((Number(trigger.value) - 1) / 50);
    renderPartGrid(item);
    grid.querySelector('[aria-pressed=true]')?.scrollIntoView({block: 'nearest'});
    search.focus({preventScroll: true});
  };
  search.oninput = () => {
    grid.dataset.page = '0';
    renderPartGrid(item);
    grid.scrollTop = 0;
  };
  grid.onclick = event => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.step) {
      grid.dataset.page = Number(grid.dataset.page) + Number(button.dataset.step);
      renderPartGrid(item);
      grid.scrollTop = 0;
      return;
    }
    trigger.value = button.value;
    close();
    updateGuidePosition(item);
  };
  grid.onkeydown = search.onkeydown = event => {
    if (event.key === 'Escape') close();
    if (event.key === 'Enter' && event.target === search) grid.querySelector('button[value]')?.click();
  };
  renderPartGrid(item);
}

function selectedGuidePart(item) {
  const part = Number($('guidePart').value);
  return Number.isSafeInteger(part) && part > 0 && part <= item.pageCount ? part : item.part;
}

function updateGuidePosition(item) {
  const { count, watched, percent } = guideStats(item);
  $('guideTotal').textContent = (item.completed ? '已标记看完' : '总进度 ' + percent + '%') + ' · 已看完 ' + watched + ' / ' + count + ' 集';
  const part = selectedGuidePart(item);
  const position = item.positions[part];
  $('guidePlay').textContent = item.pageCount > 1 ? '播放 P' + part : (item.watchedAt ? '继续观看' : '开始跟跑');
  $('guideTime').textContent = 'P' + part + (position ? '　' + watchClock(position.seconds) + ' / ' + watchClock(position.duration) : ' · 暂无进度');
  $('guideProgress').hidden = !position;
  if (position) $('guideProgress').value = position.seconds / position.duration * 100;
}

function coverSource(value) {
  if (typeof value !== 'string' || !value) return '';
  try {
    const url = new URL(value, 'https://www.bilibili.com/');
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.port ||
        !url.hostname.endsWith('.hdslb.com')) return '';
    url.protocol = 'https:';
    return url.href;
  } catch { return ''; }
}

function setGuideCover(image, source) {
  const url = coverSource(source);
  if (!url) {
    image.hidden = true;
    image.removeAttribute('src');
    delete image.dataset.source;
    return;
  }
  if (image.dataset.source === url) return;
  image.dataset.source = url;
  const thumb = /^https:\/\/i\d+\.hdslb\.com\/bfs\/[^?#@]+\.(?:jpe?g|png|webp)$/i.test(url)
    ? url + '@256w_144h_1c.webp' : url;
  image.hidden = false;
  image.onerror = () => {
    if (image.getAttribute('src') !== url) image.src = url;
    else image.hidden = true;
  };
  image.src = thumb;
}

function showGuide(item, categories) {
  selectedGuideId = item?.id || '';
  $('guidePlay').hidden = !item;
  $('guidePin').hidden = !item;
  $('guideEmpty').hidden = !!item;
  $('guideDetail').hidden = !item;
  for (const row of document.querySelectorAll('.guide-select')) {
    row.setAttribute('aria-pressed', String(row.dataset.id === selectedGuideId));
  }
  if (!item) return;
  $('guidePin').textContent = item.pinned ? '取消置顶' : '置顶';
  $('guidePin').onclick = () => window.api.libraryPin(item.id);
  $('guideTitle').textContent = item.title;
  $('guideByline').textContent = [item.owner, item.id].filter(Boolean).join(' · ');
  setGuideCover($('guideCover'), item.cover);
  wirePartPicker(item);
  updateGuidePosition(item);
  $('guideRecent').textContent = item.watchedAt ? '最近观看 · ' + fmtWatchedAt(item.watchedAt) : '尚未观看';
  fillLibraryCategorySelect($('guideCategory'), categories, item.categoryId);
  $('guideCategory').onchange = async () => {
    if (!await changeLibraryCategory({action:'move', id:$('guideCategory').value, video:item.id})) {
      $('guideCategory').value = item.categoryId || '';
    }
  };
  $('guidePlay').onclick = async () => {
    if (!await window.api.libraryPlay(item.id, selectedGuidePart(item))) toast('无法打开这条攻略', true);
  };
  $('guideDone').textContent = item.completed ? '取消看完' : '标记看完';
  $('guideDone').onclick = () => window.api.libraryCompleted(item.id, !item.completed);
  $('guideRemove').onclick = () => window.api.libraryRemove(item.id);
}

// 保留近期用过的小图。清单搜索、切换分类和编辑 UP 主时复用已加载的节点。
const thumbnails = new Map();
function rememberThumbnail(key, image) {
  thumbnails.delete(key);
  thumbnails.set(key, image);
  if (thumbnails.size > 64) thumbnails.delete(thumbnails.keys().next().value);
}

function takeThumbnail(key) {
  const image = thumbnails.get(key);
  if (!image || image.isConnected) return null;
  rememberThumbnail(key, image);
  return image;
}

function recycleCovers(root) {
  for (const image of root.querySelectorAll('img[data-source]')) {
    if (!image.complete || !image.naturalWidth || image.naturalWidth > 512) continue;
    image.remove();
    rememberThumbnail('cover:' + image.dataset.source, image);
  }
  root.remove();
}

function renderGuideRows(list, entries, categories) {
  const previous = new Map([...list.children].map(row => [row.dataset.id, row]));
  let cursor = list.firstElementChild;
  for (const item of entries) {
    let row = previous.get(item.id);
    if (!row) {
      row = document.createElement('li');
      row.dataset.id = item.id;
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'guide-select';
      button.dataset.id = item.id;
      button.ondblclick = () => window.api.libraryPlay(item.id);
      button.oncontextmenu = event => {
        event.preventDefault();
        window.api.guideMenu(item.id);
      };
      const image = takeThumbnail('cover:' + coverSource(item.cover)) || document.createElement('img');
      image.alt = '';
      image.loading = 'lazy';
      image.referrerPolicy = 'no-referrer';
      const copy = document.createElement('span');
      copy.className = 'guide-copy';
      const meter = document.createElement('progress');
      meter.max = 100;
      meter.setAttribute('aria-label', '总进度');
      copy.append(document.createElement('strong'), document.createElement('small'), meter);
      button.append(image, copy, document.createElement('span'), document.createElement('span'));
      row.append(button);
    }
    const button = row.firstElementChild;
    button.onclick = () => showGuide(item, categories);
    button.setAttribute('aria-pressed', String(item.id === selectedGuideId));
    const [image, copy, part] = button.children;
    setGuideCover(image, item.cover);
    copy.firstElementChild.textContent = item.title;
    copy.children[1].textContent = item.owner || item.id;
    part.textContent = 'P' + item.part + (item.pageCount ? '/' + item.pageCount : '');
    paintGuideProgress(button, item);
    button.title = item.title;
    if (row !== cursor) list.insertBefore(row, cursor);
    cursor = row.nextElementSibling;
    previous.delete(item.id);
  }
  for (const stale of previous.values()) recycleCovers(stale);
}

function renderWatchLibrary({ items, categories }) {
  const saved = items.filter((item) => item.saved);
  const history = items.filter((item) => item.inHistory);
  const status = document.querySelector('input[name=libraryStatus]:checked').value;
  const query = $('librarySearch').value.trim().toLowerCase();
  const addTo = $('libraryAddCategory');
  fillLibraryCategorySelect(addTo, categories, addTo.value);

  const categoryNames = new Map(categories.map(group => [group.id, group.name]));
  const sort = $('librarySort').value;
  const groups = new Map(categories.map((group) => [group.id, []]));
  const pinned = [];
  let matches = 0;
  for (const item of saved) {
    const itemStatus = item.completed ? 'done' : item.watchedAt ? 'watching' : 'queued';
    if (status !== 'all' && status !== itemStatus) continue;
    if (query && ![item.title, item.owner, item.id, categoryNames.get(item.categoryId || ''), ...(item.partTitles || [])]
      .some(value => value?.toLowerCase().includes(query))) continue;
    if (item.pinned) pinned.push(item);
    else (groups.get(item.categoryId) || groups.get(''))?.push(item);
    matches += 1;
  }
  const container = $('libraryItems');
  const previous = new Map([...container.children].map((element) => [element.dataset.categoryId, element]));
  function sortRows(rows) {
    if (sort === 'added') rows.reverse().sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    else if (sort === 'progress') rows.sort((a, b) => guidePercent(b) - guidePercent(a));
    else rows.sort((a, b) => b.watchedAt - a.watchedAt);
  }
  sortRows(pinned);
  $('pinnedSection').hidden = !pinned.length;
  renderGuideRows($('pinnedItems'), pinned, categories);
  for (const group of categories) {
    const rows = groups.get(group.id);
    sortRows(rows);
    let section = previous.get(group.id);
    if (!section) {
      section = document.createElement('details');
      section.className = 'watch-category';
      section.dataset.categoryId = group.id;
      const title = document.createElement('summary');
      const list = document.createElement('ul');
      list.className = 'watch-list';
      section.append(title);
      if (group.id) {
        const actions = document.createElement('div');
        actions.className = 'watch-filter';
        const rename = document.createElement('button');
        rename.type = 'button';
        rename.textContent = '重命名';
        rename.addEventListener('click', () =>
          openLibraryCategoryDialog({ id: group.id, name: section.dataset.name }));
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.textContent = '删除分类';
        remove.addEventListener('click', () => {
          if (window.confirm('删除该分类？视频将移到「未分类」。')) {
            changeLibraryCategory({ action: 'remove', id: group.id });
          }
        });
        actions.append(rename, remove);
        section.append(actions);
      }
      section.append(list);
      section.addEventListener('toggle', async () => {
        if (section.open) renderGuideRows(list, section.watchEntries, section.watchCategories);
        const collapsed = !section.open;
        if ($('librarySearch').value.trim() || String(collapsed) === section.dataset.collapsed) return;
        section.dataset.collapsed = String(collapsed);
        if (!await changeLibraryCategory({ action: 'collapse', id: group.id, collapsed })) {
          section.dataset.collapsed = String(!collapsed);
          section.open = collapsed;
        }
      });
      container.append(section);
    }
    previous.delete(group.id);
    section.dataset.name = group.name;
    section.dataset.collapsed = String(group.collapsed);
    section.open = !!query || !group.collapsed;
    section.hidden = (!!query || status !== 'all') && !rows.length;
    section.querySelector('summary').textContent = `${group.name}（${rows.length}）`;
    section.watchEntries = rows;
    section.watchCategories = categories;
    if (section.open) renderGuideRows(section.querySelector('.watch-list'), rows, categories);
  }
  for (const section of previous.values()) recycleCovers(section);
  const visible = pinned.concat(...groups.values());
  showGuide(visible.find(entry => entry.id === selectedGuideId) || visible[0], categories);
  $('libraryEmpty').hidden = matches > 0;
  $('libraryEmpty').textContent = query || status !== 'all' ? '没有符合条件的视频' : '清单为空';
  $('libraryHistoryEmpty').hidden = history.length > 0;
  $('libraryClearHistory').hidden = history.length === 0;
  $('libraryHistoryCount').textContent = history.length ? String(history.length) : '';
  const historyList = $('libraryHistory');
  if (historyList.closest('details').open) {
    history.sort((a, b) => b.watchedAt - a.watchedAt);
    updateWatchRows(historyList, history, true);
  }
}

function watchClock(value) {
  const seconds = Math.floor(value) % 60;
  const minutes = Math.floor(value / 60);
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function updateWatchRows(list, entries, history, categories) {
  const previous = new Map([...list.children].map((row) => [row.dataset.id, row]));
  let cursor = list.firstElementChild;
  for (const item of entries) {
    let row = previous.get(item.id);
    if (!row) {
      row = document.createElement('li');
      row.dataset.id = item.id;
      const copy = document.createElement('span');
      copy.className = 'watch-copy';
      const title = document.createElement('strong');
      title.className = 'watch-title';
      const progress = document.createElement('span');
      progress.className = 'watch-progress';
      const meter = document.createElement('progress');
      meter.className = 'watch-meter';
      meter.setAttribute('aria-label', '当前分 P 观看进度');
      copy.append(title, progress, meter);
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'small';
      play.addEventListener('click', async () => {
        try {
          if (await window.api.libraryPlay(item.id)) return;
        } catch { /* Report the same error if the IPC fails. */ }
        toast('无法打开这条攻略', true);
      });
      row.append(copy, play);
      if (!history) {
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'small ghost';
        remove.textContent = '移出';
        remove.setAttribute('aria-label', `移出清单：${item.title}`);
        remove.addEventListener('click', () => window.api.libraryRemove(item.id).catch(() => toast('无法移出清单', true)));
        const category = document.createElement('select');
        category.className = 'sel watch-move';
        category.addEventListener('change', async () => {
          if (!await changeLibraryCategory({ action: 'move', id: category.value, video: item.id })) {
            category.value = category.dataset.current;
          }
        });
        row.append(category, remove);
      }
    }
    row.querySelector('.watch-title').textContent = item.title;
    if (!history) {
      const category = row.querySelector('.watch-move');
      category.setAttribute('aria-label', `移动分类：${item.title}`);
      fillLibraryCategorySelect(category, categories, item.categoryId);
      category.dataset.current = category.value;
    }
    row.querySelector('button').textContent = item.watchedAt ? '继续观看' : '开始跟跑';
    const position = item.positions[item.part];
    const meter = row.querySelector('.watch-meter');
    meter.hidden = !(position?.duration > 0);
    if (!meter.hidden) {
      meter.max = position.duration;
      meter.value = position.seconds;
    }
    row.querySelector('.watch-progress').textContent = [
      `P${item.part}`, position ? `${watchClock(position.seconds)} / ${watchClock(position.duration)}` :
        (!item.watchedAt ? '未观看' : ''), history ? fmtWatchedAt(item.watchedAt) : ''
    ].filter(Boolean).join(' · ');
    if (row !== cursor) list.insertBefore(row, cursor);
    cursor = row.nextElementSibling;
    previous.delete(item.id);
  }
  for (const row of previous.values()) row.remove();
}

function fmtWatchedAt(ts) {
  const n = Number(ts);
  if (!Number.isFinite(n) || n <= 0) return '';
  const d = new Date(n);
  const now = new Date();
  const hm = `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(now) - day(d)) / 86400000);
  if (diff === 0) return `今天 ${hm}`;
  if (diff === 1) return `昨天 ${hm}`;
  // 同一年内才省掉年份；否则「去年 12 月」会显示成「12月31日」被误读成今年
  if (diff > 1 && d.getFullYear() === now.getFullYear())
    return `${d.getMonth() + 1}月${d.getDate()}日 ${hm}`;
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`;
}

function setFloatState(next) {
  const current = typeof next === 'boolean' ? { running: next } : next || {};
  if (state.floatRunning && !current.running) renderPlaceButton(false);
  state.floatRunning = !!current.running;
  $('setDirectionOnly').checked = current.directionOnly === true;
  state.immersion = state.floatRunning && !!current.immersion;
  state.hoverFaded = state.immersion && !!current.hoverFaded;
  const badge = $('floatState');
  badge.textContent = !state.floatRunning
    ? '浮窗未启动'
    : state.immersion
      ? state.hoverFaded ? '沉浸中 · 已变淡' : '沉浸模式'
      : '浮窗运行中';
  if (current.directionOnly) badge.textContent = '纯方向模式';
  if (current.gameInactive) badge.textContent = '已切出游戏 · 浮窗隐藏';
  badge.className = 'badge ' + (state.floatRunning ? 'on' : 'off');
  $('setImmersion').checked = state.immersion;
}

/* ---------------------------------------------------------------- 设置 */

function currentLayout() {
  const bearing = state.boot.settings.bearing;
  return bearing.layouts.find((layout) => layout.id === bearing.activeLayoutId);
}

function renderLayouts(bearing) {
  const select = $('bearingLayout');
  const current = currentLayout();
  const options = bearing.layouts.map((layout) => {
    const option = document.createElement('option');
    option.value = layout.id;
    option.textContent = layout.name;
    return option;
  });
  select.replaceChildren(...options);
  select.value = current?.id || '';
  const defaultButton = $('btnLayoutDefault');
  defaultButton.disabled = !current || current.id === bearing.defaultLayoutId;
  defaultButton.textContent = current?.id === bearing.defaultLayoutId ? '启动默认布局' : '设为启动默认';
  const canEdit = current && !current.builtIn;
  for (const id of ['btnPickRoi', 'btnRenameLayout', 'btnDeleteLayout']) $(id).disabled = !canEdit;
  $('layoutStatus').textContent = current?.centered
    ? '当前布局已对准圆心，可用于同布局的视频。'
    : '启用方位箭头后，播放含小地图的片段即可自动定心。';
}

/**
 * 滑块左侧「已走过」的部分要填强调色，但 Chromium 的 range 没有对应的伪元素，
 * 只能把当前百分比写进 CSS 变量，由 console.css 里的渐变背景去画。
 */
function paintRange(el) {
  const min = Number(el.min) || 0;
  const max = Number(el.max) || 100;
  const pct = max > min ? ((Number(el.value) - min) / (max - min)) * 100 : 0;
  el.style.setProperty('--fill', `${Math.min(100, Math.max(0, pct))}%`);
}

function renderPlaybackHints() {
  const hotkeys = state.boot.settings.hotkeys || {};
  const immersionKey = prettify(hotkeys.toggleImmersion ?? 'Alt+I');
  const holdKey = prettify(hotkeys.holdSpeed ?? 'F8');
  const cycleKey = prettify(hotkeys.cycleSpeed ?? 'Alt+S');
  $('homePlayKey').textContent = prettify(hotkeys.togglePlay ?? 'Alt+Space');
  $('homeHideKey').textContent = prettify(hotkeys.toggleVisible ?? 'Alt+H');
  $('immersionHint').textContent =
    `按 ${immersionKey} 进入或退出。窗口贴合视频比例并穿透鼠标，退出后恢复原位置和大小。`;
  $('holdRateHint').textContent =
    `按住 ${holdKey} 使用这个倍速，松开恢复。`;
  $('sectionLoopHint').textContent = '点击浮窗 A–B 按钮' + (hotkeys.sectionLoop ? '或按 ' + prettify(hotkeys.sectionLoop) : '') +
    '，依次设置起点、终点、退出循环。区间至少 1 秒，右键按钮可随时清除。';
  $('slowPlaybackRateHint').textContent = hotkeys.holdSlow
    ? '按住 ' + prettify(hotkeys.holdSlow) + ' 使用这个倍速，松开恢复。' : '可在快捷键中绑定长按慢放。';
  $('cycleSpeedHint').textContent =
    `${cycleKey} 在 1、1.25、1.5 和 2 倍之间切换。常规倍速会自动保存。`;
}

function renderGamepadDevices(settings) {
  const enabled = settings.gamepad?.enabled !== false;
  const models = state.boot.gamepadModels || [];
  const names = Array.from(new Set(models.map((model) => GAMEPAD_NAMES.get(model)).filter(Boolean)));
  const text = !enabled ? '后台手柄检测已关闭' : names.length
    ? `已识别 ${names.join('、')}`
    : '等待手柄输入。连接后动一下摇杆即可检查识别状态。';
  const status = $('gamepadStatus');
  if (status.textContent !== text) status.textContent = text;
}

function fillSettings(settings) {
  $('setPin').checked = !!settings.pinned;
  $('setPass').checked = !!settings.clickThrough;

  // 沉浸模式防遮挡（我方自用开关）
  $('setStoryHide').checked = !!(settings.storyAutoHide && settings.storyAutoHide.enabled);
  // 老 settings.json 可能没有 showBox 字段，默认显示（排查期需要它）
  $('setStoryBox').checked = !(settings.storyAutoHide && settings.storyAutoHide.showBox === false);
  $('setAvoidHide').checked = settings.avoidHideEnabled !== false;
  setRange('setAvoidHold', 'avoidHoldVal', settings.avoidHideHold, 4, 's');
  $('setCombatFade').checked = settings.combatFadeEnabled !== false;
  setRange('setCombatOpacity', 'combatOpacityVal', settings.combatOpacity, 75, '%');
  // 上游：手柄开关
  $('setGamepadEnabled').checked = settings.gamepad?.enabled !== false;
  renderGamepadDevices(settings);
  fillTuning(settings);
  $('setImmersion').checked = state.immersion;
  $('setHoverFade').checked = settings.hoverFadeEnabled !== false;
  for (const key of FOLLOW_OPTIONS) $(key).value = String(settings[key]);
  const holdRate = Number(settings.holdPlaybackRate);
  $('setHoldRate').value = String(HOLD_RATES.includes(holdRate) ? holdRate : 2);
  renderPlaybackHints();
  // 老 settings.json 没这个字段，默认视为开启
  $('setClipboardWatch').checked = settings.watchClipboardLinks === true;
  $('setTuckLauncherDuringPlayback').checked = settings.tuckLauncherDuringPlayback === true;
  $('setResumeOnLaunch').checked = settings.resumeOnLaunch !== false;

  const op = Math.round((settings.opacity ?? 1) * 100);
  $('setOpacity').value = String(op);
  $('opacityVal').textContent = op + '%';

  const vol = settings.volume ?? 100;
  $('setVolume').value = String(vol);
  $('volumeVal').textContent = vol + '%';

  const b = settings.bearing || {};
  $('setBearing').checked = !!b.enabled;
  $('setBearingSize').value = String(b.radius ?? 110);
  $('sizeVal').textContent = String(b.radius ?? 110);

  renderLayouts(b);

  // 所有滑块都要刷 --fill：只刷写死的那三个，其余滑块加载时
  // 左边那段蓝色会停在 CSS 默认的 50%，和右边显示的数字对不上
  for (const el of document.querySelectorAll('input[type="range"]')) paintRange(el);

  // 魔改扩展：字幕 / 弹幕开关回填
  $('setSubtitleSprite').checked = settings.enableSubtitleSprite === true;
  $('setSubHideNative').checked = settings.subtitleHideNative !== false;
  $('setDanmaku').checked = settings.enableDanmakuProjection === true;

  // 字幕外观
  setRange('setSubScale', 'subScaleVal', settings.subtitleScale, 100, '%');
  setRange('setSubOffset', 'subOffsetVal', settings.subtitleOffset, 230, 'px');
  setRange('setSubBg', 'subBgVal', settings.subtitleBgOpacity, 70, '%');
  setRange('setSubRadius', 'subRadiusVal', settings.subtitleRadius, 8, 'px');
  setRange('setSubWeight', 'subWeightVal', settings.subtitleWeight, 800, '');
  setRange('setSubMaxWidth', 'subMaxWidthVal', settings.subtitleMaxWidth, 88, '%');
  setRange('setSubHold', 'subHoldVal', settings.subtitleHold, 3, 's');
  $('setSubColor').value = /^#[0-9a-f]{6}$/i.test(settings.subtitleColor || '')
    ? settings.subtitleColor
    : '#ffffff';
  $('setSubStroke').value = settings.subtitleStroke || 'outline';

  // 弹幕外观
  setRange('setDmArea', 'dmAreaVal', settings.danmakuArea, 50, '%');
  setRange('setDmOpacity', 'dmOpacityVal', settings.danmakuOpacity, 80, '%');
  setRange('setDmScale', 'dmScaleVal', settings.danmakuScale, 100, '%');
  setRange('setDmSpeed', 'dmSpeedVal', settings.danmakuSpeed, 50, '');
  setRange('setDmWeight', 'dmWeightVal', settings.danmakuWeight, 700, '');
  setRange('setDmMax', 'dmMaxVal', settings.danmakuMax, 60, '');
  $('setDmStroke').checked = settings.danmakuStroke !== false;
  $('setDmHideNative').checked = settings.danmakuHideNative !== false;

  // 视觉绿弧
  $('setGreenArc').checked = settings.enableVisionGreenArc === true;
  $('setOverlayRadar').checked = settings.overlayRadar === true;
  $('setAlertEnabled').checked = settings.alertEnabled === true;

  // 播放与托盘
  $('setPlaybackRate').value = String(settings.playbackRate ?? 1);
  $('setRatioLock').checked = settings.ratioLocked === true;
  setRange('setSnapAdjust', 'snapAdjustVal', settings.snapAdjustment, 0, 'px');
  $('setMuted').checked = settings.muted === true;
  $('setCloseToTray').checked = settings.closeToTray !== false;
  $('setTrayClickFloat').checked = settings.trayClickAction === 'float';

  // 转向提醒
  $('setTurnReminder').checked = settings.enableTurnReminder !== false;
  $('setTurnLR').checked = settings.turnEnableLR !== false;
  $('setTurnUD').checked = settings.turnEnableUD !== false;

  // 字幕行为开关
  $('setSubUseApi').checked = settings.subtitleUseApi !== false;
  $('setSubMergeOverlap').checked = settings.subtitleMergeOverlap !== false;
  $('setSubHideOnPause').checked = settings.subtitleHideOnPause === true;
  $('setSubAutoOpen').checked = settings.subtitleAutoOpen !== false;
  $('setSubPos').value = settings.subtitlePos || 'center';
  $('setSubKeepRatio').checked = settings.subtitleKeepRatio !== false;
  $('setSubFade').checked = settings.subtitleFade !== false;

  // 转向外观
  setRange('setTurnOffset', 'turnOffsetVal', settings.turnOffset, 400, 'px');
  setRange('setTurnScale', 'turnScaleVal', settings.turnScale, 100, '%');
  setRange('setTurnDuration', 'turnDurationVal', settings.turnDuration, 2, 's');
  setRange('setTurnOpacity', 'turnOpacityVal', settings.turnOpacity, 85, '%');
  setRange('setTurnPosY', 'turnPosYVal', settings.turnPosY, 50, '%');
  setRange('setTurnPosX', 'turnPosXVal', settings.turnPosX, 50, '%');
  $('setTurnColor').value = /^#[0-9a-f]{6}$/i.test(settings.turnColor || '')
    ? settings.turnColor
    : '#49b2fc';
}

/**
 * 字幕来源状态：每秒刷一次。
 *
 * 三种情况要能一眼分清 —— API 拿到字幕轨 / 接口没给而降级抓网页 / 两边都没有，
 * 否则用户只会看到「屏幕上没有字幕」，不知道是哪一环出的问题。
 */
async function pollSubtitleStatus() {
  const el = $('subSourceText');
  if (!el) return;
  try {
    const st = await window.api.subtitleStatus();
    if (!st) {
      el.textContent = '等待视频载入…';
      return;
    }
    if (!st.enabled) {
      el.textContent = '字幕精灵未开启';
      return;
    }
    if (st.mode === 'api') el.textContent = `官方接口加载成功（${st.count} 条）`;
    else if (st.mode === 'dom') el.textContent = '接口无字幕，已降级为网页抓取';
    else el.textContent = '未识别到字幕';
  } catch {
    el.textContent = '读取状态失败';
  }
}

/** 把范围控件的值写进去，同时刷新右侧数值 */
function setRange(id, valId, value, fallback, suffix) {
  const el = $(id);
  if (!el) return;
  const v = Number.isFinite(Number(value)) ? Number(value) : fallback;
  el.value = String(v);
  const label = $(valId);
  if (label) label.textContent = `${v}${suffix}`;
  // 设完值必须重画填充条，否则蓝色那段还停在旧位置
  paintRange(el);
}

/**
 * 绑定一个字幕/弹幕外观滑块：拖动时实时下发，松手才落盘。
 *
 * 用 input 事件做实时预览、change 事件做持久化，避免拖动过程中
 * 每一帧都写一次 settings.json。
 */
function bindStyleRange(id, valId, suffix, makePatch) {
  const el = $(id);
  if (!el) return;
  const label = $(valId);
  const paint = () => {
    if (label) label.textContent = `${el.value}${suffix}`;
  };
  el.addEventListener('input', () => {
    paint();
    window.api.save(makePatch(Number(el.value)));
  });
  el.addEventListener('change', () => {
    paint();
    window.api.save(makePatch(Number(el.value)));
  });
}

/**
 * 识别健康度：最近 60 帧的成功率与失败分类。
 * 用来回答「为什么画面上没有箭头」—— 区分「识别停了」和「在跑但认不出来」。
 */
function renderHealth(st) {
  const sum = $('healthSummary');
  const ok = $('healthLastOk');
  const why = $('healthReason');
  if (!sum || !ok || !why) return;

  if (!st) {
    sum.textContent = '等待视频载入…';
    sum.classList.remove('bad');
    ok.textContent = '—';
    why.textContent = '—';
    return;
  }

  const win = st.window || 0;
  const good = st.ok || 0;
  const pct = win ? Math.round((good / win) * 100) : 0;
  const parts = [`最近 ${win} 帧 成功 ${good}（${pct}%）`];
  if (st.noMap) parts.push(`无小地图 ${st.noMap}`);
  if (st.noRoi) parts.push(`未框选 ${st.noRoi}`);
  if (st.hold) parts.push(`疑似反向 ${st.hold}`);
  sum.textContent = parts.join(' · ');
  sum.classList.toggle('bad', win > 0 && good === 0);

  // 超过 5 秒没有更新：识别循环停了（视频暂停 / 开关关闭）
  if (st.ageMs != null && st.ageMs > 5000) {
    ok.textContent = `识别已停止更新（${Math.round(st.ageMs / 1000)} 秒前）`;
    ok.classList.add('bad');
  } else if (st.lastOkAt) {
    const agoSec = Math.max(0, Math.round((Date.now() - st.lastOkAt) / 100) / 10);
    ok.textContent = `${agoSec} 秒前`;
    ok.classList.remove('bad');
  } else {
    ok.textContent = '还没成功过';
    ok.classList.add('bad');
  }

  why.textContent = st.lastReason || (good ? '正常' : '—');
  why.classList.toggle('bad', !!st.lastReason);
}

async function pollHealth() {
  try {
    renderHealth(await window.api.bearingStats());
  } catch {
    /* 主进程还没就绪 */
  }
}

function wireSettings() {
  $('btnBackupSettings').addEventListener('click', async () => {
    const ok = await window.api.action('backup-settings').catch(() => false);
    toast(ok ? '已备份到数据目录的 backups 文件夹' : '备份失败，请检查磁盘和目录权限', !ok);
  });
  /* ---- 魔改扩展：字幕 / 弹幕 ---- */
  $('setSubtitleSprite').addEventListener('change', (event) => {
    const on = event.target.checked;
    state.boot.settings.enableSubtitleSprite = on;
    window.api.save({ enableSubtitleSprite: on });
    toast(on ? '已启用底部字幕精灵' : '已关闭字幕精灵');
    pollSubtitleStatus();
  });
  $('setSubHideNative').addEventListener('change', (event) => {
    const on = event.target.checked;
    state.boot.settings.subtitleHideNative = on;
    window.api.save({ subtitleHideNative: on });
    toast(on ? '已隐藏播放器原生字幕' : '原生字幕恢复显示');
  });
  $('setDanmaku').addEventListener('change', (event) => {
    const on = event.target.checked;
    state.boot.settings.enableDanmakuProjection = on;
    window.api.save({ enableDanmakuProjection: on });
    toast(on ? '已启用全屏弹幕投影' : '已关闭弹幕投影');
  });
  $('btnSubRefetch').addEventListener('click', async () => {
    const btn = $('btnSubRefetch');
    btn.disabled = true;
    try {
      const r = await window.api.subtitleRefetch();
      if (!r || !r.ok) {
        const why =
          r && r.reason === 'no-video'
            ? '还没有载入视频'
            : r && r.reason === 'api-off'
              ? '官方字幕接口已关闭'
              : '读取失败';
        toast(why, true);
      } else if (r.count) {
        toast(`已读取 ${r.count} 条字幕`);
      } else {
        toast('该视频没有可用字幕轨，继续使用网页抓取', true);
      }
    } catch {
      toast('读取失败', true);
    } finally {
      btn.disabled = false;
      pollSubtitleStatus();
    }
  });

  /* ---- 魔改扩展：字幕外观 ---- */
  bindStyleRange('setSubScale', 'subScaleVal', '%', (v) => ({ subtitle: { scale: v } }));
  bindStyleRange('setSubOffset', 'subOffsetVal', 'px', (v) => ({ subtitle: { offset: v } }));
  bindStyleRange('setSubBg', 'subBgVal', '%', (v) => ({ subtitle: { bgOpacity: v } }));
  bindStyleRange('setSubRadius', 'subRadiusVal', 'px', (v) => ({ subtitle: { radius: v } }));
  bindStyleRange('setSubWeight', 'subWeightVal', '', (v) => ({ subtitle: { weight: v } }));
  bindStyleRange('setSubMaxWidth', 'subMaxWidthVal', '%', (v) => ({ subtitle: { maxWidth: v } }));
  bindStyleRange('setSubHold', 'subHoldVal', 's', (v) => ({ subtitle: { hold: v } }));

  $('setSubColor').addEventListener('change', (event) => {
    window.api.save({ subtitle: { color: event.target.value } });
  });
  $('setSubStroke').addEventListener('change', (event) => {
    window.api.save({ subtitle: { stroke: event.target.value } });
  });

  /* ---- 魔改扩展：弹幕外观 ---- */
  bindStyleRange('setDmArea', 'dmAreaVal', '%', (v) => ({ danmaku: { area: v } }));
  bindStyleRange('setDmOpacity', 'dmOpacityVal', '%', (v) => ({ danmaku: { opacity: v } }));
  bindStyleRange('setDmScale', 'dmScaleVal', '%', (v) => ({ danmaku: { scale: v } }));
  bindStyleRange('setDmSpeed', 'dmSpeedVal', '', (v) => ({ danmaku: { speed: v } }));
  bindStyleRange('setDmWeight', 'dmWeightVal', '', (v) => ({ danmaku: { weight: v } }));
  bindStyleRange('setDmMax', 'dmMaxVal', '', (v) => ({ danmaku: { max: v } }));
  $('setDmHideNative').addEventListener('change', (event) => {
    state.boot.settings.danmakuHideNative = event.target.checked;
    window.api.save({ danmakuHideNative: event.target.checked });
    toast(event.target.checked ? '已隐藏播放器原生弹幕' : '原生弹幕恢复显示');
  });
  $('setDmStroke').addEventListener('change', (event) => {
    window.api.save({ danmaku: { stroke: event.target.checked } });
  });

  /* ---- 魔改扩展：数据目录 / 字幕外观重置 ---- */
  $('btnOpenData').addEventListener('click', () => {
    window.api.action('open-data');
  });

  $('btnSubReset').addEventListener('click', () => {
    // 字幕外观恢复出厂：只动外观，不动开关和来源设置
    const def = {
      scale: 100,
      color: '#ffffff',
      stroke: 'outline',
      pos: 'center',
      offset: 230,
      bgOpacity: 70,
      keepRatio: true,
      fade: true,
      hold: 3,
      maxWidth: 88,
      weight: 800,
      radius: 8
    };
    window.api.save({ subtitle: def }).then(() => {
      state.boot.settings = {
        ...state.boot.settings,
        subtitleScale: def.scale,
        subtitleColor: def.color,
        subtitleStroke: def.stroke,
        subtitlePos: def.pos,
        subtitleOffset: def.offset,
        subtitleBgOpacity: def.bgOpacity,
        subtitleKeepRatio: def.keepRatio,
        subtitleFade: def.fade,
        subtitleHold: def.hold,
        subtitleMaxWidth: def.maxWidth,
        subtitleWeight: def.weight,
        subtitleRadius: def.radius
      };
      fillSettings(state.boot.settings);
      toast('字幕外观已恢复默认');
    });
  });

  /* ---- 魔改扩展：视觉绿弧 / 播放 / 托盘 ---- */
  $('setAlertEnabled').addEventListener('change', (event) => {
    const on = event.target.checked;
    state.boot.settings.alertEnabled = on;
    window.api.save({ alertEnabled: on });
    toast(on ? '已开启放大提醒' : '已关闭放大提醒');
  });


  $('btnAlertPlace').addEventListener('click', async () => {
    if (!state.boot.settings.alertEnabled) {
      toast('先打开「放大提醒」再拖位置', true);
      return;
    }
    const placing = await window.api.alertPlace();
    $('btnAlertPlace').textContent = placing ? '完成（点这里锁定）' : '拖动提醒窗位置';
    toast(placing ? '直接拖动屏幕上的提醒窗，拖好再点一次' : '提醒窗位置已记住');
  });

  $('setOverlayRadar').addEventListener('change', (event) => {
    const on = event.target.checked;
    state.boot.settings.overlayRadar = on;
    window.api.save({ overlayRadar: on });
    toast(on ? '已切换到四轴罗盘雷达' : '已切回原版圆环箭头');
  });

  $('setGreenArc').addEventListener('change', (event) => {
    const on = event.target.checked;
    state.boot.settings.enableVisionGreenArc = on;
    window.api.save({ enableVisionGreenArc: on });
    toast(on ? '已开启镜头朝向绿弧（可能乱飘）' : '已关闭绿弧，扇形识别不再运行');
  });

  $('setPlaybackRate').addEventListener('change', (event) => {
    const rate = Number(event.target.value);
    state.boot.settings.playbackRate = rate;
    window.api.playbackUpdate({ playbackRate: rate });
    toast(`常规倍速 ${rate}×`);
  });

  bindStyleRange('setSnapAdjust', 'snapAdjustVal', 'px', (v) => ({ snapAdjustment: v }));

  $('setRatioLock').addEventListener('change', (event) => {
    const on = event.target.checked;
    state.boot.settings.ratioLocked = on;
    window.api.save({ ratioLocked: on });
    toast(on ? '已锁定 16:9' : '已解除比例锁定');
  });

  $('setMuted').addEventListener('change', (event) => {
    state.boot.settings.muted = event.target.checked;
    window.api.playbackUpdate({ muted: event.target.checked });
  });

  $('setCloseToTray').addEventListener('change', (event) => {
    state.boot.settings.closeToTray = event.target.checked;
    window.api.save({ closeToTray: event.target.checked });
    toast(event.target.checked ? '关闭启动器时会收进托盘' : '关闭启动器会直接退出');
  });

  $('setTrayClickFloat').addEventListener('change', (event) => {
    const action = event.target.checked ? 'float' : 'launcher';
    state.boot.settings.trayClickAction = action;
    window.api.save({ trayClickAction: action });
    toast(event.target.checked ? '托盘单击切换浮窗' : '托盘单击显示启动器');
  });

  /* ---- 魔改扩展：字幕行为开关 ---- */
  const subSwitch = (id, key, onText, offText) => {
    $(id).addEventListener('change', (event) => {
      const on = event.target.checked;
      state.boot.settings[key] = on;
      window.api.save({ [key]: on });
      if (onText) toast(on ? onText : offText);
    });
  };
  subSwitch('setSubUseApi', 'subtitleUseApi', '优先使用官方字幕接口', '只用网页抓取');
  subSwitch('setSubMergeOverlap', 'subtitleMergeOverlap', '多行字幕合并显示', '只显示最新一条');
  subSwitch('setSubHideOnPause', 'subtitleHideOnPause', '暂停时隐藏字幕', '暂停时保持显示');
  subSwitch('setSubAutoOpen', 'subtitleAutoOpen', '会自动点开播放器字幕', '不会改动播放器字幕按钮');

  $('setSubPos').addEventListener('change', (event) => {
    window.api.save({ subtitle: { pos: event.target.value } });
  });
  $('setSubKeepRatio').addEventListener('change', (event) => {
    window.api.save({ subtitle: { keepRatio: event.target.checked } });
  });
  $('setSubFade').addEventListener('change', (event) => {
    window.api.save({ subtitle: { fade: event.target.checked } });
  });

  /* ---- 魔改扩展：转向外观 ---- */
  bindStyleRange('setTurnOffset', 'turnOffsetVal', 'px', (v) => ({ turn: { offset: v } }));
  bindStyleRange('setTurnScale', 'turnScaleVal', '%', (v) => ({ turn: { scale: v } }));
  bindStyleRange('setTurnDuration', 'turnDurationVal', 's', (v) => ({ turn: { duration: v } }));
  bindStyleRange('setTurnOpacity', 'turnOpacityVal', '%', (v) => ({ turn: { opacity: v } }));
  bindStyleRange('setTurnPosY', 'turnPosYVal', '%', (v) => ({ turn: { posY: v } }));
  bindStyleRange('setTurnPosX', 'turnPosXVal', '%', (v) => ({ turn: { posX: v } }));
  $('setTurnColor').addEventListener('change', (event) => {
    window.api.save({ turn: { color: event.target.value } });
  });

  /* ---- 魔改扩展：转向提醒 ---- */
  $('setTurnReminder').addEventListener('change', (event) => {
    state.boot.settings.enableTurnReminder = event.target.checked;
    window.api.save({ enableTurnReminder: event.target.checked });
    toast(event.target.checked ? '已启用转向提醒' : '已关闭转向提醒');
  });
  $('setTurnLR').addEventListener('change', (event) => {
    state.boot.settings.turnEnableLR = event.target.checked;
    window.api.save({ turn: { enableLR: event.target.checked } });
  });
  $('setTurnUD').addEventListener('change', (event) => {
    state.boot.settings.turnEnableUD = event.target.checked;
    window.api.save({ turn: { enableUD: event.target.checked } });
  });

  $('setImmersion').addEventListener('change', async (event) => {
    try {
      await window.api.action('immersion', event.target.checked);
    } catch {
      $('setImmersion').checked = state.immersion;
      toast('切换沉浸模式失败，请重试', true);
    }
  });
  $('setHoverFade').addEventListener('change', (event) => {
    const enabled = event.target.checked;
    state.boot.settings.hoverFadeEnabled = enabled;
    window.api.save({ hoverFadeEnabled: enabled });
  });
  for (const key of FOLLOW_OPTIONS) {
    $(key).onchange = async event => {
      const value = Number(event.target.value);
      try {
        await window.api.save({ [key]: value });
        state.boot.settings[key] = value;
      } catch {
        $(key).value = String(state.boot.settings[key]);
        toast('设置未保存', true);
      }
    };
  }
  $('setHoldRate').addEventListener('change', (event) => {
    const holdRate = Number(event.target.value);
    if (!HOLD_RATES.includes(holdRate)) return;
    state.boot.settings.holdPlaybackRate = holdRate;
    window.api.save({ holdPlaybackRate: holdRate });
  });

  $('setClipboardWatch').addEventListener('change', async (event) => {
    const input = event.currentTarget;
    try { await window.api.save({ watchClipboardLinks: input.checked }); }
    catch { input.checked = state.boot.settings.watchClipboardLinks === true; toast('设置未保存', true); }
  });

  $('setTuckLauncherDuringPlayback').addEventListener('change', async (event) => {
    const input = event.currentTarget;
    try {
      await window.api.save({ tuckLauncherDuringPlayback: input.checked });
    } catch {
      input.checked = state.boot.settings.tuckLauncherDuringPlayback === true;
      toast('窗口设置未保存，请重试', true);
    }
  });

  $('setResumeOnLaunch').addEventListener('change', (e) => {
    state.boot.settings.resumeOnLaunch = e.target.checked;
    window.api.save({ resumeOnLaunch: e.target.checked });
  });

  $('setPin').addEventListener('change', (e) => window.api.action('pin', e.target.checked));

  $('setAvoidHide').addEventListener('change', (e) => {
    const on = e.target.checked;
    state.boot.settings.avoidHideEnabled = on;
    window.api.save({ avoidHideEnabled: on });
  });

  bindStyleRange('setAvoidHold', 'avoidHoldVal', 's', (v) => ({ avoidHideHold: v }));

  $('setStoryHide').addEventListener('change', (e) => {
    const on = e.target.checked;
    state.boot.settings.storyAutoHide = state.boot.settings.storyAutoHide || {};
    state.boot.settings.storyAutoHide.enabled = on;
    // 浮窗隐藏并进这个总开关：用户要的是「剧情时全部收起」，
    // 分成两个开关只会让人不确定该开哪个。
    state.boot.settings.storyAutoHide.hideFloat = on;
    window.api.save({ storyAutoHide: { enabled: on, hideFloat: on } });
  });

  $('setStoryBox').addEventListener('change', (e) => {
    const on = e.target.checked;
    state.boot.settings.storyAutoHide = state.boot.settings.storyAutoHide || {};
    state.boot.settings.storyAutoHide.showBox = on;
    window.api.save({ storyAutoHide: { showBox: on } });
  });

  $('setCombatFade').addEventListener('change', (e) => {
    const on = e.target.checked;
    state.boot.settings.combatFadeEnabled = on;
    window.api.save({ combatFadeEnabled: on });
  });

  bindStyleRange('setCombatOpacity', 'combatOpacityVal', '%', (v) => ({ combatOpacity: v }));

  $('setPass').addEventListener('change', (e) => {
    window.api.action('pass', e.target.checked);
    if (e.target.checked) toast('鼠标穿透已开启，按 Alt+L 关闭');
  });

  $('setOpacity').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('opacityVal').textContent = v + '%';
    window.api.action('opacity', v / 100);
  });

  $('setVolume').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('volumeVal').textContent = v + '%';
    state.boot.settings.volume = v;
    window.api.save({ volume: v, muted: v === 0 });
  });

  $('btnLogin').addEventListener('click', () => window.api.action('login'));
}

/**
 * 按钮文案只认主进程返回的真实状态，界面不自行推断。
 * 主进程是唯一真相源：关掉箭头开关、启动器重开都会改变放置状态。
 */
function renderPlaceButton(placing) {
  state.placing = !!placing;
  $('btnPlace').textContent = placing ? '锁定位置' : '摆放方位标记';
  // 摆放中整颗按钮高亮，提醒「再点一次才算锁定」
  $('btnPlace').classList.toggle('active', !!placing);
}

async function syncPlaceButton() {
  try {
    renderPlaceButton(await window.api.overlayPlaceState());
  } catch (_) {
    // 老版主进程没有查询接口时保持默认文案，不影响其它设置
  }
}

async function changeLayout(command, message) {
  try {
    const result = await window.api.updateBearingLayout(command);
    if (result.bearing) state.boot.settings.bearing = result.bearing;
    fillSettings(state.boot.settings);
    if (!result.ok) toast(LAYOUT_FAIL[result.reason] || '布局未保存，请重试', true);
    else if (message) toast(message);
    return result.ok;
  } catch {
    fillSettings(state.boot.settings);
    toast('布局未保存，请重试', true);
    return false;
  }
}

function showLayoutNameForm(mode) {
  const form = $('layoutNameForm');
  const layout = currentLayout();
  form.dataset.mode = mode;
  form.dataset.id = layout?.id || '';
  $('layoutName').value = mode === 'rename' ? layout.name : '';
  $('btnSaveLayoutName').textContent = mode === 'rename' ? '保存名称' : '去框选';
  form.hidden = false;
  $('layoutName').focus();
  $('layoutName').select();
}

async function startLayoutCalibration(command) {
  try {
    const result = await window.api.action('calib', command);
    if (result === true) return true;
    if (result === 'click-through') {
      toast('请先在「浮窗」关闭鼠标穿透，再框选', true);
      return false;
    }
  } catch {
    toast('未能打开框选，请重试', true);
    return false;
  }
  toast('请先启动跟跑并找到视频里的小地图', true);
  return false;
}

const markerInputs = { arrow: 'markerArrow', view: 'markerView', smoothing: 'markerSmoothing',
  rate: 'markerRate', thickness: 'markerThickness', opacity: 'markerOpacity' };
let discPlacing = false;

function renderDiscPosition(placing) {
  const { disc, enabled } = state.boot.settings.gamepad;
  discPlacing = !!placing && enabled;
  $('btnDiscPlace').disabled = !enabled;
  $('btnDiscPlace').textContent = discPlacing ? '完成摆放' : '拖动摆放';
  $('btnDiscPlace').setAttribute('aria-pressed', String(discPlacing));
  $('discPosition').textContent = discPlacing ? '拖动屏幕上的圆盘，完成后保存。'
    : disc.x == null ? '主屏幕中央' : '自定义位置 · ' + disc.x + ', ' + disc.y;
}

function showTuningValue(input) {
  $(input.id + 'Val').textContent = input.value + (input.id === 'discRadius' ? ' px' : '%');
}

function fillTuning(settings) {
  $('setFollowGame').checked = settings.followGame === true;
  const style = settings.markerStyle;
  document.documentElement.style.setProperty('--arrow-color', style.arrow);
  document.documentElement.style.setProperty('--view-color', style.view);
  for (const [key, id] of Object.entries(markerInputs)) $(id).value = style[key];
  $('discRadius').value = settings.gamepad.disc.radius;
  $('discThreshold').value = Math.round(settings.gamepad.stick.threshold * 100);
  for (const id of ['markerThickness', 'markerOpacity', 'discRadius', 'discThreshold']) showTuningValue($(id));
  renderDiscPosition(discPlacing);
}

function wireTuning() {
  $('setFollowGame').addEventListener('change', e => window.api.save({ followGame: e.target.checked }));
  $('setDirectionOnly').addEventListener('change', async e => {
    const on = e.target.checked;
    const enabled = await window.api.action('direction-only', on);
    e.target.checked = !!enabled;
    if (on && !enabled) toast('请先启动跟跑，并在「方位标定」开启方位箭头', true);
  });
  for (const button of document.querySelectorAll('[data-corner]')) {
    button.addEventListener('click', async () => {
      if (!await window.api.action('float-corner', button.dataset.corner)) toast('请先启动跟跑，并退出沉浸或全屏模式', true);
    });
  }
  for (const [key, id] of Object.entries(markerInputs)) {
    const input = $(id);
    input.addEventListener('change', () => {
      const value = input.type === 'range' ? Number(input.value) : input.value;
      window.api.save({ markerStyle: { [key]: value } });
    });
  }
  for (const id of ['markerThickness', 'markerOpacity', 'discRadius', 'discThreshold']) {
    $(id).addEventListener('input', e => showTuningValue(e.target));
  }
  $('discRadius').addEventListener('change', e => window.api.save({ gamepadTuning: { radius: Number(e.target.value) } }));
  $('discThreshold').addEventListener('change', e => window.api.save({ gamepadTuning: { threshold: Number(e.target.value) / 100 } }));
  $('btnDiscCenter').addEventListener('click', async () => {
    await window.api.save({ gamepadTuning: { center: true } });
    renderDiscPosition(false);
  });
  $('btnDiscPlace').addEventListener('click', async () => {
    renderDiscPosition(await window.api.action('disc-place', !discPlacing));
  });
  const finish = () => {
    if (discPlacing && (document.hidden || !$('tab-hotkeys').checked)) {
      renderDiscPosition(false);
      window.api.action('disc-place', false);
    }
  };
  document.addEventListener('visibilitychange', finish);
  for (const tab of document.querySelectorAll('.nav-radio')) tab.addEventListener('change', finish);
}

function wireBearing() {
  wireTuning();
  $('setBearing').addEventListener('change', async (event) => {
    const on = event.target.checked;
    state.boot.settings.bearing = await window.api.overlayEnable(on);
    if (on) toast(`已开启方位箭头 · ${currentLayout().name}`);
    fillSettings(state.boot.settings);
    await syncPlaceButton();
  });

  $('setBearingSize').addEventListener('input', (e) => {
    const v = Number(e.target.value);
    $('sizeVal').textContent = String(v);
    state.boot.settings.bearing.radius = v;
    window.api.overlayRadius(v);
  });

  $('bearingLayout').addEventListener('change', (event) => {
    $('layoutNameForm').hidden = true;
    changeLayout({ op: 'select', id: event.target.value });
  });
  $('btnLayoutDefault').addEventListener('click', () => {
    changeLayout({ op: 'default', id: currentLayout().id }, '下次启动会使用此布局');
  });
  $('btnNewLayout').addEventListener('click', () => showLayoutNameForm('create'));
  $('btnRenameLayout').addEventListener('click', () => showLayoutNameForm('rename'));
  $('btnCancelLayoutName').addEventListener('click', () => { $('layoutNameForm').hidden = true; });
  $('layoutNameForm').addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const name = $('layoutName').value.trim().replace(/\s+/g, ' ');
    if (!name) return toast(LAYOUT_FAIL.name, true);
    const op = form.dataset.mode;
    const id = form.dataset.id;
    if (state.boot.settings.bearing.layouts.some((layout) =>
      (op !== 'rename' || layout.id !== id) && layout.name.toLowerCase() === name.toLowerCase()
    )) return toast(LAYOUT_FAIL.duplicate, true);
    const ok = op === 'rename'
      ? await changeLayout({ op, id, name }, '已保存布局名称')
      : await startLayoutCalibration({ op: 'create', name });
    if (ok) form.hidden = true;
  });
  $('btnDeleteLayout').addEventListener('click', () => {
    const layout = currentLayout();
    if (layout && window.confirm(`删除布局「${layout.name}」？`)) {
      changeLayout({ op: 'remove', id: layout.id }, '已删除布局');
    }
  });
  $('btnPickRoi').addEventListener('click', () => {
    const layout = currentLayout();
    if (layout) startLayoutCalibration({ op: 'calibrate', id: layout.id });
  });

  $('btnAutoCenter').addEventListener('click', async () => {
    if (!state.boot.settings.bearing.enabled) return toast(AUTO_CENTER_FAIL.disabled, true);
    if (!(await window.api.action('autocenter'))) toast(AUTO_CENTER_FAIL['no-video'], true);
    else toast('正在对准：请保持视频播放，有转向的画面更容易成功');
  });

  $('btnPlace').addEventListener('click', async () => {
    if (!state.boot.settings.bearing.enabled) {
      toast('先打开「显示方位箭头」', true);
      return;
    }
    // 关键：不传参数，让主进程按当前状态切换。
    // 以前这里硬写 true，第二下点「锁定位置」只是又进了一次放置模式，
    // 红圈永远退出不了拖动状态，看起来就像「怎么点都锁不上」。
    const placing = await window.api.overlayPlace();
    renderPlaceButton(placing);
    toast(
      placing
        ? '把标记圈拖到游戏里的小地图上，再点一次「锁定位置」'
        : '已锁定位置，标记圈不会再被拖动；下次启动仍在这里'
    );
  });

  $('btnDumpRoi').addEventListener('click', () => {
    window.api.action('dump');
    toast('正在抓取识别区域…');
  });

  $('btnOpenDump').addEventListener('click', async () => {
    const dir = await window.api.revealDump();
    toast(`导出目录：${dir}`);
  });

}

/* --------------------------------------------------------------- 热键 */

function wireHotkeys() {
  $('setGamepadEnabled').addEventListener('change', async (event) => {
    const input = event.currentTarget;
    try {
      await window.api.save({ gamepadEnabled: input.checked });
    } catch {
      input.checked = state.boot.settings.gamepad?.enabled !== false;
      toast('手柄开关未保存，请重试', true);
    }
  });
  $('btnResetHk').addEventListener('click', async () => {
    const res = await window.api.resetHotkeys();
    state.boot.settings.hotkeys = res.hotkeys;
    state.boot.hookRunning = res.hookRunning;
    renderHotkeys();
    reportFailed(res.failed);
  });

  $('btnResetGp').addEventListener('click', async () => {
    state.boot.settings.gamepad = await window.api.resetGamepad();
    renderGamepad();
    toast('手柄方位已恢复出厂映射');
  });
}

function renderHotkeys() {
  const list = $('hkList');
  const hotkeys = state.boot.settings.hotkeys || {};
  list.textContent = '';

  for (const meta of state.boot.hotkeys) {
    const row = document.createElement('div');
    row.className = 'hk-row';

    const label = document.createElement('span');
    label.textContent = meta.label;

    const kbd = document.createElement('button');
    kbd.className = 'kbd';
    kbd.setAttribute('aria-label', `${meta.label}，${prettify(hotkeys[meta.key])}，点击改键`);
    paintKeys(kbd, hotkeys[meta.key]);
    const double = /^Double:/i.test(hotkeys[meta.key]);
    kbd.addEventListener('click', () => captureHotkey(kbd, meta.key, double));

    const controls = document.createElement('div');
    controls.className = 'hk-binding';
    controls.append(kbd);
    if (!meta.hold) {
      const mode = document.createElement('select');
      mode.className = 'sel';
      mode.setAttribute('aria-label', `${meta.label}触发方式`);
      mode.append(new Option('单击', 'single'), new Option('双击', 'double'));
      mode.value = double ? 'double' : 'single';
      mode.addEventListener('change', () => {
        const acc = (hotkeys[meta.key] || '').replace(/^Double:/i, '');
        const nextDouble = mode.value === 'double';
        if (!acc) {
          captureHotkey(kbd, meta.key, nextDouble);
          return;
        }
        if (activeCapture) activeCapture();
        mode.disabled = true;
        saveHotkey(meta.key, nextDouble ? `Double:${acc}` : acc).catch(() => {
          renderHotkeys();
          toast('保存快捷键失败，请重试', true);
        });
      });
      controls.append(mode);
    }

    row.append(label, controls);
    list.appendChild(row);
  }

  renderHookState();
  renderPlaybackHints();
}

/**
 * 手柄八方向的动作绑定表。可选项来自 app:boot 的白名单，圆盘不认的动作不会出现在这里；
 * 「未绑定」是合法选择，圆盘上那一格显示「未绑定」，松杆什么都不做。
 * 行名用映射表里的方位 key（n / ne / e…），和左边参考图扇区上的字是同一串。
 */
function renderGamepad() {
  const list = $('gpList');
  const map = (state.boot.settings.gamepad || {}).map || {};
  const labelByKey = new Map(state.boot.hotkeys.map((meta) => [meta.key, meta.label]));
  const options = [
    { value: '', text: '未绑定' },
    ...(state.boot.gamepadActions || []).map((key) => ({ value: key, text: labelByKey.get(key) || key }))
  ];

  list.textContent = '';
  for (const dir of state.boot.gamepadDirs || []) {
    const row = document.createElement('div');
    row.className = 'hk-row';

    const label = document.createElement('span');
    label.className = 'gp-key';
    label.textContent = dir.key;

    const select = document.createElement('select');
    select.className = 'sel';
    select.title = `${dir.label}方向绑定的动作`;
    select.setAttribute('aria-label', select.title);
    for (const option of options) {
      const item = document.createElement('option');
      item.value = option.value;
      item.textContent = option.text;
      select.appendChild(item);
    }
    select.value = map[dir.key] || '';
    select.addEventListener('change', async () => {
      // 用主进程返回值重画：非法动作被白名单挡掉的结果也能立刻看得见
      state.boot.settings.gamepad = await window.api.updateGamepad({ [dir.key]: select.value });
      renderGamepad();
    });

    row.append(label, select);
    list.appendChild(row);
  }
}

/** 参考图边长（CSS 像素）。写在 JS 里：非活动的标签页是 display:none，从样式上量不到尺寸 */
const GP_DISC_SIZE = 232;

/**
 * 卡片左边那张圆盘参考图。画法用的是浮窗同一份 disc-draw.js，不传 labels 时扇区
 * 就退回方位 key，于是图上标的 n / ne / e 和右边行名一一对上。
 */
function paintGamepadDisc() {
  const canvas = $('gpDisc');
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = `${GP_DISC_SIZE}px`;
  canvas.style.height = `${GP_DISC_SIZE}px`;
  canvas.width = Math.round(GP_DISC_SIZE * dpr);
  canvas.height = Math.round(GP_DISC_SIZE * dpr);
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  window.GdiscDraw.drawDisc(ctx, {
    width: GP_DISC_SIZE,
    height: GP_DISC_SIZE,
    hint: '按住左摇杆'
  });
}

/**
 * 把加速器画成一组键帽：Alt+Space → [Alt] + [空格]。
 * 一整串「Alt+空格」塞在一个按钮里，扫一眼分不清是几个键；拆开后和键盘上的样子对得上。
 * 鼠标侧键是一个整体，不按 + 拆。
 */
function paintKeys(kbd, acc) {
  kbd.textContent = '';
  kbd.title = '点击后按下新的键位';
  if (!acc) {
    kbd.textContent = '未设置';
    return;
  }
  acc = acc.replace(/^Double:/i, '');
  const parts = /^Mouse[45]$/i.test(acc) ? [acc] : String(acc).split('+');
  parts.forEach((part, i) => {
    if (i) {
      const plus = document.createElement('span');
      plus.className = 'plus';
      plus.textContent = '+';
      kbd.appendChild(plus);
    }
    const key = document.createElement('span');
    key.className = 'key';
    key.textContent = prettify(part);
    kbd.appendChild(key);
  });
}

function renderHookState() {
  const el = $('hkState');
  if (!el) return;
  void window.api.elevation().then(elevated => {
    state.boot.elevated = elevated;
    renderElevateState();
  });
  const count = Object.values(state.boot.settings.hotkeys || {}).filter(Boolean).length;
  const running = !!state.boot.hookRunning;
  el.className = 'hk-state' + (running ? ' ok' : count ? ' bad' : '');
  el.textContent = running ? `快捷键被动监听已启动（${count} 个绑定）`
    : count ? '快捷键被动监听未启动' : '当前没有快捷键绑定';
}

/**
 * 没提权时，游戏里的热键必然不响 —— 这是 Windows 的 UIPI 规则，不是程序坏了：
 * 原神这类游戏以管理员启动，非提权进程的低级钩子收不到「提权窗口在前台」时的按键。
 * 与其让用户反复试，不如把原因和办法直接写在键盘位下面。
 */
function renderElevateState() {
  const el = $('elevBanner');
  if (!el) return;
  if (state.boot.elevated) {
    el.hidden = true;
    return;
  }
  el.hidden = false;
  const text = $('elevBannerText');
  if (text) {
    text.textContent =
      '当前未以管理员身份运行，在游戏内使用全局快捷键可能不生效。';
  }

  const btn = $('btnElevate');
  if (btn && !btn.dataset.bound) {
    btn.dataset.bound = '1';
    btn.addEventListener('click', async () => {
      const label = btn.textContent;
      btn.disabled = true;
      btn.textContent = '正在请求权限…';
      // 成功时主进程会退出本实例，UAC 确认后以管理员身份重新拉起；
      // 失败基本只有一种原因：用户在 UAC 弹窗上点了「否」
      const r = await window.api.relaunchElevated();
      if (!r || !r.ok) {
        btn.disabled = false;
        btn.textContent = r && r.reason === 'uac-cancelled' ? '已取消，重试' : label;
      }
    });
  }
}

/** 当前正在录制的那一个键位，点别的键位时先取消它，避免监听器叠加 */
let activeCapture = null;

async function saveHotkey(key, acc) {
  const res = await window.api.updateHotkeys({ [key]: acc });
  state.boot.settings.hotkeys = res.hotkeys;
  state.boot.hookRunning = res.hookRunning;
  renderHotkeys();

  if (res.rejected?.includes(key)) {
    toast(`无法启用 ${prettify(acc)}，已保留原来的键位`, true);
    return;
  }
  reportFailed(res.failed, key);
}

function captureHotkey(kbd, key, double) {
  if (activeCapture) activeCapture();

  // 录制期间把全局单键热键挡掉，否则按 J 会先暂停视频再被录进去，顺序全靠运气
  window.api.capturing(true);

  kbd.classList.add('capturing');
  kbd.textContent = double ? '按一次键位，Esc 清空' : '按键位或右键＋侧键，Esc 清空';

  const cleanup = () => {
    window.api.capturing(false);
    kbd.classList.remove('capturing');
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('mousedown', onMouse, true);
    document.removeEventListener('contextmenu', onContextMenu, true);
    window.removeEventListener('blur', cancelCapture);
    if (activeCapture === cleanup) activeCapture = null;
  };

  let committing = false;
  const commit = async (acc) => {
    if (committing) return;
    committing = true;
    try {
      await saveHotkey(key, double && acc ? `Double:${acc}` : acc);
    } catch {
      renderHotkeys();
      toast('保存快捷键失败，请重试', true);
    } finally {
      cleanup();
    }
  };

  const onKey = async (e) => {
    if (e.repeat) return;
    // 只按住 Ctrl/Alt/Shift/Win 时不算一次录入，继续等真正的按键
    if (/^(Control|Shift|Alt|Meta)(Left|Right)?$/.test(e.code || '')) return;

    e.preventDefault();
    e.stopPropagation();

    if (e.key === 'Escape') {
      await commit('');
      return;
    }

    const acc = toAccelerator(e);
    if (!acc) {
      kbd.textContent = '这个键不支持，换一个';
      return;
    }
    await commit(acc);
  };

  // 鼠标侧键：DOM 里 button 3 = 后退侧键、4 = 前进侧键
  const onMouse = async (e) => {
    if (e.button !== 3 && e.button !== 4) return;
    e.preventDefault();
    e.stopPropagation();
    const prefix = (e.buttons & 2) ? 'RMB+' : '';
    await commit(`${prefix}Mouse${e.button + 1}`);
  };

  const onContextMenu = (e) => e.preventDefault();
  const cancelCapture = () => {
    cleanup();
    renderHotkeys();
  };
  activeCapture = cleanup;
  document.addEventListener('keydown', onKey, true);
  document.addEventListener('mousedown', onMouse, true);
  document.addEventListener('contextmenu', onContextMenu, true);
  window.addEventListener('blur', cancelCapture);
}

function reportFailed(failed, focusKey) {
  if (!failed || !failed.length) return;
  const hit = focusKey ? failed.find((f) => f.key === focusKey) : failed[0];
  if (!hit) return;
  if (hit.unsupported) {
    toast(`${prettify(hit.accelerator)} 这个键钩子认不出来，换成字母、数字、F 键或方向键试试`, true);
    return;
  }
  if (hit.hook) toast('快捷键被动监听启动失败', true);
}

function toAccelerator(e) {
  const mods = [];
  if (e.ctrlKey) mods.push('Ctrl');
  if (e.altKey) mods.push('Alt');
  if (e.shiftKey) mods.push('Shift');
  if (e.metaKey) mods.push('Super');

  const k = keyName(e);
  if (!k) return '';
  // 单键（不带修饰键）现在也允许：它们走低级钩子被动监听，不会把键从别的程序里抢走
  return [...mods, k].join('+');
}

function keyName(e) {
  const code = e.code || '';
  let m;
  if ((m = code.match(/^Key([A-Z])$/))) return m[1];
  if ((m = code.match(/^Digit(\d)$/))) return m[1];
  if ((m = code.match(/^F(\d{1,2})$/))) return 'F' + m[1];

  const map = {
    Space: 'Space',
    ArrowLeft: 'Left',
    ArrowRight: 'Right',
    ArrowUp: 'Up',
    ArrowDown: 'Down',
    Backquote: '`',
    Backslash: '\\',
    Quote: "'",
    Tab: 'Tab',
    Enter: 'Enter',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Insert: 'Insert',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    CapsLock: 'Capslock',
    NumLock: 'Numlock',
    ScrollLock: 'Scrolllock',
    PrintScreen: 'PrintScreen',
    Minus: '-',
    Equal: '=',
    BracketLeft: '[',
    BracketRight: ']',
    Semicolon: ';',
    Comma: ',',
    Period: '.',
    Slash: '/'
  };
  if (/^Numpad(?:[0-9]|Add|Subtract|Multiply|Divide|Decimal|Enter)$/.test(code)) return code;
  if (Object.hasOwn(map, code)) return map[code];
  if (e.key && e.key.length === 1) return e.key.toUpperCase();
  return '';
}

function prettify(acc) {
  if (!acc) return '未设置';
  if (/^Double:/i.test(acc)) return `双击 ${prettify(acc.replace(/^Double:/i, ''))}`;
  if (/^Mouse4$/i.test(acc)) return '鼠标侧键 ◀';
  if (/^Mouse5$/i.test(acc)) return '鼠标侧键 ▶';
  if (/^RMB\+Mouse4$/i.test(acc)) return '右键+侧键 ◀';
  if (/^RMB\+Mouse5$/i.test(acc)) return '右键+侧键 ▶';
  return String(acc)
    .replace(/\bSuper\b/g, 'Win')
    .replace(/\bLeft\b/g, '←')
    .replace(/\bRight\b/g, '→')
    .replace(/\bUp\b/g, '↑')
    .replace(/\bDown\b/g, '↓')
    .replace(/\bSpace\b/g, '空格');
}

/* ---------------------------------------------------------------- 账号 */

function applyNav(nav) {
  const button = $('btnLogin');
  const label = $('accountLine');
  button.classList.toggle('on', !!nav?.loggedIn);
  if (nav?.loggedIn) {
    label.textContent = nav.uname || 'B 站已登录';
    button.title = `已登录 ${nav.uname || 'B 站'}${nav.vip ? '（大会员）' : ''} · 点击登录或切换账号`;
  } else {
    label.textContent = '登录 B 站';
    button.title = nav?.ok === false ? '暂未能确认登录状态，点击打开登录窗口' : '登录 B 站以观看完整视频和高清画质';
  }
  button.setAttribute('aria-label', nav?.loggedIn ? `切换 B 站账号，当前为${nav.uname || '已登录账号'}` : '登录 B 站');
}

/* ---------------------------------------------------------------- 杂项 */

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function toast(text, bad) {
  const el = $('toast');
  el.textContent = text;
  el.classList.toggle('bad', !!bad);
  el.classList.add('show');
  clearTimeout(state.toastTimer);
  state.toastTimer = setTimeout(() => el.classList.remove('show'), 4200);
}

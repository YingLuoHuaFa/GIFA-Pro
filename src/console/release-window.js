'use strict';

(() => {
  const byId = (id) => document.getElementById(id);
  const trigger = byId('ver');
  const dialog = byId('releaseDialog');
  const check = byId('releaseCheck');
  const open = byId('releaseOpen');
  const status = byId('releaseStatus');
  const versions = byId('releaseVersions');
  const history = byId('releaseHistory');
  const dateFormat = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium' });

  function render(result) {
    const { version, latest, available, releases } = result;
    dialog.dataset.phase = available ? 'available' : 'current';
    trigger.dataset.update = String(available);
    status.textContent = !latest ? '暂无正式发行版' : available ? `发现新版本 v${latest}` : '当前已是最新版本';
    versions.textContent = latest ? `当前 v${version} · 最新 v${latest}` : `当前 v${version}`;
    open.classList.toggle('primary', available);
    history.replaceChildren();
    for (const [index, release] of releases.entries()) {
      const entry = document.createElement('details');
      entry.open = index === 0;
      const title = document.createElement('summary');
      const date = new Date(release.publishedAt);
      const titleParts = [`v${release.version}`];
      if (release.title && release.title !== `v${release.version}`) titleParts.push(release.title);
      if (Number.isFinite(date.getTime())) titleParts.push(dateFormat.format(date));
      title.textContent = titleParts.join(' · ');
      const notes = document.createElement('div');
      notes.className = 'update-notes-copy';
      notes.textContent = release.notes || '此版本未附更新说明。';
      entry.append(title, notes);
      history.append(entry);
    }
  }

  async function refresh() {
    if (check.disabled) return;
    check.disabled = true;
    dialog.dataset.phase = 'checking';
    status.textContent = '正在检查更新…';
    try {
      const result = await window.api.checkReleases();
      if (!result.ok) throw new Error(result.message || '检查更新失败，请重试。');
      render(result);
    } catch (error) {
      dialog.dataset.phase = 'error';
      status.textContent = error.message || '检查更新失败，请重试。';
    } finally {
      check.disabled = false;
    }
  }

  trigger.addEventListener('click', () => {
    if (!dialog.open) dialog.showModal();
    refresh();
  });
  check.addEventListener('click', refresh);
  byId('releaseClose').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => trigger.focus());
  open.addEventListener('click', async () => {
    try {
      if (await window.api.openReleases()) return;
    } catch { /* Show the same message for a rejected IPC. */ }
    dialog.dataset.phase = 'error';
    status.textContent = '无法打开 GitHub Releases。';
  });
})();

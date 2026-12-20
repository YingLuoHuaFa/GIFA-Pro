'use strict';

(() => {
  const el = id => document.getElementById(id);
  const form = el('davForm');
  const dialog = el('davDialog');
  const server = el('davServer');
  const user = el('davUser');
  const password = el('davPassword');
  const automatic = el('davAuto');
  let saved;
  let busy = false;
  let purpose = '';
  const date = stamp => stamp ? new Date(stamp).toLocaleString('zh-CN', { hour12: false }) : '暂无';
  function message(text, error = false) {
    el('davMessage').textContent = text;
    el('davMessage').classList.toggle('error', error);
  }

  function refresh() {
    const changed = saved?.user !== user.value.trim() || saved?.server !== server.value.trim();
    password.required = !saved?.configured || changed;
    password.placeholder = password.required ? '输入 WebDAV 应用密码' : '已保存，留空沿用原密码';
    const ready = saved?.configured && !changed && !password.value;
    for (const button of document.querySelectorAll('[data-dav]')) {
      button.disabled = busy || (button.dataset.dav !== 'test' && !ready);
    }
    el('davSave').disabled = busy;
    el('davReset').disabled = busy;
    el('davForget').disabled = busy;
    server.disabled = user.disabled = password.disabled = busy;
    automatic.disabled = busy || (!!saved?.configured && !ready);
  }

  function show(status, refill) {
    saved = status;
    if (refill) {
      server.value = status.server;
      user.value = status.user;
      password.value = '';
      automatic.checked = status.enabled;
    }
    el('davBadge').textContent = status.error ? '同步待处理' : !status.configured ? '未配置' : status.enabled ? '自动同步已开启' : '仅手动同步';
    el('davBadge').classList.toggle('active', status.configured && status.enabled && !status.error);
    el('davForget').hidden = !status.configured && !status.error;
    el('davPulled').textContent = date(status.pulled);
    el('davPushed').textContent = date(status.pushed);
    refresh();
  }

  async function invoke(action, input) {
    if (busy) return;
    busy = true;
    refresh();
    if (action !== 'status') message(action === 'test' || action === 'save' ? '正在验证连接…' : '正在处理，请稍候…');
    try {
      const result = await window.api.webdav(action, input);
      if (result.status) show(result.status, ['status', 'save', 'forget', 'auto'].includes(action) && result.ok);
      if (action === 'auto' && !result.ok) automatic.checked = saved.enabled;
      const text = action === 'status' ? saved.error || saved.lastMessage || '填写连接信息后，可以先测试连接，再保存。'
        : result.message || '操作失败，请重试';
      message(text, !result.ok || (action === 'status' && !!saved.error));
      if (action !== 'status' && action !== 'test') toast(text, !result.ok);
    } catch {
      message('无法与主进程通信，请重新打开启动器', true);
    } finally {
      busy = false;
      refresh();
    }
  }

  function connect(action) {
    if (!form.reportValidity()) return;
    invoke(action, { server: server.value.trim(), user: user.value.trim(), password: password.value, enabled: automatic.checked });
  }
  form.addEventListener('submit', event => { event.preventDefault(); connect('save'); });
  form.addEventListener('input', event => {
    if (event.target === automatic) return;
    refresh();
    if (saved?.configured) message('连接信息已更改，保存后生效。');
  });
  automatic.addEventListener('change', () => {
    if (saved?.configured) invoke('auto', { enabled: automatic.checked });
  });
  el('davReset').onclick = () => {
    server.value = 'https://dav.jianguoyun.com/dav/';
    password.value = '';
    refresh();
    server.focus();
  };
  el('davForget').onclick = () => {
    if (window.confirm('移除本机保存的 WebDAV 连接并停止同步？云端文件和本机观看记录都会保留。')) invoke('forget');
  };
  for (const button of document.querySelectorAll('[data-dav]')) {
    button.onclick = () => {
      const action = button.dataset.dav;
      if (action === 'test') return connect(action);
      if (!action.startsWith('login-')) return invoke(action);
      purpose = action;
      const upload = action === 'login-push';
      el('davDialogTitle').textContent = upload ? '加密备份 B 站登录状态' : '恢复 B 站登录状态';
      el('davExplanation').textContent = upload ? '请设置至少 12 位的独立口令并妥善保管。口令不会保存或上传，遗忘后只能重新登录。'
        : '请输入备份时使用的加密口令。请只恢复你本人创建的登录备份。';
      el('davRepeatLabel').hidden = !upload;
      el('davRepeat').required = upload;
      el('davRepeat').setCustomValidity('');
      dialog.showModal();
    };
  }
  el('davCancel').onclick = () => dialog.close();
  dialog.addEventListener('close', () => el('davSecretForm').reset());
  el('davRepeat').oninput = el('davSecret').oninput = () => el('davRepeat').setCustomValidity('');
  el('davSecretForm').onsubmit = event => {
    event.preventDefault();
    if (purpose === 'login-push' && el('davSecret').value !== el('davRepeat').value) {
      el('davRepeat').setCustomValidity('两次输入的口令不一致');
      el('davRepeat').reportValidity();
      return;
    }
    const passphrase = el('davSecret').value;
    dialog.close();
    invoke(purpose, { passphrase });
  };
  for (const radio of document.querySelectorAll('.nav-radio')) {
    radio.addEventListener('change', () => {
      if (!el('tab-dav').checked && !busy && saved) show(saved, true);
    });
  }
  invoke('status');
})();

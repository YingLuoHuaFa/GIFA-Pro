// ==UserScript==
// @name         GIFA 发送 B 站攻略
// @namespace    gifa-local
// @version      1.1.0
// @description  将当前 B 站视频和分 P 发到本机 GIFA
// @match        https://www.bilibili.com/video/*
// @connect      127.0.0.1
// @grant        GM_xmlhttpRequest
// @grant        GM_registerMenuCommand
// @grant        GM_getValue
// @grant        GM_setValue
// @downloadURL  none
// @updateURL    none
// ==/UserScript==

(() => {
  'use strict';
  const token = __GIFA_TOKEN__;
  const endpoint = __GIFA_ENDPOINT__;
  let running = false;
  let noticeTimer;
  const host = document.createElement('div');
  host.dataset.gifaToolbar = 'true';
  const ui = host.attachShadow({ mode: 'open' });
  ui.innerHTML = `
    <style>
      :host {
        position: relative;
        display: inline-flex;
        flex: 0 0 auto;
        align-self: center;
        margin-inline-start: 8px;
        vertical-align: middle;
        color: var(--text1, #18191c);
        font: 13px/1.4 system-ui, sans-serif;
      }
      .controls { display: flex; align-items: center; gap: 4px; }
      button { box-sizing: border-box; cursor: pointer; font: inherit; white-space: nowrap; }
      button:focus-visible, input:focus-visible { outline: 2px solid #00aeec; outline-offset: 2px; }
      .send {
        height: 30px;
        padding: 0 10px;
        border: 0;
        border-radius: 6px;
        color: white;
        background: #1671b9;
      }
      .send:hover { background: #105d9c; }
      .send:disabled { opacity: .65; cursor: wait; }
      .gear {
        width: 30px;
        height: 30px;
        display: grid;
        place-items: center;
        padding: 0;
        border: 1px solid var(--line_regular, #e3e5e7);
        border-radius: 6px;
        color: var(--text2, #61666d);
        background: var(--bg1, #fff);
        font-size: 17px;
      }
      .gear:hover, .gear[aria-expanded="true"] {
        color: var(--brand_blue, #1671b9);
        background: var(--bg2, #f6f7f8);
      }
      .panel, .notice {
        position: absolute;
        z-index: 100;
        inset-inline-start: 0;
        inset-block-start: calc(100% + 8px);
        box-sizing: border-box;
        border-radius: 8px;
        box-shadow: 0 4px 16px #0002;
      }
      .panel {
        width: 222px;
        padding: 12px;
        background: var(--bg1, #fff);
        border: 1px solid var(--line_regular, #e3e5e7);
      }
      .panel h2 { margin: 0 0 9px; font-size: 14px; }
      .panel label { display: flex; align-items: center; gap: 6px; cursor: pointer; }
      .panel input { margin: 0; accent-color: #1671b9; }
      .panel p { margin: 6px 0 0; color: var(--text2, #61666d); font-size: 12px; }
      .notice { max-width: 222px; width: max-content; padding: 6px 9px; color: white; background: #202832; }
      .panel:not([hidden]) + .notice { inset-block-start: auto; inset-block-end: calc(100% + 8px); }
      [hidden] { display: none !important; }
    </style>
    <div class="controls">
      <button class="send" type="button">发送到 GIFA</button>
      <button class="gear" type="button" aria-label="GIFA 推送设置" title="GIFA 推送设置"
        aria-controls="gifa-settings" aria-expanded="false"><span aria-hidden="true">⚙</span></button>
    </div>
    <section class="panel" id="gifa-settings" aria-labelledby="gifa-title" hidden>
      <h2 id="gifa-title">GIFA 推送设置</h2>
      <label><input type="checkbox" /> 默认加入跟跑清单</label>
      <p>关闭后，点击发送只会在 GIFA 浮窗打开视频。</p>
    </section>
    <div class="notice" role="status" hidden></div>
  `;
  const button = ui.querySelector('.send');
  const gear = ui.querySelector('.gear');
  const panel = ui.querySelector('.panel');
  const message = ui.querySelector('.notice');
  const saveSetting = ui.querySelector('input');

  function setPanel(open, returnFocus = false) {
    if (panel.hidden === !open) return;
    panel.hidden = !open;
    gear.setAttribute('aria-expanded', String(open));
    if (open) {
      saveSetting.checked = GM_getValue('saveToList', true);
      saveSetting.focus();
    } else if (returnFocus) {
      gear.focus();
    }
  }

  gear.addEventListener('click', () => setPanel(panel.hidden));
  saveSetting.addEventListener('change', () => GM_setValue('saveToList', saveSetting.checked));
  document.addEventListener('pointerdown', (event) => {
    if (!panel.hidden && !event.composedPath().includes(host)) setPanel(false);
  }, true);
  ui.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !panel.hidden) {
      event.stopPropagation();
      setPanel(false, true);
    }
  });

  function mount() {
    const isVideo = /^\/video\/(?:BV[0-9A-Za-z]{10}|av[0-9]+)\/?$/i.test(location.pathname);
    const toolbar = isVideo && document.querySelector(
      '#arc_toolbar_report .video-toolbar-left, .video-toolbar-container .video-toolbar-left, .video-toolbar-left'
    );
    if (!toolbar) {
      if (host.isConnected) {
        setPanel(false);
        host.remove();
      }
      return;
    }

    const share = toolbar.querySelector('.video-share-wrap, .video-share, [data-action="share"], [aria-label="分享"], [title="分享"]');
    let item = share;
    while (item && item.parentElement !== toolbar) item = item.parentElement;
    if (host.parentElement === toolbar && (!item || item.nextElementSibling === host)) return;
    if (item) item.after(host);
    else toolbar.append(host);
  }

  let mountQueued = false;
  const observer = new MutationObserver(() => {
    if (mountQueued) return;
    mountQueued = true;
    requestAnimationFrame(() => {
      mountQueued = false;
      mount();
    });
  });
  observer.observe(document.body, { childList: true, subtree: true });
  window.addEventListener('popstate', mount);
  mount();

  const notify = (text) => {
    message.textContent = text;
    message.hidden = false;
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => { message.hidden = true; }, 4500);
  };

  function push(save) {
    if (running) return;
    running = true;
    button.disabled = true;
    const finish = (text) => {
      running = false;
      button.disabled = false;
      notify(text);
    };
    const url = new URL(location.href);
    const clean = new URL(url.pathname, url.origin);
    if (url.searchParams.has('p')) clean.searchParams.set('p', url.searchParams.get('p'));
    GM_xmlhttpRequest({
      method: 'POST',
      url: endpoint + '/push',
      headers: { 'Content-Type': 'application/json', 'X-GIFA-Token': token },
      data: JSON.stringify({ url: clean.href, save }),
      timeout: 25000,
      onload(response) {
        try {
          const result = JSON.parse(response.responseText);
          finish(result.ok ? (save ? '已发送并加入清单' : '已发送到浮窗') : result.message || '发送失败');
        } catch { finish('发送失败'); }
      },
      onerror: () => finish('请先启动 GIFA'),
      ontimeout: () => finish('发送超时，请检查 GIFA 是否在运行')
    });
  }

  button.addEventListener('click', () => push(GM_getValue('saveToList', true)));
  GM_registerMenuCommand('发送并加入清单', () => push(true));
  GM_registerMenuCommand('仅发送到浮窗', () => push(false));
  GM_registerMenuCommand('切换默认是否加入清单', () => {
    const save = !GM_getValue('saveToList', true);
    GM_setValue('saveToList', save);
    saveSetting.checked = save;
    notify(save ? '默认加入跟跑清单' : '默认仅发送到浮窗');
  });
})();

'use strict';
/* 「上次看到」回归（2026-11-08）。
 *
 * 纯离线：从 src/main.js / src/console/console.js 抠出真实函数体注入执行，
 * 不启动 Electron、不连调试端口、不碰运行窗口。源码改名会主动抛错，避免静默失配。
 *
 * 覆盖主进程观看记录、清单选集与续播、详情进度、封面与旧配置迁移。
 */
const fs = require('fs');
const ROOT = require('path').resolve(__dirname, '..');
const mainSrc = fs.readFileSync(ROOT + '/src/main.js', 'utf8');
const consoleSrc = fs.readFileSync(ROOT + '/src/console/console.js', 'utf8');
const htmlSrc = fs.readFileSync(ROOT + '/src/console/index.html', 'utf8');

/** 按函数名抠出整段函数体（花括号配平） */
function grab(src, name) {
  const re = new RegExp('^function ' + name + '\\s*\\([^)]*\\)\\s*\\{', 'm');
  const m = re.exec(src);
  if (!m) throw new Error('找不到函数 ' + name);
  let i = m.index + m[0].length;
  let depth = 1;
  while (depth > 0 && i < src.length) {
    const c = src[i];
    if (c === '{') depth += 1;
    else if (c === '}') depth -= 1;
    i += 1;
  }
  return src.slice(m.index, i);
}

let pass = 0;
let fail = 0;
function check(label, got, want) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label.padEnd(52)} got=${JSON.stringify(got)}`);
  ok ? pass++ : fail++;
}

/* ------------------------------------------------------------------ 环境 */
const RealDate = Date;
const NOW = new RealDate(2026, 10, 8, 15, 0, 0).getTime(); // 本地 2026-11-08 15:00
class MockDate extends RealDate {
  constructor(...args) {
    super(...(args.length ? args : [NOW]));
  }
  static now() {
    return NOW;
  }
}

const els = {};
const $ = (id) => els[id] || (els[id] = {
  value: '', hidden: false, dataset: {}, src: '', textContent: '', innerHTML: '',
  getAttribute(name) { return this[name] || null; },
  removeAttribute(name) { this[name] = ''; }
});

const mainCode = [grab(mainSrc, 'shouldResumeOnLaunch'), grab(mainSrc, 'noteWatched')].join('\n\n');
const M = new Function(
  'Date', mainCode + '\nreturn { noteWatched, shouldResumeOnLaunch };'
)(MockDate);

const names = ['fmtWatchedAt', 'escapeHtml', 'watchClock', 'coverSource', 'setGuideCover',
  'guideStats', 'selectedGuidePart', 'updateGuidePosition', 'showGuide'];
const uiCode = names.map((name) => grab(consoleSrc, name)).join('\n\n');
const opened = [];
const C = new Function('$', 'document', 'Date', 'window', `
  let selectedGuideId = '';
  function wirePartPicker(item) { $('guidePart').value = String(item.part); }
  function fillLibraryCategorySelect() {}
  ${uiCode}
  return { ${names.join(', ')} };
`)($, { querySelectorAll: () => [] }, MockDate, {
  api: { libraryPlay: (id, part) => { opened.push({ id, part }); return true; } }
});

/* ------------------------------------------------ 1. noteWatched 写入全字段 */
console.log('\n--- 主进程：noteWatched ---');
let s = {};
M.noteWatched(s, {
  text: 'https://www.bilibili.com/video/BV1xx411c7mD?p=3',
  p: 3,
  id: 'BV1xx411c7mD',
  title: '【原神一条龙全收集】蒙德',
  cover: 'https://i0.hdslb.com/bfs/archive/cover.jpg',
  pageCount: 20
});
check('写入 lastText', s.lastText, 'https://www.bilibili.com/video/BV1xx411c7mD?p=3');
check('写入 lastPart', s.lastPart, 3);
check('写入 lastTitle', s.lastTitle, '【原神一条龙全收集】蒙德');
check('写入 lastVideoId', s.lastVideoId, 'BV1xx411c7mD');
check('写入 lastCover', s.lastCover, 'https://i0.hdslb.com/bfs/archive/cover.jpg');
check('写入 lastPageCount', s.lastPageCount, 20);
check('写入 lastWatchedAt', s.lastWatchedAt, NOW);

console.log('\n--- 主进程：只切 P 时保留片名与总数 ---');
M.noteWatched(s, { p: 4 });
check('lastPart 更新', s.lastPart, 4);
check('lastTitle 保留', s.lastTitle, '【原神一条龙全收集】蒙德');
check('仅切 P 时保留封面', s.lastCover, 'https://i0.hdslb.com/bfs/archive/cover.jpg');
check('lastPageCount 保留', s.lastPageCount, 20);
check('lastText 保留', s.lastText, 'https://www.bilibili.com/video/BV1xx411c7mD?p=3');
check('时间戳刷新', s.lastWatchedAt, NOW);

console.log('\n--- 主进程：非法值不污染记录 ---');
let t = { lastPart: 7, lastPageCount: 20, lastTitle: 'X' };
M.noteWatched(t, { p: 0, pageCount: -3, title: '' });
check('p=0 被忽略', t.lastPart, 7);
check('pageCount=-3 归零', t.lastPageCount, 0);
check('title 显式清空生效', t.lastTitle, '');
check('undefined 不覆盖 lastPageCount', (M.noteWatched({ lastPageCount: 9 }, { p: 2 }).lastPageCount), 9);
check('null settings 不抛错', M.noteWatched(null, { p: 1 }), null);

/* ------------------------------------------- 2. 时间格式 / 标签拼装 */
console.log('\n--- 启动器：fmtWatchedAt ---');
const at = (y, m, d, h = 12, mi = 34) => new RealDate(y, m - 1, d, h, mi, 0).getTime();
check('今天', C.fmtWatchedAt(at(2026, 11, 8, 9, 5)), '今天 09:05');
check('昨天', C.fmtWatchedAt(at(2026, 11, 7, 23, 50)), '昨天 23:50');
check('本月更早', C.fmtWatchedAt(at(2026, 11, 3)), '11月3日 12:34');
check('跨年', C.fmtWatchedAt(at(2025, 12, 31)), '2025/12/31');
check('无时间戳', C.fmtWatchedAt(0), '');
check('NaN', C.fmtWatchedAt('abc'), '');

const base = {
  id: 'BV1xx411c7mD', part: 7, pageCount: 20, title: '蒙德一条龙',
  positions: { 7: { seconds: 60, duration: 120 } },
  watchedAt: at(2026, 11, 8, 9, 5), cover: '//i1.hdslb.com/bfs/archive/cover.jpg'
};
C.showGuide(base, []);
check('标题按文本显示', els.guideTitle.textContent, '蒙德一条龙');
check('详情页显示上次观看时间', els.guideRecent.textContent, '最近观看 · 今天 09:05');
check('分 P 当前播放位置', els.guideTime.textContent, 'P7　1:00 / 2:00');
check('分 P 进度和合集进度分开', [els.guideProgress.value, els.guideTotal.textContent], [50, '总进度 3% · 已看完 0 / 20 集']);
check('标题里 < > 会被转义', C.escapeHtml('<a&"b>'), '&lt;a&amp;&quot;b&gt;');

for (const value of ['', '7', 'abc', '-1', '99', '2.5', '9']) {
  els.guidePart.value = value;
  els.guidePlay.onclick();
  check('续播所选分 P 或回退到上次位置：' + value, opened.at(-1), { id: base.id, part: value === '9' ? 9 : 7 });
}
C.updateGuidePosition(base);
check('未看的分集隐藏进度条', els.guideProgress.hidden, true);
check('封面使用允许的 HTTPS CDN 缩略图', els.guideCover.src, 'https://i1.hdslb.com/bfs/archive/cover.jpg@256w_144h_1c.webp');
els.guideCover.onerror();
check('缩略图失败后回退到原图', els.guideCover.src, 'https://i1.hdslb.com/bfs/archive/cover.jpg');
els.guideCover.onerror();
check('原图失败则隐藏', els.guideCover.hidden, true);
check('拒绝外站和伪造后缀', C.coverSource('https://i0.hdslb.com.example.org/image.jpg'), '');
check('拒绝带身份信息的链接', C.coverSource('https://user@i0.hdslb.com/image.jpg'), '');
check('旧 HTTP 封面升级 HTTPS', C.coverSource('http://i0.hdslb.com/image.jpg'), 'https://i0.hdslb.com/image.jpg');

C.showGuide({ ...base, title: '<img src=x>', cover: '' }, []);
check('特殊字符按文本渲染', els.guideTitle.textContent, '<img src=x>');
check('不写入 HTML', els.guideTitle.innerHTML, '');
check('旧记录没有封面时清掉旧图片', els.guideCover.src, '');
C.showGuide(null, []);
check('无记录时详情和播放按钮隐藏', [els.guideDetail.hidden, els.guidePlay.hidden], [true, true]);

/* ------------------------------------------- 5. 启动恢复开关与老配置迁移 */
console.log('\n--- 启动恢复：shouldResumeOnLaunch / 迁移 ---');
check('有记录且开关开 → 自动恢复',
  M.shouldResumeOnLaunch({ resumeOnLaunch: true, lastText: 'BV1' }, ''), true);
check('开关关 → 不自动恢复',
  M.shouldResumeOnLaunch({ resumeOnLaunch: false, lastText: 'BV1' }, ''), false);
check('没记录 → 不自动恢复',
  M.shouldResumeOnLaunch({ resumeOnLaunch: true, lastText: '' }, ''), false);
check('老配置没这字段 → 默认恢复',
  M.shouldResumeOnLaunch({ lastText: 'BV1' }, ''), true);
check('--open 显式指定时不抢',
  M.shouldResumeOnLaunch({ resumeOnLaunch: true, lastText: 'BV1' }, 'BV2'), false);

const defaultsMatch = /const DEFAULT_SETTINGS = (\{[\s\S]*?\n\});/.exec(mainSrc);
if (!defaultsMatch) throw new Error('找不到 DEFAULT_SETTINGS');
const DEFAULTS = new Function('DEFAULT_HOTKEYS', 'DEFAULT_GAMEPAD', 'DEFAULT_BEARING_LAYOUTS', 'return ' + defaultsMatch[1])(
  {},
  require('../src/gamepad-config').DEFAULT_GAMEPAD,
  require('../src/bearing-layouts').DEFAULT_BEARING_LAYOUTS
);
check('resumeOnLaunch 出厂默认开启', DEFAULTS.resumeOnLaunch, true);
check('lastWatchedAt 出厂默认 0', DEFAULTS.lastWatchedAt, 0);
check('lastTitle 出厂默认空', DEFAULTS.lastTitle, '');
// 模拟 loadSettings() 的合并：老 settings.json 只有 lastText / lastPart
const merged = { ...JSON.parse(JSON.stringify(DEFAULTS)), ...{ lastText: 'BV1', lastPart: 6 } };
check('老配置合并不丢 lastPart', merged.lastPart, 6);
check('老配置补齐 lastTitle', merged.lastTitle, '');
check('老配置补齐 resumeOnLaunch', merged.resumeOnLaunch, true);
check('老配置能被 shouldResumeOnLaunch 接受', M.shouldResumeOnLaunch(merged, ''), true);

/* ------------------------------------------------------ 6. 结构完整性 */
console.log('\n--- 源码结构断言 ---');
check('main.js 有 noteWatched', mainSrc.includes('function noteWatched('), true);
check('main.js 有 shouldResumeOnLaunch', mainSrc.includes('function shouldResumeOnLaunch('), true);
check('bili:load 会广播 settings:changed',
  /noteWatched\(settings, \{[\s\S]*?broadcast\('settings:changed', settings\)/.test(mainSrc), true);
check('whenReady 有自动恢复分支',
  mainSrc.includes('shouldResumeOnLaunch(settings, OPEN_ARG)'), true);
check('--open 优先于自动恢复',
  /if \(OPEN_ARG\) createWindow\(\);[\s\S]{0,400}else if \(shouldResumeOnLaunch/.test(mainSrc), true);
check('resumeOnLaunch 变更不刷新观看时间',
  mainSrc.includes("patch.resumeOnLaunch !== undefined) settings.resumeOnLaunch"), true);
check('settings:save 只在 lastText/lastPart 时调 noteWatched',
  /patch\.lastText !== undefined \|\| patch\.lastPart !== undefined\) \{\s*noteWatched\(/.test(mainSrc), true);
check('浮窗 init 恢复时 autoplay=true',
  /loadVideo\(s\.lastText, p, true, true\)/.test(fs.readFileSync(ROOT + '/src/renderer/app.js', 'utf8')), true);

check('启动器有清单续播、详情和启动恢复开关',
  ['guidePart', 'guidePlay', 'guideDetail', 'setResumeOnLaunch'].every((id) => htmlSrc.includes('id="' + id + '"')), true);
check('清单更新时刷新详情', consoleSrc.includes('window.api.onLibraryChanged(') && consoleSrc.includes('renderWatchLibrary(library)'), true);
check('console.js 绑定了 setResumeOnLaunch',
  consoleSrc.includes("$('setResumeOnLaunch').addEventListener('change'"), true);
console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) process.exitCode = 1;

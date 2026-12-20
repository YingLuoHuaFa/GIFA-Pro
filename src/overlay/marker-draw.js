'use strict';

/**
 * 方位标记叠加层。
 *
 * 画两个**独立**的量：
 *   · 红箭头   行进方向 —— 青色三角解出来的，人往哪走
 *   · 绿弧段   视角方向 —— 白色扇形（镜头视锥）解出来的，镜头朝哪看
 *
 * 这两者在原神里本来就能不一致：站着不动把鼠标往后拉，人没动、视角转了 180°。
 * 所以绝不能合成一个角度 —— 一旦合并，两种状态都会被对方带歪。各算各的、
 * 各补各的间、各画各的。
 *
 * 坐标约定：两者都是罗盘角（0°=北、顺时针），画到 canvas 上要减 90°。
 */

const cv = document.getElementById('cv');
const ctx = cv.getContext('2d');

let placing = false;

const WHITE = 'rgba(255, 255, 255, 0.96)';
const SHADOW = 'rgba(0, 0, 0, 0.5)';

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

/** 视角多久没更新就把绿弧收起来，避免画面里明明没视锥却挂一段假绿 */
const VIEW_STALE_MS = 1500;

function radius(w, h) {
  return (Math.min(w, h) / 2) * 0.86;
}

function resize() {
  const dpr = window.devicePixelRatio || 1;
  const w = window.innerWidth;
  const h = window.innerHeight;

  cv.width = Math.round(w * dpr);
  cv.height = Math.round(h * dpr);
  cv.style.width = `${w}px`;
  cv.style.height = `${h}px`;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  draw();
}

function drawRing(cx, cy, r) {
  ctx.save();
  ctx.setLineDash([6, 7]);
  ctx.strokeStyle = marker.arrow + 'b8';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.strokeStyle = marker.arrow + 'b8';
  ctx.beginPath();
  ctx.moveTo(cx - 9, cy);
  ctx.lineTo(cx + 9, cy);
  ctx.moveTo(cx, cy - 9);
  ctx.lineTo(cx, cy + 9);
  ctx.stroke();
  ctx.restore();
}

/**
 * 外环绿弧：一段带圆头的弧，标出视角朝向。
 *
 * 弧的半张角不直接照搬实体视锥（用户确认恒为 90°），而是夹在 18°~34°：
 * 太长会把整圈环糊掉，太短又看不出朝向。按参考图的比例，
 * 整段弧大约占圆周的 1/6 到 1/5，一眼能读出方向又不抢戏。
 *
 * 造型：中段等厚、两端收细并圆头的「月牙」，正中向外顶出一个小尖。
 * 等宽粗线只能读出「大概这一片」，中间的小尖才是精确朝向；两端收细
 * 则让视线自然落回中段，不会把弧的端点误当成方向。
 *
 * 所有尺寸都按 r 缩放 —— 标记大小可在 50~400 之间调，写死像素会在
 * 大标记上细得看不见、小标记上糊成一团。
 */
function drawViewArc(cx, cy, r, deg, conf, width) {
  const dpr = window.devicePixelRatio || 1;
  const half = Math.max(18, Math.min(34, (width > 0 ? width : 60) * 0.45));
  const halfRad = (half * Math.PI) / 180;
  const mid = ((deg - 90) * Math.PI) / 180;

  const lw = Math.max(4.5, r * 0.085) * marker.scale; // 中段厚度
  const edge = clamp(r * 0.013, 1.25, 2.5); // 暗描边宽度
  const alpha = 0.5 + 0.5 * clamp(conf, 0, 1);

  // 正中的小尖：两侧内凹、平滑地从弧面收成一个尖（见 outerR 里的平方项）。
  // 直边三角贴在弧上像个疙瘩，内凹的才像是从弧里「长」出来的指针。
  // 高度另有上限：窗口只比圆环多留 16% 余量，小尖连描边不能超过 1.15r
  const tickH = Math.max(0, Math.min(lw * 0.85, r * 0.15 - lw / 2 - edge));
  const tickHalf = (lw * 1.5) / r;

  // t：相对弧中点的偏角（弧度）。中间 40% 保持满厚，往两端平滑收到 45%
  const thick = (t) => {
    const k = clamp((Math.abs(t) / halfRad - 0.4) / 0.6, 0, 1);
    return lw * (1 - 0.55 * k * k * (3 - 2 * k));
  };
  const outerR = (t) => {
    const u = Math.max(0, 1 - Math.abs(t) / tickHalf);
    return r + thick(t) / 2 + tickH * u * u;
  };
  const innerR = (t) => r - thick(t) / 2;

  // 弧身每 2° 采一个点；小尖是曲线，单独加密采样，
  // 并且尖顶（t=0）必须恰好落在采样点上，否则尖会被削平
  const n = Math.ceil(half);
  const ts = [];
  for (let i = 0; i <= n; i += 1) ts.push(-halfRad + (2 * halfRad * i) / n);
  for (let i = -8; i <= 8; i += 1) ts.push((tickHalf * i) / 8);
  ts.sort((p, q) => p - q);

  const capR = thick(halfRad) / 2;
  const a0 = mid - halfRad;
  const a1 = mid + halfRad;

  ctx.beginPath();
  for (let i = 0; i < ts.length; i += 1) {
    const ro = outerR(ts[i]);
    const x = cx + Math.cos(mid + ts[i]) * ro;
    const y = cy + Math.sin(mid + ts[i]) * ro;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  // 末端圆头：圆心压在弧的中线上，从外缘绕到内缘
  ctx.arc(cx + Math.cos(a1) * r, cy + Math.sin(a1) * r, capR, a1, a1 + Math.PI);
  for (let i = ts.length - 1; i >= 0; i -= 1) {
    const ri = innerR(ts[i]);
    ctx.lineTo(cx + Math.cos(mid + ts[i]) * ri, cy + Math.sin(mid + ts[i]) * ri);
  }
  ctx.arc(cx + Math.cos(a0) * r, cy + Math.sin(a0) * r, capR, a0 + Math.PI, a0 + Math.PI * 2);
  ctx.closePath();

  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.lineJoin = 'round';

  // 暗描边 + 柔和投影：绿弧压在草地/水面这类同色系地形上，
  // 没有一圈暗边会糊成一团。投影只挂在描边上，主体保持干净
  ctx.shadowColor = SHADOW;
  ctx.shadowBlur = clamp(r * 0.05, 3, 10) * dpr;
  ctx.strokeStyle = marker.edge;
  ctx.lineWidth = edge * 2;
  ctx.stroke();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;

  // 主体：沿径向由内缘高光过渡到外缘深绿，薄薄一条也有体积感
  const g = ctx.createRadialGradient(cx, cy, r - lw / 2, cx, cy, r + lw / 2 + tickH);
  g.addColorStop(0, marker.light);
  g.addColorStop(0.45, marker.view);
  g.addColorStop(1, marker.deep);
  ctx.fillStyle = g;
  ctx.fill();

  ctx.restore();
}

/**
 * 行进方向箭头：一整块闭合轮廓（细尾 → 渐宽箭杆 → 后掠箭头），
 * 而不是「一根线 + 一个三角」拼起来 —— 拼接处的描边会鼓出一个疙瘩，
 * 而且线宽写死像素后不随标记大小缩放。
 */
function drawArrow(cx, cy, r, deg) {
  const dpr = window.devicePixelRatio || 1;
  const a = ((deg - 90) * Math.PI) / 180;

  // 起点靠近中心、尖端落在圆环**内侧**：外环还要留给绿弧，
  // 箭头探出环外会和绿弧叠在一起，两样都看不清。
  // 中心 0.4r 以内不画东西，玩家自己小地图上的角色图标不能被盖住
  const tipX = r * 0.9;
  const tailX = r * 0.4;
  const headL = Math.max(13, r * 0.24);
  const headW = headL * 0.56 * Math.sqrt(marker.scale); // 箭头半宽
  const barbX = tipX - headL; // 两翼最后端
  const neckX = tipX - headL * 0.74; // 箭杆接入箭头的位置，比两翼靠前 = 后掠
  const neckW = Math.max(2.6, headL * 0.2) * marker.scale; // 箭杆在颈部的半宽
  const tailW = neckW * 0.45; // 箭尾半宽：收细但不收成针尖，描边才包得住
  const outline = clamp(r * 0.02, 1.5, 3.5);

  ctx.save();
  // 转到箭头自己的坐标系：+x 就是指向，后面的轮廓全部按轴对称来写
  ctx.translate(cx, cy);
  ctx.rotate(a);
  ctx.lineJoin = 'round';

  ctx.beginPath();
  ctx.moveTo(tailX, -tailW);
  ctx.lineTo(neckX, -neckW);
  ctx.lineTo(barbX, -headW);
  ctx.lineTo(tipX, 0);
  ctx.lineTo(barbX, headW);
  ctx.lineTo(neckX, neckW);
  ctx.lineTo(tailX, tailW);
  ctx.closePath();

  // 第一遍：白描边 + 暗投影。白边管深色地形，投影管雪地 —— 两层缺一层
  // 都会在某种地形上丢轮廓
  ctx.shadowColor = SHADOW;
  ctx.shadowBlur = clamp(r * 0.06, 3, 12) * dpr;
  ctx.shadowOffsetY = dpr;
  ctx.strokeStyle = WHITE;
  ctx.lineWidth = outline * 2;
  ctx.stroke();
  ctx.shadowColor = 'transparent';
  ctx.shadowBlur = 0;
  ctx.shadowOffsetY = 0;

  // 第二遍：红色主体，尾深尖亮
  const g = ctx.createLinearGradient(tailX, 0, tipX, 0);
  g.addColorStop(0, marker.tail);
  g.addColorStop(0.55, marker.arrow);
  g.addColorStop(1, marker.tip);
  ctx.fillStyle = g;
  ctx.fill();

  // 第三遍：沿中轴一侧压一层淡高光，做成导航箭头那种两面折光，
  // 小尺寸下也能一眼分出「这是个有朝向的箭头」而不是一坨红
  ctx.clip();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.17)';
  ctx.fillRect(tailX - outline, -headW - outline, tipX - tailX + outline * 2, headW + outline);

  ctx.restore();
}

function drawMarkers(cx, cy, r) {
  if (placing) {
    drawRing(cx, cy, r);
    if (tween.arrow.shown === null && (tween.view.shown === null || Date.now() - tween.view.at >= VIEW_STALE_MS)) {
      drawViewArc(cx, cy, r, 300, 1, 75);
      drawArrow(cx, cy, r, 35);
    }
  }

  // 绿弧画在箭头下面：两者重叠时箭头要压在上面看得清
  const v = tween.view;
  if (v.shown !== null && Date.now() - v.at < VIEW_STALE_MS) {
    drawViewArc(cx, cy, r, v.shown, v.conf, v.width);
  }
  if (tween.arrow.shown !== null) drawArrow(cx, cy, r, tween.arrow.shown);
}

/** 视角有更新时续期，并在过期那一刻重绘一次把绿弧收掉 */
let viewExpireTimer = 0;
function touchView() {
  tween.view.at = Date.now();
  clearTimeout(viewExpireTimer);
  viewExpireTimer = setTimeout(draw, VIEW_STALE_MS + 50);
}

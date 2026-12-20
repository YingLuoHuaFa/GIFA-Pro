'use strict';

/* 两路角度各有一套补间状态，互不干扰 */
const tween = {
  arrow: { target: null, shown: null },
  view: { target: null, shown: null, conf: 0, width: 0, at: 0 }
};
let animationFrame = 0;

let marker = markerPalette();
function applyMarker(cfg) {
  marker = markerPalette(cfg?.style);
  cv.style.opacity = String(marker.opacity / 100);
}

function shortAngle(a, b) {
  return ((a - b + 540) % 360) - 180;
}

function advance(t) {
  if (t.shown === null || t.target === null) return false;
  const d = shortAngle(t.target, t.shown);
  if (Math.abs(d) < 0.25) {
    t.shown = t.target;
    return false;
  }
  t.shown = (t.shown + d * marker.step + 360) % 360;
  return true;
}

function step() {
  const arrowMoving = advance(tween.arrow);
  const viewMoving = advance(tween.view);
  draw();
  animationFrame = arrowMoving || viewMoving ? requestAnimationFrame(step) : 0;
}

/**
 * 设目标角度。大跳（>90°，比如切镜头、认到别处）不补间，直接就位，
 * 否则会看到画面绕一整圈转过去，比硬切还难看。
 */
function setTarget(key, deg) {
  const t = tween[key];
  if (!Number.isFinite(deg)) return;
  // 和上次接受的目标比较，连续小幅转动仍能累积到阈值。
  if (t.target !== null && Math.abs(shortAngle(deg, t.target)) <= marker.tolerance) {
    if (key === 'view' && !animationFrame) draw();
    return;
  }
  t.target = deg;
  if (t.shown === null || Math.abs(shortAngle(deg, t.shown)) > 90) {
    t.shown = deg;
    draw();
    return;
  }
  if (!animationFrame) animationFrame = requestAnimationFrame(step);
}

function receiveBearing(payload) {
  if (!payload) return;

  if (payload.clear || payload.clearAngle || payload.clearView) {
    if (payload.clear || payload.clearAngle) Object.assign(tween.arrow, { target: null, shown: null });
    if (payload.clear) {
      cancelAnimationFrame(animationFrame);
      animationFrame = 0;
    }
    if (payload.clear || payload.clearView) {
      clearTimeout(viewExpireTimer);
      Object.assign(tween.view, { target: null, shown: null, at: 0 });
    }
    draw();
  }

  // 箭头：hold 表示这一帧的判据是「疑似反向」，保持原角度不动，不要跟着转
  if (!payload.hold && typeof payload.angle === 'number') {
    setTarget('arrow', payload.angle);
  }

  // 视角：可能是 null（这一帧没识别到扇形）。
  // 这时**不续期**，让绿弧自然过期消失 —— 否则会挂一段没有证据的假方向。
  if (typeof payload.view === 'number') {
    tween.view.conf = payload.viewConfidence || 0;
    tween.view.width = payload.viewWidth || 0;
    touchView();
    setTarget('view', payload.view);
  }
}

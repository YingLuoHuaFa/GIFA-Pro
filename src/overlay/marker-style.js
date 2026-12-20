'use strict';

// 主进程读写配置和两个透明窗口共用同一组范围。
function normalizeMarker(value) {
  const input = value || {};
  const color = (s, fallback) => typeof s === 'string' && /^#[0-9a-f]{6}$/i.test(s) ? s : fallback;
  const limit = (n, min, max) => Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : 100;
  return {
    arrow: color(input.arrow, '#ff2f2f'),
    view: color(input.view, '#35d96b'),
    opacity: limit(input.opacity, 25, 100),
    thickness: limit(input.thickness, 65, 150),
    smoothing: ['snappy', 'steady'].includes(input.smoothing) ? input.smoothing : 'balanced',
    rate: ['full', 'economy'].includes(input.rate) ? input.rate : 'auto'
  };
}

function markerPalette(input) {
  const style = normalizeMarker(input);
  const mix = (hex, t) => '#' + hex.slice(1).match(/../g).map(pair =>
    Math.round(parseInt(pair, 16) * (1 - Math.abs(t)) + Math.max(0, t) * 255)
      .toString(16).padStart(2, '0')).join('');
  return {
    ...style, scale: style.thickness / 100,
    step: { snappy: 0.7, balanced: 0.45, steady: 0.25 }[style.smoothing],
    tolerance: { snappy: 0, balanced: 0.45, steady: 1.5 }[style.smoothing],
    tail: mix(style.arrow, -0.26), tip: mix(style.arrow, 0.20),
    light: mix(style.view, 0.46), deep: mix(style.view, -0.2), edge: mix(style.view, -0.82) + 'cc'
  };
}

if (typeof module !== 'undefined') module.exports = { normalizeMarker };

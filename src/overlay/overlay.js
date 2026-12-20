'use strict';

function draw() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  ctx.clearRect(0, 0, w, h);

  const cx = w / 2;
  const cy = h / 2;
  const r = radius(w, h);

  drawMarkers(cx, cy, r);
}

window.addEventListener('resize', resize);

window.overlayApi.onRadar((cfg) => { applyMarker(cfg); draw(); });
window.overlayApi.onBearing(receiveBearing);

window.overlayApi.onMode((mode) => {
  placing = mode === 'place';
  document.body.classList.toggle('placing', placing);
  draw();
});

resize();

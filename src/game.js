// 테스트 플레이 view: the chart on a perspective lane drawn with KSM's own skin (imgs/*.gif).
// The lane is drawn flat into an offscreen canvas (base.gif is 256px wide: LASER L | 4 BT | LASER R),
// then projected row by row onto the screen. Camera (회전 각도 · 기울기 · 레인 확대 · 좌우 이동) is applied
// approximately; 채보 속도 and 화면 정지 move the notes as kson defines them; 중앙 분리 and 회전 이펙트 are left out on purpose (not needed for checking notes).

import { curveAt } from "./timing.js";

const IMG = {};
for (const name of ["base.gif", "bt_chip.gif", "bt_long.gif", "fx_chip.gif", "fx_long.gif", "cline.png", "bg.jpg"]) {
  const img = new Image();
  img.src = `skin/game/${name}`;
  IMG[name] = img;
}
const ok = (img) => img?.complete && img.naturalWidth > 0;

const TW = 256; // track width in base.gif pixels
const TH = 1024; // offscreen height = visible range
const BT_X = 44; // first BT lane
const BT_W = 42;
const LASER_C = [21.5, 233.5]; // centres of the LASER lanes (v = 0 / v = 1)
const LASER_COLOR = ["rgba(0,170,240,0.75)", "rgba(240,30,140,0.75)"];

let off = null;
let octx = null;

/** state: { notes, lasers, scroll (pulse at the judge line), visible (pulses shown), measures } */
export function paintGame(ctx, W, H, state) {
  if (!off) {
    off = document.createElement("canvas");
    off.width = TW;
    off.height = TH;
    octx = off.getContext("2d");
  }
  const { notes, lasers, scroll, visible, measures } = state;
  const cam = state.camera ?? {};
  // pulse -> offscreen y (judge line at the bottom); 채보 속도 / 화면 정지 bend the pulse axis (state.vpos)
  const vp = state.vpos ?? ((p) => p);
  const vs = vp(scroll);
  const zy = (p) => TH - ((vp(p) - vs) / visible) * TH;
  const o = octx;
  o.imageSmoothingEnabled = false;
  o.clearRect(0, 0, TW, TH);
  if (ok(IMG["base.gif"])) o.drawImage(IMG["base.gif"], 0, 0, TW, 1024, 0, 0, TW, TH);
  else {
    o.fillStyle = "#000";
    o.fillRect(0, 0, TW, TH);
  }
  // measure lines
  o.fillStyle = "rgba(255,255,255,0.35)";
  for (const m of measures) {
    const y = zy(m.pulse);
    if (y >= 0 && y <= TH) o.fillRect(BT_X, Math.round(y), BT_W * 4, 2);
  }
  // LASERs
  lasers.forEach((side, k) => {
    o.fillStyle = LASER_COLOR[k];
    for (const sec of side) {
      const pts = sec.pts.map((p) => ({ y: sec.y + p.ry, v: p.v, curve: p.curve }));
      if (zy(pts.at(-1).y) > TH + 30 && zy(pts[0].y) > TH + 30) continue;
      if (zy(pts.at(-1).y) < -30 && zy(pts[0].y) < -30) continue;
      const span = (LASER_C[1] - LASER_C[0]) * (sec.w === 2 ? 2 : 1);
      const x = (v) => TW / 2 + (v - 0.5) * span;
      const hw = 20;
      for (let i = 0; i + 1 < pts.length; i++) {
        const a = pts[i];
        const b = pts[i + 1];
        o.beginPath();
        if (a.y === b.y) o.rect(Math.min(x(a.v), x(b.v)) - hw, zy(a.y) - 24, Math.abs(x(b.v) - x(a.v)) + hw * 2, 24);
        else {
          // in pieces, so curves and speed changes inside a segment show
          const k = Math.max(1, Math.min(48, Math.ceil((b.y - a.y) / 30)));
          const at = (j) => {
            const t = j / k;
            const y = a.y + (b.y - a.y) * t;
            return [x(a.v + (b.v - a.v) * curveAt(a.curve, t)), zy(y)];
          };
          const L = [];
          for (let j = 0; j <= k; j++) L.push(at(j));
          o.moveTo(L[0][0] - hw, L[0][1]);
          for (const [px, py] of L) o.lineTo(px - hw, py);
          for (let j = L.length - 1; j >= 0; j--) o.lineTo(L[j][0] + hw, L[j][1]);
          o.closePath();
        }
        o.fill();
      }
    }
  });
  // FX under BT
  notes.fx.forEach((lane, i) => {
    for (const n of lane) {
      const y0 = zy(n.y);
      const y1 = zy(n.y + n.l);
      if (y0 < -20 || y1 > TH + 20) continue;
      const x = BT_X + i * BT_W * 2;
      if (n.l > 0 && ok(IMG["fx_long.gif"])) o.drawImage(IMG["fx_long.gif"], 0, 0, 82, 11, x, y1, BT_W * 2, y0 - y1);
      else if (ok(IMG["fx_chip.gif"])) o.drawImage(IMG["fx_chip.gif"], 0, 0, 82, 14, x, y0 - 14, BT_W * 2, 14);
    }
  });
  notes.bt.forEach((lane, i) => {
    for (const n of lane) {
      const y0 = zy(n.y);
      const y1 = zy(n.y + n.l);
      if (y0 < -20 || y1 > TH + 20) continue;
      const x = BT_X + i * BT_W + 1;
      if (n.l > 0 && ok(IMG["bt_long.gif"])) o.drawImage(IMG["bt_long.gif"], 0, 0, 40, 11, x, y1, 40, y0 - y1);
      else if (ok(IMG["bt_chip.gif"])) o.drawImage(IMG["bt_chip.gif"], 0, 0, 40, 14, x, y0 - 14, 40, 14);
    }
  });

  // screen: background, then the lane projected with perspective
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  if (ok(IMG["bg.jpg"])) {
    const bg = IMG["bg.jpg"];
    const s = Math.max(W / bg.naturalWidth, H / bg.naturalHeight);
    ctx.drawImage(bg, (W - bg.naturalWidth * s) / 2, (H - bg.naturalHeight * s) / 2, bg.naturalWidth * s, bg.naturalHeight * s);
  }
  const judgeY = H * 0.82;
  const horizonY = H * (0.12 - (cam.zoom_top ?? 0) / 1000);
  const nearW = Math.min(W * 0.98, H * 0.62) * Math.max(0.3, 1 + (cam.zoom_bottom ?? 0) / 200);
  const shiftX = ((cam.zoom_side ?? 0) / 100) * nearW * 0.5;
  const angle = (((cam.rotation_deg ?? 0) + (cam.tilt ?? 0) * 10) * Math.PI) / 180;
  ctx.save();
  ctx.translate(W / 2 + shiftX, judgeY);
  ctx.rotate(angle);
  ctx.translate(-W / 2, -judgeY);
  const D = 0.6; // camera distance: smaller = stronger perspective
  ctx.imageSmoothingEnabled = true;
  for (let sy = Math.floor(horizonY); sy < H; sy++) {
    // screen row -> depth t (0 = judge line, 1 = far end)
    const r = (sy - horizonY) / (judgeY - horizonY); // 1 at judge, 0 at horizon
    if (r <= 0) continue;
    const t = D / r - D; // inverse of r = D / (D + t)
    const srcY = TH - t * TH;
    if (srcY < 0 || srcY >= TH + 120) continue;
    const scale = D / (D + t);
    const w = nearW * scale;
    if (srcY < TH) ctx.drawImage(off, 0, Math.max(0, Math.floor(srcY)), TW, 1, (W - w) / 2, sy, w, 1);
    else if (ok(IMG["base.gif"])) ctx.drawImage(IMG["base.gif"], 0, 1000, TW, 1, (W - w) / 2, sy, w, 1); // lane below the judge line: no notes
  }
  if (ok(IMG["cline.png"])) {
    const cw = nearW * 1.05;
    ctx.drawImage(IMG["cline.png"], (W - cw) / 2, judgeY - 13, cw, 26);
  }
  ctx.restore();
}

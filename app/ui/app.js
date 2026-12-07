'use strict';
// Nocturna Studio · Fase 2: Channel Rack, Piano Roll, Playlist, deshacer/rehacer.
// El audio siempre lo produce el motor C++: la UI edita el proyecto JSON y pide renders.

const $ = (id) => document.getElementById(id);
const NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const { INSTRUMENTS, MIX, MIX_GROUPS, MASTER, FX, AUTO_CH, targetDef } = window.SCHEMA;
const LABELS = { kick: 'Bombo', snare: 'Caja', clap: 'Palmas', rim: 'Rim', hats: 'Hi-hats', openhat: 'Hat abierto', 808: 'Bajo 808', pad: 'Pad', lead: 'Lead' };
const MELODIC = new Set(Object.keys(INSTRUMENTS).filter((k) => !INSTRUMENTS[k].drum));
const audio = $('audio');
const icons = () => lucide.createIcons({ attrs: { 'stroke-width': 1.75 } });
const clone = (o) => JSON.parse(JSON.stringify(o));

const S = {
  project: null, sel: null, tab: 'rack', mode: 'pattern', prChannel: '808',
  history: [], future: [], rendered: null, seq: 0, wantPlay: false, lastLen: 2,
  mixSel: 'master', drawer: null, trackStats: {},
};

// ---------- utilidades del proyecto ----------
const pat = () => S.project.patterns.find((p) => p.id === S.sel);
const chan = (id) => S.project.channels.find((c) => c.id === id);
const label = (c) => esc(c.name || LABELS[c.id] || INSTRUMENTS[c.instrument]?.label || c.id);
const stepSec = () => 60 / S.project.bpm / 4;
const rootPc = () => Math.max(0, NOTES.indexOf((S.project.key || 'Am').replace('m', '')));
const inScale = (p) => MINOR.includes(((p - rootPc()) % 12 + 12) % 12);
const noteName = (p) => NOTES[p % 12] + (Math.floor(p / 12) - 1);
function defaultPitch(c) {
  const d = INSTRUMENTS[c.instrument];
  return d.drum ? d.pitch : d.pitch + rootPc();
}
function notesOf(p, cid) { return (p.notes[cid] = p.notes[cid] || []); }

// ---------- historial ----------
function commit() {
  S.history.push(JSON.stringify(S.project));
  if (S.history.length > 150) S.history.shift();
  S.future = [];
}
let dragSnap = null;
const beginEdit = () => { dragSnap = JSON.stringify(S.project); };
const endEdit = () => {
  if (dragSnap && dragSnap !== JSON.stringify(S.project)) { S.history.push(dragSnap); S.future = []; changed(); }
  dragSnap = null;
};
function undo() {
  if (!S.history.length) return;
  S.future.push(JSON.stringify(S.project));
  S.project = JSON.parse(S.history.pop());
  fixSel(); changed(true);
}
function redo() {
  if (!S.future.length) return;
  S.history.push(JSON.stringify(S.project));
  S.project = JSON.parse(S.future.pop());
  fixSel(); changed(true);
}
function fixSel() {
  if (!S.project.patterns.some((p) => p.id === S.sel)) S.sel = S.project.patterns[0]?.id;
  if (!chan(S.prChannel)) S.prChannel = S.project.channels[0].id;
}

// ---------- comunicacion con el servidor ----------
async function api(path, body) {
  const r = await fetch(path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
  const j = await r.json();
  if (!r.ok) throw new Error(j.error || 'Error');
  return j;
}
function status(kind, text) { $('status').innerHTML = text ? `<span class="pill ${kind}">${text}</span>` : ''; }

const renderKey = () => `${S.mode}|${S.mode === 'pattern' ? S.sel : ''}|${JSON.stringify(S.project)}`;
async function doRender(keepPos) {
  const key = renderKey(), seq = ++S.seq;
  status('warn', 'Renderizando…');
  try {
    const r = await api('/api/render', { project: S.project, mode: S.mode, patternId: S.sel });
    if (seq !== S.seq) return;  // llego un render mas nuevo
    const wasPlaying = !audio.paused || S.wantPlay;
    const pos = keepPos ? audio.currentTime : 0;
    audio.loop = S.mode === 'pattern';
    audio.src = r.url;
    await new Promise((ok, ko) => { audio.onloadedmetadata = ok; audio.onerror = () => ko(new Error('No se pudo cargar el audio')); });
    audio.currentTime = Math.min(pos, Math.max(0, audio.duration - 0.05)) % audio.duration;
    S.rendered = { key, lengthSteps: r.lengthSteps, mode: S.mode };
    S.wantPlay = false;
    if (wasPlaying) await audio.play();
    const s = r.stats;
    S.trackStats = Object.fromEntries(s.tracks.map((t) => [t.id, t]));
    $('mPeak').textContent = `${s.peakDb.toFixed(1)} dB`;
    $('mRms').textContent = `${s.rmsDb.toFixed(1)} dB`;
    $('mLim').textContent = `${s.limiterMaxReductionDb.toFixed(1)} dB`;
    $('mClip').textContent = s.hardClips;
    if (S.tab === 'mixer') renderMeters();
    status(s.hardClips ? 'err' : 'ok', s.hardClips ? 'Hay clipping en el render' : `Render listo · ${s.seconds.toFixed(1)} s`);
  } catch (e) {
    if (seq === S.seq) { S.wantPlay = false; status('err', e.message); }
  }
}
let rerenderT = 0;
function scheduleRerender() {
  clearTimeout(rerenderT);
  if (audio.paused) return;  // se renderiza al pulsar Play
  rerenderT = setTimeout(() => doRender(true), S.mode === 'pattern' ? 300 : 800);
}
async function play() {
  if (!audio.paused) { audio.pause(); return; }
  if (S.rendered?.key === renderKey()) { await audio.play(); return; }
  S.wantPlay = true;
  await doRender(S.rendered?.mode === S.mode);
}
function stop() { audio.pause(); audio.currentTime = 0; S.wantPlay = false; tick(); }

// Se llama tras cualquier cambio del proyecto.
function changed(full) {
  if (full) { renderSidebar(); renderTop(); }
  renderView();
  scheduleRerender();
}

// ---------- barra superior y lateral ----------
function renderTop() {
  $('pname').textContent = S.project.name;
  $('bpm').value = S.project.bpm;
  document.querySelectorAll('[data-mode]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.mode === S.mode));
  $('undo').disabled = !S.history.length; $('redo').disabled = !S.future.length;
}
function renderSidebar() {
  $('plist').innerHTML = S.project.patterns.map((p) =>
    `<li role="option" data-id="${p.id}" aria-selected="${p.id === S.sel}"><i data-lucide="grid-3x3"></i><span>${esc(p.name)}</span><span class="chip num">${p.lengthSteps}</span></li>`).join('');
  const p = pat();
  $('pName').value = p ? p.name : '';
  document.querySelectorAll('#pLen button').forEach((b) => b.setAttribute('aria-pressed', p && +b.dataset.len === p.lengthSteps));
  $('pDel').disabled = S.project.patterns.length <= 1;
  icons();
}
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
function selectPattern(id) {
  S.sel = id;
  renderSidebar(); renderView();
  if (S.mode === 'pattern') scheduleRerender();
}

// ---------- vistas ----------
function renderView() {
  renderTop();
  document.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-pressed', b.dataset.tab === S.tab));
  ({ rack: renderRack, piano: renderPiano, playlist: renderPlaylist, mixer: renderMixer })[S.tab]();
  renderDrawer();
  tick();
}

// Channel Rack: secuenciador por pasos de 16/32/64.
function renderRack() {
  const p = pat();
  $('tabTools').innerHTML = `<span class="hint">Clic: activar paso · Los canales melódicos usan la nota base de ${S.project.key}</span>`;
  let h = '<div class="rack">';
  for (const c of S.project.channels) {
    const ns = notesOf(p, c.id), on = new Map();
    for (const n of ns) { const k = Math.floor(n.s); on.set(k, Math.max(on.get(k) || 0, n.v)); }
    h += `<div class="ch" data-ch="${c.id}">
      <button class="btn sm icon mute" data-act="mute" aria-pressed="${c.mute}" aria-label="Silenciar ${label(c)}"><i data-lucide="${c.mute ? 'volume-x' : 'volume-2'}"></i></button>
      <button class="btn sm icon solo" data-act="solo" aria-pressed="${c.solo}" aria-label="Solo ${label(c)}"><i data-lucide="headphones"></i></button>
      <div class="ch-name link" data-act="inst" role="button" tabindex="0" title="Editar instrumento">${label(c)}<small>${INSTRUMENTS[c.instrument].label}</small></div>
      <input type="range" min="-30" max="6" step="0.5" value="${c.gainDb}" data-act="gain" aria-label="Volumen ${label(c)}">
      <span class="gain num">${c.gainDb > 0 ? '+' : ''}${c.gainDb} dB</span>
      <div class="steps">`;
    for (let g = 0; g < p.lengthSteps; g += 4) {
      h += '<div class="grp">';
      for (let s = g; s < g + 4; s++) {
        const v = on.get(s);
        h += `<button class="step${v != null ? ' on' : ''}${v != null && v < 0.5 ? ' soft' : ''}" data-step="${s}" aria-label="${label(c)} paso ${s + 1}" aria-pressed="${v != null}"></button>`;
      }
      h += '</div>';
    }
    h += `</div>${MELODIC.has(c.instrument) ? `<button class="btn sm icon" data-act="pr" aria-label="Abrir ${label(c)} en el Piano Roll"><i data-lucide="piano"></i></button>` : ''}</div>`;
  }
  h += `<div class="add-row"><button class="btn sm" data-act="add"><i data-lucide="plus"></i>Añadir canal</button></div>`;
  $('view').innerHTML = h + '</div>';
  icons();
}
$('view').addEventListener('click', (e) => {
  if (S.tab !== 'rack') return;
  if (e.target.closest('[data-act=add]')) { openAddChannel(); return; }
  const row = e.target.closest('.ch'); if (!row) return;
  const c = chan(row.dataset.ch), p = pat();
  const stepBtn = e.target.closest('.step'), act = e.target.closest('[data-act]')?.dataset.act;
  if (stepBtn) {
    commit();
    const s = +stepBtn.dataset.step, ns = notesOf(p, c.id);
    const hit = ns.filter((n) => Math.floor(n.s) === s);
    if (hit.length) p.notes[c.id] = ns.filter((n) => Math.floor(n.s) !== s);
    else ns.push({ s, p: defaultPitch(c), l: MELODIC.has(c.instrument) ? 2 : 1, v: 0.85 });
    changed();
  } else if (act === 'mute') { commit(); c.mute = !c.mute; changed(); }
  else if (act === 'solo') { commit(); c.solo = !c.solo; changed(); }
  else if (act === 'inst') { S.drawer = c.id; renderDrawer(); }
  else if (act === 'pr') { S.prChannel = c.id; S.tab = 'piano'; renderView(); }
});
$('view').addEventListener('input', (e) => {
  if (e.target.dataset.act !== 'gain') return;
  const c = chan(e.target.closest('.ch').dataset.ch);
  if (!dragSnap) beginEdit();
  c.gainDb = +e.target.value;
  e.target.nextElementSibling.textContent = `${c.gainDb > 0 ? '+' : ''}${c.gainDb} dB`;
});
$('view').addEventListener('change', (e) => { if (e.target.dataset.act === 'gain') endEdit(); });

// Piano Roll sobre canvas.
const PR = { lo: 24, hi: 108, rh: 14, cw: 24, kw: 56 };
function renderPiano() {
  const p = pat();
  $('tabTools').innerHTML = `
    <span class="hint">Clic: crear y alargar · Arrastrar: mover · Borde: duración · Clic derecho: borrar · Mayús+rueda: velocidad</span>
    <select id="prCh" aria-label="Canal">${S.project.channels.map((c) => `<option value="${c.id}" ${c.id === S.prChannel ? 'selected' : ''}>${label(c)}</option>`).join('')}</select>`;
  $('prCh').onchange = (e) => { S.prChannel = e.target.value; renderPiano(); };
  const rows = PR.hi - PR.lo + 1, W = p.lengthSteps * PR.cw, H = rows * PR.rh;
  $('view').innerHTML = `<div class="pr"><canvas class="keys" id="prKeys"></canvas><div class="pr-grid"><canvas id="prGrid"></canvas><div class="playhead" id="prHead"></div></div></div>`;
  const d = devicePixelRatio || 1;
  const keys = $('prKeys'), grid = $('prGrid');
  for (const [cv, w] of [[keys, PR.kw], [grid, W]]) { cv.width = w * d; cv.height = H * d; cv.style.width = w + 'px'; cv.style.height = H + 'px'; }
  const kc = keys.getContext('2d'); kc.scale(d, d);
  for (let i = 0; i < rows; i++) {
    const pitch = PR.hi - i, black = [1, 3, 6, 8, 10].includes(pitch % 12), y = i * PR.rh;
    kc.fillStyle = black ? '#151821' : '#2A2F3B'; kc.fillRect(0, y, PR.kw, PR.rh - 1);
    if (pitch % 12 === 0 || pitch % 12 === rootPc()) { kc.fillStyle = pitch % 12 === rootPc() ? '#8B7CFF' : '#A3ACBD'; kc.font = '500 10px Inter'; kc.fillText(noteName(pitch), 6, y + 10.5); }
  }
  drawGrid();
  // centra la vista en las notas del canal (o en la nota base)
  const ns = notesOf(p, S.prChannel);
  const mid = ns.length ? ns.reduce((a, n) => a + n.p, 0) / ns.length : defaultPitch(chan(S.prChannel));
  $('view').scrollTop = (PR.hi - mid) * PR.rh - $('view').clientHeight / 2;
  attachPianoEvents(grid);
  keys.onpointerdown = (e) => { const r = keys.getBoundingClientRect(); previewNote(PR.hi - Math.floor((e.clientY - r.top) / PR.rh), 2); };
}
function drawGrid() {
  const grid = $('prGrid'); if (!grid) return;
  const p = pat(), d = devicePixelRatio || 1, c = grid.getContext('2d');
  const rows = PR.hi - PR.lo + 1, W = p.lengthSteps * PR.cw, H = rows * PR.rh;
  c.setTransform(d, 0, 0, d, 0, 0);
  c.fillStyle = '#0F1218'; c.fillRect(0, 0, W, H);
  for (let i = 0; i < rows; i++) {
    const pitch = PR.hi - i;
    c.fillStyle = inScale(pitch) ? '#161A22' : '#0F1218';
    c.fillRect(0, i * PR.rh, W, PR.rh - 1);
  }
  for (let s = 0; s <= p.lengthSteps; s++) {
    c.fillStyle = s % 16 === 0 ? '#3A4050' : s % 4 === 0 ? '#262B37' : '#1A1E27';
    c.fillRect(s * PR.cw, 0, 1, H);
  }
  // notas de otros canales melodicos, como guia tenue
  for (const ch of S.project.channels) {
    if (ch.id === S.prChannel || !MELODIC.has(ch.instrument)) continue;
    c.fillStyle = 'rgba(163,172,189,.10)';
    for (const n of notesOf(p, ch.id)) if (n.p >= PR.lo && n.p <= PR.hi) c.fillRect(n.s * PR.cw + 1, (PR.hi - n.p) * PR.rh + 1, n.l * PR.cw - 2, PR.rh - 3);
  }
  for (const n of notesOf(p, S.prChannel)) {
    if (n.p < PR.lo || n.p > PR.hi) continue;
    const x = n.s * PR.cw, y = (PR.hi - n.p) * PR.rh, w = Math.max(4, n.l * PR.cw);
    c.globalAlpha = 0.45 + 0.55 * n.v;
    c.fillStyle = '#8B7CFF'; roundRect(c, x + 1, y + 1, w - 2, PR.rh - 3, 3); c.fill();
    c.globalAlpha = 1;
    c.fillStyle = '#C9C1FF'; c.fillRect(x + w - 4, y + 3, 2, PR.rh - 7);
  }
}
function roundRect(c, x, y, w, h, r) { c.beginPath(); c.moveTo(x + r, y); c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r); c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r); c.closePath(); }
function attachPianoEvents(grid) {
  let drag = null;
  const at = (e) => { const r = grid.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
  const hit = (x, y) => {
    const pitch = PR.hi - Math.floor(y / PR.rh), ns = notesOf(pat(), S.prChannel);
    for (let i = ns.length - 1; i >= 0; i--) { const n = ns[i]; if (n.p === pitch && x >= n.s * PR.cw && x < (n.s + n.l) * PR.cw) return n; }
    return null;
  };
  grid.oncontextmenu = (e) => e.preventDefault();
  grid.onpointerdown = (e) => {
    const { x, y } = at(e), n = hit(x, y), p = pat(), ns = notesOf(p, S.prChannel);
    if (e.button === 2) { if (n) { commit(); p.notes[S.prChannel] = ns.filter((m) => m !== n); changed(); } return; }
    if (e.button !== 0) return;
    beginEdit();
    grid.setPointerCapture(e.pointerId);
    if (n) {
      const endX = (n.s + n.l) * PR.cw;
      drag = endX - x < 7 ? { n, mode: 'len', s0: n.s } : { n, mode: 'move', off: x / PR.cw - n.s, p0: n.p };
      if (drag.mode === 'move') previewNote(n.p, n.l);
    } else {
      const s = Math.min(p.lengthSteps - 1, Math.floor(x / PR.cw));
      const nn = { s, p: PR.hi - Math.floor(y / PR.rh), l: Math.min(S.lastLen, p.lengthSteps - s), v: 0.85 };
      ns.push(nn);
      drag = { n: nn, mode: 'len', s0: s };
      drawGrid();
      previewNote(nn.p, nn.l);
    }
  };
  grid.onpointermove = (e) => {
    const { x, y } = at(e);
    if (!drag) { const n = hit(x, y); grid.style.cursor = n ? ((n.s + n.l) * PR.cw - x < 7 ? 'ew-resize' : 'grab') : 'crosshair'; return; }
    const p = pat(), n = drag.n;
    if (drag.mode === 'len') n.l = Math.max(1, Math.min(p.lengthSteps * 2, Math.round(x / PR.cw - n.s)));
    else {
      n.s = Math.max(0, Math.min(p.lengthSteps - 1, Math.round(x / PR.cw - drag.off)));
      const np = Math.max(PR.lo, Math.min(PR.hi, PR.hi - Math.floor(y / PR.rh)));
      if (np !== n.p) { n.p = np; previewNote(np, n.l); }
    }
    drawGrid();
  };
  grid.onpointerup = () => { if (drag) { S.lastLen = drag.n.l; drag = null; endEdit(); } };
  grid.addEventListener('wheel', (e) => {
    if (!e.shiftKey) return;
    const { x, y } = at(e), n = hit(x, y); if (!n) return;
    e.preventDefault();
    if (!dragSnap) beginEdit();
    n.v = Math.max(0.05, Math.min(1, +(n.v - Math.sign(e.deltaY || e.deltaX) * 0.05).toFixed(2)));
    status('ok', `Velocidad ${Math.round(n.v * 100)} %`);
    drawGrid();
    clearTimeout(grid._wt); grid._wt = setTimeout(endEdit, 400);
  }, { passive: false });
}

// Playlist: clips de patron en carriles, ajuste a compas.
const PL = { px: 4, laneH: 44, lanes: 8 };
function songEnd() { return S.project.playlist.reduce((a, c) => Math.max(a, c.startStep + S.project.patterns.find((p) => p.id === c.patternId).lengthSteps), 0); }
function renderPlaylist() {
  const used = new Set(S.project.automation.map((a) => a.target));
  const opts = autoTargetList().filter((t) => !used.has(t.id)).map((t) => `<option value="${t.id}">${t.label}</option>`).join('');
  $('tabTools').innerHTML = `<span class="hint">Clic en carril vacío: colocar «${esc(pat().name)}» · Arrastrar: mover · Doble clic: editar · Clic derecho: quitar</span>
    <select id="autoT" aria-label="Parámetro a automatizar">${opts}</select><button class="btn sm" id="autoAdd"><i data-lucide="activity"></i>Automatizar</button>`;
  $('autoAdd').onclick = () => {
    const t = $('autoT').value; if (!t) return;
    commit();
    S.project.automation.push({ target: t, points: [{ s: 0, v: staticValue(t) }] });
    changed();
  };
  const bars = Math.ceil(songEnd() / 16) + 16, W = bars * 16 * PL.px;
  let ruler = '';
  for (let b = 0; b < bars; b++) ruler += `<div style="width:${16 * PL.px}px">${b + 1}</div>`;
  let lines = '';
  for (let b = 0; b <= bars; b++) lines += `<div style="position:absolute;top:0;bottom:0;left:${b * 16 * PL.px}px;width:1px;background:${b % 4 ? '#171B24' : '#232836'}"></div>`;
  const clips = S.project.playlist.map((c, i) => {
    const p = S.project.patterns.find((x) => x.id === c.patternId);
    return `<div class="clip${p.id === S.sel ? ' sel' : ''}" data-i="${i}" style="left:${c.startStep * PL.px}px;top:${c.lane * PL.laneH}px;width:${p.lengthSteps * PL.px - 2}px" title="${esc(p.name)}">${esc(p.name)}</div>`;
  }).join('');
  $('view').innerHTML = `<div class="pl" style="width:${W}px">
    <div class="ruler" id="ruler">${ruler}</div>
    <div class="lanes" id="lanes">${'<div class="lane"></div>'.repeat(PL.lanes)}<div class="barlines">${lines}</div>${clips}<div class="playhead" id="plHead"></div></div>
    ${renderAutoLanes(W)}</div>`;
  attachAutoEvents(W);
  icons();
  const lanes = $('lanes');
  lanes.oncontextmenu = (e) => {
    e.preventDefault();
    const el = e.target.closest('.clip'); if (!el) return;
    commit(); S.project.playlist.splice(+el.dataset.i, 1); changed();
  };
  lanes.ondblclick = (e) => {
    const el = e.target.closest('.clip'); if (!el) return;
    S.sel = S.project.playlist[+el.dataset.i].patternId; S.tab = 'rack'; renderSidebar(); renderView();
  };
  lanes.onpointerdown = (e) => {
    if (e.button !== 0) return;
    const r = lanes.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    const el = e.target.closest('.clip');
    if (!el) {
      commit();
      S.project.playlist.push({ patternId: S.sel, lane: Math.min(PL.lanes - 1, Math.floor(y / PL.laneH)), startStep: Math.floor(x / PL.px / 16) * 16 });
      changed(); return;
    }
    const c = S.project.playlist[+el.dataset.i];
    beginEdit();
    const d = { x0: e.clientX, y0: e.clientY, s0: c.startStep, l0: c.lane };
    el.setPointerCapture(e.pointerId);
    el.onpointermove = (ev) => {
      const q = ev.shiftKey ? 1 : 16;
      c.startStep = Math.max(0, Math.round((d.s0 + (ev.clientX - d.x0) / PL.px) / q) * q);
      c.lane = Math.max(0, Math.min(PL.lanes - 1, d.l0 + Math.round((ev.clientY - d.y0) / PL.laneH)));
      el.style.left = c.startStep * PL.px + 'px'; el.style.top = c.lane * PL.laneH + 'px';
    };
    el.onpointerup = () => { el.onpointermove = null; endEdit(); };
  };
  $('ruler').onclick = (e) => {
    if (S.mode !== 'song' || !audio.duration) return;
    const r = $('ruler').getBoundingClientRect();
    audio.currentTime = Math.min(audio.duration - 0.05, ((e.clientX - r.left) / PL.px) * stepSec());
    tick();
  };
}

// ---------- controles genericos (instrumento, mezcla, master, efectos) ----------
// data-scope: "ch:<id>" (tira), "param:<id>" (instrumento), "master", "fx".
function scopeObj(scope) {
  if (scope === 'master') return S.project.master;
  if (scope === 'fx') return S.project.fx;
  const [kind, id] = scope.split(':'), c = chan(id);
  return kind === 'param' ? c.params : c;
}
function scopeDef(scope, key) {
  if (scope === 'master') return MASTER[key];
  if (scope === 'fx') return FX[key];
  const [kind, id] = scope.split(':');
  return kind === 'param' ? INSTRUMENTS[chan(id).instrument].params[key] : MIX[key];
}
const toPos = (v, d) => Math.round(1000 * (d.log ? Math.log(v / d.min) / Math.log(d.max / d.min) : (v - d.min) / (d.max - d.min)));
function fromPos(pos, d) {
  const k = pos / 1000;
  let v = d.log ? d.min * Math.pow(d.max / d.min, k) : d.min + k * (d.max - d.min);
  const step = d.step || (d.log ? (v >= 100 ? 1 : 0.1) : (d.max - d.min > 50 ? 0.5 : d.max - d.min > 5 ? 0.1 : 0.01));
  v = Math.round(v / step) * step;
  return +Math.min(d.max, Math.max(d.min, v)).toFixed(4);
}
function fmt(v, d, key) {
  if (key === 'pan') return Math.abs(v) < 0.01 ? 'C' : `${Math.round(Math.abs(v) * 100)} ${v < 0 ? 'I' : 'D'}`;
  switch (d.unit) {
    case 'Hz': return v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)} kHz` : `${Math.round(v)} Hz`;
    case 'dB': return `${v > 0 ? '+' : ''}${(+v).toFixed(1)} dB`;
    case 's': return v < 1 ? `${Math.round(v * 1000)} ms` : `${(+v).toFixed(2)} s`;
    case 'ms': return `${v < 10 ? (+v).toFixed(1) : Math.round(v)} ms`;
    case '': return d.max <= 1 && d.min >= 0 ? `${Math.round(v * 100)} %` : (+v).toFixed(2);
    default: return `${(+v).toFixed(d.step ? 0 : 2)} ${d.unit}`;
  }
}
function ctl(scope, key, cls = '') {
  const d = scopeDef(scope, key), v = scopeObj(scope)[key];
  if (d.type === 'bool') return `<div class="ctl tog ${cls}" data-scope="${scope}" data-key="${key}"><span>${d.label}</span><button class="switch" aria-pressed="${v}" aria-label="${d.label}"></button></div>`;
  return `<div class="ctl ${cls}" data-scope="${scope}" data-key="${key}"><div class="ctl-top"><span>${d.label}</span><b class="num">${fmt(v, d, key)}</b></div>
    <input type="range" min="0" max="1000" value="${toPos(v, d)}" aria-label="${d.label}"></div>`;
}
document.addEventListener('input', (e) => {
  const w = e.target.closest('.ctl'); if (!w || e.target.type !== 'range') return;
  const d = scopeDef(w.dataset.scope, w.dataset.key), v = fromPos(+e.target.value, d);
  if (!dragSnap) beginEdit();
  scopeObj(w.dataset.scope)[w.dataset.key] = v;
  const b = w.querySelector('b'); if (b) b.textContent = fmt(v, d, w.dataset.key);
});
document.addEventListener('change', (e) => { if (e.target.closest('.ctl') && e.target.type === 'range') endEdit(); });
document.addEventListener('click', (e) => {
  const sw = e.target.closest('.switch'); if (!sw) return;
  const w = sw.closest('.ctl'), o = scopeObj(w.dataset.scope);
  commit(); o[w.dataset.key] = !o[w.dataset.key]; changed();
});
document.addEventListener('dblclick', (e) => {  // doble clic en un control: valor por defecto
  const w = e.target.closest('.ctl'); if (!w || e.target.type !== 'range') return;
  const d = scopeDef(w.dataset.scope, w.dataset.key);
  commit(); scopeObj(w.dataset.scope)[w.dataset.key] = d.def; changed();
});

// ---------- panel de instrumento ----------
function renderDrawer() {
  const dr = $('drawer'), c = S.drawer && chan(S.drawer);
  if (!c) { dr.hidden = true; S.drawer = null; return; }
  dr.hidden = false;
  const inst = INSTRUMENTS[c.instrument];
  dr.innerHTML = `<header><i data-lucide="${inst.drum ? 'drum' : 'piano'}"></i>
      <input id="dName" value="${label(c)}" aria-label="Nombre del canal" maxlength="24">
      <button class="btn ghost icon" id="dClose" aria-label="Cerrar"><i data-lucide="x"></i></button></header>
    <div class="scroll">
      <div class="grp-c"><p class="over">${inst.label}</p>${Object.keys(inst.params).map((k) => ctl(`param:${c.id}`, k)).join('')}
        ${MELODIC.has(c.instrument) || c.instrument === 'kick' ? `<button class="btn sm" id="dTry"><i data-lucide="play"></i>Escuchar una nota</button>` : `<button class="btn sm" id="dTry"><i data-lucide="play"></i>Escuchar</button>`}</div>
      <div class="grp-c"><p class="over">Mezcla</p>${['gainDb', 'pan', 'reverb', 'delay', 'sidechain'].map((k) => ctl(`ch:${c.id}`, k)).join('')}
        <button class="btn sm" id="dMix"><i data-lucide="sliders-horizontal"></i>Abrir en el mezclador</button></div>
      <p class="hint" style="font-size:12px;color:var(--text-3);margin:0">Doble clic en un control lo devuelve a su valor por defecto.</p>
    </div>
    <footer><button class="btn sm danger" id="dDel" ${S.project.channels.length <= 1 ? 'disabled' : ''}><i data-lucide="trash-2"></i>Borrar canal</button></footer>`;
  icons();
  $('dClose').onclick = () => { S.drawer = null; renderDrawer(); };
  $('dName').onchange = () => { const v = $('dName').value.trim().slice(0, 24); commit(); c.name = v || undefined; changed(true); };
  $('dTry').onclick = () => previewNote(defaultPitch(c), 2, c.id);
  $('dMix').onclick = () => { S.mixSel = c.id; S.tab = 'mixer'; S.drawer = null; renderView(); };
  $('dDel').onclick = () => deleteChannel(c.id);
}
function deleteChannel(id) {
  const c = chan(id), n = S.project.patterns.reduce((a, p) => a + (p.notes[id]?.length || 0), 0);
  if (n && !confirm(`«${label(c)}» tiene ${n} notas. ¿Borrar el canal? (Se puede deshacer.)`)) return;
  commit();
  S.project.channels = S.project.channels.filter((x) => x.id !== id);
  for (const p of S.project.patterns) delete p.notes[id];
  S.project.automation = S.project.automation.filter((a) => !a.target.startsWith(`ch:${id}:`));
  S.drawer = null; if (S.mixSel === id) S.mixSel = 'master';
  fixSel(); changed(true);
}
function openAddChannel() {
  $('aInst').innerHTML = Object.entries(INSTRUMENTS).map(([k, d]) => `<option value="${k}">${d.label}</option>`).join('');
  $('aName').value = '';
  $('addDlg').showModal();
}
$('addDlg').onclose = () => {
  if ($('addDlg').returnValue !== 'ok') return;
  if (S.project.channels.length >= 32) { status('err', 'Máximo 32 canales'); return; }
  const inst = $('aInst').value;
  let i = 1; while (chan(`${inst}${i}`)) i++;
  const c = { id: `${inst}${i}`, instrument: inst, name: $('aName').value.trim().slice(0, 24) || undefined, params: {} };
  for (const [k, d] of Object.entries(MIX)) c[k] = d.def;
  for (const [k, d] of Object.entries(INSTRUMENTS[inst].params)) c.params[k] = d.def;
  c.gainDb = -8;
  commit(); S.project.channels.push(c); S.drawer = c.id; changed(true);
  status('ok', `Canal «${label(c)}» añadido`);
};

// ---------- mezclador ----------
function stripPk(id) {
  const t = S.trackStats[id];
  if (!t) return '<div class="pk num">–</div>';
  const gr = t.compGrDb < -0.1 ? `<br>comp ${t.compGrDb.toFixed(1)} dB` : '';
  return `<div class="pk num${t.peakDb > -0.5 ? ' hot' : ''}">pico ${t.peakDb.toFixed(1)}${gr}</div>`;
}
function renderMixer() {
  $('tabTools').innerHTML = `<span class="hint">Los picos son del último render · Doble clic en un control: valor por defecto</span>`;
  const strips = S.project.channels.map((c) => `
    <div class="strip${S.mixSel === c.id ? ' sel' : ''}" data-sel="${c.id}">
      <div class="nm" title="${label(c)}">${label(c)}</div>
      <div data-pk="${c.id}">${stripPk(c.id)}</div>
      ${ctl(`ch:${c.id}`, 'pan')}
      <div class="ctl fader-wrap" data-scope="ch:${c.id}" data-key="gainDb"><input type="range" min="0" max="1000" value="${toPos(c.gainDb, MIX.gainDb)}" aria-label="Volumen ${label(c)}"><b class="num">${fmt(c.gainDb, MIX.gainDb)}</b></div>
      <div class="row"><button class="btn sm icon mute" data-mx="mute" aria-pressed="${c.mute}" aria-label="Silenciar"><i data-lucide="${c.mute ? 'volume-x' : 'volume-2'}"></i></button>
      <button class="btn sm icon solo" data-mx="solo" aria-pressed="${c.solo}" aria-label="Solo"><i data-lucide="headphones"></i></button></div>
    </div>`).join('');
  const m = S.project.master;
  const master = `<div class="strip master${S.mixSel === 'master' ? ' sel' : ''}" data-sel="master">
      <div class="nm">Master</div><div class="pk num" id="mxMaster">${$('mPeak').textContent !== '–' ? `pico ${$('mPeak').textContent}` : '–'}</div>
      <div class="ctl fader-wrap" data-scope="master" data-key="gainDb"><input type="range" min="0" max="1000" value="${toPos(m.gainDb, MASTER.gainDb)}" aria-label="Ganancia master"><b class="num">${fmt(m.gainDb, MASTER.gainDb)}</b></div>
    </div>`;
  let ins;
  if (S.mixSel === 'master') {
    ins = `<div class="ins-head"><h2>Master y efectos</h2></div><div class="inserts">
      <div class="ins"><h3>Ecualizador</h3>${ctl('master', 'eqLowDb')}${ctl('master', 'eqHighDb')}</div>
      <div class="ins"><h3>Compresor de bus</h3>${['compOn', 'compThr', 'compRatio', 'compAtt', 'compRel', 'compMakeup'].map((k) => ctl('master', k)).join('')}</div>
      <div class="ins"><h3>Limitador</h3>${ctl('master', 'limiter')}${ctl('master', 'ceilingDb')}</div>
      <div class="ins"><h3>Reverb y delay</h3>${Object.keys(FX).map((k) => ctl('fx', k)).join('')}</div></div>`;
  } else {
    const c = chan(S.mixSel);
    ins = `<div class="ins-head"><h2>${label(c)} · inserts</h2><button class="btn sm" id="mxInst"><i data-lucide="${INSTRUMENTS[c.instrument].drum ? 'drum' : 'piano'}"></i>Instrumento</button></div>
      <div class="inserts">${MIX_GROUPS.map(([g, keys]) => `<div class="ins"><h3>${g}</h3>${keys.map((k) => ctl(`ch:${c.id}`, k)).join('')}</div>`).join('')}</div>`;
  }
  $('view').innerHTML = `<div class="mixer"><div class="strips">${strips}${master}</div>${ins}</div>`;
  icons();
  if ($('mxInst')) $('mxInst').onclick = () => { S.drawer = S.mixSel; renderDrawer(); };
  $('view').querySelector('.strips').onclick = (e) => {
    const st = e.target.closest('.strip'); if (!st) return;
    const mx = e.target.closest('[data-mx]')?.dataset.mx;
    if (mx) { const c = chan(st.dataset.sel); commit(); c[mx] = !c[mx]; changed(); return; }
    if (e.target.closest('.ctl')) return;
    if (S.mixSel !== st.dataset.sel) { S.mixSel = st.dataset.sel; renderMixer(); }
  };
}
function renderMeters() {
  for (const c of S.project.channels) { const el = document.querySelector(`[data-pk="${c.id}"]`); if (el) el.innerHTML = stripPk(c.id); }
  if ($('mxMaster')) $('mxMaster').textContent = `pico ${$('mPeak').textContent}`;
}

// ---------- automatizacion ----------
function autoTargetList() {
  const t = [];
  for (const c of S.project.channels) for (const f of AUTO_CH) t.push({ id: `ch:${c.id}:${f}`, label: `${label(c)} · ${MIX[f].label}` });
  t.push({ id: 'master:gainDb', label: 'Master · Ganancia' });
  return t;
}
const autoLabel = (id) => autoTargetList().find((t) => t.id === id)?.label || id;
function staticValue(target) {
  if (target === 'master:gainDb') return S.project.master.gainDb;
  const [, id, f] = target.split(':');
  return chan(id)[f];
}
const AH = 72;
const normV = (v, d) => d.log ? Math.log(v / d.min) / Math.log(d.max / d.min) : (v - d.min) / (d.max - d.min);
const denormV = (k, d) => { k = Math.min(1, Math.max(0, k)); const v = d.log ? d.min * Math.pow(d.max / d.min, k) : d.min + k * (d.max - d.min); return +v.toFixed(d.log ? 0 : 2); };
const vToY = (v, d) => 6 + (1 - normV(v, d)) * (AH - 12);
const yToV = (y, d) => denormV(1 - (y - 6) / (AH - 12), d);
function renderAutoLanes(W) {
  if (!S.project.automation.length) return '';
  return `<div class="autos">${S.project.automation.map((a, i) => {
    const d = targetDef(a.target), pts = [...a.points].sort((x, y) => x.s - y.s);
    const line = pts.length ? [[0, pts[0].v], ...pts.map((p) => [p.s * PL.px, p.v]), [W, pts[pts.length - 1].v]].map(([x, v]) => `${x},${vToY(v, d)}`).join(' ') : '';
    return `<div class="auto-head"><div class="sticky"><i data-lucide="activity"></i>${autoLabel(a.target)}
        <span class="chip num">${pts.length} puntos</span>
        <button class="btn ghost sm icon" data-adel="${i}" aria-label="Quitar automatización"><i data-lucide="x"></i></button></div></div>
      <div class="auto-lane" data-ai="${i}" style="width:${W}px"><svg width="${W}" height="${AH}">
        <polyline points="${line}" fill="none" stroke="#8B7CFF" stroke-width="1.75"/>
        ${a.points.map((p, j) => `<circle data-pi="${j}" cx="${p.s * PL.px}" cy="${vToY(p.v, d)}" r="5" fill="#12151C" stroke="#8B7CFF" stroke-width="2"><title>${fmt(p.v, d)}</title></circle>`).join('')}
      </svg></div>`;
  }).join('')}</div>`;
}
function attachAutoEvents(W) {
  document.querySelectorAll('[data-adel]').forEach((b) => b.onclick = () => { commit(); S.project.automation.splice(+b.dataset.adel, 1); changed(); });
  document.querySelectorAll('.auto-lane').forEach((lane) => {
    const a = S.project.automation[+lane.dataset.ai], d = targetDef(a.target);
    const at = (e) => { const r = lane.getBoundingClientRect(); return { x: Math.max(0, e.clientX - r.left), y: e.clientY - r.top }; };
    lane.oncontextmenu = (e) => {
      e.preventDefault();
      const c = e.target.closest('circle'); if (!c || a.points.length <= 1) return;
      commit(); a.points.splice(+c.dataset.pi, 1); changed();
    };
    lane.onpointerdown = (e) => {
      if (e.button !== 0) return;
      const { x, y } = at(e);
      beginEdit();
      let pt;
      const c = e.target.closest('circle');
      if (c) pt = a.points[+c.dataset.pi];
      else { pt = { s: Math.round(x / PL.px), v: yToV(y, d) }; a.points.push(pt); }
      lane.setPointerCapture(e.pointerId);
      const redraw = () => {
        const svg = lane.querySelector('svg'), pts = [...a.points].sort((p, q) => p.s - q.s);
        svg.querySelector('polyline').setAttribute('points', [[0, pts[0].v], ...pts.map((p) => [p.s * PL.px, p.v]), [W, pts[pts.length - 1].v]].map(([px, v]) => `${px},${vToY(v, d)}`).join(' '));
        status('ok', `${autoLabel(a.target)}: ${fmt(pt.v, d)} en el compás ${Math.floor(pt.s / 16) + 1}`);
      };
      if (!c) { lane.querySelector('svg').insertAdjacentHTML('beforeend', `<circle cx="${pt.s * PL.px}" cy="${vToY(pt.v, d)}" r="5" fill="#12151C" stroke="#8B7CFF" stroke-width="2"/>`); }
      const circle = c || lane.querySelector('svg circle:last-child');
      redraw();
      lane.onpointermove = (ev) => {
        const p = at(ev);
        pt.s = Math.max(0, Math.round(p.x / PL.px)); pt.v = yToV(p.y, d);
        circle.setAttribute('cx', pt.s * PL.px); circle.setAttribute('cy', vToY(pt.v, d));
        redraw();
      };
      lane.onpointerup = () => { lane.onpointermove = null; a.points.sort((p, q) => p.s - q.s); endEdit(); };
    };
  });
}

// ---------- escucha de notas (render real del motor, no un oscilador de la web) ----------
const noteAudio = new Audio();
let noteSeq = 0;
async function previewNote(pitch, len, channelId = S.prChannel) {
  const seq = ++noteSeq;
  try {
    const { url } = await api('/api/preview-note', { project: S.project, channelId, pitch, len: Math.min(8, Math.max(1, len)) });
    if (seq !== noteSeq) return;
    noteAudio.src = url; noteAudio.play().catch(() => {});
  } catch (e) { status('err', e.message); }
}

// ---------- cabezal de reproduccion ----------
let lastCol = -1;
function tick() {
  if (!S.project) return;
  const playingMode = S.rendered?.mode || S.mode;
  const st = audio.currentTime / stepSec();
  let step = st;
  if (playingMode === 'pattern' && S.rendered?.lengthSteps) step = st % S.rendered.lengthSteps;
  const bar = Math.floor(step / 16) + 1, beat = Math.floor((step % 16) / 4) + 1, six = Math.floor(step % 4) + 1;
  $('clock').textContent = `${bar}.${beat}.${six}`;
  const active = !audio.paused || audio.currentTime > 0;
  const sameView = playingMode === 'pattern';
  if (S.tab === 'rack') {
    const col = active && sameView ? Math.floor(step) : -1;
    if (col !== lastCol || !document.querySelector('.step.now') !== (col < 0)) {
      document.querySelectorAll('.step.now').forEach((b) => b.classList.remove('now'));
      if (col >= 0) document.querySelectorAll(`.step[data-step="${col}"]`).forEach((b) => b.classList.add('now'));
      lastCol = col;
    }
  } else if (S.tab === 'piano' && $('prHead')) {
    $('prHead').style.display = active && sameView ? 'block' : 'none';
    $('prHead').style.left = step * PR.cw + 'px';
  } else if (S.tab === 'playlist' && $('plHead')) {
    $('plHead').style.display = active && playingMode === 'song' ? 'block' : 'none';
    $('plHead').style.left = st * PL.px + 'px';
  }
}
(function loop() { if (!audio.paused) tick(); requestAnimationFrame(loop); })();
audio.onplay = audio.onpause = () => { $('play').innerHTML = `<i data-lucide="${audio.paused ? 'play' : 'pause'}"></i>`; icons(); tick(); };

// ---------- eventos de la interfaz ----------
$('play').onclick = play;
$('stop').onclick = stop;
document.querySelectorAll('[data-mode]').forEach((b) => b.onclick = () => {
  if (S.mode === b.dataset.mode) return;
  S.mode = b.dataset.mode; renderTop();
  if (!audio.paused) doRender(false); else { audio.currentTime = 0; tick(); }
});
document.querySelectorAll('[data-tab]').forEach((b) => b.onclick = () => { S.tab = b.dataset.tab; renderView(); });
$('bpm').onchange = () => {
  const v = Math.round(+$('bpm').value);
  if (!(v >= 50 && v <= 200)) { $('bpm').value = S.project.bpm; status('err', 'BPM entre 50 y 200'); return; }
  commit(); S.project.bpm = v; changed();
};
$('undo').onclick = undo; $('redo').onclick = redo;
$('plist').onclick = (e) => { const li = e.target.closest('li'); if (li) selectPattern(li.dataset.id); };
$('plist').ondblclick = (e) => { if (e.target.closest('li')) { $('pName').focus(); $('pName').select(); } };
$('pName').onchange = () => { const v = $('pName').value.trim(); if (!v) return renderSidebar(); commit(); pat().name = v.slice(0, 40); changed(true); };
document.querySelectorAll('#pLen button').forEach((b) => b.onclick = () => {
  const p = pat(), len = +b.dataset.len; if (p.lengthSteps === len) return;
  commit();
  const lost = Object.values(p.notes).reduce((a, ns) => a + ns.filter((n) => n.s >= len).length, 0);
  p.lengthSteps = len;
  for (const k of Object.keys(p.notes)) p.notes[k] = p.notes[k].filter((n) => n.s < len);
  if (lost) status('warn', `${lost} notas fuera del patrón eliminadas (Ctrl+Z para recuperarlas)`);
  changed(true);
});
const newId = () => 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
$('pNew').onclick = () => {
  commit();
  const id = newId();
  S.project.patterns.push({ id, name: `Patrón ${S.project.patterns.length + 1}`, lengthSteps: 16, notes: {} });
  S.sel = id; changed(true);
};
$('pDup').onclick = () => {
  commit();
  const p = clone(pat()); p.id = newId(); p.name = (p.name + ' copia').slice(0, 40);
  S.project.patterns.splice(S.project.patterns.indexOf(pat()) + 1, 0, p);
  S.sel = p.id; changed(true);
};
$('pDel').onclick = () => {
  if (S.project.patterns.length <= 1) return;
  const p = pat(), uses = S.project.playlist.filter((c) => c.patternId === p.id).length;
  if (uses && !confirm(`«${p.name}» aparece ${uses} veces en la playlist. ¿Borrarlo? (Se puede deshacer.)`)) return;
  commit();
  S.project.patterns = S.project.patterns.filter((x) => x !== p);
  S.project.playlist = S.project.playlist.filter((c) => c.patternId !== p.id);
  fixSel(); changed(true);
};

// Generar, abrir, guardar, exportar
NOTES.forEach((n) => $('gKey').add(new Option(n + 'm', n + 'm', false, n === 'F#')));
const DEF_BPM = { 'reggaeton-oscuro': 94, 'perreo-futurista': 98, 'reggaeton-melodico': 90 };
$('gStyle').onchange = () => { $('gBpm').value = DEF_BPM[$('gStyle').value]; };
$('newBtn').onclick = () => { $('gSeed').value = Math.floor(Math.random() * 100000); $('genDlg').showModal(); };
$('genDlg').onclose = async () => {
  if ($('genDlg').returnValue !== 'ok') return;
  try {
    const { project } = await api('/api/generate', { style: $('gStyle').value, key: $('gKey').value, bpm: +$('gBpm').value, seed: +$('gSeed').value });
    if (S.project) commit();
    load(project);
    status('ok', 'Beat generado');
  } catch (e) { status('err', e.message); }
};
$('openBtn').onclick = async () => {
  try {
    const { projects } = await api('/api/projects');
    $('files').innerHTML = projects.length ? projects.map((f) => `<li data-f="${esc(f.file)}"><i data-lucide="file-music"></i><span>${esc(f.file.replace(/\.json$/, ''))}</span><span class="chip num">${new Date(f.mtime).toLocaleDateString()}</span></li>`).join('')
      : '<li class="empty">Todavía no hay proyectos guardados.</li>';
    icons(); $('openDlg').showModal();
  } catch (e) { status('err', e.message); }
};
$('files').onclick = async (e) => {
  const li = e.target.closest('li[data-f]'); if (!li) return;
  try {
    const { project } = await api(`/api/project?file=${encodeURIComponent(li.dataset.f)}`);
    commit(); load(project); $('openDlg').close(); status('ok', 'Proyecto abierto');
  } catch (err) { status('err', err.message); }
};
async function save() {
  try { const { file } = await api('/api/save', { project: S.project }); status('ok', `Guardado como projects/${file}`); }
  catch (e) { status('err', e.message); }
}
$('saveBtn').onclick = save;
$('exportBtn').onclick = async () => {
  $('exportBtn').disabled = true; status('warn', 'Exportando la canción…');
  try {
    const r = await api('/api/export', { project: S.project });
    status(r.stats.hardClips ? 'err' : 'ok', `WAV exportado en exports/ · pico ${r.stats.peakDb.toFixed(1)} dB`);
  } catch (e) { status('err', e.message); }
  $('exportBtn').disabled = false;
};

document.addEventListener('keydown', (e) => {
  const typing = /INPUT|SELECT|TEXTAREA/.test(e.target.tagName) && e.target.type !== 'range';
  const mod = e.ctrlKey || e.metaKey;
  if (mod && e.key.toLowerCase() === 'z') { if (typing) return; e.preventDefault(); e.shiftKey ? redo() : undo(); }
  else if (mod && e.key.toLowerCase() === 'y') { if (typing) return; e.preventDefault(); redo(); }
  else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); }
  else if (e.key === 'Escape' && S.drawer) { S.drawer = null; renderDrawer(); }
  else if (e.code === 'Space' && !typing && !document.querySelector('dialog[open]')) { e.preventDefault(); play(); }
});

function load(project) {
  S.project = project;
  S.sel = project.patterns.find((p) => p.name.startsWith('Coro'))?.id || project.patterns[0].id;
  if (!chan(S.prChannel)) S.prChannel = project.channels[0].id;
  S.rendered = null;
  audio.pause(); audio.removeAttribute('src');
  changed(true);
}

icons();
api('/api/generate', { style: 'reggaeton-oscuro', key: 'F#m', bpm: 94, seed: Math.floor(Math.random() * 100000) })
  .then(({ project }) => { load(project); status('ok', 'Proyecto nuevo · pulsa Espacio para escuchar'); })
  .catch((e) => status('err', e.message));

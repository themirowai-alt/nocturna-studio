// Modelo de proyecto v3: canales (instrumento + tira de mezcla), patrones, playlist,
// master, efectos y automatizacion. Validacion estricta y compilacion para el motor.
'use strict';
const SCHEMA = require('./ui/schema');
const { INSTRUMENTS, MIX, MASTER, FX, defaults, targetDef } = SCHEMA;

const PATTERN_LENGTHS = [16, 32, 64];
const MAX_SONG_STEPS = 16 * 400;
const VERSION = 3;

class ProjectError extends Error {}
const fail = (m) => { throw new ProjectError(m); };
const num = (v, lo, hi, name) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < lo || v > hi) fail(`${name} fuera de rango (${lo}..${hi}): ${v}`);
  return v;
};
function checkSchema(obj, schema, where) {
  for (const [k, d] of Object.entries(schema)) {
    if (d.type === 'bool') { if (typeof obj[k] !== 'boolean') fail(`${where}: ${d.label} debe ser verdadero o falso`); }
    else num(obj[k], d.min, d.max, `${where}: ${d.label}`);
  }
}

// v1 -> v2: pistas con notas absolutas -> patrones de 64 pasos en la playlist.
function migrateV1(p) {
  if (!Array.isArray(p.tracks)) fail('Proyecto sin pistas ni patrones');
  const total = Math.ceil((p.lengthSteps || 64) / 64) * 64;
  const patterns = [], playlist = [];
  for (let start = 0, i = 1; start < total; start += 64, i++) {
    const notes = {};
    for (const t of p.tracks) notes[t.id] = t.notes.filter((n) => n.s >= start && n.s < start + 64).map((n) => ({ ...n, s: n.s - start }));
    patterns.push({ id: `p${i}`, name: `Parte ${i}`, lengthSteps: 64, notes });
    playlist.push({ patternId: `p${i}`, lane: 0, startStep: start });
  }
  const { tracks, sections, lengthSteps, ...rest } = p;
  return { ...rest, version: 2, channels: tracks.map(({ notes, ...c }) => c), patterns, playlist };
}

// Rellena los campos que falten con los valores por defecto (v2 -> v3 y proyectos a mano).
function normalize(input) {
  let p = JSON.parse(JSON.stringify(input));
  if (!(p.version >= 2)) p = migrateV1(p);
  const legacyMaster = { gainDb: p.masterGainDb, ceilingDb: p.ceilingDb, limiter: p.limiter };
  const bassDrive = p.bassDrive;
  delete p.masterGainDb; delete p.ceilingDb; delete p.limiter; delete p.bassDrive;
  p.channels = (p.channels || []).map((c) => {
    const inst = INSTRUMENTS[c.instrument];
    const params = { ...(inst ? defaults(inst.params) : {}), ...(c.instrument === '808' && bassDrive != null ? { drive: bassDrive } : {}), ...(c.params || {}) };
    return { ...defaults(MIX), ...c, params };
  });
  for (const [k, v] of Object.entries(legacyMaster)) if (v == null) delete legacyMaster[k];
  p.master = { ...defaults(MASTER), ...legacyMaster, ...(p.master || {}) };
  p.fx = { ...defaults(FX), ...(p.fx || {}) };
  p.patterns = p.patterns || [];
  p.playlist = p.playlist || [];
  p.automation = p.automation || [];
  p.swing = p.swing ?? 0;
  p.version = VERSION;
  p.format = 'nocturna-project';
  return p;
}

function validate(input) {
  const p = normalize(input);
  num(p.bpm, 50, 200, 'BPM');
  num(p.swing, 0, 0.4, 'Swing');
  if (!p.channels.length) fail('El proyecto no tiene canales');
  if (p.channels.length > 32) fail('Máximo 32 canales');
  const ch = new Set();
  for (const c of p.channels) {
    if (!c.id || typeof c.id !== 'string' || !/^[\w-]{1,40}$/.test(c.id) || ch.has(c.id)) fail(`Canal repetido o con id no válido: ${c.id}`);
    const inst = INSTRUMENTS[c.instrument] || fail(`Instrumento desconocido: ${c.instrument}`);
    checkSchema(c, MIX, `Canal ${c.id}`);
    checkSchema(c.params, inst.params, `Instrumento de ${c.id}`);
    ch.add(c.id);
  }
  checkSchema(p.master, MASTER, 'Master');
  checkSchema(p.fx, FX, 'Efectos');
  const pat = new Set();
  for (const pt of p.patterns) {
    if (!pt.id || pat.has(pt.id)) fail(`Patrón repetido o sin id: ${pt.id}`);
    if (!PATTERN_LENGTHS.includes(pt.lengthSteps)) fail(`Longitud de patrón no válida: ${pt.lengthSteps}`);
    pt.notes = pt.notes || {};
    for (const [cid, ns] of Object.entries(pt.notes)) {
      if (!ch.has(cid)) { delete pt.notes[cid]; continue; }  // notas de un canal borrado
      for (const n of ns) {
        num(n.s, 0, pt.lengthSteps - 0.001, 'Posición de nota');
        num(n.l, 0.25, 256, 'Duración de nota');
        num(n.p, 0, 127, 'Tono de nota');
        num(n.v, 0, 1, 'Velocidad de nota');
      }
    }
    pat.add(pt.id);
  }
  for (const c of p.playlist) {
    if (!pat.has(c.patternId)) fail(`La playlist usa un patrón inexistente: ${c.patternId}`);
    num(c.startStep, 0, MAX_SONG_STEPS, 'Inicio de clip');
    num(c.lane, 0, 63, 'Carril de playlist');
  }
  const seen = new Set();
  for (const a of p.automation) {
    const d = targetDef(a.target) || fail(`Destino de automatización no válido: ${a.target}`);
    const m = /^ch:([^:]+):/.exec(a.target);
    if (m && !ch.has(m[1])) fail(`La automatización apunta a un canal inexistente: ${m[1]}`);
    if (seen.has(a.target)) fail(`Automatización duplicada: ${a.target}`);
    seen.add(a.target);
    if (!Array.isArray(a.points)) fail('Automatización sin puntos');
    for (const pt of a.points) { num(pt.s, 0, MAX_SONG_STEPS, 'Posición de punto'); num(pt.v, d.min, d.max, `Valor de ${a.target}`); }
  }
  return p;
}

// Quita la automatizacion de canales que ya no existen (al borrar un canal).
function pruneAutomation(p) {
  const ids = new Set(p.channels.map((c) => c.id));
  p.automation = p.automation.filter((a) => { const m = /^ch:([^:]+):/.exec(a.target); return !m || ids.has(m[1]); });
  return p;
}

// mode 'song' recorre la playlist con automatizacion; 'pattern' renderiza un patron en bucle.
function compile(input, { mode = 'song', patternId } = {}) {
  const p = validate(input);
  const byId = Object.fromEntries(p.patterns.map((x) => [x.id, x]));
  const notes = Object.fromEntries(p.channels.map((c) => [c.id, []]));
  let length = 0;
  const place = (pt, start) => {
    for (const [cid, ns] of Object.entries(pt.notes)) for (const n of ns) notes[cid].push({ ...n, s: n.s + start });
    length = Math.max(length, start + pt.lengthSteps);
  };
  if (mode === 'pattern') place(byId[patternId] || fail(`Patrón no encontrado: ${patternId}`), 0);
  else {
    if (!p.playlist.length) fail('La playlist está vacía: coloca algún patrón');
    for (const c of p.playlist) place(byId[c.patternId], c.startStep);
  }
  const anySolo = p.channels.some((c) => c.solo);
  return {
    bpm: p.bpm, swing: p.swing, seed: p.seed ?? 1, lengthSteps: length, loop: mode === 'pattern',
    master: p.master, fx: p.fx,
    automation: mode === 'song' ? p.automation.filter((a) => a.points.length).map((a) => ({ ...a, log: !!targetDef(a.target).log })) : [],
    tracks: p.channels.map((c) => ({ ...c, mute: c.mute || (anySolo && !c.solo), notes: notes[c.id] })),
  };
}

// Proyecto minimo para escuchar una sola nota de un canal (previsualizacion en el Piano Roll).
function compileNote(input, channelId, pitch, len) {
  const p = validate(input);
  const c = p.channels.find((x) => x.id === channelId) || fail(`Canal no encontrado: ${channelId}`);
  num(pitch, 0, 127, 'Tono'); num(len, 0.25, 16, 'Duración');
  return {
    bpm: p.bpm, seed: 1, lengthSteps: len, tailSec: 0.8, master: { ...p.master, compOn: false }, fx: p.fx, automation: [],
    tracks: [{ ...c, mute: false, solo: false, sidechain: 0, notes: [{ s: 0, p: pitch, l: len, v: 0.85 }] }],
  };
}

module.exports = { validate, normalize, compile, compileNote, pruneAutomation, ProjectError, PATTERN_LENGTHS, VERSION };

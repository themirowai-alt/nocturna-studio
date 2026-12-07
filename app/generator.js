// Generador de beats original (algoritmico, con semilla). Produce un proyecto
// v2 editable: canales, patrones de 64 pasos y una playlist que los ordena.
'use strict';

const { normalize } = require('./project');
const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const MINOR = [0, 2, 3, 5, 7, 8, 10];
const STYLES = {
  'reggaeton-oscuro': { bpm: 94, swing: 0.04, progs: [[0, 5, 2, 6], [0, 6, 5, 6], [0, 3, 5, 4]], hatDensity: 0.55, padGain: -4 },
  'perreo-futurista': { bpm: 98, swing: 0.02, progs: [[0, 5, 6, 4], [0, 2, 6, 5]], hatDensity: 0.8, padGain: -6 },
  'reggaeton-melodico': { bpm: 90, swing: 0.06, progs: [[0, 5, 2, 6], [5, 2, 6, 0]], hatDensity: 0.45, padGain: -3 },
};

function rngFrom(seed) {
  let s = (seed >>> 0) || 1;
  return () => { s ^= s << 13; s ^= s >>> 17; s ^= s << 5; return ((s >>> 0) % 1000000) / 1000000; };
}

function parseKey(key) {
  const m = /^([A-G]#?)m$/.exec(String(key || 'Am'));
  if (!m) throw new Error(`Tonalidad no valida: ${key} (usa p. ej. Am, F#m)`);
  return NOTE_NAMES.indexOf(m[1]);
}

// Tipos de seccion: energia y si llevan redoble al final.
const KINDS = {
  Intro: { energy: 0.3 }, Verso: { energy: 0.6 }, Pre: { energy: 0.7 }, Coro: { energy: 1.0 }, Outro: { energy: 0.35 },
};
// Orden del tema: [patron, tipo, ¿redoble al final?]
const SONG = [
  ['Intro', 'Intro', true], ['Verso A', 'Verso', false], ['Verso B', 'Verso', true], ['Pre', 'Pre', true],
  ['Coro A', 'Coro', false], ['Coro B', 'Coro', true], ['Verso A', 'Verso', false], ['Verso B', 'Verso', true],
  ['Coro A', 'Coro', false], ['Coro B', 'Coro', true], ['Outro', 'Outro', false],
];
const LANES = { Intro: 0, Verso: 1, Pre: 2, Coro: 3, Outro: 4 };

function generate(opts = {}) {
  const style = STYLES[opts.style] ? opts.style : 'reggaeton-oscuro';
  const st = STYLES[style];
  const seed = Number.isFinite(+opts.seed) ? +opts.seed : Math.floor(Math.random() * 1e6);
  const rnd = rngFrom(seed);
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const root = parseKey(opts.key || 'Am');
  const bpm = Math.min(200, Math.max(50, +opts.bpm || st.bpm));
  const prog = pick(st.progs);
  const degree = (d, oct) => 12 * oct + root + MINOR[((d % 7) + 7) % 7] + 12 * Math.floor(d / 7);

  // Motivo melodico de 2 compases, reutilizado y variado en el coro.
  const motif = [];
  const rhythm = pick([[0, 3, 6, 8, 11, 14], [0, 2, 4, 7, 10, 12, 14], [0, 3, 7, 10, 12]]);
  for (let bar = 0; bar < 2; bar++)
    for (const r of rhythm) if (rnd() > 0.15) motif.push({ s: bar * 16 + r, d: pick([0, 2, 3, 4, 6, 7, 4, 2]), l: pick([1, 2, 2, 3]) });

  // Construye un patron de 4 compases (64 pasos).
  function buildPattern(name, kind, fillAtEnd) {
    const { energy } = KINDS[kind];
    const N = { kick: [], snare: [], clap: [], rim: [], hats: [], openhat: [], 808: [], pad: [], lead: [] };
    const add = (t, s, p, l, v) => N[t].push({ s: +s.toFixed(3), p, l, v: +v.toFixed(3) });
    const isChorus = kind === 'Coro';
    for (let b = 0; b < 4; b++) {
      const base = b * 16, chordDeg = prog[b], last = b === 3;
      const drums = kind !== 'Intro' && !(kind === 'Outro' && b >= 2);
      if (drums) {
        for (const k of [0, 4, 8, 12]) add('kick', base + k, 33, 1, k === 0 ? 1 : 0.9);  // dembow
        for (const s of [3, 6, 11, 14]) add(isChorus || kind === 'Pre' ? 'snare' : 'rim', base + s, 60, 1, s % 8 === 3 ? 0.85 : 0.75);
        if (isChorus) for (const s of [3, 11]) add('rim', base + s, 60, 1, 0.5);
        if (isChorus || kind === 'Pre') for (const s of [4, 12]) add('clap', base + s, 60, 1, 0.8);
        for (let h = 0; h < 16; h += 2) if (rnd() < st.hatDensity + energy * 0.3) add('hats', base + h, 60, 1, h % 4 === 0 ? 0.55 : 0.4);
        if (energy > 0.8) for (let h = 1; h < 16; h += 2) if (rnd() < 0.35) add('hats', base + h, 60, 1, 0.25);
        if (isChorus && b % 2 === 1) add('openhat', base + 14, 60, 2, 0.4);
        if (last && fillAtEnd) for (let r = 12; r < 16; r++) add('snare', base + r, 60, 1, 0.35 + (r - 12) * 0.15);
      }
      if (energy >= 0.6 && !(last && kind === 'Pre')) {
        const bp = degree(chordDeg, 2) + 12;
        const pat = isChorus ? [[0, 3], [3, 3], [6, 2], [8, 3], [11, 3], [14, 2]] : [[0, 3], [3, 5], [8, 3], [11, 5]];
        for (const [s, l] of pat) add('808', base + s, s === 14 && isChorus ? bp + 12 : bp, l, 0.95);
      }
      const padV = kind === 'Intro' || kind === 'Outro' ? 0.8 : 0.6;
      for (const iv of [0, 2, 4]) add('pad', base, degree(chordDeg + iv, 4), 16, padV);
      if (kind !== 'Intro' || b >= 2) {
        const off = (b % 2) * 16;
        for (const m of motif.filter((x) => x.s >= off && x.s < off + 16)) {
          if (!isChorus && energy < 0.7 && rnd() < 0.4) continue;
          add('lead', base + m.s - off, degree(m.d, isChorus ? 6 : 5), m.l, isChorus ? 0.85 : 0.7);
        }
      }
    }
    return { id: name.toLowerCase().replace(/\s+/g, '-'), name, lengthSteps: 64, notes: N };
  }

  const patterns = [], playlist = [];
  let step = 0;
  for (const [name, kind, fill] of SONG) {
    let pt = patterns.find((x) => x.name === name);
    if (!pt) { pt = buildPattern(name, kind, fill); patterns.push(pt); }
    playlist.push({ patternId: pt.id, lane: LANES[kind], startStep: step });
    step += pt.lengthSteps;
  }

  const ch = (id, instrument, mix) => ({ id, instrument, gainDb: 0, pan: 0, reverb: 0, delay: 0, sidechain: 0, mute: false, ...mix });
  return normalize({
    format: 'nocturna-project', version: 2,
    name: opts.name || `Beat ${style} ${NOTE_NAMES[root]}m ${bpm}`,
    style, key: `${NOTE_NAMES[root]}m`, bpm, swing: st.swing, seed,
    channels: [
      ch('kick', 'kick', { gainDb: -3, hpHz: 30 }),
      ch('snare', 'snare', { gainDb: -8, reverb: 0.15, hpHz: 120, compOn: true, compThr: -18, compRatio: 4, compAtt: 5, compRel: 80, compMakeup: 3 }),
      ch('clap', 'clap', { gainDb: -11, reverb: 0.25, pan: -0.1 }),
      ch('rim', 'rim', { gainDb: -10, pan: 0.2, reverb: 0.1 }),
      ch('hats', 'hat', { gainDb: -14, pan: -0.25, hpHz: 400 }),
      ch('openhat', 'openhat', { gainDb: -16, pan: 0.3 }),
      ch('808', '808', { gainDb: -6, sidechain: 0.5, drive: 0.15, hpHz: 28 }),
      ch('pad', 'pad', { gainDb: st.padGain - 6, reverb: 0.45, sidechain: 0.6, hpHz: 200 }),
      ch('lead', 'pluck', { gainDb: -9, reverb: 0.3, delay: 0.25, pan: 0.1, sidechain: 0.3, hpHz: 250, eqHighDb: 2 }),
    ],
    patterns, playlist,
  });
}

module.exports = { generate, STYLES: Object.keys(STYLES), NOTE_NAMES };

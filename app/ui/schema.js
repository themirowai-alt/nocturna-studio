// Esquema compartido entre servidor (Node) y la interfaz (navegador):
// instrumentos, parametros de mezcla, master, efectos y destinos de automatizacion.
(function (root) {
  'use strict';
  const P = (label, min, max, def, unit = '', extra = {}) => ({ label, min, max, def, unit, ...extra });
  const B = (label, def) => ({ label, type: 'bool', def });

  const INSTRUMENTS = {
    kick: { label: 'Bombo', drum: true, pitch: 33, params: {
      decay: P('Caída', 0.1, 1.2, 0.45, 's'), punch: P('Golpe de tono', 0, 6, 3.2, '×'),
      click: P('Click', 0, 1, 0.5), drive: P('Saturación', 1, 5, 1.6, '×') } },
    snare: { label: 'Caja', drum: true, pitch: 60, params: {
      tone: P('Tono', 120, 320, 190, 'Hz'), snap: P('Brillo', 1500, 9000, 4200, 'Hz', { log: true }),
      decay: P('Caída', 0.05, 0.5, 0.18, 's'), body: P('Cuerpo', 0, 1, 0.55) } },
    clap: { label: 'Palmas', drum: true, pitch: 60, params: {
      tone: P('Tono', 600, 4000, 1500, 'Hz', { log: true }), decay: P('Caída', 0.05, 0.6, 0.22, 's'),
      spread: P('Separación', 2, 20, 9, 'ms') } },
    rim: { label: 'Rim', drum: true, pitch: 60, params: {
      tone: P('Tono', 400, 1600, 820, 'Hz'), decay: P('Caída', 0.02, 0.2, 0.06, 's') } },
    hat: { label: 'Hi-hat', drum: true, pitch: 60, params: {
      cutoff: P('Corte', 4000, 14000, 8500, 'Hz', { log: true }), decay: P('Caída', 0.02, 0.3, 0.06, 's') } },
    openhat: { label: 'Hat abierto', drum: true, pitch: 60, params: {
      cutoff: P('Corte', 4000, 14000, 8500, 'Hz', { log: true }), decay: P('Caída', 0.1, 1.2, 0.38, 's') } },
    808: { label: 'Bajo 808', pitch: 36, params: {
      drive: P('Saturación', 1, 6, 2.4, '×'), decay: P('Caída', 0.3, 4, 0.9, 's'),
      punch: P('Golpe de tono', 0, 2, 0.9, '×'), glide: P('Glide', 0, 0.2, 0, 's') } },
    pad: { label: 'Pad', pitch: 60, params: {
      cutoff: P('Corte', 300, 8000, 1400, 'Hz', { log: true }), attack: P('Ataque', 0.005, 2, 0.35, 's'),
      release: P('Relajación', 0.05, 3, 0.18, 's'), detune: P('Desafinación', 0, 0.5, 0.11, 'st') } },
    pluck: { label: 'Pluck', pitch: 72, params: {
      cutoff: P('Corte', 300, 10000, 5200, 'Hz', { log: true }), decay: P('Caída', 0.05, 2, 0.2, 's'),
      reso: P('Resonancia', 0.5, 8, 1.4), wave: P('Cuadrada ↔ sierra', 0, 1, 0.6) } },
    bell: { label: 'Campana FM', pitch: 72, params: {
      ratio: P('Ratio', 0.5, 8, 3.5, '×'), index: P('Índice FM', 0, 8, 2.5), decay: P('Caída', 0.1, 4, 1.2, 's') } },
  };

  // Tira de canal del mezclador (en el orden de la cadena de procesado).
  const MIX = {
    gainDb: P('Volumen', -60, 12, 0, 'dB'), pan: P('Panorama', -1, 1, 0),
    drive: P('Saturación', 0, 1, 0),
    hpHz: P('Paso alto', 20, 1000, 20, 'Hz', { log: true }), lpHz: P('Paso bajo', 200, 20000, 20000, 'Hz', { log: true }),
    eqLowDb: P('Graves (120 Hz)', -15, 15, 0, 'dB'),
    eqMidHz: P('Medios: frecuencia', 200, 8000, 1000, 'Hz', { log: true }), eqMidDb: P('Medios: ganancia', -15, 15, 0, 'dB'),
    eqMidQ: P('Medios: Q', 0.3, 6, 1), eqHighDb: P('Agudos (8 kHz)', -15, 15, 0, 'dB'),
    compOn: B('Compresor', false), compThr: P('Umbral', -40, 0, -12, 'dB'), compRatio: P('Ratio', 1, 20, 3, ':1'),
    compAtt: P('Ataque', 0.1, 100, 10, 'ms', { log: true }), compRel: P('Relajación', 10, 1000, 120, 'ms', { log: true }),
    compMakeup: P('Ganancia', 0, 24, 0, 'dB'),
    reverb: P('Envío reverb', 0, 1, 0), delay: P('Envío delay', 0, 1, 0), sidechain: P('Sidechain (bombo)', 0, 1, 0),
    mute: B('Silencio', false), solo: B('Solo', false),
  };
  const MIX_GROUPS = [
    ['Saturación y filtros', ['drive', 'hpHz', 'lpHz']],
    ['Ecualizador', ['eqLowDb', 'eqMidHz', 'eqMidDb', 'eqMidQ', 'eqHighDb']],
    ['Compresor', ['compOn', 'compThr', 'compRatio', 'compAtt', 'compRel', 'compMakeup']],
    ['Envíos', ['reverb', 'delay', 'sidechain']],
  ];

  const MASTER = {
    gainDb: P('Ganancia', -24, 12, 0, 'dB'),
    eqLowDb: P('Graves (100 Hz)', -12, 12, 0, 'dB'), eqHighDb: P('Agudos (10 kHz)', -12, 12, 0, 'dB'),
    compOn: B('Compresor de bus', true), compThr: P('Umbral', -30, 0, -10, 'dB'), compRatio: P('Ratio', 1, 10, 2, ':1'),
    compAtt: P('Ataque', 1, 100, 20, 'ms', { log: true }), compRel: P('Relajación', 20, 1000, 200, 'ms', { log: true }),
    compMakeup: P('Ganancia compresor', 0, 12, 0, 'dB'),
    limiter: B('Limitador', true), ceilingDb: P('Techo del limitador', -6, 0, -1, 'dB'),
  };
  const FX = {
    revSize: P('Reverb: tamaño', 0.5, 0.98, 0.86), revDamp: P('Reverb: amortiguación', 0, 0.9, 0.35),
    revHp: P('Reverb: corte de graves', 20, 1000, 220, 'Hz', { log: true }),
    delSteps: P('Delay: tiempo', 1, 16, 3, 'pasos', { step: 1 }), delFb: P('Delay: realimentación', 0, 0.9, 0.38),
    delTone: P('Delay: tono', 500, 12000, 3200, 'Hz', { log: true }),
  };

  // Parametros automatizables (destino -> definicion).
  const AUTO_CH = ['gainDb', 'pan', 'lpHz', 'hpHz', 'reverb', 'delay'];
  function autoTargets(channels) {
    const t = [];
    for (const c of channels) for (const f of AUTO_CH) t.push({ id: `ch:${c.id}:${f}`, label: `${c.name || (INSTRUMENTS[c.instrument] || {}).label || c.id} · ${MIX[f].label}`, def: MIX[f] });
    t.push({ id: 'master:gainDb', label: 'Master · Ganancia', def: MASTER.gainDb });
    return t;
  }
  function targetDef(id) {
    if (id === 'master:gainDb') return MASTER.gainDb;
    const m = /^ch:([^:]+):(\w+)$/.exec(id);
    return m && AUTO_CH.includes(m[2]) ? MIX[m[2]] : null;
  }
  const defaults = (schema) => Object.fromEntries(Object.entries(schema).map(([k, d]) => [k, d.def]));

  const api = { INSTRUMENTS, MIX, MIX_GROUPS, MASTER, FX, AUTO_CH, autoTargets, targetDef, defaults };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.SCHEMA = api;
})(typeof self !== 'undefined' ? self : this);

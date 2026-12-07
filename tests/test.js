// Pruebas funcionales: modelo, generador, motor (mezcla, efectos, automatizacion) y WAV real.
'use strict';
const fs = require('fs');
const path = require('path');
const assert = require('assert');
const { generate } = require('../app/generator');
const { render } = require('../app/server');
const { compile, compileNote, validate, normalize } = require('../app/project');
const { INSTRUMENTS, defaults, MIX } = require('../app/ui/schema');

function readWav(file) {
  const b = fs.readFileSync(file);
  assert.strictEqual(b.toString('ascii', 0, 4), 'RIFF');
  const ch = b.readUInt16LE(22), sr = b.readUInt32LE(24), bits = b.readUInt16LE(34);
  const n = b.readUInt32LE(40) / 3;
  const data = new Float32Array(n);
  let peak = 0, sum = 0;
  for (let i = 0; i < n; i++) { const v = b.readIntLE(44 + i * 3, 3) / 8388607; data[i] = v; peak = Math.max(peak, Math.abs(v)); sum += v * v; }
  return { ch, sr, bits, frames: n / ch, seconds: n / ch / sr, peak, rms: Math.sqrt(sum / n), data };
}
// Energia de agudos: media del valor absoluto de la diferencia entre muestras (canal izquierdo).
const brightness = (w, from = 0, to = w.frames) => { let s = 0; for (let i = from + 1; i < to; i++) s += Math.abs(w.data[i * 2] - w.data[(i - 1) * 2]); return s / (to - from); };
const rmsRange = (w, from, to) => { let s = 0; for (let i = from; i < to; i++) s += w.data[i * 2] ** 2; return Math.sqrt(s / (to - from)); };

const tests = [];
const test = (name, fn) => tests.push([name, fn]);
const out = path.join(__dirname, 'out');
fs.mkdirSync(out, { recursive: true });
const proj = generate({ style: 'reggaeton-oscuro', key: 'F#m', bpm: 94, seed: 42 });
const wav = async (flat, name) => { const f = path.join(out, name); const stats = await render(flat, f); return { stats, w: readWav(f) }; };

// Proyecto de una sola pista para medir efectos de forma aislada.
function solo(instrument, mix = {}, extra = {}) {
  const notes = [];
  for (let s = 0; s < 64; s += 4) notes.push({ s, p: INSTRUMENTS[instrument].pitch, l: 4, v: 0.9 });
  return normalize({
    version: 2, bpm: 120, seed: 3, channels: [{ id: 'x', instrument, ...mix }],
    patterns: [{ id: 'a', name: 'A', lengthSteps: 64, notes: { x: notes } }],
    playlist: [{ patternId: 'a', lane: 0, startStep: 0 }], master: { compOn: false, limiter: false }, ...extra,
  });
}

test('el generador es determinista y valido (v3)', () => {
  assert.deepStrictEqual(generate({ style: 'reggaeton-oscuro', key: 'F#m', bpm: 94, seed: 42 }), proj);
  const v = validate(proj);
  assert.strictEqual(v.version, 3);
  assert.ok(proj.patterns.length >= 5 && proj.playlist.length === 11);
});

test('compilar la cancion recorre la playlist', () => {
  const flat = compile(proj);
  assert.strictEqual(flat.lengthSteps, 11 * 64);
  const expected = proj.playlist.reduce((a, c) => a + proj.patterns.find((p) => p.id === c.patternId).notes.kick.length, 0);
  assert.strictEqual(flat.tracks.find((t) => t.id === 'kick').notes.length, expected);
});

test('la validacion rechaza datos incorrectos', () => {
  const bad = (f, re) => { const p = JSON.parse(JSON.stringify(proj)); f(p); assert.throws(() => validate(p), re); };
  bad((p) => { p.patterns[0].lengthSteps = 20; }, /Longitud/);
  bad((p) => { p.playlist.push({ patternId: 'nope', lane: 0, startStep: 0 }); }, /inexistente/);
  bad((p) => { p.channels[0].compRatio = 99; }, /Ratio/);
  bad((p) => { p.channels[0].params.decay = 50; }, /Caída/);
  bad((p) => { p.automation.push({ target: 'ch:nope:gainDb', points: [] }); }, /inexistente/);
  bad((p) => { p.automation.push({ target: 'ch:kick:lpHz', points: [{ s: 0, v: 5 }] }); }, /Valor/);
});

test('migracion v1 y v2', () => {
  const v1 = { version: 1, bpm: 94, lengthSteps: 100, bassDrive: 3, tracks: [{ id: 'b', instrument: '808', notes: [{ s: 70, p: 36, l: 2, v: 1 }] }] };
  const v = validate(v1);
  assert.strictEqual(v.patterns[1].notes.b[0].s, 6);
  assert.strictEqual(v.channels[0].params.drive, 3);
  assert.strictEqual(v.channels[0].compOn, false);
});

test('todos los instrumentos suenan', async () => {
  for (const inst of Object.keys(INSTRUMENTS)) {
    const { w } = await wav(compile(solo(inst)), `inst-${inst}.wav`);
    assert.ok(w.rms > 0.003, `${inst} rms ${w.rms}`);
  }
});

test('los parametros del instrumento cambian el sonido', async () => {
  const a = (await wav(compile(solo('pluck', { params: { cutoff: 600 } })), 'pl-dark.wav')).w;
  const b = (await wav(compile(solo('pluck', { params: { cutoff: 9000 } })), 'pl-bright.wav')).w;
  assert.ok(brightness(b) > brightness(a) * 1.5, `${brightness(b)} vs ${brightness(a)}`);
});

test('EQ, paso bajo y volumen actuan en la tira', async () => {
  const flat = (await wav(compile(solo('hat')), 'hat-flat.wav')).w;
  const lp = (await wav(compile(solo('hat', { lpHz: 1000 })), 'hat-lp.wav')).w;
  assert.ok(lp.rms < flat.rms * 0.5, `paso bajo ${lp.rms} vs ${flat.rms}`);
  const low = (await wav(compile(solo('808', { gainDb: -12 })), 'b-low.wav')).w;
  const ref = (await wav(compile(solo('808')), 'b-ref.wav')).w;
  const ratio = low.rms / ref.rms;
  assert.ok(Math.abs(20 * Math.log10(ratio) + 12) < 0.3, `-12 dB medidos como ${20 * Math.log10(ratio)}`);
  const hi = (await wav(compile(solo('hat', { eqHighDb: 12 })), 'hat-hi.wav')).w;
  const gHi = 20 * Math.log10(hi.rms / flat.rms);
  assert.ok(gHi > 6 && gHi < 12.5, `estante de agudos +12 dB sobre hi-hat medido ${gHi.toFixed(1)} dB`);
  const cut = (await wav(compile(solo('808', { eqLowDb: -15 })), 'b-cut.wav')).w;
  const gLo = 20 * Math.log10(cut.rms / ref.rms);
  assert.ok(gLo < -8, `estante de graves -15 dB sobre 808 medido ${gLo.toFixed(1)} dB`);
});

test('el compresor reduce la dinamica y lo informa', async () => {
  const { stats } = await wav(compile(solo('snare', { compOn: true, compThr: -30, compRatio: 8 })), 'sn-comp.wav');
  assert.ok(stats.tracks[0].compGrDb < -6, `reduccion ${stats.tracks[0].compGrDb}`);
});

test('automatizacion de volumen: silencio a mitad y vuelta', async () => {
  const p = solo('pad', {}, { automation: [{ target: 'ch:x:gainDb', points: [{ s: 0, v: 0 }, { s: 31, v: 0 }, { s: 32, v: -60 }, { s: 64, v: -60 }] }] });
  const { w } = await wav(compile(p), 'auto.wav');
  const f = (st) => Math.round(st * (60 / 120 / 4) * 48000);
  const first = rmsRange(w, f(4), f(28)), second = rmsRange(w, f(36), f(60));
  assert.ok(second < first * 0.02, `${second} vs ${first}`);
  // en modo patron la automatizacion no se aplica
  assert.strictEqual(compile(p, { mode: 'pattern', patternId: 'a' }).automation.length, 0);
});

test('solo silencia el resto de canales', () => {
  const p = JSON.parse(JSON.stringify(proj));
  p.channels.find((c) => c.id === '808').solo = true;
  const flat = compile(p);
  assert.deepStrictEqual(flat.tracks.filter((t) => !t.mute).map((t) => t.id), ['808']);
});

test('render de cancion: WAV real, sin clipping, el BPM cambia la duracion', async () => {
  const { stats: s94, w } = await wav(compile(proj), 'b94.wav');
  assert.strictEqual(w.ch, 2); assert.strictEqual(w.sr, 48000); assert.strictEqual(w.bits, 24);
  assert.ok(w.rms > 0.02, `hay senal (rms ${w.rms})`);
  assert.ok(w.peak <= 0.9, `pico bajo -1 dBFS (${w.peak})`);
  assert.strictEqual(s94.hardClips, 0);
  const { stats: s120 } = await wav(compile({ ...proj, bpm: 120 }), 'b120.wav');
  const expected = (94 / 120) * (s94.seconds - 2.5) + 2.5;
  assert.ok(Math.abs(s120.seconds - expected) < 0.05, `${s120.seconds} vs ${expected}`);
});

test('render de patron en bucle y de nota suelta', async () => {
  const pt = proj.patterns.find((p) => p.name === 'Coro A');
  const { w } = await wav(compile(proj, { mode: 'pattern', patternId: pt.id }), 'loop.wav');
  const expectFrames = Math.round(pt.lengthSteps * (60 / 94 / 4) * 48000);
  assert.ok(Math.abs(w.frames - expectFrames) <= 1, `${w.frames} vs ${expectFrames}`);
  const t0 = Date.now();
  const { w: nw } = await wav(compileNote(proj, 'lead', 78, 2), 'note.wav');
  assert.ok(nw.rms > 0.002 && Date.now() - t0 < 1500, 'nota rapida y audible');
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try { await fn(); console.log('  ok  ', name); }
    catch (e) { failed++; console.log('  FALLO', name, '\n       ', e.message); }
  }
  console.log(failed ? `${failed} prueba(s) fallaron` : `${tests.length} pruebas superadas`);
  process.exit(failed ? 1 : 0);
})();

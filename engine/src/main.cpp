// Nocturna Engine: renderiza offline un proyecto compilado (JSON) a WAV estereo 24 bits.
// Uso: nocturna-engine proyecto.json salida.wav [--sr 48000]
// Imprime en stdout un JSON con medidas reales (pico, RMS, compresion, recortes).
#include <algorithm>
#include <cstdio>
#include <fstream>
#include <iostream>
#include <map>
#include <sstream>
#include <string>
#include <vector>

#include "dsp.hpp"
#include "json.hpp"

struct Note { double step, len, vel; int pitch; };
static const JValue kEmpty;
static double mtof(double m) { return 440.0 * std::pow(2.0, (m - 69.0) / 12.0); }
static double toDb(double x) { return x > 1e-9 ? 20.0 * std::log10(x) : -120.0; }

// ---------- Instrumentos (sintesis propia, sin samples ajenos) ----------
// Todos reciben los parametros del canal (P) y escriben en L (y R si son estereo).
struct Voice {
    std::vector<float>& L; std::vector<float>& R;
    size_t at; double sr, vel, len; int pitch; const JValue& P; Rng& rng;
    double prm(const char* k, double d) const { return P.num(k, d); }
    inline bool ok(size_t i) const { return at + i < L.size(); }
};

static void kick(Voice v) {
    double decay = v.prm("decay", 0.45), punch = v.prm("punch", 3.2), click = v.prm("click", 0.5), drive = v.prm("drive", 1.6);
    double tune = mtof(v.pitch), rate = 3.45 / decay, ph = 0;
    size_t n = (size_t)(v.sr * decay * 1.3);
    for (size_t i = 0; i < n && v.ok(i); i++) {
        double t = i / v.sr;
        ph += tune * (1.0 + punch * std::exp(-t * 38.0)) / v.sr;
        double s = std::tanh(drive * std::sin(2 * kPi * ph)) / std::tanh(drive) * std::exp(-t * rate) + click * std::exp(-t * 900.0);
        v.L[v.at + i] += (float)(s * v.vel);
    }
}
static void snare(Voice v) {
    double tone = v.prm("tone", 190), decay = v.prm("decay", 0.18), body = v.prm("body", 0.55), rate = 3.1 / decay;
    Svf f; f.set(v.prm("snap", 4200), v.sr, 0.8);
    double ph = 0;
    size_t n = (size_t)(v.sr * decay * 1.4);
    for (size_t i = 0; i < n && v.ok(i); i++) {
        double t = i / v.sr;
        f.tick(v.rng.next());
        ph += (tone + 60 * std::exp(-t * 60)) / v.sr;
        double s = std::sin(2 * kPi * ph) * std::exp(-t * rate * 1.75) * body + f.bp * 1.6 * std::exp(-t * rate);
        v.L[v.at + i] += (float)(s * v.vel);
    }
}
static void clap(Voice v) {
    double decay = v.prm("decay", 0.22), spread = v.prm("spread", 9) * 0.001;
    Svf f; f.set(v.prm("tone", 1500), v.sr, 1.1);
    size_t n = (size_t)(v.sr * (decay * 1.4 + spread * 3));
    for (size_t i = 0; i < n && v.ok(i); i++) {
        double t = i / v.sr, env = 0;
        for (int k = 0; k < 3; k++) { double tk = t - k * spread; if (tk >= 0) env = std::max(env, std::exp(-tk * 90.0)); }
        double tl = t - 2 * spread;
        if (tl >= 0) env = std::max(env, 0.6 * std::exp(-tl * 3.0 / decay));
        f.tick(v.rng.next());
        v.L[v.at + i] += (float)(f.bp * 2.2 * env * v.vel);
    }
}
static void rim(Voice v) {
    double tone = v.prm("tone", 820), rate = 3.3 / v.prm("decay", 0.06), p1 = 0, p2 = 0;
    size_t n = (size_t)(v.sr * 4.0 / rate);
    for (size_t i = 0; i < n && v.ok(i); i++) {
        double t = i / v.sr;
        p1 += tone / v.sr; p2 += tone * 1.99 / v.sr;
        v.L[v.at + i] += (float)((std::sin(2 * kPi * p1) + 0.6 * std::sin(2 * kPi * p2)) * std::exp(-t * rate) * v.vel * 0.5);
    }
}
static void hat(Voice v, double defDecay) {
    double decay = v.prm("decay", defDecay), rate = 4.2 / decay;
    Svf f; f.set(v.prm("cutoff", 8500), v.sr, 1.2);
    size_t n = (size_t)(v.sr * decay * 1.2);
    for (size_t i = 0; i < n && v.ok(i); i++) {
        f.tick(v.rng.next());
        v.L[v.at + i] += (float)(f.hp * std::exp(-(i / v.sr) * rate) * v.vel * 0.5);
    }
}
// 808 monofonico: cada nota acaba donde empieza la siguiente; glide opcional.
static void bass808(Voice v, double prevF) {
    double drive = v.prm("drive", 2.4), rate = 1.0 / v.prm("decay", 0.9), punch = v.prm("punch", 0.9), glide = v.prm("glide", 0);
    double f0 = mtof(v.pitch), ph = 0;
    size_t rel = (size_t)(v.sr * v.len), n = rel + (size_t)(v.sr * 0.02);
    for (size_t i = 0; i < n && v.ok(i); i++) {
        double t = i / v.sr, f = f0;
        if (glide > 0 && prevF > 0 && t < glide) f = prevF + (f0 - prevF) * (t / glide);
        f *= 1.0 + punch * std::exp(-t * 45.0);
        ph += f / v.sr;
        double env = std::exp(-t * rate) * std::min(1.0, i / (v.sr * 0.002));
        if (i > rel) env *= std::exp(-(double)(i - rel) / (v.sr * 0.004));
        v.L[v.at + i] += (float)(std::tanh(drive * std::sin(2 * kPi * ph)) / std::tanh(drive) * env * v.vel);
    }
}
static void pad(Voice v) {
    double attack = v.prm("attack", 0.35), release = v.prm("release", 0.18), detune = v.prm("detune", 0.11);
    size_t rel = (size_t)(v.sr * v.len), n = rel + (size_t)(v.sr * release * 5);
    double f = mtof(v.pitch), det[3] = {-detune, 0.0, detune * 1.09};
    double ph[3] = {v.rng.next() * 0.5 + 0.5, v.rng.next() * 0.5 + 0.5, v.rng.next() * 0.5 + 0.5};
    Svf fl, fr; fl.set(v.prm("cutoff", 1400), v.sr, 0.9); fr.set(v.prm("cutoff", 1400), v.sr, 0.9);
    double relLevel = 1;
    for (size_t i = 0; i < n && v.ok(i); i++) {
        double env = std::min(1.0, i / (v.sr * attack));
        if (i <= rel) relLevel = env; else env = relLevel * std::exp(-(double)(i - rel) / (v.sr * release));
        float a = 0, b = 0;
        for (int k = 0; k < 3; k++) {
            double fk = f * std::pow(2.0, det[k] / 12.0), dt = fk / v.sr;
            ph[k] += dt; if (ph[k] >= 1) ph[k] -= 1;
            float s = sawBlep(ph[k], dt);
            a += s * (k == 2 ? 0.4f : 1.0f); b += s * (k == 0 ? 0.4f : 1.0f);
        }
        fl.tick(a); fr.tick(b);
        v.L[v.at + i] += (float)(fl.lp * env * v.vel * 0.18);
        v.R[v.at + i] += (float)(fr.lp * env * v.vel * 0.18);
    }
}
static void pluck(Voice v) {
    double cutoff = v.prm("cutoff", 5200), decay = v.prm("decay", 0.2), reso = v.prm("reso", 1.4), wave = v.prm("wave", 0.6);
    size_t n = (size_t)(v.sr * (v.len + decay * 4));
    double f = mtof(v.pitch), dt = f / v.sr, ph = 0, ph2 = 0.3;
    Svf flt;
    for (size_t i = 0; i < n && v.ok(i); i++) {
        double t = i / v.sr;
        if ((i & 31) == 0) flt.set(300 + cutoff * std::exp(-t * 2.8 / decay), v.sr, reso);
        ph += dt; if (ph >= 1) ph -= 1;
        ph2 += dt * 1.004; if (ph2 >= 1) ph2 -= 1;
        flt.tick((float)((1 - wave) * squareBlep(ph, dt) + wave * sawBlep(ph2, dt * 1.004)));
        double env = std::exp(-t / decay) * std::min(1.0, i / (v.sr * 0.002));
        v.L[v.at + i] += (float)(flt.lp * env * v.vel * 0.35);
    }
}
static void bell(Voice v) {
    double ratio = v.prm("ratio", 3.5), index = v.prm("index", 2.5), decay = v.prm("decay", 1.2);
    double f = mtof(v.pitch), pc = 0, pm = 0;
    size_t n = (size_t)(v.sr * (v.len + decay * 3));
    for (size_t i = 0; i < n && v.ok(i); i++) {
        double t = i / v.sr;
        pm += f * ratio / v.sr; pc += f / v.sr;
        double ienv = index * std::exp(-t * 2.5 / decay);
        double s = std::sin(2 * kPi * pc + ienv * std::sin(2 * kPi * pm));
        double env = std::exp(-t * 3.0 / decay) * std::min(1.0, i / (v.sr * 0.002));
        v.L[v.at + i] += (float)(s * env * v.vel * 0.3);
    }
}

// ---------- Automatizacion ----------
struct Automation {
    std::vector<std::pair<double, double>> pts;  // (paso, valor)
    bool logScale = false;
    double at(double step) const {
        if (pts.front().first >= step) return pts.front().second;
        if (pts.back().first <= step) return pts.back().second;
        auto it = std::upper_bound(pts.begin(), pts.end(), std::make_pair(step, -1e300));
        auto b = *it, a = *(it - 1);
        double k = (step - a.first) / std::max(1e-9, b.first - a.first);
        if (logScale && a.second > 0 && b.second > 0) return std::exp(std::log(a.second) + k * (std::log(b.second) - std::log(a.second)));
        return a.second + k * (b.second - a.second);
    }
};

// ---------- WAV ----------
static bool writeWav24(const std::string& path, const std::vector<float>& L, const std::vector<float>& R, int sr) {
    std::ofstream f(path, std::ios::binary);
    if (!f) return false;
    uint32_t frames = (uint32_t)L.size(), dataBytes = frames * 6;
    auto u32 = [&](uint32_t v) { f.write((const char*)&v, 4); };
    auto u16 = [&](uint16_t v) { f.write((const char*)&v, 2); };
    f.write("RIFF", 4); u32(36 + dataBytes); f.write("WAVE", 4);
    f.write("fmt ", 4); u32(16); u16(1); u16(2); u32((uint32_t)sr); u32((uint32_t)sr * 6); u16(6); u16(24);
    f.write("data", 4); u32(dataBytes);
    std::vector<char> buf(dataBytes);
    size_t p = 0;
    for (uint32_t i = 0; i < frames; i++)
        for (int c = 0; c < 2; c++) {
            float s = std::max(-1.0f, std::min(1.0f, c ? R[i] : L[i]));
            int32_t v = (int32_t)std::lround(s * 8388607.0);
            buf[p++] = (char)(v & 0xFF); buf[p++] = (char)((v >> 8) & 0xFF); buf[p++] = (char)((v >> 16) & 0xFF);
        }
    f.write(buf.data(), (std::streamsize)buf.size());
    return (bool)f;
}

int main(int argc, char** argv) {
    if (argc < 3) { std::cerr << "uso: nocturna-engine proyecto.json salida.wav [--sr 48000]\n"; return 2; }
    int sr = 48000;
    for (int i = 3; i + 1 < argc; i++) if (std::string(argv[i]) == "--sr") sr = std::atoi(argv[i + 1]);
    std::ifstream in(argv[1]);
    if (!in) { std::cerr << "no se puede abrir " << argv[1] << "\n"; return 1; }
    std::stringstream ss; ss << in.rdbuf();
    std::string src = ss.str();
    JValue proj;
    try { proj = JParser(src).parse(); } catch (std::exception& e) { std::cerr << e.what() << "\n"; return 1; }

    const JValue& master = proj.get("master") ? *proj.get("master") : kEmpty;
    const JValue& fx = proj.get("fx") ? *proj.get("fx") : kEmpty;
    double bpm = std::min(200.0, std::max(50.0, proj.num("bpm", 94)));
    double swing = std::min(0.4, std::max(0.0, proj.num("swing", 0.0)));
    double stepSec = 60.0 / bpm / 4.0;
    double totalSteps = proj.num("lengthSteps", 0);
    bool loop = proj.boolean("loop", false);
    double tailSec = proj.num("tailSec", 2.5);

    // Automatizacion: clave "ch:<id>:<campo>" o "master:gainDb".
    std::map<std::string, Automation> autos;
    if (auto* au = proj.get("automation"); au && au->t == JValue::Arr)
        for (auto& a : au->a) {
            Automation x;
            x.logScale = a.boolean("log", false);
            if (auto* ps = a.get("points"); ps && ps->t == JValue::Arr)
                for (auto& p : ps->a) x.pts.push_back({p.num("s", 0), p.num("v", 0)});
            if (x.pts.empty()) continue;
            std::sort(x.pts.begin(), x.pts.end());
            autos[a.str("target", "")] = x;
        }
    auto autoOf = [&](const std::string& k) -> const Automation* { auto it = autos.find(k); return it == autos.end() ? nullptr : &it->second; };

    const JValue* tracksV = proj.get("tracks");
    if (!tracksV || tracksV->t != JValue::Arr) { std::cerr << "proyecto sin pistas\n"; return 1; }
    for (auto& t : tracksV->a)
        if (auto* ns = t.get("notes"); ns && ns->t == JValue::Arr)
            for (auto& n : ns->a) totalSteps = std::max(totalSteps, n.num("s", 0) + n.num("l", 1));
    if (totalSteps <= 0) { std::cerr << "proyecto vacio\n"; return 1; }
    if (loop) totalSteps = proj.num("lengthSteps", totalSteps);
    size_t loopFrames = (size_t)std::llround(totalSteps * stepSec * sr);
    size_t frames = (size_t)((totalSteps * stepSec + tailSec) * sr);
    const size_t BLK = 32;

    auto stepToFrame = [&](double s) {
        double t = s * stepSec;
        long whole = (long)std::floor(s);
        if (whole % 2 == 1 && std::fabs(s - whole) < 1e-6) t += swing * stepSec;
        return (size_t)(t * sr);
    };

    // Envolvente de sidechain a partir de los bombos activos.
    std::vector<float> scEnv(frames, 1.0f);
    for (auto& t : tracksV->a) {
        if (t.str("instrument", "") != "kick" || t.boolean("mute", false)) continue;
        if (auto* ns = t.get("notes"))
            for (auto& n : ns->a) {
                size_t a = stepToFrame(n.num("s", 0)), len = (size_t)(sr * 0.28);
                for (size_t i = 0; i < len && a + i < frames; i++)
                    scEnv[a + i] = std::min(scEnv[a + i], (float)(1.0 - std::exp(-(double)i / (sr * 0.055))));
            }
    }

    std::vector<float> mixL(frames, 0), mixR(frames, 0), sendRev(frames, 0), sendDel(frames, 0);
    Rng rng((uint32_t)proj.num("seed", 7) * 2654435761u + 1);
    std::stringstream report;
    bool first = true;

    for (auto& t : tracksV->a) {
        if (t.boolean("mute", false)) continue;
        std::string id = t.str("id", "pista"), inst = t.str("instrument", "pluck");
        const JValue& P = t.get("params") ? *t.get("params") : kEmpty;
        std::vector<Note> notes;
        if (auto* ns = t.get("notes"); ns && ns->t == JValue::Arr)
            for (auto& n : ns->a) notes.push_back({n.num("s", 0), n.num("l", 1), n.num("v", 0.9), (int)n.num("p", 60)});
        std::sort(notes.begin(), notes.end(), [](const Note& a, const Note& b) { return a.step < b.step; });

        // 1) Sintesis de las notas.
        std::vector<float> L(frames, 0), R(frames, 0);
        bool stereo = inst == "pad";
        double prevF = 0, prevEnd = -1;
        for (size_t k = 0; k < notes.size(); k++) {
            const Note& n = notes[k];
            double len = n.len;
            if (inst == "808" && k + 1 < notes.size()) len = std::min(len, notes[k + 1].step - n.step);
            Voice v{L, R, stepToFrame(n.step), (double)sr, n.vel, std::max(0.0, len) * stepSec, n.pitch, P, rng};
            if (inst == "kick") kick(v);
            else if (inst == "snare") snare(v);
            else if (inst == "clap") clap(v);
            else if (inst == "rim") rim(v);
            else if (inst == "hat") hat(v, 0.06);
            else if (inst == "openhat") hat(v, 0.38);
            else if (inst == "808") { bass808(v, std::fabs(prevEnd - n.step) < 0.05 ? prevF : 0); prevF = mtof(n.pitch); prevEnd = n.step + len; }
            else if (inst == "pad") pad(v);
            else if (inst == "bell") bell(v);
            else pluck(v);
        }

        // 2) Tira de mezcla: saturacion > paso alto > EQ > paso bajo > compresor > volumen/sidechain > panorama > envios.
        double drive = t.num("drive", 0), driveK = 1 + 4 * drive;
        double gainDb = t.num("gainDb", 0), pan = t.num("pan", 0), rev = t.num("reverb", 0), del = t.num("delay", 0);
        double hpHz = t.num("hpHz", 20), lpHz = t.num("lpHz", 20000), sc = t.num("sidechain", 0);
        double eqLow = t.num("eqLowDb", 0), eqMid = t.num("eqMidDb", 0), eqHigh = t.num("eqHighDb", 0);
        bool compOn = t.boolean("compOn", false);
        Biquad hp[2], lp[2], ls[2], pk[2], hs[2];
        for (int c = 0; c < 2; c++) {
            ls[c].lowShelf(120, eqLow, sr); hs[c].highShelf(8000, eqHigh, sr);
            pk[c].peak(t.num("eqMidHz", 1000), eqMid, t.num("eqMidQ", 1), sr);
        }
        Compressor comp;
        comp.set(t.num("compThr", -12), t.num("compRatio", 3), t.num("compAtt", 10), t.num("compRel", 120), t.num("compMakeup", 0), sr);
        const Automation* aGain = autoOf("ch:" + id + ":gainDb");
        const Automation* aPan = autoOf("ch:" + id + ":pan");
        const Automation* aLp = autoOf("ch:" + id + ":lpHz");
        const Automation* aHp = autoOf("ch:" + id + ":hpHz");
        const Automation* aRev = autoOf("ch:" + id + ":reverb");
        const Automation* aDel = autoOf("ch:" + id + ":delay");
        bool useHp = hpHz > 21 || aHp, useLp = lpHz < 19900 || aLp;
        double lastHp = -1, lastLp = -1, peak = 0;
        for (size_t b0 = 0; b0 < frames; b0 += BLK) {
            double st = b0 / (stepSec * sr);
            double g = std::pow(10.0, (aGain ? aGain->at(st) : gainDb) / 20.0);
            double pn = std::min(1.0, std::max(-1.0, aPan ? aPan->at(st) : pan));
            double rv = aRev ? aRev->at(st) : rev, dl = aDel ? aDel->at(st) : del;
            double h = aHp ? aHp->at(st) : hpHz, l = aLp ? aLp->at(st) : lpHz;
            if (useHp && std::fabs(h - lastHp) > 0.5) { hp[0].highPass(h, sr); hp[1].highPass(h, sr); lastHp = h; }
            if (useLp && std::fabs(l - lastLp) > 0.5) { lp[0].lowPass(l, sr); lp[1].lowPass(l, sr); lastLp = l; }
            double pl = std::cos((pn + 1) * kPi / 4) * 1.41421, pr = std::sin((pn + 1) * kPi / 4) * 1.41421;
            size_t end = std::min(frames, b0 + BLK);
            for (size_t i = b0; i < end; i++) {
                float x[2] = {L[i], stereo ? R[i] : L[i]};
                for (int c = 0; c < 2; c++) {
                    float s = x[c];
                    if (drive > 0) s = (float)(std::tanh(driveK * s) / driveK * (1 + drive));
                    if (useHp) s = hp[c].tick(s);
                    if (eqLow != 0) s = ls[c].tick(s);
                    if (eqMid != 0) s = pk[c].tick(s);
                    if (eqHigh != 0) s = hs[c].tick(s);
                    if (useLp) s = lp[c].tick(s);
                    x[c] = s;
                }
                float cg = compOn ? comp.gain(x[0], x[1]) : 1.0f;
                float scg = sc > 0 ? (float)(1.0 - sc * (1.0 - scEnv[i])) : 1.0f;
                float k = (float)g * cg * scg;
                float ol = x[0] * k * (float)(stereo ? 1.0 : pl), orr = x[1] * k * (float)(stereo ? 1.0 : pr);
                if (stereo && pn != 0) { ol *= (float)std::min(1.0, 1 - pn); orr *= (float)std::min(1.0, 1 + pn); }
                mixL[i] += ol; mixR[i] += orr;
                float mono = 0.5f * (ol + orr);
                sendRev[i] += (float)(mono * rv); sendDel[i] += (float)(mono * dl);
                peak = std::max(peak, (double)std::max(std::fabs(ol), std::fabs(orr)));
            }
        }
        report << (first ? "" : ",") << "{\"id\":\"" << jesc(id) << "\",\"peakDb\":" << toDb(peak)
               << ",\"compGrDb\":" << (compOn ? comp.maxGr : 0) << "}";
        first = false;
    }

    // 3) Buses de efectos.
    Reverb reverb; reverb.init(sr, fx.num("revHp", 220));
    reverb.room = (float)fx.num("revSize", 0.86); reverb.damp = (float)fx.num("revDamp", 0.35);
    Delay delay; delay.init(sr, fx.num("delTone", 3200));
    delay.feedback = (float)fx.num("delFb", 0.38);
    int delaySamples = (int)(stepSec * fx.num("delSteps", 3) * sr);
    for (size_t i = 0; i < frames; i++) {
        float rl, rr, dl, dr;
        reverb.tick(sendRev[i], rl, rr);
        delay.tick(sendDel[i], delaySamples, dl, dr);
        mixL[i] += rl + dl * 0.5f; mixR[i] += rr + dr * 0.5f;
    }

    // Modo bucle: la cola se pliega sobre el inicio para que el patron repita sin cortes.
    if (loop && loopFrames > 0 && loopFrames < frames) {
        for (size_t i = loopFrames; i < frames; i++) { mixL[i % loopFrames] += mixL[i]; mixR[i % loopFrames] += mixR[i]; }
        frames = loopFrames;
        mixL.resize(frames); mixR.resize(frames);
    }

    // 4) Master: EQ > compresor de bus > ganancia (automatizable) > limitador.
    double prePeak = 0;
    for (size_t i = 0; i < frames; i++) prePeak = std::max(prePeak, (double)std::max(std::fabs(mixL[i]), std::fabs(mixR[i])));
    double mLow = master.num("eqLowDb", 0), mHigh = master.num("eqHighDb", 0);
    Biquad mls[2], mhs[2];
    for (int c = 0; c < 2; c++) { mls[c].lowShelf(100, mLow, sr); mhs[c].highShelf(10000, mHigh, sr); }
    bool mComp = master.boolean("compOn", true);
    Compressor bus;
    bus.set(master.num("compThr", -10), master.num("compRatio", 2), master.num("compAtt", 20), master.num("compRel", 200), master.num("compMakeup", 0), sr);
    const Automation* aMaster = autoOf("master:gainDb");
    double mGainDb = master.num("gainDb", 0);
    Limiter lim; lim.init(sr);
    lim.ceiling = (float)std::pow(10.0, master.num("ceilingDb", -1.0) / 20.0);
    bool useLimiter = master.boolean("limiter", true);
    double peak = 0, sumSq = 0;
    float mg = 1;
    for (size_t i = 0; i < frames; i++) {
        if (i % BLK == 0) mg = (float)std::pow(10.0, (aMaster ? aMaster->at(i / (stepSec * sr)) : mGainDb) / 20.0);
        float l = mixL[i], r = mixR[i];
        if (mLow != 0) { l = mls[0].tick(l); r = mls[1].tick(r); }
        if (mHigh != 0) { l = mhs[0].tick(l); r = mhs[1].tick(r); }
        if (mComp) { float cg = bus.gain(l, r); l *= cg; r *= cg; }
        l *= mg; r *= mg;
        if (useLimiter) lim.tick(l, r);
        mixL[i] = l; mixR[i] = r;
        peak = std::max(peak, (double)std::max(std::fabs(l), std::fabs(r)));
        sumSq += 0.5 * (l * l + r * r);
    }
    long hardClips = 0;
    for (size_t i = 0; i < frames; i++) if (std::fabs(mixL[i]) >= 1.0f || std::fabs(mixR[i]) >= 1.0f) hardClips++;

    if (!writeWav24(argv[2], mixL, mixR, sr)) { std::cerr << "no se pudo escribir " << argv[2] << "\n"; return 1; }
    std::cout << "{\"ok\":true,\"sampleRate\":" << sr << ",\"seconds\":" << (double)frames / sr
              << ",\"prePeakDb\":" << toDb(prePeak) << ",\"peakDb\":" << toDb(peak)
              << ",\"rmsDb\":" << toDb(std::sqrt(sumSq / std::max<size_t>(1, frames)))
              << ",\"busCompGrDb\":" << (mComp ? bus.maxGr : 0)
              << ",\"limiterMaxReductionDb\":" << toDb(lim.reduction)
              << ",\"safetyClips\":" << lim.safetyClips << ",\"hardClips\":" << hardClips
              << ",\"tracks\":[" << report.str() << "]}\n";
    return 0;
}

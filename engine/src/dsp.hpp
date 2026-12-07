// Bloques DSP basicos: ruido, filtros, osciladores, reverb, delay y limitador.
#pragma once
#include <algorithm>
#include <cmath>
#include <cstdint>
#include <vector>

static const double kPi = 3.14159265358979323846;

struct Rng {
    uint32_t s;
    explicit Rng(uint32_t seed = 0x1234567u) : s(seed ? seed : 1u) {}
    inline float next() {  // ruido blanco en [-1, 1]
        s ^= s << 13; s ^= s >> 17; s ^= s << 5;
        return (float)(s & 0xFFFFFF) / 8388608.0f - 1.0f;
    }
};

// Filtro de estado variable (TPT). Estable con modulacion rapida del corte.
struct Svf {
    float ic1 = 0, ic2 = 0, a1 = 0, a2 = 0, a3 = 0, k = 1;
    float lp = 0, bp = 0, hp = 0;
    void set(double fc, double sr, double q) {
        fc = std::min(std::max(fc, 20.0), sr * 0.45);
        float g = (float)std::tan(kPi * fc / sr);
        k = (float)(1.0 / std::max(q, 0.3));
        a1 = 1.0f / (1.0f + g * (g + k));
        a2 = g * a1;
        a3 = g * a2;
    }
    inline void tick(float x) {
        float v3 = x - ic2;
        float v1 = a1 * ic1 + a2 * v3;
        float v2 = ic2 + a2 * ic1 + a3 * v3;
        ic1 = 2 * v1 - ic1;
        ic2 = 2 * v2 - ic2;
        lp = v2; bp = v1; hp = x - k * v1 - v2;
    }
    void reset() { ic1 = ic2 = 0; }
};

struct OnePole {
    float z = 0, a = 0;
    void set(double fc, double sr) { a = (float)(1.0 - std::exp(-2.0 * kPi * fc / sr)); }
    inline float lp(float x) { z += a * (x - z); return z; }
    inline float hp(float x) { z += a * (x - z); return x - z; }
};

// Correccion polyBLEP para reducir el aliasing de sierra y cuadrada.
inline float polyBlep(double t, double dt) {
    if (t < dt) { t /= dt; return (float)(t + t - t * t - 1.0); }
    if (t > 1.0 - dt) { t = (t - 1.0) / dt; return (float)(t * t + t + t + 1.0); }
    return 0.0f;
}
inline float sawBlep(double ph, double dt) { return (float)(2.0 * ph - 1.0) - polyBlep(ph, dt); }
inline float squareBlep(double ph, double dt) {
    double ph2 = ph + 0.5; if (ph2 >= 1.0) ph2 -= 1.0;
    return 0.5f * (sawBlep(ph, dt) - sawBlep(ph2, dt));
}

// Biquad (formulas RBJ), forma directa transpuesta II.
struct Biquad {
    float b0 = 1, b1 = 0, b2 = 0, a1 = 0, a2 = 0, z1 = 0, z2 = 0;
    inline float tick(float x) {
        float y = b0 * x + z1;
        z1 = b1 * x - a1 * y + z2;
        z2 = b2 * x - a2 * y;
        return y;
    }
    void set(double B0, double B1, double B2, double A0, double A1, double A2) {
        b0 = (float)(B0 / A0); b1 = (float)(B1 / A0); b2 = (float)(B2 / A0); a1 = (float)(A1 / A0); a2 = (float)(A2 / A0);
    }
    static double w(double f, double sr) { return 2 * kPi * std::min(std::max(f, 10.0), sr * 0.49) / sr; }
    void peak(double f, double db, double q, double sr) {
        double A = std::pow(10, db / 40), w0 = w(f, sr), c = std::cos(w0), al = std::sin(w0) / (2 * q);
        set(1 + al * A, -2 * c, 1 - al * A, 1 + al / A, -2 * c, 1 - al / A);
    }
    void lowShelf(double f, double db, double sr) {
        double A = std::pow(10, db / 40), w0 = w(f, sr), c = std::cos(w0), sa = 2 * std::sqrt(A) * std::sin(w0) / 2 * std::sqrt(2.0);
        set(A * ((A + 1) - (A - 1) * c + sa), 2 * A * ((A - 1) - (A + 1) * c), A * ((A + 1) - (A - 1) * c - sa),
            (A + 1) + (A - 1) * c + sa, -2 * ((A - 1) + (A + 1) * c), (A + 1) + (A - 1) * c - sa);
    }
    void highShelf(double f, double db, double sr) {
        double A = std::pow(10, db / 40), w0 = w(f, sr), c = std::cos(w0), sa = 2 * std::sqrt(A) * std::sin(w0) / 2 * std::sqrt(2.0);
        set(A * ((A + 1) + (A - 1) * c + sa), -2 * A * ((A - 1) + (A + 1) * c), A * ((A + 1) + (A - 1) * c - sa),
            (A + 1) - (A - 1) * c + sa, 2 * ((A - 1) - (A + 1) * c), (A + 1) - (A - 1) * c - sa);
    }
    void highPass(double f, double sr, double q = 0.7071) {
        double w0 = w(f, sr), c = std::cos(w0), al = std::sin(w0) / (2 * q);
        set((1 + c) / 2, -(1 + c), (1 + c) / 2, 1 + al, -2 * c, 1 - al);
    }
    void lowPass(double f, double sr, double q = 0.7071) {
        double w0 = w(f, sr), c = std::cos(w0), al = std::sin(w0) / (2 * q);
        set((1 - c) / 2, 1 - c, (1 - c) / 2, 1 + al, -2 * c, 1 - al);
    }
};

// Compresor de pico con enlace estereo y rodilla suave.
struct Compressor {
    double thr = -12, ratio = 3, knee = 6, makeup = 1;
    float env = 0, att = 0, rel = 0;  // env: reduccion en dB (<= 0)
    float maxGr = 0;
    void set(double thrDb, double r, double attMs, double relMs, double makeupDb, double sr) {
        thr = thrDb; ratio = std::max(1.0, r); makeup = std::pow(10, makeupDb / 20);
        att = (float)std::exp(-1.0 / (std::max(0.05, attMs) * 0.001 * sr));
        rel = (float)std::exp(-1.0 / (std::max(1.0, relMs) * 0.001 * sr));
    }
    inline float gain(float l, float r) {
        float lvl = std::max(std::fabs(l), std::fabs(r));
        double x = 20.0 * std::log10(lvl + 1e-9), over = x - thr, gr;
        if (2 * over < -knee) gr = 0;
        else if (2 * std::fabs(over) <= knee) gr = (1 / ratio - 1) * (over + knee / 2) * (over + knee / 2) / (2 * knee);
        else gr = (1 / ratio - 1) * over;
        float c = gr < env ? att : rel;
        env = (float)gr + c * (env - (float)gr);
        if (env < maxGr) maxGr = env;
        return (float)(std::pow(10.0, env / 20.0) * makeup);
    }
};

// Reverb tipo Freeverb (8 combs + 4 allpass por canal).
class Reverb {
    struct Comb {
        std::vector<float> buf; int idx = 0; float store = 0;
        inline float tick(float x, float fb, float damp) {
            float y = buf[idx];
            store = y * (1 - damp) + store * damp;
            buf[idx] = x + store * fb;
            if (++idx >= (int)buf.size()) idx = 0;
            return y;
        }
    };
    struct Allpass {
        std::vector<float> buf; int idx = 0;
        inline float tick(float x) {
            float b = buf[idx];
            float y = b - x;
            buf[idx] = x + b * 0.5f;
            if (++idx >= (int)buf.size()) idx = 0;
            return y;
        }
    };
    Comb cl[8], cr[8];
    Allpass al[4], ar[4];
    OnePole inHp;

public:
    float room = 0.86f, damp = 0.35f;
    void init(double sr, double hpHz = 220) {
        static const int ct[8] = {1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617};
        static const int at[4] = {556, 441, 341, 225};
        double k = sr / 44100.0;
        for (int i = 0; i < 8; i++) {
            cl[i].buf.assign((size_t)(ct[i] * k), 0); cl[i].idx = 0; cl[i].store = 0;
            cr[i].buf.assign((size_t)((ct[i] + 23) * k), 0); cr[i].idx = 0; cr[i].store = 0;
        }
        for (int i = 0; i < 4; i++) {
            al[i].buf.assign((size_t)(at[i] * k), 0); al[i].idx = 0;
            ar[i].buf.assign((size_t)((at[i] + 23) * k), 0); ar[i].idx = 0;
        }
        inHp.z = 0;
        inHp.set(hpHz, sr);  // la reverb no recibe graves: el bajo queda limpio
    }
    inline void tick(float in, float& outL, float& outR) {
        float x = inHp.hp(in) * 0.03f;
        float l = 0, r = 0;
        for (int i = 0; i < 8; i++) { l += cl[i].tick(x, room, damp); r += cr[i].tick(x, room, damp); }
        for (int i = 0; i < 4; i++) { l = al[i].tick(l); r = ar[i].tick(r); }
        outL = l; outR = r;
    }
};

// Delay ping-pong sincronizado al tempo.
class Delay {
    std::vector<float> bl, br;
    int w = 0;
    OnePole lpL, lpR;

public:
    float feedback = 0.38f;
    void init(double sr, double toneHz = 3200) {
        bl.assign((size_t)(sr * 2.5), 0); br.assign((size_t)(sr * 2.5), 0);
        w = 0; lpL.z = lpR.z = 0;
        lpL.set(toneHz, sr); lpR.set(toneHz, sr);
    }
    inline void tick(float in, int delaySamples, float& outL, float& outR) {
        int n = (int)bl.size();
        delaySamples = std::min(std::max(delaySamples, 1), n - 1);
        int r = w - delaySamples; if (r < 0) r += n;
        float dl = bl[r], dr = br[r];
        bl[w] = in + lpR.lp(dr) * feedback;  // cruce de canales
        br[w] = lpL.lp(dl) * feedback;
        if (++w >= n) w = 0;
        outL = dl; outR = dr;
    }
};

// Limitador con anticipacion. El recorte final es solo una red de seguridad
// y se cuenta, para poder informar si llego a actuar.
class Limiter {
    std::vector<float> dl, dr, need;
    int w = 0, la = 1;
    float g = 1, rel = 0, att = 0;

public:
    float ceiling = 0.891f;  // -1 dBFS
    long safetyClips = 0;
    float reduction = 1;  // ganancia minima aplicada desde la ultima lectura
    void init(double sr) {
        la = std::max(8, (int)(sr * 0.005));
        dl.assign((size_t)la, 0); dr.assign((size_t)la, 0); need.assign((size_t)la, 1.0f);
        w = 0; g = 1; safetyClips = 0; reduction = 1;
        att = (float)(1.0 - std::exp(-1.0 / (la * 0.22)));
        rel = (float)(1.0 - std::exp(-1.0 / (sr * 0.09)));
    }
    inline void tick(float& l, float& r) {
        float pk = std::max(std::fabs(l), std::fabs(r));
        float outL = dl[w], outR = dr[w];
        dl[w] = l; dr[w] = r;
        need[w] = pk > ceiling ? ceiling / pk : 1.0f;
        if (++w >= la) w = 0;
        float mn = 1.0f;
        for (int i = 0; i < la; i++) mn = std::min(mn, need[i]);
        g += (mn - g) * (mn < g ? att : rel);
        outL *= g; outR *= g;
        if (g < reduction) reduction = g;
        if (std::fabs(outL) > ceiling) { outL = outL > 0 ? ceiling : -ceiling; safetyClips++; }
        if (std::fabs(outR) > ceiling) { outR = outR > 0 ? ceiling : -ceiling; safetyClips++; }
        l = outL; r = outR;
    }
};

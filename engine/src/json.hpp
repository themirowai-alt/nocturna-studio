// Parser JSON minimo, sin dependencias. Suficiente para el protocolo del motor.
#pragma once
#include <cmath>
#include <cstdlib>
#include <stdexcept>
#include <string>
#include <utility>
#include <vector>

struct JValue {
    enum Type { Null, Bool, Num, Str, Arr, Obj } t = Null;
    bool b = false;
    double n = 0;
    std::string s;
    std::vector<JValue> a;
    std::vector<std::pair<std::string, JValue>> o;

    const JValue* get(const std::string& k) const {
        if (t != Obj) return nullptr;
        for (auto& kv : o)
            if (kv.first == k) return &kv.second;
        return nullptr;
    }
    double num(const std::string& k, double def) const {
        auto* v = get(k);
        return (v && v->t == Num) ? v->n : def;
    }
    std::string str(const std::string& k, const std::string& def) const {
        auto* v = get(k);
        return (v && v->t == Str) ? v->s : def;
    }
    bool boolean(const std::string& k, bool def) const {
        auto* v = get(k);
        return (v && v->t == Bool) ? v->b : def;
    }
};

class JParser {
    const std::string& src;
    size_t i = 0;
    void ws() {
        while (i < src.size() && (src[i] == ' ' || src[i] == '\n' || src[i] == '\t' || src[i] == '\r')) i++;
    }
    [[noreturn]] void fail(const char* m) { throw std::runtime_error(std::string("JSON: ") + m + " en posicion " + std::to_string(i)); }
    std::string parseString() {
        std::string out;
        i++;  // comilla inicial
        while (i < src.size() && src[i] != '"') {
            char c = src[i++];
            if (c == '\\' && i < src.size()) {
                char e = src[i++];
                switch (e) {
                    case 'n': out += '\n'; break;
                    case 't': out += '\t'; break;
                    case 'r': out += '\r'; break;
                    case 'b': out += '\b'; break;
                    case 'f': out += '\f'; break;
                    case 'u': {
                        if (i + 4 > src.size()) fail("escape unicode incompleto");
                        unsigned cp = (unsigned)strtoul(src.substr(i, 4).c_str(), nullptr, 16);
                        i += 4;
                        if (cp < 0x80) out += (char)cp;
                        else if (cp < 0x800) { out += (char)(0xC0 | (cp >> 6)); out += (char)(0x80 | (cp & 0x3F)); }
                        else { out += (char)(0xE0 | (cp >> 12)); out += (char)(0x80 | ((cp >> 6) & 0x3F)); out += (char)(0x80 | (cp & 0x3F)); }
                        break;
                    }
                    default: out += e;
                }
            } else out += c;
        }
        if (i >= src.size()) fail("cadena sin cerrar");
        i++;
        return out;
    }
    JValue value() {
        ws();
        if (i >= src.size()) fail("fin inesperado");
        JValue v;
        char c = src[i];
        if (c == '{') {
            v.t = JValue::Obj;
            i++;
            ws();
            if (i < src.size() && src[i] == '}') { i++; return v; }
            while (true) {
                ws();
                if (i >= src.size() || src[i] != '"') fail("se esperaba clave");
                std::string k = parseString();
                ws();
                if (i >= src.size() || src[i] != ':') fail("se esperaba ':'");
                i++;
                v.o.emplace_back(std::move(k), value());
                ws();
                if (i < src.size() && src[i] == ',') { i++; continue; }
                if (i < src.size() && src[i] == '}') { i++; break; }
                fail("se esperaba ',' o '}'");
            }
        } else if (c == '[') {
            v.t = JValue::Arr;
            i++;
            ws();
            if (i < src.size() && src[i] == ']') { i++; return v; }
            while (true) {
                v.a.push_back(value());
                ws();
                if (i < src.size() && src[i] == ',') { i++; continue; }
                if (i < src.size() && src[i] == ']') { i++; break; }
                fail("se esperaba ',' o ']'");
            }
        } else if (c == '"') {
            v.t = JValue::Str;
            v.s = parseString();
        } else if (src.compare(i, 4, "true") == 0) { v.t = JValue::Bool; v.b = true; i += 4; }
        else if (src.compare(i, 5, "false") == 0) { v.t = JValue::Bool; v.b = false; i += 5; }
        else if (src.compare(i, 4, "null") == 0) { i += 4; }
        else {
            const char* st = src.c_str() + i;
            char* en = nullptr;
            v.n = strtod(st, &en);
            if (en == st) fail("valor no valido");
            v.t = JValue::Num;
            i += (size_t)(en - st);
        }
        return v;
    }

public:
    explicit JParser(const std::string& s) : src(s) {}
    JValue parse() {
        JValue v = value();
        ws();
        if (i != src.size()) fail("datos sobrantes");
        return v;
    }
};

inline std::string jesc(const std::string& s) {
    std::string o;
    for (unsigned char c : s) {
        if (c == '"') o += "\\\"";
        else if (c == '\\') o += "\\\\";
        else if (c == '\n') o += "\\n";
        else if (c < 0x20) o += ' ';
        else o += (char)c;
    }
    return o;
}

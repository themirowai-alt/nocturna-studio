// Servidor local (127.0.0.1). Sin dependencias externas: solo Node.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const { generate, STYLES } = require('./generator');
const { compile, compileNote, validate, ProjectError } = require('./project');

const ROOT = path.resolve(__dirname, '..');
const ENGINE = path.join(ROOT, 'bin', 'nocturna-engine');
const UI = path.join(__dirname, 'ui');
const DIRS = { renders: path.join(ROOT, 'renders'), exports: path.join(ROOT, 'exports'), projects: path.join(ROOT, 'projects') };
Object.values(DIRS).forEach((d) => fs.mkdirSync(d, { recursive: true }));
const PORT = +process.env.PORT || 5230;
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.wav': 'audio/wav', '.json': 'application/json' };

const safeName = (s) => String(s || 'beat').replace(/#/g, 's').replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '_').slice(0, 60) || 'beat';

// Recibe un proyecto ya compilado (lista plana) y lo pasa al motor.
function render(flat, outPath) {
  return new Promise((resolve, reject) => {
    const tmp = path.join(DIRS.renders, `proj-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.json`);
    fs.writeFileSync(tmp, JSON.stringify(flat));
    execFile(ENGINE, [tmp, outPath], { timeout: 120000, maxBuffer: 1 << 20 }, (err, stdout, stderr) => {
      fs.unlink(tmp, () => {});
      if (err) return reject(new Error(stderr || err.message));
      try { resolve(JSON.parse(stdout)); } catch { reject(new Error('Salida del motor no valida')); }
    });
  });
}

function body(req) {
  return new Promise((res, rej) => {
    let d = '';
    req.on('data', (c) => { d += c; if (d.length > 20e6) rej(new Error('Peticion demasiado grande')); });
    req.on('end', () => { try { res(d ? JSON.parse(d) : {}); } catch { rej(new Error('JSON no valido')); } });
  });
}
const send = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

function serveFile(res, file) {
  fs.stat(file, (e, st) => {
    if (e || !st.isFile()) return send(res, 404, { error: 'No encontrado' });
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'Content-Length': st.size, 'Cache-Control': 'no-store' });
    fs.createReadStream(file).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  try {
    if (req.method === 'GET') {
      if (p === '/') return serveFile(res, path.join(UI, 'index.html'));
      if (/^\/(app\.js|style\.css|schema\.js)$/.test(p)) return serveFile(res, path.join(UI, p.slice(1)));
      if (p.startsWith('/renders/')) return serveFile(res, path.join(DIRS.renders, path.basename(p)));
      if (p.startsWith('/exports/')) return serveFile(res, path.join(DIRS.exports, path.basename(p)));
      if (p === '/api/styles') return send(res, 200, { styles: STYLES });
      if (p === '/api/projects') {
        const files = fs.readdirSync(DIRS.projects).filter((f) => f.endsWith('.json'))
          .map((f) => ({ file: f, mtime: fs.statSync(path.join(DIRS.projects, f)).mtimeMs })).sort((a, b) => b.mtime - a.mtime);
        return send(res, 200, { projects: files });
      }
      if (p === '/api/project') {
        const f = path.join(DIRS.projects, path.basename(url.searchParams.get('file') || ''));
        return send(res, 200, { project: validate(JSON.parse(fs.readFileSync(f, 'utf8'))) });
      }
    }
    if (req.method === 'POST') {
      const b = await body(req);
      if (p === '/api/generate') return send(res, 200, { project: generate(b) });
      if (p === '/api/render') {
        const flat = compile(b.project, { mode: b.mode, patternId: b.patternId });
        const name = `preview-${Date.now()}.wav`;
        fs.readdirSync(DIRS.renders).filter((f) => f.startsWith('preview-')).sort().slice(0, -6)
          .forEach((f) => fs.unlink(path.join(DIRS.renders, f), () => {}));
        const stats = await render(flat, path.join(DIRS.renders, name));
        return send(res, 200, { url: `/renders/${name}`, stats, lengthSteps: flat.lengthSteps });
      }
      if (p === '/api/preview-note') {
        const name = `note-${Date.now()}-${Math.random().toString(36).slice(2, 6)}.wav`;
        fs.readdirSync(DIRS.renders).filter((f) => f.startsWith('note-')).sort().slice(0, -8)
          .forEach((f) => fs.unlink(path.join(DIRS.renders, f), () => {}));
        await render(compileNote(b.project, b.channelId, b.pitch, b.len || 2), path.join(DIRS.renders, name));
        return send(res, 200, { url: `/renders/${name}` });
      }
      if (p === '/api/save') {
        const proj = validate(b.project);
        const file = `${safeName(proj.name)}.json`;
        fs.writeFileSync(path.join(DIRS.projects, file), JSON.stringify(proj, null, 1));
        return send(res, 200, { file });
      }
      if (p === '/api/export') {
        const proj = validate(b.project);
        const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
        const base = `${safeName(proj.name)}_${proj.bpm}bpm_${stamp}`;
        const stats = await render(compile(proj), path.join(DIRS.exports, `${base}.wav`));
        fs.writeFileSync(path.join(DIRS.projects, `${base}.json`), JSON.stringify(proj, null, 1));
        return send(res, 200, { url: `/exports/${base}.wav`, file: path.join(DIRS.exports, `${base}.wav`), project: `${base}.json`, stats });
      }
    }
    send(res, 404, { error: 'Ruta no encontrada' });
  } catch (e) {
    send(res, e instanceof ProjectError ? 422 : 400, { error: e.message });
  }
});

if (require.main === module) {
  if (!fs.existsSync(ENGINE)) { console.error('Falta el motor. Ejecuta: ./build.sh'); process.exit(1); }
  server.listen(PORT, '127.0.0.1', () => console.log(`Nocturna Studio en http://127.0.0.1:${PORT}`));
}
module.exports = { render, server };

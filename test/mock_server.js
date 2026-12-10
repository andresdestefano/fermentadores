// Servidor simulado: carga FermentadoresApp.gs con dobles de Apps Script en memoria
// y sirve index.html. Uso: node mock_server.js <puerto> [clave]
const fs = require('fs'), path = require('path'), http = require('http'), vm = require('vm');
const ROOT = path.join(__dirname, '..');
const port = +process.argv[2] || 8765, CLAVE = process.argv[3] || '';

function makeSheet(rows) {
  const data = rows.map(r => r.slice());
  return {
    data,
    getLastRow: () => data.length,
    getRange: (r, c, nr = 1, nc = 1) => ({
      getValues: () => { const out = []; for (let i = 0; i < nr; i++) { const row = data[r - 1 + i] || []; const o = []; for (let j = 0; j < nc; j++) o.push(row[c - 1 + j] === undefined ? '' : row[c - 1 + j]); out.push(o); } return out; },
      setValues: v => { for (let i = 0; i < nr; i++) { data[r - 1 + i] = data[r - 1 + i] || []; for (let j = 0; j < nc; j++) data[r - 1 + i][c - 1 + j] = v[i][j]; } }
    }),
    appendRow: r => data.push(r.slice())
  };
}
const H_E = ['FM','Estado','Lote','Producto','Desde','Presión (psi)','Fecha presión','Temperatura (°C)','Fecha temperatura','Última purga de cono','Último movimiento','Confirmado','Notas'];
const H_M = ['Fecha y hora','FM','Acción','Lote','Producto','Presión (psi)','Temperatura (°C)','Nota','Registró','Anotado el','Id'];
const sheets = {
  Fermentadores: makeSheet([H_E,
    ['FM01','CON LOTE','L2632301','Tortuguero American IPA','2026-11-19','','','','','','2026-11-19','NO','heredado'],
    ['FM02','CON LOTE','L2630301','Rosa Brutal Brut IPA','2026-10-30','','',0,'2026-11-07','','2026-11-07','NO',''],
    ['FM03','VACIO','','','2026-11-11','','','','','','2026-11-11','NO',''],
    ['FM04','CON LOTE','L2629601','Hadouken Rice Lager','2026-10-23','','',0,'2026-11-07','','2026-11-07','NO',''],
    ['FM05','CON LOTE','L2628201','Soberanos Session IPA','2026-10-09','','','','','','2026-10-09','NO',''],
    ['FM06','CON LOTE','L2629501','Lalemana Helles','2026-10-22','','',0,'2026-11-07','','2026-11-07','NO','']]),
  Movimientos: makeSheet([H_M])
};
const pad = n => String(n).padStart(2, '0');
// Drive simulado: 05 - Trazabilidad/{Lotes/<carpetas de lote>, App Fermentadores}
const registros = [];
const iter = a => { let i = 0; return { hasNext: () => i < a.length, next: () => a[i++] }; };
function folder(name, hijos = []) {
  const f = { name, hijos, getName: () => name, getFolders: () => iter(f.hijos),
    getFoldersByName: n => iter(f.hijos.filter(h => h.name === n)),
    createFolder: n => { const c = folder(n); f.hijos.push(c); return c; } };
  return f;
}
const traz = folder('05 - Trazabilidad', [folder('Lotes', [folder('L2629501 - Lalemana'), folder('L2632401 - Puerto Viejo Sweet Stout')]), folder('App Fermentadores')]);
const archivos = {};
function nuevaHoja(nombre) {
  const id = 'ss' + (Object.keys(archivos).length + 1), celdas = [];
  const rango = (r, c) => ({ setValues: v => v.forEach((fila, i) => { celdas[r - 1 + i] = fila.slice(); }), setFontWeight: () => {} });
  const ss = { getId: () => id, getUrl: () => 'https://docs.google.com/spreadsheets/d/' + id,
    getSheets: () => [{ setName: () => {}, getRange: rango, setFrozenRows: () => {} }] };
  archivos[id] = { nombre, celdas };
  return ss;
}
const ctx = {
  SpreadsheetApp: { openById: () => ({ getSheetByName: n => sheets[n] || null }), flush: () => {}, create: nuevaHoja },
  DriveApp: { getFileById: id => ({ getParents: () => iter([traz]),
    moveTo: f => registros.push({ nombre: archivos[id].nombre, carpeta: f.getName(), filas: archivos[id].celdas }) }),
    getRootFolder: () => traz },
  CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
  PropertiesService: { getScriptProperties: () => ({ getProperty: k => (k === 'CLAVE' && CLAVE) ? CLAVE : null }) },
  Utilities: { formatDate: d => `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}` },
  ContentService: { MimeType: { JSON: 'json' }, createTextOutput: t => ({ setMimeType: () => ({ text: t }) }) },
  console
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(ROOT, 'FermentadoresApp.gs'), 'utf8'), ctx);
// Control de lotes simulado (REG-TZ-001): coincide con la hoja inicial; /__control?add=<json> agrega filas.
const control = [
  { lote: 'L2632301', fecha: '2026-11-19', estilo: 'American IPA', marca: 'CRBF', nombre: 'Tortuguero', fermentador: 'FV1', estatus: 'En fermentación' },
  { lote: 'L2630301', fecha: '2026-10-30', estilo: 'Brut IPA', marca: 'El Viaje', nombre: 'Rosa Brutal', fermentador: 'FV2', estatus: 'En fermentación' },
  { lote: 'L2628702', fecha: '2026-10-14', estilo: 'Bebida Funcional', marca: 'Harmony', nombre: 'Reishi Root Elixir', fermentador: 'FV3', estatus: 'Envasado' },
  { lote: 'L2629601', fecha: '2026-10-23', estilo: 'Japanese Rice Lager', marca: 'El Viaje', nombre: 'Hadouken', fermentador: 'FV4', estatus: 'En fermentación' },
  { lote: 'L2628201', fecha: '2026-10-09', estilo: 'Session IPA', marca: 'Soberanos', nombre: 'Session IPA', fermentador: 'FV5', estatus: 'En fermentación' },
  { lote: 'L2629501', fecha: '2026-10-22', estilo: 'Helles Lager', marca: 'El Viaje', nombre: 'Lalemana', fermentador: 'FV6', estatus: 'En fermentación' }];
ctx.leerControl_ = () => { if (globalThis.__ctlRoto) throw new Error('archivo roto'); return control; };
module.exports = { ctx, sheets };

if (require.main === module) {
  http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/exec') {
      if (globalThis.__down) { res.destroy(); return; }
      const parameter = Object.fromEntries(u.searchParams);
      const out = ctx.doGet({ parameter });
      res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
      res.end(out.text); return;
    }
    if (u.pathname === '/__down') { globalThis.__down = u.searchParams.get('v') === '1'; res.end('ok'); return; }
    if (u.pathname === '/__control') {
      if (u.searchParams.get('add')) control.push(JSON.parse(u.searchParams.get('add')));
      if (u.searchParams.get('set')) { const x = JSON.parse(u.searchParams.get('set')); Object.assign(control.find(c => c.lote === x.lote), x); }
      if (u.searchParams.get('roto')) globalThis.__ctlRoto = u.searchParams.get('roto') === '1';
      res.end('ok'); return;
    }
    if (u.pathname === '/__registros') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(registros)); return; }
    if (u.pathname === '/__movs') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(sheets.Movimientos.data)); return; }
    const TIPOS = { '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
    const ext = path.extname(u.pathname);
    if (TIPOS[ext]) {
      const f = path.join(ROOT, path.normalize(u.pathname).replace(/^([/\\])+/, ''));
      if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
      res.writeHead(200, { 'content-type': TIPOS[ext] }); res.end(fs.readFileSync(f)); return;
    }
    let html = fs.readFileSync(path.join(ROOT, 'index.html'), 'utf8').replace(/var API = '[^']*';/, `var API = 'http://localhost:${port}/exec';`);
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html);
  }).listen(port, () => console.log('mock on ' + port));
}

// Prueba del lector del control de lotes (REG-TZ-001) y del plan de sincronización.
// Uso: node test/control_test.js <carpeta con el .xlsx descomprimido>
const fs = require('fs'), path = require('path'), vm = require('vm');
const dir = process.argv[2];
if (!dir) { console.error('Falta la carpeta del .xlsx descomprimido'); process.exit(2); }
const partes = {};
(function leer(d, pre) { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) leer(p, pre + n + '/'); else partes[pre + n] = fs.readFileSync(p, 'utf8'); } })(dir, '');
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) process.exitCode = 1; };
const ctx = {
  Utilities: { unzip: () => Object.keys(partes).map(n => ({ getName: () => n, getDataAsString: () => partes[n] })) },
  CacheService: { getScriptCache: () => ({ get: () => null, put: () => {} }) },
  DriveApp: { getFileById: () => ({ isTrashed: () => false, getId: () => 'x', getLastUpdated: () => new Date(), getBlob: () => ({ setContentType: () => {} }) }) },
  console
};
vm.createContext(ctx);
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'FermentadoresApp.gs'), 'utf8'), ctx);
const t0 = Date.now();
const r = vm.runInContext(`(function () {
  var control = leerControl_();
  var estado = FMS.map(function (fm) { return { fm: fm, estado: VACIO, lote: '' }; });
  estado[0] = { fm: 'FM01', estado: CON_LOTE, lote: 'L2632301', producto: 'x' };
  estado[5] = { fm: 'FM06', estado: CON_LOTE, lote: 'L2633401', producto: 'Lágrimas de Cocodrilo' };
  var plan = planControl_(control, estado, function (fm, l) { return fm === 'FM04' && l === 'L2629601'; });
  return JSON.stringify({ control: control, plan: plan });
})()`, ctx);
const { control, plan } = JSON.parse(r);
console.log('leído en', Date.now() - t0, 'ms;', control.length, 'lotes');
console.log(plan.map(p => [p.fm, p.accion, p.lote, p.producto].join(' | ')).join('\n'));
ok(control.length > 40 && control[0].lote === 'L2601601' && control[0].fecha === '2026-01-16' && control[0].fermentador === 'FV4', 'lee el control de lotes con fechas');
const p = fm => plan.find(x => x.fm === fm);
ok(!p('FM01'), 'FM01 ya coincide: sin cambio');
ok(p('FM06') && p('FM06').lote === 'L2633101' && p('FM06').antes.lote === 'L2633401' && !p('FM06').antesConocido, 'FM06 pasa a L2633101 (L2633401 no figura en el control)');
ok(!p('FM04'), 'FM04 sin lote activo o vaciado en la app: sigue vacío');
ok(p('FM02') && p('FM02').lote === 'L2632401' && p('FM05') && p('FM05').lote === 'L2633001', 'FM vacíos toman su lote activo');
ok(control.some(c => /Lágrimas/.test(c.nombre)), 'acentos bien leídos');

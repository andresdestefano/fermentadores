// Prueba del lector del control de lotes (REG-TZ-001) y del plan de sincronización.
// Uso: node test/control_test.js <carpeta con el .xlsx descomprimido>
// Corre filasXlsx_/leerControl_/planControl_ del servidor en Chromium, con XmlService sobre DOMParser.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const dir = process.argv[2];
if (!dir) { console.error('Falta la carpeta del .xlsx descomprimido'); process.exit(2); }
const partes = {};
(function leer(d, pre) { for (const n of fs.readdirSync(d)) { const p = path.join(d, n); if (fs.statSync(p).isDirectory()) leer(p, pre + n + '/'); else partes[pre + n] = fs.readFileSync(p, 'utf8'); } })(dir, '');
const gs = fs.readFileSync(path.join(__dirname, '..', 'FermentadoresApp.gs'), 'utf8');
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) process.exitCode = 1; };

(async () => {
  const b = await chromium.launch(); const pg = await b.newPage();
  const r = await pg.evaluate(({ gs, partes }) => {
    const el = e => e && {
      getName: () => e.localName, getText: () => Array.from(e.childNodes).filter(n => n.nodeType === 3).map(n => n.nodeValue).join(''),
      getValue: () => e.textContent,
      getChildren: (n, ns) => Array.from(e.children).filter(c => (!n || c.localName === n) && (!ns || c.namespaceURI === ns.uri)).map(el),
      getChild: (n, ns) => el(Array.from(e.children).find(c => c.localName === n && (!ns || c.namespaceURI === ns.uri))),
      getAttribute: (n, ns) => { const v = ns ? e.getAttributeNS(ns.uri, n) : e.getAttribute(n); return v === null ? null : { getValue: () => v }; }
    };
    window.XmlService = { parse: t => ({ getRootElement: () => el(new DOMParser().parseFromString(t, 'application/xml').documentElement) }),
      getNamespace: (a, b) => ({ uri: b || a }) };
    window.Utilities = { unzip: () => Object.keys(partes).map(n => ({ getName: () => n, getDataAsString: () => partes[n] })) };
    window.CacheService = { getScriptCache: () => ({ get: () => null, put: () => {} }) };
    window.DriveApp = { getFileById: () => ({ isTrashed: () => false, getId: () => 'x', getLastUpdated: () => new Date(), getBlob: () => ({ setContentType: () => {} }) }) };
    (0, eval)(gs);
    const control = leerControl_();
    const estado = FMS.map(fm => ({ fm, estado: VACIO, lote: '' }));
    estado[0] = { fm: 'FM01', estado: CON_LOTE, lote: 'L2632301', producto: 'x' };
    estado[3] = { fm: 'FM04', estado: VACIO, lote: '' };
    estado[5] = { fm: 'FM06', estado: CON_LOTE, lote: 'L2633401', producto: 'Lágrimas de Cocodrilo' };
    const vac = { 'FM04|L2629601': true };
    const plan = planControl_(control, estado, (fm, l) => !!vac[fm + '|' + l]);
    return { n: control.length, primera: control[0], ult: control[control.length - 1], plan,
             cerrado: planControl_(control, [{ fm: 'FM02', estado: CON_LOTE, lote: 'L2630301', producto: 'Rosa' }].concat(estado.slice(2)).concat([]), () => false).filter(p => p.fm === 'FM02') };
  }, { gs, partes });
  console.log(JSON.stringify(r, null, 1));
  ok(r.n > 40 && r.primera.lote === 'L2601601' && r.primera.fecha === '2026-01-16' && r.primera.fermentador === 'FV4', 'lee el control de lotes con fechas');
  const p = fm => r.plan.find(x => x.fm === fm);
  ok(!p('FM01'), 'FM01 ya coincide: sin cambio');
  ok(p('FM06') && p('FM06').lote === 'L2633101' && p('FM06').antes.lote === 'L2633401' && !p('FM06').antesConocido, 'FM06 pasa a L2633101 (L2633401 no figura en el control)');
  ok(!p('FM04'), 'FM04 vaciado en la app no se reabre');
  ok(p('FM02') && p('FM02').lote === 'L2632401' && p('FM05') && p('FM05').lote === 'L2633001', 'FM vacíos toman su lote activo');
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });

// Prueba de la página contra el servidor simulado. Uso: node test/ui_test.js
// Escenarios: carga, lectura, excepción guardada sin preguntar, cancelar con datos escritos,
// clave de planta, sin conexión con foto guardada, vaciar y lotes desde el control de lotes.
const { chromium } = require('playwright');
const { spawn } = require('child_process');
const path = require('path');

function server(port, clave) {
  const p = spawn('node', [path.join(__dirname, 'mock_server.js'), String(port)].concat(clave ? [clave] : []), { stdio: ['ignore', 'pipe', 'inherit'] });
  return new Promise(res => p.stdout.once('data', () => res(p)));
}
const ok = (c, m) => { console.log((c ? 'OK   ' : 'FALLA') + ' ' + m); if (!c) process.exitCode = 1; };

(async () => {
  const s = await server(8765);
  const b = await chromium.launch();
  const pg = await b.newPage({ viewport: { width: 400, height: 860 } });
  await pg.route(/fonts\.(googleapis|gstatic)/, r => r.abort());
  const errs = []; pg.on('pageerror', e => errs.push(e.message));
  await pg.goto('http://localhost:8765/');
  await pg.waitForSelector('text=L2630301');
  ok((await pg.locator('.card').count()) === 6, 'seis tarjetas');

  // días desde la inoculación: FM02 inoculado el 2026-10-30 00:00; día 1 a las 24 h
  const esperado = Math.floor((Date.now() - new Date(2026, 9, 30).getTime()) / 864e5);
  ok((await pg.locator('section[aria-label=FM02] .dias .dnum').textContent()) === String(esperado), 'FM02 muestra el día ' + esperado + ' desde la inoculación');
  ok(!(await pg.locator('section[aria-label=FM03] .dias').count()), 'FM vacío sin contador de días');
  const fuente = require('fs').readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
  const { diasDesde } = new Function(['parseStamp', 'diasDesde'].map(n => fuente.match(new RegExp('  function ' + n + '\\(.*'))[0]).join('\n') + '\nreturn { diasDesde };')();
  ok([['2026-11-01 08:00', '2026-11-02 07:59', 0], ['2026-11-01 08:00', '2026-11-02 08:00', 1], ['2026-11-01', '2026-11-04 12:00', 3]]
     .every(([a, b, n]) => diasDesde(a, new Date(b.replace(' ', 'T')).getTime()) === n), 'cuenta: día 1 a las 24 h exactas');

  // ícono de pantalla de inicio y manifest
  const base = 'http://localhost:8765/';
  const touch = await pg.getAttribute('link[rel=apple-touch-icon]', 'href');
  const tamPng = async u => { const r = await pg.request.get(base + u); const buf = await r.body(); return r.ok() && buf.readUInt32BE(16) + 'x' + buf.readUInt32BE(20); };
  ok((await tamPng(touch)) === '180x180', 'apple-touch-icon de 180x180');
  const man = await (await pg.request.get(base + await pg.getAttribute('link[rel=manifest]', 'href'))).json();
  const tams = [];
  for (const i of man.icons) tams.push(await tamPng(i.src) === i.sizes);
  ok(man.short_name === 'Fermentadores' && tams.length === 2 && tams.every(Boolean), 'manifest con íconos 192 y 512 que existen');
  ok(await pg.locator('text=Sin confirmar').first().isVisible(), 'datos heredados marcados sin confirmar');

  // lectura FM02
  await pg.locator('section[aria-label=FM02] >> button:text-is("Lectura")').click();
  await pg.fill('#f-pres', '12,5'); await pg.fill('#f-temp', '0.5'); await pg.fill('#f-dens', '3,2'); await pg.selectOption('#f-who', 'Noelia Flores');
  ok((await pg.textContent('#f-save')) === 'Guardar lectura FM02', 'el botón dice el verbo y el FM');
  await pg.click('#f-save');
  await pg.waitForSelector('#sheet', { state: 'hidden' });
  ok((await pg.locator('section[aria-label=FM02] .val.p .num').textContent()).startsWith('12.5'), 'presión 12.5 en FM02');
  ok(!(await pg.locator('section[aria-label=FM02] .chip.warn').count()), 'FM02 deja de estar sin confirmar');
  ok((await pg.locator('section[aria-label=FM02] .val.d .num').textContent()).startsWith('3.2'), 'densidad 3.2 °P en FM02');
  ok(!(await pg.locator('section[aria-label=FM03] .val.d').count()), 'FM vacío sin casilla de densidad');
  const movD = (await (await pg.request.get('http://localhost:8765/__movs')).json()).pop();
  ok(movD[11] === 3.2 && movD[10] && movD[2] === 'LECTURA', 'la densidad queda en la columna L de Movimientos');

  // historial de FM02: botón Historial, curvas y lista
  await pg.locator('section[aria-label=FM02] >> button:text-is("Historial")').click();
  await pg.waitForSelector('#h-list li:not(.hempty)');
  const h2 = await pg.textContent('#h-list');
  ok(h2.includes('12.5 psi') && h2.includes('0.5 °C') && h2.includes('3.2 °P') && h2.includes('Registró: Noelia Flores'), 'historial FM02 con la lectura, la densidad y quién');
  ok((await pg.locator('#h-chart svg circle').count()) === 3 && (await pg.textContent('#h-chart')).includes('Densidad · °P') && await pg.isVisible('#h-leg'), 'curvas con un punto de presión, uno de temperatura y uno de densidad');
  ok((await pg.getAttribute('#h-seg [data-v=lote]', 'aria-pressed')) === 'true', 'abre en Este lote');
  await pg.click('#h-close');
  await pg.waitForSelector('#hsheet', { state: 'hidden' });
  ok(await pg.isHidden('#scrim'), 'Cerrar quita el historial');

  // lectura en FM03 vacío: se guarda sin preguntar y queda anotada
  await pg.locator('section[aria-label=FM03] >> button:text-is("Lectura")').click();
  await pg.fill('#f-temp', '18');
  await pg.click('#f-save');
  await pg.waitForSelector('#sheet', { state: 'hidden' });
  ok(!(await pg.locator('#f-force').count()), 'no hay botón Guardar igual');
  ok((await pg.textContent('#toast')).includes('Quedó anotado: FM03 figura vacío.'), 'avisa la excepción sin pedir permiso');
  const movs = await (await pg.request.get('http://localhost:8765/__movs')).json();
  ok(movs.some(m => String(m[7]).includes('[LECTURA con FM03 figurando VACIO]')), 'excepción queda con nota entre corchetes');

  // historial tocando el tanque de FM03 (vacío): observación visible, solo vista Todo
  await pg.locator('section[aria-label=FM03] .tank').click();
  await pg.waitForSelector('#h-list .n');
  ok((await pg.textContent('#h-list .n')).includes('figurando VACIO'), 'tocar el tanque abre el historial con la observación');
  ok(await pg.isDisabled('#h-seg [data-v=lote]'), 'FM vacío: sin vista Este lote');
  await pg.keyboard.press('Escape');
  await pg.waitForSelector('#hsheet', { state: 'hidden' });

  // cancelar con datos escritos pide confirmar y no guarda
  const antes = movs.length;
  await pg.locator('section[aria-label=FM04] >> button:text-is("Purga")').click();
  await pg.fill('#f-note', 'algo');
  await pg.click('#f-cancel');
  ok(await pg.isVisible('#sheet'), 'primer Cancelar no cierra con datos escritos');
  ok((await pg.textContent('#f-cancel')) === 'Descartar lo escrito', 'pide confirmar el descarte');
  await pg.click('#f-cancel');
  await pg.waitForSelector('#sheet', { state: 'hidden' });
  const movs2 = await (await pg.request.get('http://localhost:8765/__movs')).json();
  ok(movs2.length === antes, 'cancelar no guardó nada');

  // vaciar FM06 y abrir lote
  await pg.locator('section[aria-label=FM06] >> button:text-is("Vaciar")').click();
  ok((await pg.inputValue('#f-who')) === 'Noelia Flores', 'recuerda quién registró');
  await pg.click('#f-save'); await pg.waitForSelector('#sheet', { state: 'hidden' });
  ok(await pg.locator('section[aria-label=FM06] >> text=Vacío').isVisible(), 'FM06 queda vacío');
  const regs = await (await pg.request.get('http://localhost:8765/__registros')).json();
  ok(regs[0].filas[3][4] === 'Densidad (°P)', 'el registro del lote trae la columna de densidad');
  ok(regs.length === 1 && regs[0].carpeta === 'L2629501 - Lalemana' && regs[0].nombre.startsWith('REG-FM_L2629501_FM06_')
     && regs[0].filas.some(f => f && f[1] === 'VACIADO'), 'al vaciar, el registro del lote queda en su carpeta');
  ok((await pg.textContent('#toast')).includes('Registro del lote'), 'avisa que guardó el registro del lote');
  ok(!(await pg.locator('button:text-is("Abrir lote")').count()), 'no hay Abrir lote en ningún fermentador');
  ok((await pg.locator('section[aria-label=FM06] .actions button').allTextContents()).join('|') === 'Lectura|Purga|Historial', 'FM vacío: Lectura, Purga e Historial');
  const lt = await (await pg.request.get('http://localhost:8765/exec?api=lote&datos=' + encodeURIComponent(JSON.stringify({ fm: 'FM06', fecha: '2026-11-28 08:00', lote: 'L2632501', producto: 'X', usuario: 'Noelia Flores', id: 'prueba-lote' })))).json();
  ok(!lt.ok && lt.motivo.includes('control de lotes'), 'el servidor rechaza abrir lote');

  // lote nuevo en el control de lotes: la app lo toma al leer
  await pg.request.get('http://localhost:8765/__control?add=' + encodeURIComponent(JSON.stringify({ lote: 'L2632501', fecha: '2026-11-21', estilo: 'Irish Red Ale', marca: 'El Viaje', nombre: 'Escalante', fermentador: 'FV6', estatus: 'En fermentación' })));
  await pg.click('#btn-refresh');
  await pg.waitForSelector('section[aria-label=FM06] >> text=L2632501');
  ok((await pg.textContent('section[aria-label=FM06]')).includes('Escalante Irish Red Ale'), 'FM06 con el lote del control de lotes');
  const movsC = await (await pg.request.get('http://localhost:8765/__movs')).json();
  ok(movsC.some(m => m[2] === 'LOTE' && m[3] === 'L2632501' && m[8] === 'Control de lotes (REG-TZ-001)' && m[0] === '2026-11-21 00:00'), 'fila LOTE registrada por el control de lotes');
  ok(!movsC.some(m => m[2] === 'LOTE' && m[3] === 'L2629501'), 'el lote vaciado en la app no se reabre');
  // el control cierra un lote: el FM queda vacío
  await pg.request.get('http://localhost:8765/__control?set=' + encodeURIComponent(JSON.stringify({ lote: 'L2628201', estatus: 'Envasado' })));
  await pg.click('#btn-refresh');
  await pg.waitForSelector('section[aria-label=FM05] >> text=Vacío');
  const movsD = await (await pg.request.get('http://localhost:8765/__movs')).json();
  ok(movsD.some(m => m[2] === 'VACIADO' && m[3] === 'L2628201' && m[8] === 'Control de lotes (REG-TZ-001)'), 'lote cerrado en el control: FM vacío con fila VACIADO');
  // control de lotes ilegible: la app sigue y lo dice
  await pg.request.get('http://localhost:8765/__control?roto=1');
  await pg.click('#btn-refresh'); await pg.waitForSelector('#status:has-text("Leído")');
  ok((await pg.textContent('#status')).includes('no se pudo leer el control de lotes'), 'avisa si no pudo leer el control de lotes');
  await pg.request.get('http://localhost:8765/__control?roto=0');
  await pg.locator('section[aria-label=FM06] >> button:text-is("Purga")').click();
  ok((await pg.locator('#f-who option').allTextContents()).join('|').includes('Carolina Castro|Andrés De Stefano|Claude (funcionario IA)'), 'lista cerrada de quién registra');
  await pg.click('#f-cancel'); await pg.waitForSelector('#sheet', { state: 'hidden' });
  const ajeno = await (await pg.request.get('http://localhost:8765/exec?api=purga&datos=' + encodeURIComponent(JSON.stringify({ fm: 'FM06', fecha: '2026-11-28 08:00', usuario: 'Fulano', id: 'prueba-ajeno' })))).json();
  ok(!ajeno.ok && ajeno.motivo.startsWith('Solo registran'), 'el servidor rechaza a quien no está en la lista');
  const alta = await (await pg.request.get('http://localhost:8765/exec?api=lectura&datos=' + encodeURIComponent(JSON.stringify({ fm: 'FM06', fecha: '2026-11-28 08:00', usuario: 'Noelia Flores', densidad: 40, id: 'prueba-dens40' })))).json();
  ok(!alta.ok && alta.motivo.startsWith('Densidad fuera'), 'el servidor rechaza densidad fuera de rango');
  const est = await (await pg.request.get('http://localhost:8765/exec?api=estado')).json();
  ok(est.servidor === 'V4.1' && est.estado.find(x => x.fm === 'FM02').densidad === 3.2 && est.control.ok, 'estado trae la densidad y el control de lotes (servidor V4.1)');

  // sin conexión: muestra la foto guardada con aviso
  await pg.request.get('http://localhost:8765/__down?v=1');
  await pg.click('#btn-refresh');
  await pg.waitForSelector('.banner.bad');
  ok((await pg.textContent('#banner')).includes('última foto guardada'), 'aviso de sin servidor con foto');
  ok(await pg.locator('section[aria-label=FM06] .code').filter({ hasText: 'L2632501' }).isVisible(), 'los datos siguen en pantalla');
  await pg.request.get('http://localhost:8765/__down?v=0');
  await pg.screenshot({ path: path.join(__dirname, 'captura_400.png'), fullPage: true });
  ok(!errs.length, 'sin errores de JavaScript ' + errs.join(' | '));
  s.kill();

  // clave de planta
  const s2 = await server(8766, 'abc123');
  const pg2 = await b.newPage({ viewport: { width: 400, height: 860 } });
  await pg2.route(/fonts\.(googleapis|gstatic)/, r => r.abort());
  await pg2.goto('http://localhost:8766/');
  await pg2.waitForSelector('#grp-key:not([hidden])');
  ok(await pg2.isVisible('#f-key'), 'pide la clave de planta');
  await pg2.fill('#f-key', 'abc123'); await pg2.click('#f-save');
  await pg2.waitForSelector('text=L2630301');
  ok(true, 'con la clave carga los datos');
  s2.kill();
  await b.close();
})().catch(e => { console.error(e); process.exit(1); });

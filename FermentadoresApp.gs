/**
 * FermentadoresApp.gs — servidor de la app de fermentadores de Hammurabier (V4).
 *
 * Web app de Apps Script (proyecto aparte) que abre la hoja Bitacora_Fermentadores_2026
 * (SISTEMA DE INOCUIDAD 2026 / 05 - Trazabilidad). Ejecuta como el dueño.
 *
 * API: GET /exec?api=<funcion>&datos=<json>  →  JSON
 *   estado                              → { ok, estado: [fila por FM], servidor }
 *   lectura {fm, fecha, presion, temperatura, densidad (°P), usuario, nota, id, forzar}
 *   purga   {fm, fecha, usuario, nota, id, forzar}
 *   lote    → rechazado: el lote de cada FM se lee del control de lotes (V4)
 *   vaciar  {fm, fecha, usuario, nota, id, forzar}
 *   historial {fm, n}                   → últimos n movimientos del FM
 * Toda escritura devuelve { ok, estado } o { ok:false, motivo, forzable }.
 * usuario debe ser uno de USUARIOS (lista cerrada; la página la muestra como lista).
 *
 * Registro por lote (V2): al vaciar un FM, o al abrir un lote encima de otro, se
 * guarda una hoja con todos los movimientos de ese lote en ese FM, en la carpeta del
 * lote (05 - Trazabilidad/Lotes/<lote> - <producto>); si no existe, en
 * App Fermentadores/Registros por lote. La escritura no falla si el registro falla:
 * la respuesta trae registro: { ok, url | motivo }.
 *
 * Lotes desde el control de lotes (V4): nadie abre un lote en la app. En cada llamada,
 * el lote de cada FM sale de REG-TZ-001_Registro_Lotes_2026.xlsx (05 - Trazabilidad/
 * Control de Lotes): el lote activo (estatus que no es envasado/embotellado) más reciente
 * con Fermentador FVn va a FMn. Si cambia, la app lo pone en Fermentadores y deja una fila
 * LOTE (o VACIADO, si el control cerró el lote) en Movimientos, registrada por
 * «Control de lotes (REG-TZ-001)». Un lote que la app ya vació en ese FM no se reabre:
 * el control lo cierra cuando Andrés avisa.
 *
 * Clave de planta: si la propiedad de script CLAVE existe, cada llamada debe
 * traer &clave=<CLAVE>; si no, responde { ok:false, clave:true }.
 *
 * Reglas: la validación vive aquí; cada paso es una fila en Movimientos;
 * las excepciones exigen forzar y dejan nota entre corchetes; escrituras
 * bajo LockService; un id repetido se rechaza (reintentar es seguro).
 */

var VERSION = 'V4.2';
var HOJA_ID = '1s8XtSHaJ27FXtrG-vy897btuI73Y5RN66qZWa2aYUJk'; // Bitacora_Fermentadores_2026
var HOJA_ESTADO = 'Fermentadores';
var HOJA_MOVS = 'Movimientos';
var FMS = ['FM01', 'FM02', 'FM03', 'FM04', 'FM05', 'FM06'];
var ZONA = 'America/Costa_Rica';

// Columnas de Fermentadores (1 = A)
var E = { FM: 1, ESTADO: 2, LOTE: 3, PRODUCTO: 4, DESDE: 5, PRESION: 6, F_PRESION: 7,
          TEMP: 8, F_TEMP: 9, PURGA: 10, ULT_MOV: 11, CONFIRMADO: 12, NOTAS: 13, DENS: 14, F_DENS: 15 };
var E_COLS = 15;
// Columnas de Movimientos
var M = { FECHA: 1, FM: 2, ACCION: 3, LOTE: 4, PRODUCTO: 5, PRESION: 6, TEMP: 7,
          NOTA: 8, USUARIO: 9, ANOTADO: 10, ID: 11, DENS: 12 };
var M_COLS = 12;
var DENS_MIN = -3, DENS_MAX = 35; // grados Plato

var USUARIOS = ['Noelia Flores', 'Carolina Castro', 'Andrés De Stefano', 'Claude (funcionario IA)'];
var CARPETA_LOTES = 'Lotes';                       // hermana de la hoja, en 05 - Trazabilidad
var CARPETA_APP = 'App Fermentadores';             // respaldo: App Fermentadores/Registros por lote
var CARPETA_RESPALDO = 'Registros por lote';

var CONTROL_ID = '15hiIvleHuZ40CHRjlLLuKJNZfs1GSv9g';     // REG-TZ-001_Registro_Lotes_2026.xlsx
var CONTROL_NOMBRE = 'REG-TZ-001_Registro_Lotes_2026.xlsx';
var CONTROL_CARPETA = 'Control de Lotes';          // hermana de la hoja, en 05 - Trazabilidad
var CONTROL_HOJA = 'Registro Lotes';
var CONTROL_USUARIO = 'Control de lotes (REG-TZ-001)';
var CERRADO = /envasad|embotellad|vaciad|cerrad|anulad|descartad/i;

var CON_LOTE = 'CON LOTE';
var VACIO = 'VACIO';

function doGet(e) {
  var p = (e && e.parameter) || {};
  var api = String(p.api || 'estado');
  var datos = {};
  try { if (p.datos) datos = JSON.parse(p.datos); }
  catch (err) { return json_({ ok: false, motivo: 'Datos mal formados.' }); }
  var clave = PropertiesService.getScriptProperties().getProperty('CLAVE');
  if (clave && String(p.clave || '') !== clave) return json_({ ok: false, clave: true, motivo: 'Clave de planta incorrecta.' });
  try {
    switch (api) {
      case 'estado':    var ctl = sincronizar_(); return json_({ ok: true, estado: leerEstado_(), servidor: VERSION, control: ctl });
      case 'historial': return json_({ ok: true, movimientos: historial_(datos) });
      case 'lectura':   return json_(escribir_(datos, lectura_));
      case 'purga':     return json_(escribir_(datos, purga_));
      case 'lote':      return json_(rechazo_('Los lotes no se abren en la app: se leen del control de lotes (REG-TZ-001). Avisa a Andrés.'));
      case 'vaciar':    return json_(escribir_(datos, vaciar_));
      default:          return json_({ ok: false, motivo: 'Función desconocida: ' + api });
    }
  } catch (err) {
    return json_({ ok: false, motivo: 'Error del servidor: ' + (err && err.message ? err.message : err) });
  }
}

function json_(o) {
  return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);
}

// ---------- lectura de la hoja ----------

function hoja_(nombre) {
  var h = SpreadsheetApp.openById(HOJA_ID).getSheetByName(nombre);
  if (!h) throw new Error('Falta la pestaña ' + nombre);
  return h;
}

function texto_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, ZONA, 'yyyy-MM-dd HH:mm');
  return v === null || v === undefined ? '' : String(v);
}

function leerEstado_() {
  var h = hoja_(HOJA_ESTADO);
  var n = Math.max(h.getLastRow() - 1, 0);
  var vals = n ? h.getRange(2, 1, n, E_COLS).getValues() : [];
  var porFm = {};
  vals.forEach(function (r, i) { porFm[texto_(r[0])] = { fila: i + 2, r: r }; });
  return FMS.map(function (fm) {
    var o = porFm[fm];
    var r = o ? o.r : [];
    var num = function (v) { return v === '' || v === null || v === undefined ? null : Number(v); };
    return {
      fm: fm,
      estado: texto_(r[E.ESTADO - 1]) || VACIO,
      lote: texto_(r[E.LOTE - 1]),
      producto: texto_(r[E.PRODUCTO - 1]),
      desde: texto_(r[E.DESDE - 1]),
      presion: num(r[E.PRESION - 1]),
      fechaPresion: texto_(r[E.F_PRESION - 1]),
      temperatura: num(r[E.TEMP - 1]),
      fechaTemperatura: texto_(r[E.F_TEMP - 1]),
      densidad: num(r[E.DENS - 1]),
      fechaDensidad: texto_(r[E.F_DENS - 1]),
      purga: texto_(r[E.PURGA - 1]),
      ultimoMovimiento: texto_(r[E.ULT_MOV - 1]),
      confirmado: texto_(r[E.CONFIRMADO - 1]) === 'SI',
      notas: texto_(r[E.NOTAS - 1]),
      _fila: o ? o.fila : 0
    };
  });
}

// ---------- control de lotes (REG-TZ-001) ----------

/** Filas del control de lotes: [{lote, fecha 'AAAA-MM-DD', estilo, marca, nombre, fermentador, estatus}]. */
function leerControl_() {
  var f = archivoControl_();
  var cache = CacheService.getScriptCache(), clave = 'ctl_' + f.getId() + '_' + f.getLastUpdated().getTime();
  var hit = cache.get(clave);
  if (hit) return JSON.parse(hit);
  var filas = filasXlsx_(f.getBlob(), CONTROL_HOJA);
  var cab = -1;
  for (var i = 0; i < filas.length && cab < 0; i++) if (String(filas[i][0] || '').trim() === 'Nº Lote') cab = i;
  if (cab < 0) throw new Error('El control de lotes no tiene la columna «Nº Lote».');
  var col = {};
  filas[cab].forEach(function (t, j) { col[String(t || '').trim()] = j; });
  var c = function (r, n) { return col[n] === undefined ? '' : String(r[col[n]] === undefined ? '' : r[col[n]]).trim(); };
  var out = [];
  filas.slice(cab + 1).forEach(function (r) {
    var lote = c(r, 'Nº Lote').toUpperCase();
    if (!/^L\d{7}$/.test(lote)) return;
    out.push({ lote: lote, fecha: fechaSerial_(c(r, 'Fecha Producción')), estilo: c(r, 'Estilo'), marca: c(r, 'Marca'),
               nombre: c(r, 'Nombre Comercial'), fermentador: c(r, 'Fermentador').toUpperCase(), estatus: c(r, 'Estatus') });
  });
  try { cache.put(clave, JSON.stringify(out), 21600); } catch (e) { /* más de 100 KB: sin caché */ }
  return out;
}

function archivoControl_() {
  try { var f = DriveApp.getFileById(CONTROL_ID); if (!f.isTrashed()) return f; } catch (e) { /* buscar por nombre */ }
  var padres = DriveApp.getFileById(HOJA_ID).getParents();
  if (padres.hasNext()) {
    var cs = padres.next().getFoldersByName(CONTROL_CARPETA);
    if (cs.hasNext()) { var it = cs.next().getFilesByName(CONTROL_NOMBRE); if (it.hasNext()) return it.next(); }
  }
  throw new Error('No encuentro ' + CONTROL_NOMBRE + ' en 05 - Trazabilidad/' + CONTROL_CARPETA + '.');
}

/** Número de serie de Excel o texto de fecha → 'AAAA-MM-DD' ('' si no se entiende). */
function fechaSerial_(v) {
  if (/^\d+(\.\d+)?$/.test(v)) {
    var d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(v)) * 864e5);
    return d.getUTCFullYear() + '-' + ('0' + (d.getUTCMonth() + 1)).slice(-2) + '-' + ('0' + d.getUTCDate()).slice(-2);
  }
  var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v);
  return m ? m[0] : '';
}

/** Valores de una hoja de un .xlsx (texto; números y fechas como número), sin convertir el archivo.
 *  Lee el XML con expresiones regulares: XmlService tarda más de un minuto con las ~12 000 celdas del REG-TZ-001. */
function filasXlsx_(blob, nombreHoja) {
  blob.setContentType('application/zip');
  var partes = {};
  Utilities.unzip(blob).forEach(function (b) { partes[b.getName()] = b; });
  var txt = function (n) { if (!partes[n]) throw new Error('El .xlsx no tiene ' + n); return partes[n].getDataAsString('UTF-8'); };
  var attr = function (tag, n) { var m = new RegExp('(?:^|\\s)' + n + '="([^"]*)"').exec(tag); return m ? xmlTexto_(m[1]) : null; };
  var rid = null, m, re = /<sheet\b([^>]*)\/?>/g, wb = txt('xl/workbook.xml');
  while ((m = re.exec(wb))) if (attr(m[1], 'name') === nombreHoja) rid = attr(m[1], 'r:id');
  if (!rid) throw new Error('El control de lotes no tiene la hoja «' + nombreHoja + '».');
  var ruta = null, rels = txt('xl/_rels/workbook.xml.rels');
  re = /<Relationship\b([^>]*)\/?>/g;
  while ((m = re.exec(rels))) if (attr(m[1], 'Id') === rid) ruta = attr(m[1], 'Target');
  ruta = ruta.charAt(0) === '/' ? ruta.slice(1) : 'xl/' + ruta;
  var textos = [];
  if (partes['xl/sharedStrings.xml']) {
    re = /<si>([\s\S]*?)<\/si>/g; var ss = txt('xl/sharedStrings.xml');
    while ((m = re.exec(ss))) textos.push(textoT_(m[1].replace(/<rPh\b[\s\S]*?<\/rPh>/g, '')));
  }
  var filas = [], hoja = txt(ruta), reF = /<row\b([^>]*)>([\s\S]*?)<\/row>/g, reC = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g, f, c;
  while ((f = reF.exec(hoja))) {
    var fila = [];
    reC.lastIndex = 0;
    while ((c = reC.exec(f[2]))) {
      var ref = (attr(c[1], 'r') || '').replace(/\d+$/, ''), j = 0;
      for (var k = 0; k < ref.length; k++) j = j * 26 + ref.charCodeAt(k) - 64;
      var t = attr(c[1], 't') || '', cuerpo = c[2] || '', v = /<v>([\s\S]*?)<\/v>/.exec(cuerpo), val = '';
      if (t === 's') val = v ? textos[Number(v[1])] : '';
      else if (t === 'inlineStr') val = textoT_(cuerpo);
      else val = v ? xmlTexto_(v[1]) : '';
      if (j) fila[j - 1] = val;
    }
    filas[Number(attr(f[1], 'r')) - 1] = fila;
  }
  for (var i = 0; i < filas.length; i++) if (!filas[i]) filas[i] = [];
  return filas;
}

function textoT_(x) {
  var out = '', m, re = /<t\b[^>]*>([\s\S]*?)<\/t>|<t\b[^>]*\/>/g;
  while ((m = re.exec(x))) out += xmlTexto_(m[1] || '');
  return out;
}

function xmlTexto_(s) {
  return String(s).replace(/&(#x[0-9a-fA-F]+|#\d+|lt|gt|amp|quot|apos);/g, function (_, e) {
    if (e.charAt(0) === '#') return String.fromCharCode(e.charAt(1) === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
    return { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" }[e];
  });
}

function productoControl_(x) {
  var p = x.nombre || '';
  if (x.estilo && p.toLowerCase().indexOf(x.estilo.toLowerCase()) < 0) p += (p ? ' ' : '') + x.estilo;
  if (x.marca && x.marca !== 'El Viaje' && p.indexOf(x.marca) < 0) p += ' · ' + x.marca;
  return p;
}

/** Qué hay que cambiar en Fermentadores para que siga al control de lotes. Puro: no escribe. */
function planControl_(control, estado, vaciado) {
  var activo = {}, conocido = {};
  control.forEach(function (x) {
    conocido[x.lote] = x;
    var m = /^F[VM]0?([1-6])$/.exec(x.fermentador);
    if (!m || CERRADO.test(x.estatus)) return;
    var fm = 'FM0' + m[1];
    if (!activo[fm] || x.fecha > activo[fm].fecha || (x.fecha === activo[fm].fecha && x.lote > activo[fm].lote)) activo[fm] = x;
  });
  var plan = [];
  estado.forEach(function (s) {
    var c = activo[s.fm], con = s.estado === CON_LOTE;
    if (c) {
      if (con && s.lote === c.lote) return;
      if (vaciado(s.fm, c.lote)) { if (!con) return; }
      else { plan.push({ fm: s.fm, accion: 'LOTE', lote: c.lote, producto: productoControl_(c), fecha: c.fecha, antes: con ? s : null, antesConocido: con && !!conocido[s.lote] }); return; }
    }
    if (con && conocido[s.lote] && CERRADO.test(conocido[s.lote].estatus))
      plan.push({ fm: s.fm, accion: 'VACIADO', lote: s.lote, estatus: conocido[s.lote].estatus });
  });
  return plan;
}

/** vaciado(fm, lote): ¿la app ya vació ese lote en ese FM? Lee Movimientos solo si se pregunta. */
function vaciados_() {
  var out = null;
  return function (fm, lote) { if (!out) out = leerVaciados_(); return !!out[fm + '|' + lote]; };
}

function leerVaciados_() {
  var h = hoja_(HOJA_MOVS), ult = h.getLastRow(), out = {};
  if (ult < 2) return out;
  var desde = Math.max(2, ult - 1999);
  h.getRange(desde, 1, ult - desde + 1, M_COLS).getValues().forEach(function (r) {
    if (texto_(r[M.ACCION - 1]) === 'VACIADO') out[texto_(r[M.FM - 1]) + '|' + texto_(r[M.LOTE - 1])] = true;
  });
  return out;
}

/** Lleva Fermentadores al control de lotes. Nunca lanza: devuelve { ok, cambios | motivo }. */
function sincronizar_(conLock) {
  try {
    var control = leerControl_();
    var plan = planControl_(control, leerEstado_(), vaciados_());
    if (!plan.length) return { ok: true, cambios: 0 };
    var lock = null;
    if (!conLock) { lock = LockService.getScriptLock(); if (!lock.tryLock(20000)) return { ok: false, motivo: 'Hoja ocupada; se sincroniza en la próxima lectura.' }; }
    try {
      plan = planControl_(control, leerEstado_(), vaciados_());
      plan.forEach(aplicarControl_);
      SpreadsheetApp.flush();
    } finally { if (lock) lock.releaseLock(); }
    return { ok: true, cambios: plan.length };
  } catch (e) {
    console.error('sincronizar_: ' + e);
    return { ok: false, motivo: 'No se pudo leer el control de lotes: ' + String(e && e.message || e) };
  }
}

function aplicarControl_(p) {
  var ahora = ahora_();
  var fila = hoja_(HOJA_ESTADO).getRange(leerEstado_().filter(function (x) { return x.fm === p.fm; })[0]._fila, 1, 1, E_COLS);
  var r = fila.getValues()[0], id = 'ctl-' + p.fm + '-' + p.lote + '-' + p.accion.toLowerCase();
  var limpiar = function () {
    r[E.PRESION - 1] = ''; r[E.F_PRESION - 1] = ''; r[E.TEMP - 1] = ''; r[E.F_TEMP - 1] = ''; r[E.PURGA - 1] = '';
    r[E.DENS - 1] = ''; r[E.F_DENS - 1] = '';
  };
  if (p.accion === 'LOTE') {
    var desde = p.fecha ? p.fecha + ' 00:00' : ahora;
    var nota = 'Lote leído del control de lotes (REG-TZ-001); fecha de producción, hora no registrada.';
    if (p.antes) nota = '[LOTE sobre ' + p.antes.lote + ' sin vaciado' + (p.antesConocido ? '' : '; ' + p.antes.lote + ' no figura en el control de lotes') + '] ' + nota;
    hoja_(HOJA_MOVS).appendRow([desde, p.fm, 'LOTE', p.lote, p.producto, '', '', nota, CONTROL_USUARIO, ahora, id, '']);
    r[E.ESTADO - 1] = CON_LOTE; r[E.LOTE - 1] = p.lote; r[E.PRODUCTO - 1] = p.producto; r[E.DESDE - 1] = desde;
    // Lote nuevo: lecturas en blanco. Corrección (el lote que tenía la app no figura en el control): mismo
    // contenido en el tanque, se conservan la última presión, temperatura, densidad y purga.
    if (!p.antes || p.antesConocido) limpiar();
    if (desde > texto_(r[E.ULT_MOV - 1])) r[E.ULT_MOV - 1] = desde;
    r[E.CONFIRMADO - 1] = 'SI';
    fila.setValues([r]);
    if (p.antes && p.antesConocido) exportarLote_(p.fm, p.antes.lote, p.antes.producto, desde);
  } else {
    hoja_(HOJA_MOVS).appendRow([ahora, p.fm, 'VACIADO', p.lote, texto_(r[E.PRODUCTO - 1]), '', '', 'Cerrado en el control de lotes (REG-TZ-001): «' + p.estatus + '». Hora del vaciado no registrada.', CONTROL_USUARIO, ahora, id, '']);
    var prod = texto_(r[E.PRODUCTO - 1]);
    r[E.ESTADO - 1] = VACIO; r[E.LOTE - 1] = ''; r[E.PRODUCTO - 1] = ''; r[E.DESDE - 1] = ahora; limpiar();
    r[E.ULT_MOV - 1] = ahora; r[E.CONFIRMADO - 1] = 'SI';
    fila.setValues([r]);
    exportarLote_(p.fm, p.lote, prod, ahora);
  }
}

function historial_(d) {
  var fm = String(d.fm || '');
  if (FMS.indexOf(fm) < 0) return [];
  var n = Math.min(Math.max(Number(d.n) || 20, 1), 200);
  var h = hoja_(HOJA_MOVS);
  var total = h.getLastRow() - 1;
  if (total < 1) return [];
  var desde = Math.max(2, h.getLastRow() - 1999);
  var vals = h.getRange(desde, 1, h.getLastRow() - desde + 1, M_COLS).getValues();
  var out = [];
  for (var i = vals.length - 1; i >= 0 && out.length < n; i--) {
    var r = vals[i];
    if (texto_(r[M.FM - 1]) !== fm) continue;
    out.push({ fecha: texto_(r[M.FECHA - 1]), accion: texto_(r[M.ACCION - 1]), lote: texto_(r[M.LOTE - 1]),
               presion: r[M.PRESION - 1] === '' ? null : Number(r[M.PRESION - 1]),
               temperatura: r[M.TEMP - 1] === '' ? null : Number(r[M.TEMP - 1]),
               densidad: r[M.DENS - 1] === '' ? null : Number(r[M.DENS - 1]),
               nota: texto_(r[M.NOTA - 1]), usuario: texto_(r[M.USUARIO - 1]) });
  }
  return out;
}

// ---------- validaciones comunes ----------

function fecha_(s) {
  var m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  return { texto: m[0] };
}

function ahora_() { return Utilities.formatDate(new Date(), ZONA, 'yyyy-MM-dd HH:mm'); }

function numero_(v) {
  if (v === null || v === undefined || v === '') return null;
  var n = Number(String(v).replace(',', '.'));
  return isFinite(n) ? n : NaN;
}

function rechazo_(motivo, forzable) { return { ok: false, motivo: motivo, forzable: !!forzable }; }

/** Comprobaciones comunes, bloqueo, escritura y estado nuevo en una sola llamada. */
function escribir_(d, accion) {
  var fm = String(d.fm || '');
  if (FMS.indexOf(fm) < 0) return rechazo_('Fermentador desconocido: ' + fm);
  var f = fecha_(d.fecha);
  if (!f) return rechazo_('La fecha debe ir como AAAA-MM-DD HH:MM.');
  if (f.texto > ahora_() && minutos_(ahora_(), f.texto) > 10) return rechazo_('La fecha y hora está en el futuro.');
  var usuario = String(d.usuario || '').trim();
  if (!usuario) return rechazo_('Falta quién registra.');
  if (USUARIOS.indexOf(usuario) < 0) return rechazo_('Solo registran: ' + USUARIOS.join(', ') + '.');
  var id = String(d.id || '').trim();
  if (!/^[A-Za-z0-9_-]{6,40}$/.test(id)) return rechazo_('Falta el identificador del movimiento.');

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) return rechazo_('La hoja está ocupada. Intenta de nuevo en unos segundos.');
  try {
    if (idUsado_(id)) return { ok: true, repetido: true, estado: leerEstado_() };
    sincronizar_(true);
    var estado = leerEstado_();
    var actual = estado.filter(function (x) { return x.fm === fm; })[0];
    if (!actual._fila) return rechazo_('La pestaña Fermentadores no tiene la fila de ' + fm + '.');
    var res = accion(d, actual, estado, f.texto, usuario);
    if (!res.ok) return res;
    var mov = res.mov; // [fecha, fm, accion, lote, producto, presion, temp, nota]
    hoja_(HOJA_MOVS).appendRow(mov.concat([usuario, ahora_(), id, res.densidad === null || res.densidad === undefined ? '' : res.densidad]));
    var fila = hoja_(HOJA_ESTADO).getRange(actual._fila, 1, 1, E_COLS);
    var r = fila.getValues()[0];
    res.cambios(r);
    if (f.texto >= texto_(r[E.ULT_MOV - 1])) r[E.ULT_MOV - 1] = f.texto;
    r[E.CONFIRMADO - 1] = 'SI';
    fila.setValues([r]);
    SpreadsheetApp.flush();
    var out = { ok: true, estado: leerEstado_() };
    if (res.exportar) out.registro = exportarLote_(res.exportar.fm, res.exportar.lote, res.exportar.producto, f.texto);
    return out;
  } finally {
    lock.releaseLock();
  }
}

function minutos_(a, b) {
  var p = function (s) { var m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})$/.exec(s); return new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]).getTime(); };
  return (p(b) - p(a)) / 60000;
}

function idUsado_(id) {
  var h = hoja_(HOJA_MOVS);
  var ult = h.getLastRow();
  if (ult < 2) return false;
  var desde = Math.max(2, ult - 999);
  var ids = h.getRange(desde, M.ID, ult - desde + 1, 1).getValues();
  for (var i = ids.length - 1; i >= 0; i--) if (String(ids[i][0]) === id) return true;
  return false;
}

function nota_(d, extra) {
  var n = String(d.nota || '').trim();
  return extra ? (extra + (n ? ' ' + n : '')) : n;
}

// ---------- acciones ----------

function lectura_(d, act, estado, fecha, usuario) {
  var p = numero_(d.presion), t = numero_(d.temperatura), g = numero_(d.densidad);
  if (isNaN(p) || isNaN(t) || isNaN(g)) return rechazo_('Presión, temperatura y densidad deben ser números.');
  if (p === null && t === null && g === null) return rechazo_('Anota la presión, la temperatura o la densidad.');
  if (g !== null && (g < DENS_MIN || g > DENS_MAX)) return rechazo_('Densidad fuera de ' + DENS_MIN + ' a ' + DENS_MAX + ' °P: ' + g + '.');
  if (p !== null && (p < 0 || p > 60)) return rechazo_('Presión fuera de 0 a 60 psi: ' + p + '.');
  if (t !== null && (t < -10 || t > 40)) return rechazo_('Temperatura fuera de −10 a 40 °C: ' + t + '.');
  var extra = '';
  if (act.estado !== CON_LOTE) {
    if (!d.forzar) return rechazo_(act.fm + ' figura vacío. ¿Guardar la lectura igual?', true);
    extra = '[LECTURA con ' + act.fm + ' figurando VACIO]';
  }
  if (act.desde && fecha < act.desde && act.estado === CON_LOTE) {
    if (!d.forzar) return rechazo_('La fecha es anterior al inicio del lote (' + act.desde + '). ¿Guardar igual?', true);
    extra = (extra ? extra + ' ' : '') + '[LECTURA anterior al lote]';
  }
  return {
    ok: true,
    mov: [fecha, act.fm, 'LECTURA', act.lote, act.producto, p === null ? '' : p, t === null ? '' : t, nota_(d, extra)],
    densidad: g,
    cambios: function (r) {
      if (g !== null && fecha >= texto_(r[E.F_DENS - 1])) { r[E.DENS - 1] = g; r[E.F_DENS - 1] = fecha; }
      if (p !== null && fecha >= texto_(r[E.F_PRESION - 1])) { r[E.PRESION - 1] = p; r[E.F_PRESION - 1] = fecha; }
      if (t !== null && fecha >= texto_(r[E.F_TEMP - 1])) { r[E.TEMP - 1] = t; r[E.F_TEMP - 1] = fecha; }
    }
  };
}

function purga_(d, act, estado, fecha) {
  var extra = '';
  if (act.estado !== CON_LOTE) {
    if (!d.forzar) return rechazo_(act.fm + ' figura vacío. ¿Registrar la purga igual?', true);
    extra = '[PURGA con ' + act.fm + ' figurando VACIO]';
  }
  return {
    ok: true,
    mov: [fecha, act.fm, 'PURGA DE CONO', act.lote, act.producto, '', '', nota_(d, extra)],
    cambios: function (r) { if (fecha >= texto_(r[E.PURGA - 1])) r[E.PURGA - 1] = fecha; }
  };
}

function vaciar_(d, act, estado, fecha) {
  if (act.estado !== CON_LOTE) return rechazo_(act.fm + ' ya figura vacío.');
  return {
    ok: true,
    mov: [fecha, act.fm, 'VACIADO', act.lote, act.producto, '', '', nota_(d, '')],
    exportar: { fm: act.fm, lote: act.lote, producto: act.producto },
    cambios: function (r) {
      r[E.ESTADO - 1] = VACIO; r[E.LOTE - 1] = ''; r[E.PRODUCTO - 1] = ''; r[E.DESDE - 1] = fecha;
      r[E.PRESION - 1] = ''; r[E.F_PRESION - 1] = ''; r[E.TEMP - 1] = ''; r[E.F_TEMP - 1] = ''; r[E.PURGA - 1] = '';
      r[E.DENS - 1] = ''; r[E.F_DENS - 1] = '';
    }
  };
}

// ---------- registro por lote ----------

/** Hoja con todos los movimientos del lote en el FM, en la carpeta del lote. Nunca lanza. */
function exportarLote_(fm, lote, producto, fecha) {
  try {
    if (!lote) return { ok: false, motivo: 'Sin lote que guardar.' };
    var h = hoja_(HOJA_MOVS), n = h.getLastRow() - 1;
    var vals = n > 0 ? h.getRange(2, 1, n, M_COLS).getValues() : [];
    var filas = vals.filter(function (r) { return texto_(r[M.FM - 1]) === fm && texto_(r[M.LOTE - 1]) === lote; })
      .map(function (r) {
        return [texto_(r[M.FECHA - 1]), texto_(r[M.ACCION - 1]), r[M.PRESION - 1], r[M.TEMP - 1], r[M.DENS - 1],
                texto_(r[M.NOTA - 1]), texto_(r[M.USUARIO - 1]), texto_(r[M.ANOTADO - 1])];
      });
    filas.sort(function (a, b) { return a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0; });
    var nombre = 'REG-FM_' + lote + '_' + fm + '_' + fecha.slice(0, 10);
    var ss = SpreadsheetApp.create(nombre);
    var sh = ss.getSheets()[0];
    sh.setName('Registro');
    var cab = [['Registro del fermentador por lote', '', '', '', '', '', '', ''],
               ['Lote: ' + lote, 'Producto: ' + (producto || ''), 'Fermentador: ' + fm, 'Generado: ' + ahora_(), '', '', '', ''],
               ['', '', '', '', '', '', '', ''],
               ['Fecha y hora', 'Acción', 'Presión (psi)', 'Temperatura (°C)', 'Densidad (°P)', 'Observación', 'Registró', 'Anotado el']];
    sh.getRange(1, 1, cab.length, 8).setValues(cab);
    if (filas.length) sh.getRange(cab.length + 1, 1, filas.length, 8).setValues(filas);
    sh.getRange(1, 1).setFontWeight('bold'); sh.getRange(4, 1, 1, 8).setFontWeight('bold');
    sh.setFrozenRows(4);
    var carpeta = carpetaDelLote_(lote);
    DriveApp.getFileById(ss.getId()).moveTo(carpeta);
    return { ok: true, url: ss.getUrl(), nombre: nombre, carpeta: carpeta.getName(), filas: filas.length };
  } catch (e) {
    console.error('exportarLote_ ' + lote + ': ' + e);
    return { ok: false, motivo: String(e && e.message || e) };
  }
}

/** 05 - Trazabilidad/Lotes/<lote>…; si no está, App Fermentadores/Registros por lote (se crea). */
function carpetaDelLote_(lote) {
  var padres = DriveApp.getFileById(HOJA_ID).getParents();
  var traz = padres.hasNext() ? padres.next() : DriveApp.getRootFolder();
  var it = traz.getFoldersByName(CARPETA_LOTES);
  if (it.hasNext()) {
    var lotes = it.next(), sub = lotes.getFolders();
    while (sub.hasNext()) { var c = sub.next(); if (c.getName().indexOf(lote) === 0) return c; }
  }
  var appIt = traz.getFoldersByName(CARPETA_APP);
  var app = appIt.hasNext() ? appIt.next() : traz;
  var r = app.getFoldersByName(CARPETA_RESPALDO);
  return r.hasNext() ? r.next() : app.createFolder(CARPETA_RESPALDO);
}

/** Se ejecuta a mano desde el editor: pide a Google los permisos que falten (Drive para el control de lotes y el registro por lote). */
function autorizar() {
  ScriptApp.requireAllScopes(ScriptApp.AuthMode.FULL);
  return DriveApp.getFileById(HOJA_ID).getName();
}

// PAMEX · Planificación de despachos Ciudad Hidalgo → Guatemala.
// La página lee y guarda en Supabase (RLS + funciones pamex.desp_*). El motor corre en /api/planificar
// (Python en Vercel), que no toca la base: recibe tarimas + parámetros y devuelve el plan.
// Reglas del 14/12/2026: se despacha de lunes a sábado; un cupo de plataformas por día para toda la operación
// (meta 15 de prioridades; 20 con la mudanza encendida, ver planificacion_mudanza.js; cada ajuste con causa); tarifas con vigencia; transportista más barato primero.
'use strict';

const P = {
  semana: null,        // '2026-S50'
  dias: [],            // ['2026-12-07', ... sábado]
  tarimas: [],
  cupos: {},           // {fecha: {plataformas, causa}} (solo los días ajustados; el resto usa la meta)
  config: null,        // fila de desp_config vigente
  tarifas: [],         // catálogo desp_tarifa
  transportistas: [],  // desp_transportista
  planes: [],          // desp_plan de la semana
  plan: null,          // plan seleccionado
  filas: [],           // desp_plan_tarima.datos del plan seleccionado
  pedidos: [],         // desp_pedido de la semana
  unidades: [],        // desp_unidad de esos pedidos
  disponibilidad: [],  // desp_disponibilidad de la semana (manda sobre el tope del transportista)
  pesos: {},           // {codigo: kg por caja} según los armados
  catUnidades: [],     // unidades anteriores, para autocompletar
  correo: null,        // última búsqueda en el buzón
  lotes: null,         // v_desp_lote del plan seleccionado (null = no instalado)
  documentos: [],      // desp_documento: OV de GB y OFC por repedido y marca
  mudanza: [],         // lista de mudanza de la semana (aparte de P.tarimas)
  prioridad: null,     // desp_prioridad del plan seleccionado: orden de los camiones en cada día y destino (null = no instalado)
  evento: null,        // último evento visto, para notar cambios hechos fuera de esta pantalla
  novedad: false, leyendo: false,
  cambio: null,        // cambio de la Semana que todavía no se guarda (planificacion_semana.js)
  catalogo: null       // artículos conocidos, para el formulario de imprevisto
};
const DESTINOS = ['HUB', 'TOTO'];
const NOMBRE_DIA = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const DIA_LARGO = ['DOMINGO', 'LUNES', 'MARTES', 'MIÉRCOLES', 'JUEVES', 'VIERNES', 'SÁBADO'];
const PARAM = k => (P.config && P.config.parametros && P.config.parametros[k] !== undefined) ? P.config.parametros[k] : null;
const PESO_MAX = () => Number(PARAM('peso_max_kg') || 23500);
const META = () => {                           // con la mudanza apagada, la meta es el máximo de prioridades (igual que el motor)
  const m = Number(PARAM('plataformas_default') || 20); const x = PARAM('prioridades_max');
  return mudanzaActiva() || x === null ? m : Math.min(m, x);
};

const $ = id => document.getElementById(id);
const esc = Pamex.esc;
const num = (v, d) => (v === null || v === undefined || v === '' || isNaN(Number(v))) ? '' :
  Number(v).toLocaleString('es-GT', { maximumFractionDigits: d === undefined ? 0 : d });
const escribe = () => Pamex.rol === 'operador' || esAdmin();
const esAdmin = () => Pamex.rol === 'admin';

// ---------------------------------------------------------------- fechas
function lunesIso(anio, semana) {
  const s = new Date(Date.UTC(anio, 0, 4));
  const dia = s.getUTCDay() || 7;
  s.setUTCDate(s.getUTCDate() - dia + 1 + (semana - 1) * 7);
  return s;
}
function iso(d) { return d.toISOString().slice(0, 10); }
function hoyIso() { const h = new Date(); return iso(new Date(h - h.getTimezoneOffset() * 6e4)); }
function diasDeSemana(valorWeek) {           // '2026-W50' → lunes a sábado (regla 16)
  const m = /^(\d{4})-W(\d{2})$/.exec(valorWeek || '');
  if (!m) return [];
  const l = lunesIso(+m[1], +m[2]);
  return [0, 1, 2, 3, 4, 5].map(i => { const d = new Date(l); d.setUTCDate(l.getUTCDate() + i); return iso(d); });
}
function semanaActual() { return semanaIso(new Date(hoyIso() + 'T12:00:00Z')); }
function semanaIso(x) {
  const d = new Date(Date.UTC(x.getUTCFullYear(), x.getUTCMonth(), x.getUTCDate()));
  const dn = d.getUTCDay() || 7; d.setUTCDate(d.getUTCDate() + 4 - dn);
  const a = d.getUTCFullYear(); const w = Math.ceil(((d - Date.UTC(a, 0, 1)) / 864e5 + 1) / 7);
  return a + '-W' + String(w).padStart(2, '0');
}
function etiquetaDia(f) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f)) return f;
  const d = new Date(f + 'T12:00:00Z');
  return NOMBRE_DIA[d.getUTCDay()] + ' ' + f.slice(8, 10) + '/' + f.slice(5, 7);
}
function diasHasta(f) { return Math.round((new Date(f + 'T12:00:00Z') - new Date(hoyIso() + 'T12:00:00Z')) / 864e5); }
// "GT 23-11" → fecha del corte (para cajas sin inventario)
function cortes(tarimas) {
  const out = {}; const fin = P.dias[P.dias.length - 1]; const anio = +fin.slice(0, 4);
  tarimas.forEach(t => {
    const m = /(\d{1,2})-(\d{1,2})\s*$/.exec(t.referencia || '');
    if (!m || (t.tipo && t.tipo !== 'REPEDIDO')) return;
    let f = anio + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
    if (f > fin) f = (anio - 1) + f.slice(4);
    out[t.referencia] = f;
  });
  return out;
}
function lunesSiguiente() {
  const d = new Date(P.dias[0] + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 7); return iso(d);
}
function cupoDe(f) { return P.cupos[f] ? Number(P.cupos[f].plataformas) : META(); }
function cupoTotal() { const o = {}; P.dias.forEach(f => { o[f] = cupoDe(f); }); return o; }
function cupoPlan(f) {                         // cupo con el que corrió el plan seleccionado
  const dia = ((P.plan && P.plan.kpis) || {}).por_dia; if (dia && dia[f]) return dia[f].cupo;
  const c = P.plan && P.plan.cupos;
  if (c && c.total) return c.total[f];
  if (c) return Object.values(c).reduce((s, x) => s + (Number((x || {})[f]) || 0), 0) || undefined;
  return undefined;
}

// ---------------------------------------------------------------- datos
async function todo(consulta) {                // PostgREST devuelve máx. 1000 filas por llamada
  const out = [];
  for (let i = 0; ; i += 1000) {
    const { data, error } = await consulta().range(i, i + 999);
    if (error) throw error;
    out.push(...data);
    if (data.length < 1000) return out;
  }
}

async function cargarSemana() {
  P.semana = $('semana').value.replace('-W', '-S');
  P.dias = diasDeSemana($('semana').value);
  if (!P.dias.length) return;
  pintarCabezaSemana();
  const ini = P.dias[0], fin = P.dias[P.dias.length - 1];
  const antes = P.plan && P.plan.semana === P.semana ? P.plan : null;
  P.leyendo = true;
  try {
    const [tar, cup, cfg, pl, trf, trs, ped, dis, pes] = await Promise.all([
      todo(() => sb.from('desp_tarima').select('*').eq('semana', P.semana).order('disponible').order('tarima_id')),
      sb.from('desp_cupo').select('*').gte('fecha', ini).lte('fecha', fin),
      sb.from('desp_config').select('*').order('id', { ascending: false }).limit(1),
      sb.from('desp_plan').select('*').eq('semana', P.semana).order('version', { ascending: false }),
      sb.from('desp_tarifa').select('*').order('concepto').order('vigente_desde', { ascending: false }),
      sb.from('desp_transportista').select('*').order('nombre'),
      sb.from('desp_pedido').select('*').gte('fecha', ini).lte('fecha', fin).order('fecha').order('destino').order('transportista'),
      sb.from('desp_disponibilidad').select('*').gte('fecha', ini).lte('fecha', fin),
      todo(() => sb.from('desp_peso').select('codigo,kg_caja').order('codigo'))
    ]);
    for (const r of [cup, cfg, pl, trf, trs, ped, dis]) if (r.error) throw r.error;
    P.tarimas = tar.filter(t => t.tipo !== 'MUDANZA'); P.mudanza = tar.filter(t => t.tipo === 'MUDANZA'); P.catalogo = null;
    P.cupos = {}; cup.data.forEach(c => { P.cupos[c.fecha] = c; });
    P.config = cfg.data[0] || null;
    P.planes = pl.data;
    P.tarifas = trf.data;
    P.transportistas = trs.data;
    P.pedidos = ped.data;
    P.disponibilidad = dis.data;
    P.pesos = {}; pes.forEach(p => { P.pesos[p.codigo] = Number(p.kg_caja); });
    try { await cargarSalidas(); } catch (e) { Pamex.aviso(Pamex.error(e), 'error'); }
    await Promise.all([cargarUnidades(), cargarBuzon()]);
    pintarVersiones(); pintarConfig();
    // se queda en el plan que se estaba viendo; si era el del motor y se volvió a correr, en su versión nueva
    const mismo = antes && (P.planes.find(p => p.id === antes.id) || (antes.escenario && P.planes.find(p => p.escenario && p.estado === 'borrador')));
    const elegido = mismo || P.planes.find(p => p.estado === 'confirmado') || P.planes.find(p => p.estado === 'borrador' && (!p.escenario || p.escenario === 'base')) || P.planes[0];
    await elegirPlan(elegido ? elegido.id : null);
    await cargarBitacora();
  } catch (e) { Pamex.aviso(Pamex.error(e), 'error'); }
  finally { P.leyendo = false; }
}

async function cargarUnidades() {
  const ids = P.pedidos.map(p => p.id);
  if (!ids.length) { P.unidades = []; return; }
  const { data, error } = await sb.from('desp_unidad').select('*').in('pedido_id', ids).order('camion');
  if (error) throw error;
  P.unidades = data;
}

// ---------------------------------------------------------------- plan
function pintarVersiones() {                       // nombre corto; la fecha y el origen, al pasar el ratón
  const s = $('version');
  s.innerHTML = P.planes.length ? P.planes.map(p => '<option value="' + p.id + '" title="' + esc('Corrido el ' + Pamex.fecha(p.creado_en) +
    (p.origen_id ? ' · sale de la v' + ((P.planes.find(x => x.id === p.origen_id) || {}).version || '?') : '')) + '">v' + p.version + ' · ' +
    esc(p.escenario ? 'motor' : 'manual') + ' · ' + esc(p.estado) + '</option>').join('') : '<option value="">Sin planes</option>';
}

async function elegirPlan(id) {
  P.plan = P.planes.find(p => p.id === Number(id)) || null;
  P.filas = [];
  if (P.plan) {
    $('version').value = P.plan.id;
    try {
      const rows = await todo(() => sb.from('desp_plan_tarima').select('datos').eq('plan_id', P.plan.id));
      P.filas = rows.map(r => r.datos);
    } catch (e) { Pamex.aviso(Pamex.error(e), 'error'); }
  }
  limpiarSemana();
  await cargarPrioridad();
  try { await cargarLotes(); } catch (e) { P.lotes = null; Pamex.aviso(Pamex.error(e), 'error'); }
  pintarMudanza();
  pintarPlan();
  pintarLotes();
  pintarFlota();
}

function camionesDe(filas) {
  const m = new Map();
  filas.forEach(t => {
    if (t.camion_plan === null || t.camion_plan === undefined || !/^\d{4}-/.test(t.fecha_plan)) return;
    const k = t.fecha_plan + '|' + t.destino + '|' + t.camion_plan;
    if (!m.has(k)) m.set(k, { fecha: t.fecha_plan, destino: t.destino, n: Number(t.camion_plan), tarimas: [], kg: 0, marcas: new Set(), clases: {}, atr: 0, transportista: t.transportista || null });
    const c = m.get(k); c.tarimas.push(t); c.kg += Number(t.peso_bruto) || 0; c.marcas.add(t.proveedor);
    c.clases[t.clase] = (c.clases[t.clase] || 0) + 1; if (t.atrasado) c.atr++;
  });
  return [...m.values()];
}
function unidadDe(fecha, destino, n) {
  const ped = P.pedidos.filter(p => p.fecha === fecha && p.destino === destino).map(p => p.id);
  return P.unidades.find(u => ped.indexOf(u.pedido_id) >= 0 && Number(u.camion) === n) || null;
}

function tablaTarimas(ts, conFecha) {
  return '<div class="tabla-envoltura"><table class="tabla"><thead><tr>' + (conFecha ? '<th>Estado</th><th>Destino</th>' : '') +
    '<th>Tarima</th><th>Clase</th><th>Código</th><th>Descripción</th><th>Marca</th><th>OV</th><th class="n">Cajas</th><th class="n">Kg</th><th>Corte</th><th>Movido</th></tr></thead><tbody>' +
    ts.map(t => '<tr>' + (conFecha ? '<td>' + esc(t.fecha_plan) + '</td><td>' + esc(t.destino) + '</td>' : '') +
      '<td>' + esc(t.tarima_id) + '</td><td><span class="chip clase-' + esc(t.clase) + '">' + esc(t.clase) + '</span>' + (t.atrasado ? ' <span class="chip clase-ATRASO">7+ días</span>' : '') +
      '</td><td>' + esc(t.codigo) + '</td><td>' + esc(t.descripcion) + '</td><td>' + esc(t.proveedor) + '</td><td>' + esc(t.ov) + '</td><td class="n">' + num(t.cajas) +
      '</td><td class="n">' + num(t.peso_bruto) + '</td><td>' + esc(t.referencia) + '</td><td>' + esc(t.movido || '') + '</td></tr>').join('') +
    '</tbody></table></div>';
}

// ---------------------------------------------------------------- motor
async function api(cuerpo) {
  const s = await Pamex.sesion();
  if (!s) { window.location.replace('index.html'); throw new Error('Sin sesión'); }
  const r = await fetch('/api/planificar', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + s.access_token },
    body: JSON.stringify(cuerpo)
  });
  let datos = null;
  try { datos = await r.json(); } catch (e) { /* respuesta no JSON */ }
  if (!r.ok) throw new Error((datos && datos.error) || ('El motor respondió ' + r.status + '.'));
  return datos;
}

function tarimaMotor(t) {
  const o = {};
  ['tarima_id', 'codigo', 'descripcion', 'proveedor', 'ov', 'cajas', 'm2', 'peso_bruto', 'destino', 'tipo', 'referencia',
    'disponible', 'fecha_compromiso', 'familia', 'adu', 'meses', 'disp', 'crit', 'urgente', 'ofc', 'pais'].forEach(c => { if (t[c] !== undefined && t[c] !== null) o[c] = t[c]; });
  return o;
}
function tarifasMotor() {
  return P.tarifas.map(t => ({ id: t.id, concepto: t.concepto, destino: t.destino, transportista: t.transportista, proveedor: t.proveedor,
    monto: Number(t.monto), moneda: t.moneda, activo: t.activo, vigente_desde: t.vigente_desde, vigente_hasta: t.vigente_hasta }));
}
function transportistasMotor() {
  return P.transportistas.filter(t => t.activo).map(t => ({ nombre: t.nombre, destinos: t.destinos || [], tope_dia: t.tope_dia, activo: true }));
}

async function recargarPlanes(id) {
  const { data, error } = await sb.from('desp_plan').select('*').eq('semana', P.semana).order('version', { ascending: false });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  P.planes = data; pintarVersiones(); await elegirPlan(id); cargarBitacora();
}

// ---------------------------------------------------------------- tarimas (carga por CSV: booking, directas)
const COLS_TARIMA = ['tarima_id', 'codigo', 'descripcion', 'proveedor', 'ov', 'cajas', 'm2', 'peso_bruto', 'destino', 'tipo',
  'referencia', 'disponible', 'fecha_compromiso', 'familia', 'adu', 'meses', 'disp', 'crit', 'urgente', 'ofc', 'pais'];
const NUM_TARIMA = ['cajas', 'm2', 'peso_bruto', 'adu', 'meses', 'disp', 'crit', 'urgente'];

function parsearCsv(texto) {
  texto = texto.replace(/^﻿/, '');
  const prim = texto.split(/\r?\n/)[0] || '';
  const sep = (prim.match(/;/g) || []).length >= (prim.match(/,/g) || []).length ? ';' : ',';
  const filas = []; let fila = [], campo = '', comillas = false;
  for (let i = 0; i < texto.length; i++) {
    const c = texto[i];
    if (comillas) {
      if (c === '"' && texto[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') comillas = false;
      else campo += c;
    } else if (c === '"') comillas = true;
    else if (c === sep) { fila.push(campo); campo = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && texto[i + 1] === '\n') i++;
      fila.push(campo); campo = '';
      if (fila.some(v => v.trim() !== '')) filas.push(fila);
      fila = [];
    } else campo += c;
  }
  fila.push(campo); if (fila.some(v => v.trim() !== '')) filas.push(fila);
  if (filas.length < 2) throw new Error('El archivo no tiene filas de datos.');
  const enc = filas[0].map(h => h.trim().toLowerCase());
  return filas.slice(1).map(f => { const o = {}; enc.forEach((h, i) => { o[h] = (f[i] || '').trim(); }); return o; });
}

function aNumero(v) {
  if (v === '' || v === undefined || v === null) return null;
  let s = String(v).replace(/\s/g, '');
  const p = s.lastIndexOf('.'), c = s.lastIndexOf(',');
  if (p >= 0 && c >= 0) s = c > p ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');   // 1.234,5 · 1,234.5
  else if (c >= 0) {
    // Guatemala: la coma es de miles (2,017). Solo se toma como decimal si no deja 3 dígitos (1251,28).
    s = (s.indexOf(',') !== c || /,\d{3}$/.test(s)) ? s.replace(/,/g, '') : s.replace(',', '.');
  } else if (p >= 0 && s.indexOf('.') !== p) s = s.replace(/\./g, '');                             // 1.234.567
  const n = Number(s); return isNaN(n) ? NaN : n;
}
function aFecha(v) {
  if (!v) return null;
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(v); if (m) return m[0];
  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(v);                  // dd/mm/aaaa
  if (m) return m[3] + '-' + m[2].padStart(2, '0') + '-' + m[1].padStart(2, '0');
  return 'X';
}

function normalizarTarimas(filas) {
  const faltan = ['tarima_id', 'codigo', 'proveedor', 'peso_bruto', 'destino', 'disponible'].filter(c => !(c in filas[0]));
  if (faltan.length) throw new Error('Faltan columnas: ' + faltan.join(', '));
  const errores = []; const vistos = new Set();
  const out = filas.map((f, i) => {
    const t = {}; const n = i + 2;
    COLS_TARIMA.forEach(c => { if (f[c] !== undefined && f[c] !== '') t[c] = f[c]; });
    NUM_TARIMA.forEach(c => { if (t[c] !== undefined) { t[c] = aNumero(t[c]); if (isNaN(t[c])) errores.push('Fila ' + n + ': ' + c + ' no es número'); } });
    ['disponible', 'fecha_compromiso'].forEach(c => { if (t[c]) { t[c] = aFecha(t[c]); if (t[c] === 'X') errores.push('Fila ' + n + ': ' + c + ' no es fecha (AAAA-MM-DD)'); } });
    t.tipo = (t.tipo || 'REPEDIDO').toUpperCase(); t.destino = (t.destino || '').toUpperCase(); t.proveedor = (t.proveedor || '').toUpperCase();
    if (t.codigo && /^\d{1,6}$/.test(t.codigo)) t.codigo = t.codigo.padStart(6, '0');
    ['tarima_id', 'codigo', 'proveedor', 'destino', 'disponible'].forEach(c => { if (!t[c]) errores.push('Fila ' + n + ': falta ' + c); });
    if (!(t.peso_bruto > 0)) errores.push('Fila ' + n + ': peso_bruto debe ser mayor que cero');
    if (['REPEDIDO', 'BOOKING', 'DIRECTA', 'MUDANZA'].indexOf(t.tipo) < 0) errores.push('Fila ' + n + ': tipo ' + t.tipo + ' no válido');
    if (t.tipo === 'DIRECTA' && !t.fecha_compromiso) errores.push('Fila ' + n + ': la entrega directa necesita fecha_compromiso');
    if (t.urgente !== undefined && t.urgente !== null && t.urgente !== 0 && t.urgente !== 1) errores.push('Fila ' + n + ': urgente debe ser 0 o 1');
    if (vistos.has(t.tarima_id)) errores.push('Fila ' + n + ': tarima_id repetido ' + t.tarima_id);
    vistos.add(t.tarima_id);
    return t;
  });
  if (errores.length) throw new Error(errores.slice(0, 8).join(' · ') + (errores.length > 8 ? ' · y ' + (errores.length - 8) + ' más' : ''));
  return out;
}

async function leerArchivoTarimas(ev) {
  const f = ev.target.files[0]; if (!f) return;
  const prev = $('tarimas-previa');
  try {
    const filas = normalizarTarimas(parsearCsv(await f.text()));
    if (filas.some(t => t.tipo === 'MUDANZA')) throw new Error('El archivo trae tarimas de mudanza: esa lista se carga aparte.');
    const por = {}; filas.forEach(t => { const k = t.destino + ' · ' + t.tipo; por[k] = (por[k] || 0) + 1; });
    prev.hidden = false;
    prev.innerHTML = '<h3>' + esc(f.name) + ': ' + filas.length + ' tarimas, ' + num(filas.reduce((s, t) => s + t.peso_bruto, 0)) + ' kg</h3>' +
      '<p>' + Object.entries(por).map(([k, v]) => esc(k) + ': ' + v).join(' · ') + '</p>' +
      (P.tarimas.length ? '<p class="mal">Reemplaza las ' + P.tarimas.length + ' tarimas que ya hay en ' + esc(P.semana) + '.</p>' : '') +
      '<button class="btn btn-primario" id="btn-subir-tarimas">Cargar en ' + esc(P.semana) + '</button>';
    $('btn-subir-tarimas').onclick = async () => {
      $('btn-subir-tarimas').disabled = true;
      const { data, error } = await sb.rpc('desp_cargar_tarimas', { p_semana: P.semana, p_filas: filas, p_fuente: null });
      if (error) { Pamex.aviso(Pamex.error(error), 'error'); $('btn-subir-tarimas').disabled = false; return; }
      prev.hidden = true; ev.target.value = ''; EN.correr = true;
      await cargarSemana(); avisarEntradas(cuantos(data, 'tarima cargada', 'tarimas cargadas') + ' en la ' + enSemana() + '.');
    };
  } catch (e) { prev.hidden = false; prev.innerHTML = '<p class="mal">' + esc(e.message) + '</p>'; }
}

function plantillaTarimas() {
  descargar('PlantillaTarimas.csv', COLS_TARIMA.join(';') + '\r\n');
}

// ---------------------------------------------------------------- flota
// El pedido real es el correo del VOBO (la hoja de ruta): aquí solo quedan las unidades que confirma el transportista, que se capturan
// desde cada hoja. La fila de desp_pedido se crea sola al capturar la primera unidad (sin estados que mantener a mano).
function asunto(x, n) {
  const d = new Date(x.fecha + 'T12:00:00Z');
  return n + ' ' + (x.transportista || '?') + ' ' + x.destino + ' ' + DIA_LARGO[d.getUTCDay()] + ' ' + x.fecha.slice(8, 10) + '-' + x.fecha.slice(5, 7);
}
function pintarFlota() {
  pintarEntradas();
  if (typeof pintarHojasRuta === 'function') pintarHojasRuta();
}
async function guardarPedido(filas, aviso) {
  if (!filas.length) { Pamex.aviso('No hay cambios que guardar.', 'error'); return false; }
  const { error } = await sb.rpc('desp_guardar_pedido', { p_semana: P.semana, p_plan_id: P.plan ? P.plan.id : null, p_filas: filas });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return false; }
  if (aviso) Pamex.aviso(aviso, 'ok');
  await recargarFlota();
  return true;
}
async function recargarFlota() {
  const { data, error } = await sb.from('desp_pedido').select('*').gte('fecha', P.dias[0]).lte('fecha', P.dias[P.dias.length - 1])
    .order('fecha').order('destino').order('transportista');
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  P.pedidos = data;
  try { await cargarUnidades(); } catch (e) { Pamex.aviso(Pamex.error(e), 'error'); }
  pintarFlota(); pintarPlan(); cargarBitacora();
}
// Unidades de una hoja de ruta: si todavía no hay fila de pedido para ese día, destino y transportista, se crea con sus camiones
async function unidadesDeHoja(h) {
  const busca = () => P.pedidos.find(p => p.fecha === h.fecha && p.destino === h.destino && p.transportista === h.transportista);
  let ped = busca();
  if (!ped) {
    if (!escribe()) { Pamex.aviso('Esta hoja de ruta no tiene unidades confirmadas.', 'ok'); return; }
    if (!await guardarPedido([{ fecha: h.fecha, destino: h.destino, transportista: h.transportista, camiones: Math.max(1, h.cuadros.length) }], '')) return;
    ped = busca(); if (!ped) return;
  } else if (escribe() && h.cuadros.length && ped.camiones !== h.cuadros.length && !h.fuera) {
    await guardarPedido([{ fecha: h.fecha, destino: h.destino, transportista: h.transportista, camiones: h.cuadros.length }], ''); ped = busca() || ped;
  }
  abrirUnidades({ fecha: h.fecha, destino: h.destino, transportista: h.transportista, pedido: ped });
}

// unidades confirmadas por el transportista
let FLOTA_SEL = null;
function abrirUnidades(x) {
  FLOTA_SEL = x;
  $('uni-titulo').textContent = asunto(x, x.pedido.camiones);
  $('uni-sub').textContent = 'Datos que el transportista confirma por cada unidad (respuesta al correo del armado). Cada unidad se liga a un camión del plan.';
  pintarUnidades(); limpiarUnidad(); $('uni-previa').hidden = true; $('uni-texto').value = '';
  $('dlg-unidades').showModal();
}
function camionesDisponibles(x) {
  return camionesDe(P.filas).filter(c => c.fecha === x.fecha && c.destino === x.destino).sort((a, b) =>
    ((b.transportista === x.transportista) - (a.transportista === x.transportista)) || a.n - b.n);
}
function pintarUnidades() {
  const x = FLOTA_SEL; const us = P.unidades.filter(u => u.pedido_id === x.pedido.id);
  $('uni-lista').innerHTML = us.length ? us.map(u => '<tr><td>' + (u.camion ? '#' + esc(nCam(u.camion)) : '—') + '</td><td>' + esc(u.piloto || '') + '</td><td>' + esc(u.licencia || '') +
    '</td><td>' + esc(u.cabezal || '') + '</td><td>' + esc(u.plataforma || '') + '</td><td>' + esc(u.pies || '') + '</td><td>' + esc(u.caat || '') + '</td><td>' + esc(u.economico || '') +
    '</td><td>' + esc(u.nota || '') + '</td><td>' + (escribe() ? '<button class="btn btn-sutil" data-ed="' + u.id + '">Editar</button> <button class="btn btn-sutil" data-bo="' + u.id + '">Quitar</button>' : '') + '</td></tr>').join('')
    : '<tr><td colspan="10" class="vacio">Sin unidades confirmadas.</td></tr>';
  $('uni-lista').querySelectorAll('[data-ed]').forEach(b => b.addEventListener('click', () => editarUnidad(Number(b.dataset.ed))));
  $('uni-lista').querySelectorAll('[data-bo]').forEach(b => b.addEventListener('click', () => borrarUnidad(Number(b.dataset.bo))));
  const usados = us.map(u => Number(u.camion));
  $('uni-camion').innerHTML = '<option value="">Sin ligar</option>' + camionesDisponibles(x).map(c => '<option value="' + c.n + '">#' + nCam(c.n) + ' · ' +
    esc([...c.marcas].join('+')) + ' · ' + num(c.kg) + ' kg' + (c.transportista && c.transportista !== x.transportista ? ' · plan: ' + esc(c.transportista) : '') +
    (usados.indexOf(c.n) >= 0 ? ' · ya ligado' : '') + '</option>').join('');
  $('uni-cuenta').textContent = us.length + ' de ' + x.pedido.camiones + ' unidades';
  $('btn-uni-guardar').disabled = !escribe();
}
const CAMPOS_UNIDAD = ['piloto', 'licencia', 'cabezal', 'plataforma', 'pies', 'caat', 'economico', 'nota'];
function limpiarUnidad() { $('uni-id').value = ''; $('uni-camion').value = ''; CAMPOS_UNIDAD.forEach(c => { $('uni-' + c).value = ''; }); }
function editarUnidad(id) {
  const u = P.unidades.find(x => x.id === id); if (!u) return;
  $('uni-id').value = u.id; $('uni-camion').value = u.camion || ''; CAMPOS_UNIDAD.forEach(c => { $('uni-' + c).value = u[c] || ''; });
}
async function guardarUnidad() {
  const p = { id: $('uni-id').value || null, pedido_id: FLOTA_SEL.pedido.id, camion: $('uni-camion').value || null };
  CAMPOS_UNIDAD.forEach(c => { p[c] = $('uni-' + c).value.trim() || null; });
  if (!p.cabezal && !p.plataforma && !p.piloto) { Pamex.aviso('Capture al menos el piloto, el cabezal o la plataforma.', 'error'); return; }
  const { error } = await sb.rpc('desp_guardar_unidad', { p });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  await recargarFlota(); pintarUnidades(); limpiarUnidad();
}
async function borrarUnidad(id) {
  if (!confirm('¿Quitar esta unidad del pedido?')) return;
  const { error } = await sb.rpc('desp_borrar_unidad', { p_id: id });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  await recargarFlota(); pintarUnidades();
}

// ---------------------------------------------------------------- utilidades
function descargar(nombre, texto) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob(['﻿' + texto], { type: 'text/csv;charset=utf-8' }));
  a.download = nombre; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function csvPlan() {
  const cols = ['fecha_plan', 'destino', 'camion_plan', 'transportista', 'clase', 'atrasado', 'movido', 'tarima_id', 'codigo', 'descripcion', 'proveedor', 'ov', 'cajas', 'm2', 'peso_bruto', 'referencia', 'tipo'];
  const q = v => { const s = v === null || v === undefined ? '' : String(v); return /[;"\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
  const filas = P.filas.slice().sort((a, b) => String(a.fecha_plan).localeCompare(b.fecha_plan) || String(a.destino).localeCompare(b.destino) || (a.camion_plan || 0) - (b.camion_plan || 0));
  descargar('Plan_' + P.semana + '_v' + P.plan.version + '.csv', cols.join(';') + '\r\n' + filas.map(t => cols.map(c => q(t[c])).join(';')).join('\r\n'));
}

function cambiarVista(v) {
  document.querySelectorAll('.pestana[data-vista]').forEach(b => b.classList.toggle('activa', b.dataset.vista === v));
  ['plan', 'hojas', 'entradas', 'bitacora', 'config'].forEach(x => { $('vista-' + x).hidden = x !== v; });
  $(v === 'plan' ? 'sem-plan' : 'cabeza-otras').prepend($('sem-cabeza'));      // la semana elegida es la misma en todas las vistas
  $('sem-leyenda').hidden = v !== 'plan'; $('sem-cabeza').hidden = v === 'config'; document.body.dataset.vista = v;
  if (v === 'config') verUsuarios();
  try { localStorage.setItem('pamex_vista', v); } catch (e) { /* sin almacenamiento */ }
}

// ---------------------------------------------------------------- inicio
(async function () {
  const rol = await Pamex.exigirAcceso(null, 'planificacion');
  if (!rol) return;
  if (window.PAMEX_INVITADO) return iniciarInvitado();        // el enlace compartido: solo el plan confirmado (planificacion_invitado.js)
  document.querySelectorAll('.solo-escribe').forEach(e => { e.hidden = !escribe(); });
  document.querySelectorAll('.solo-admin').forEach(e => { e.hidden = rol !== 'admin'; });
  document.querySelectorAll('.pestana[data-vista]').forEach(b => b.addEventListener('click', () => cambiarVista(b.dataset.vista)));
  try { localStorage.setItem('pamex_modulo', 'planificacion.html'); } catch (e) { /* sin almacenamiento */ }      // la próxima vez entra directo aquí
  iniciarSemana();
  iniciarBitacora();
  $('semana').value = semanaActual();
  $('archivo-tarimas').addEventListener('change', leerArchivoTarimas);
  $('btn-plantilla-tarimas').addEventListener('click', plantillaTarimas);
  $('btn-uni-guardar').addEventListener('click', guardarUnidad);
  $('btn-uni-limpiar').addEventListener('click', limpiarUnidad);
  iniciarEntradas();
  iniciarMudanza();
  iniciarHojas();
  await cargarSemana();
  iniciarNovedades();
  revisarFeriados().catch(e => Pamex.aviso(Pamex.error(e), 'error'));
})();

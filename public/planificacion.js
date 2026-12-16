// PAMEX · Planificación de despachos Ciudad Hidalgo → Guatemala.
// La página lee y guarda en Supabase (RLS + funciones pamex.desp_*). El motor corre en /api/planificar
// (Python en Vercel), que no toca la base: recibe tarimas + parámetros y devuelve el plan.
// Reglas del 14/12/2026: se despacha de lunes a sábado; un cupo de plataformas por día para toda la operación
// (meta 15 = 90 / 6 días, cada ajuste con causa, tope semanal 90); tarifas con vigencia; pedido de flota más barato primero.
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
  impNuevas: null,
  disponibilidad: [],  // desp_disponibilidad de la semana (manda sobre el tope del transportista)
  pesos: {},           // {codigo: kg por caja} según los armados
  catUnidades: [],     // unidades anteriores, para autocompletar
  correo: null         // última búsqueda en el buzón
};
const DESTINOS = ['HUB', 'TOTO'];
const NOMBRE_DIA = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
const DIA_LARGO = ['DOMINGO', 'LUNES', 'MARTES', 'MIÉRCOLES', 'JUEVES', 'VIERNES', 'SÁBADO'];
const ESTADOS_PEDIDO = ['tentativo', 'firme', 'enviado', 'confirmado', 'cancelado'];
const PARAM = k => (P.config && P.config.parametros && P.config.parametros[k] !== undefined) ? P.config.parametros[k] : null;
const PESO_MAX = () => Number(PARAM('peso_max_kg') || 23500);
const META = () => Number(PARAM('plataformas_default') || 15);
const TOPE_SEMANA = () => PARAM('tope_semanal') === null ? 90 : PARAM('tope_semanal');

const $ = id => document.getElementById(id);
const esc = Pamex.esc;
const num = (v, d) => (v === null || v === undefined || v === '' || isNaN(Number(v))) ? '' :
  Number(v).toLocaleString('es-GT', { maximumFractionDigits: d === undefined ? 0 : d });
const escribe = () => Pamex.puedeAprobar();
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
function semanaActual() {
  const h = new Date(); const d = new Date(Date.UTC(h.getFullYear(), h.getMonth(), h.getDate()));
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
  $('dias-semana').textContent = P.dias.length ? etiquetaDia(P.dias[0]) + ' a ' + etiquetaDia(P.dias[P.dias.length - 1]) : '';
  if (!P.dias.length) return;
  const ini = P.dias[0], fin = P.dias[P.dias.length - 1];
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
    P.tarimas = tar;
    P.cupos = {}; cup.data.forEach(c => { P.cupos[c.fecha] = c; });
    P.config = cfg.data[0] || null;
    P.planes = pl.data;
    P.tarifas = trf.data;
    P.transportistas = trs.data;
    P.pedidos = ped.data;
    P.disponibilidad = dis.data;
    P.pesos = {}; pes.forEach(p => { P.pesos[p.codigo] = Number(p.kg_caja); });
    await cargarUnidades();
    pintarVersiones(); pintarTarimas(); pintarCupos(); pintarConfig(); pintarPesos();
    const elegido = P.planes.find(p => p.estado === 'confirmado') || P.planes[0];
    await elegirPlan(elegido ? elegido.id : null);
    cargarBitacora();
  } catch (e) { Pamex.aviso(Pamex.error(e), 'error'); }
}

async function cargarUnidades() {
  const ids = P.pedidos.map(p => p.id);
  if (!ids.length) { P.unidades = []; return; }
  const { data, error } = await sb.from('desp_unidad').select('*').in('pedido_id', ids).order('camion');
  if (error) throw error;
  P.unidades = data;
}

// ---------------------------------------------------------------- plan
function pintarVersiones() {
  const s = $('version');
  s.innerHTML = P.planes.length ? P.planes.map(p => '<option value="' + p.id + '">v' + p.version + ' · ' + esc(p.estado) +
    ' · ' + esc(Pamex.fecha(p.creado_en)) + (p.origen_id ? ' · desde v' + esc((P.planes.find(x => x.id === p.origen_id) || {}).version || '?') : '') +
    '</option>').join('') : '<option value="">Sin planes</option>';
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
  $('log-plan').hidden = true;
  pintarPlan();
  pintarFlota();
}

function pintarKpis(k) {
  if (!k) { $('kpis').innerHTML = ''; return; }
  const pct = v => (v === null || v === undefined) ? '—' : Math.round(v * 100) + '%';
  const plat = k.plataformas === undefined ? k.camiones : k.plataformas;
  const items = [
    ['Plataformas', num(plat) + ' de ' + num(TOPE_SEMANA()), plat > TOPE_SEMANA() ? 'mal' : ''],
    ['Tarimas', num(k.tarimas_plan)], ['Sin cupo', num(k.sin_cupo), k.sin_cupo ? 'mal' : ''],
    ['Urgentes el mismo día', pct(k.mismo_dia)], ['Espera repedido (días)', k.espera_resto == null ? '—' : num(k.espera_resto, 1)],
    ['Atrasadas (7+ días)', num(k.atrasadas || 0)], ['Booking (tarimas)', num(k.book_tarimas || 0)],
    ['Marcas extra', num(k.marcas_extra)], ['Sobre ' + num(PESO_MAX()) + ' kg', num(k.sobre_peso), k.sobre_peso ? 'mal' : ''],
    ['Sobre ' + num(PARAM('tarimas_max') || 21) + ' tarimas', num(k.sobre_tarimas || 0)],
    ['Costo total', 'Q' + num(k.costo_total_q)], ['Flete', 'Q' + num(k.flete_q)],
    ['Cajas sin inventario', k.cajas_sin_inventario == null ? '—' : num(k.cajas_sin_inventario)],
    ['Entregas directas (tarimas)', num(k.directas_tarimas)],
    ['Camiones por asignar', num(k.por_asignar || 0), k.por_asignar ? 'mal' : '']
  ];
  $('kpis').innerHTML = items.map(i => '<div class="kpi"><span>' + esc(i[0]) + '</span><b class="' + (i[2] || '') + '">' + esc(i[1]) + '</b></div>').join('');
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

function pintarPlan() {
  const est = $('estado-plan'); const hay = !!P.plan;
  est.innerHTML = hay ? '<span class="chip estado-' + esc(P.plan.estado) + '">' + esc(P.plan.estado) + '</span>' +
    (P.plan.confirmado_email ? ' <span class="nota">por ' + esc(P.plan.confirmado_email) + ' · ' + esc(Pamex.fecha(P.plan.confirmado_en)) + '</span>' : '') : '';
  $('btn-imprevisto').disabled = !hay || P.plan.estado === 'descartado';
  $('btn-confirmar').disabled = !hay || P.plan.estado !== 'borrador';
  $('btn-descartar').disabled = !hay || P.plan.estado !== 'borrador';
  $('btn-csv-plan').disabled = !hay;
  pintarKpis(hay ? P.plan.kpis : null);
  const g = $('plan-grilla');
  if (!hay) {
    g.innerHTML = '<p class="vacio">No hay plan para esta semana. Cargue tarimas, revise los cupos y presione <b>Correr motor</b>.</p>';
    $('sin-cupo').innerHTML = ''; return;
  }
  const cams = camionesDe(P.filas);
  const destinos = [...new Set(cams.map(c => c.destino))].sort((a, b) => (DESTINOS.indexOf(a) + 1 || 99) - (DESTINOS.indexOf(b) + 1 || 99) || a.localeCompare(b));
  const max = PESO_MAX(); const tmax = Number(PARAM('tarimas_max') || 21);
  let h = '<table class="plan-tabla"><thead><tr><th>Destino</th>' + P.dias.map(d => {
    const usados = cams.filter(c => c.fecha === d).length; const cupo = cupoPlan(d);
    return '<th>' + esc(etiquetaDia(d)) + '<div class="plan-celda-cab' + (cupo !== undefined && usados > cupo ? ' mal' : '') + '">' + usados +
      (cupo !== undefined ? ' de ' + esc(cupo) : '') + ' plataformas</div></th>';
  }).join('') + '</tr></thead><tbody>';
  destinos.forEach(dest => {
    h += '<tr><th>' + esc(dest) + '</th>';
    P.dias.forEach(d => {
      const cs = cams.filter(c => c.destino === dest && c.fecha === d).sort((a, b) => a.n - b.n);
      h += '<td>' + (cs.length ? '<div class="plan-celda-cab">' + cs.length + ' camión' + (cs.length > 1 ? 'es' : '') + '</div>' : '') +
        cs.map(c => {
          const pct = Math.min(100, c.kg / max * 100);
          const urg = c.clases.URGENTE || 0; const book = c.clases.BOOKING || 0;
          const mov = c.tarimas.some(t => t.movido === 'IMPREVISTO');
          const u = unidadDe(d, dest, c.n);
          const extra = [urg ? urg + ' urg' : '', book ? book + ' book' : '', c.atr ? c.atr + ' atras.' : ''].filter(Boolean).join(' · ');
          return '<button class="camion' + (c.kg > max ? ' sobre' : '') + (mov ? ' con-imprevisto' : '') + '" data-k="' + esc(d + '|' + dest + '|' + c.n) + '">' +
            '<span class="camion-n">#' + c.n + '</span><span class="camion-marcas">' + esc([...c.marcas].join(' + ')) + '</span>' +
            '<span class="barra-kg"><i style="width:' + pct.toFixed(1) + '%"></i></span>' +
            '<span class="camion-dato">' + c.tarimas.length + ' tar' + (c.tarimas.length > tmax ? ' (!)' : '') + ' · ' + num(c.kg) + ' kg' + (extra ? ' · <b>' + esc(extra) + '</b>' : '') + '</span>' +
            '<span class="camion-tr' + (c.transportista ? '' : ' mal') + '">' + esc(c.transportista || 'por asignar') + (u && u.cabezal ? ' · ' + esc(u.cabezal) : '') + '</span></button>';
        }).join('') + '</td>';
    });
    h += '</tr>';
  });
  h += '</tbody></table>';
  g.innerHTML = cams.length ? h : '<p class="vacio">El plan no tiene camiones.</p>';
  g.querySelectorAll('.camion').forEach(b => b.addEventListener('click', () => verCamion(b.dataset.k)));

  const fuera = P.filas.filter(t => !/^\d{4}-/.test(t.fecha_plan));
  $('sin-cupo').innerHTML = fuera.length ? '<h2 class="titulo-seccion">No caben en la semana (' + fuera.length + ' tarimas) · decide Importaciones</h2>' +
    '<p class="nota">Si hace falta, suba el cupo de algún día en la pestaña Cupos (con su causa) y vuelva a correr el motor.</p>' +
    tablaTarimas(fuera, true) : '';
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

function verCamion(k) {
  const [f, dest, n] = k.split('|');
  const c = camionesDe(P.filas).find(x => x.fecha === f && x.destino === dest && x.n === Number(n));
  if (!c) return;
  const u = unidadDe(f, dest, c.n);
  $('cam-titulo').textContent = dest + ' · ' + etiquetaDia(f) + ' · camión ' + n + ' · ' + (c.transportista || 'transportista por asignar');
  $('cam-sub').textContent = c.tarimas.length + ' tarimas · ' + num(c.kg) + ' kg de ' + num(PESO_MAX()) + ' · marcas: ' + [...c.marcas].join(', ') +
    ((c.clases.BOOKING || 0) ? ' · booking: ' + c.clases.BOOKING + ' tarimas' : '') +
    (u ? ' · unidad: ' + [u.cabezal, u.plataforma && 'TC ' + u.plataforma, u.piloto].filter(Boolean).join(' · ') : '');
  const orden = { BOOKING: 0, URGENTE: 1, REPEDIDO: 2, MUDANZA: 3, DIRECTA: 4 };
  const ts = c.tarimas.slice().sort((a, b) => (orden[a.clase] - orden[b.clase]) || String(a.proveedor).localeCompare(b.proveedor));
  $('cam-tarimas').innerHTML = tablaTarimas(ts, false).replace(/^.*<tbody>/s, '').replace(/<\/tbody>.*$/s, '');
  $('dlg-camion').showModal();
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
    'disponible', 'fecha_compromiso', 'familia', 'adu', 'meses', 'disp', 'crit', 'urgente'].forEach(c => { if (t[c] !== undefined && t[c] !== null) o[c] = t[c]; });
  return o;
}
function tarifasMotor() {
  return P.tarifas.map(t => ({ id: t.id, concepto: t.concepto, destino: t.destino, transportista: t.transportista, proveedor: t.proveedor,
    monto: Number(t.monto), moneda: t.moneda, activo: t.activo, vigente_desde: t.vigente_desde, vigente_hasta: t.vigente_hasta }));
}
function transportistasMotor() {
  return P.transportistas.filter(t => t.activo).map(t => ({ nombre: t.nombre, destinos: t.destinos || [], tope_dia: t.tope_dia, activo: true }));
}

async function correrMotor() {
  if (!P.tarimas.length) { Pamex.aviso('No hay tarimas cargadas para ' + P.semana + '. Cárguelas en la pestaña Tarimas.', 'error'); return; }
  const total = cupoTotal();
  const b = $('btn-correr'); b.disabled = true; b.textContent = 'Corriendo…';
  try {
    const parametros = (P.config && P.config.parametros) || {};
    const tarifas = tarifasMotor();
    const r = await api({
      accion: 'planificar', dias: P.dias, cupo_total: total, parametros, tarifas, transportistas: transportistasMotor(),
      disponibilidad: disponibilidadMotor(),
      tarimas: P.tarimas.map(tarimaMotor), cortes: cortes(P.tarimas), hasta: lunesSiguiente()
    });
    const { data: id, error } = await sb.rpc('desp_guardar_plan', {
      p_semana: P.semana, p_dias: P.dias, p_config_id: P.config ? P.config.id : null, p_parametros: parametros,
      p_cupos: { total }, p_kpis: r.kpis, p_filas: r.plan, p_tipo: 'corrida', p_origen_id: null, p_log: r.log || [], p_nota: null,
      p_tarifas: tarifas, p_pedido: r.pedido || []
    });
    if (error) throw error;
    Pamex.aviso('Plan guardado como borrador: ' + r.kpis.plataformas + ' plataformas, ' + r.kpis.tarimas_plan + ' tarimas' +
      (r.kpis.sin_cupo ? ', ' + r.kpis.sin_cupo + ' sin cupo' : '') + '.', r.kpis.sin_cupo ? 'error' : 'ok');
    await recargarPlanes(id);
    mostrarLog('Corrida del motor', r.log);
  } catch (e) { Pamex.aviso(Pamex.error(e), 'error'); }
  finally { b.disabled = false; b.textContent = 'Correr motor'; }
}

function mostrarLog(titulo, log) {
  if (!log || !log.length) return;
  $('log-plan').hidden = false;
  $('log-plan').innerHTML = '<b>' + esc(titulo) + '</b><ul>' + log.map(l => '<li>' + esc(l.replace(/^(\d{4}-\d{2}-\d{2})/, m => etiquetaDia(m))) + '</li>').join('') + '</ul>';
}

async function recargarPlanes(id) {
  const { data, error } = await sb.from('desp_plan').select('*').eq('semana', P.semana).order('version', { ascending: false });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  P.planes = data; pintarVersiones(); await elegirPlan(id); cargarBitacora();
}

async function cambiarEstado(rpc, pregunta) {
  if (!P.plan) return;
  const nota = prompt(pregunta, '');
  if (nota === null) return;
  const { error } = await sb.rpc(rpc, { p_plan_id: P.plan.id, p_nota: nota || null });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  Pamex.aviso(rpc === 'desp_confirmar_plan' ? 'Plan confirmado. Revise el pedido de flota.' : 'Plan descartado.', 'ok');
  await recargarPlanes(P.plan.id);
}

// ---------------------------------------------------------------- imprevistos
function abrirImprevisto() {
  P.impNuevas = null; $('archivo-imprevisto').value = ''; $('imp-previa').hidden = true; $('btn-imp-correr').disabled = true;
  $('imp-dia').innerHTML = P.dias.map(d => '<option value="' + d + '">' + esc(etiquetaDia(d)) + '</option>').join('');
  $('dlg-imprevisto').showModal();
}

async function leerImprevisto(ev) {
  const f = ev.target.files[0]; if (!f) return;
  try {
    const filas = normalizarTarimas(parsearCsv(await f.text()));
    P.impNuevas = filas;
    const dest = [...new Set(filas.map(t => t.destino))];
    $('imp-previa').hidden = false;
    $('imp-previa').innerHTML = '<p>' + filas.length + ' tarimas · ' + num(filas.reduce((s, t) => s + t.peso_bruto, 0)) + ' kg · destino: ' + esc(dest.join(', ')) + '</p>' +
      (dest.length > 1 ? '<p class="mal">Las tarimas van a varios destinos: cargue un archivo por destino.</p>' : '');
    $('btn-imp-correr').disabled = dest.length !== 1;
  } catch (e) { Pamex.aviso(e.message, 'error'); }
}

async function correrImprevisto() {
  const b = $('btn-imp-correr'); b.disabled = true;
  try {
    const total = (P.plan.cupos && P.plan.cupos.total) || cupoTotal();
    const tarifas = P.plan.tarifas || tarifasMotor();
    const cuerpo = {
      accion: 'imprevisto', plan: P.filas, nuevas: P.impNuevas, dias: P.dias, cupo_total: total,
      parametros: P.plan.parametros, tarifas, transportistas: transportistasMotor(), disponibilidad: disponibilidadMotor(), destino: P.impNuevas[0].destino,
      cortes: cortes(P.filas), hasta: lunesSiguiente()
    };
    if ($('imp-ahora').checked) { const h = new Date(); cuerpo.ahora = hoyIso() + 'T' + h.toTimeString().slice(0, 5); }
    else cuerpo.dia = $('imp-dia').value;
    const r = await api(cuerpo);
    const { data: id, error } = await sb.rpc('desp_guardar_plan', {
      p_semana: P.semana, p_dias: P.dias, p_config_id: P.plan.config_id, p_parametros: P.plan.parametros,
      p_cupos: { total }, p_kpis: r.kpis, p_filas: r.plan, p_tipo: 'imprevisto', p_origen_id: P.plan.id,
      p_log: r.log || [], p_nota: 'Imprevisto el ' + r.dia, p_tarifas: tarifas, p_pedido: r.pedido || []
    });
    if (error) throw error;
    $('dlg-imprevisto').close();
    Pamex.aviso('Imprevisto insertado el ' + etiquetaDia(r.dia) + '; quedó como nueva versión en borrador.', 'ok');
    await recargarPlanes(id);
    mostrarLog('Imprevisto el ' + etiquetaDia(r.dia), r.log);
  } catch (e) { Pamex.aviso(Pamex.error(e), 'error'); b.disabled = false; }
}

// ---------------------------------------------------------------- tarimas (carga por CSV: booking, directas, mudanza)
const COLS_TARIMA = ['tarima_id', 'codigo', 'descripcion', 'proveedor', 'ov', 'cajas', 'm2', 'peso_bruto', 'destino', 'tipo',
  'referencia', 'disponible', 'fecha_compromiso', 'familia', 'adu', 'meses', 'disp', 'crit', 'urgente'];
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
      Pamex.aviso(data + ' tarimas cargadas en ' + P.semana + '.', 'ok');
      prev.hidden = true; ev.target.value = '';
      await cargarSemana();
    };
  } catch (e) { prev.hidden = false; prev.innerHTML = '<p class="mal">' + esc(e.message) + '</p>'; }
}

function plantillaTarimas() {
  descargar('PlantillaTarimas.csv', COLS_TARIMA.join(';') + '\r\n');
}

function pintarTarimas() {
  const q = ($('buscar-tarima').value || '').toLowerCase();
  const ts = P.tarimas.filter(t => !q || [t.tarima_id, t.codigo, t.descripcion, t.ov, t.proveedor, t.referencia, t.destino].join(' ').toLowerCase().includes(q));
  const kg = P.tarimas.reduce((s, t) => s + Number(t.peso_bruto || 0), 0);
  $('tarimas-resumen').textContent = P.tarimas.length + ' tarimas · ' + num(kg) + ' kg' + (q ? ' · ' + ts.length + ' con el filtro' : '');
  $('tabla-tarimas').querySelector('tbody').innerHTML = ts.length ? ts.slice(0, 2000).map(t => '<tr><td>' + esc(t.tarima_id) + '</td><td>' + esc(t.tipo) +
    '</td><td>' + esc(t.destino) + '</td><td>' + esc(t.disponible) + '</td><td>' + esc(t.codigo) + '</td><td>' + esc(t.descripcion) + '</td><td>' +
    esc(t.proveedor) + '</td><td>' + esc(t.ov) + '</td><td class="n">' + num(t.cajas) + '</td><td class="n">' + num(t.peso_bruto) + '</td><td>' +
    esc(t.referencia) + '</td><td class="n">' + num(t.crit) + '</td><td>' + (t.urgente === 1 ? 'Sí' : '') + '</td></tr>').join('')
    : '<tr><td colspan="13" class="vacio">No hay tarimas cargadas para ' + esc(P.semana) + '.</td></tr>';
}

// ---------------------------------------------------------------- cupos (regla 7: un cupo por día para toda la operación)
function pintarCupos() {
  const cams = P.plan ? camionesDe(P.filas) : [];
  $('cupo-meta').textContent = META();
  $('tabla-cupos').querySelector('tbody').innerHTML = P.dias.map(f => {
    const c = P.cupos[f] || {}; const usadas = cams.filter(x => x.fecha === f).length;
    return '<tr><th>' + esc(etiquetaDia(f)) + '</th><td class="n"><input type="number" min="0" max="60" step="1" class="cupo" data-fecha="' + f +
      '" placeholder="' + META() + '" value="' + esc(c.plataformas ?? '') + '"' + (escribe() ? '' : ' disabled') + '></td>' +
      '<td><input type="text" class="cupo-causa" data-fecha="' + f + '" placeholder="Causa del ajuste" value="' + esc(c.causa || '') + '"' + (escribe() ? '' : ' disabled') + '>' +
      (c.actualizado_email ? '<div class="nota">' + esc(c.actualizado_email) + ' · ' + esc(Pamex.fecha(c.actualizado_en)) + '</div>' : '') + '</td>' +
      '<td class="n">' + (P.plan ? usadas : '—') + '</td></tr>';
  }).join('');
  sumarCupos();
}
function sumarCupos() {
  let total = 0; let faltan = 0;
  $('tabla-cupos').querySelectorAll('tbody tr').forEach(tr => {
    const i = tr.querySelector('.cupo'); const c = tr.querySelector('.cupo-causa');
    const v = i.value === '' ? META() : Number(i.value);
    total += v;
    const falta = i.value !== '' && v !== META() && !c.value.trim();
    c.classList.toggle('falta', falta); if (falta) faltan++;
  });
  const tope = TOPE_SEMANA();
  $('cupo-semana').innerHTML = 'Total de la semana: <b' + (tope !== null && total > tope ? ' class="mal"' : '') + '>' + total + '</b> plataformas' +
    (tope !== null ? ' de un tope de ' + tope : '') + (faltan ? ' · <span class="mal">' + faltan + ' día(s) sin causa</span>' : '');
}
async function guardarCupos() {
  const filas = P.dias.map(f => {
    const i = document.querySelector('.cupo[data-fecha="' + f + '"]'); const c = document.querySelector('.cupo-causa[data-fecha="' + f + '"]');
    return { fecha: f, plataformas: i.value === '' ? null : Number(i.value), causa: c.value.trim() || null };
  });
  if (filas.some(f => f.plataformas !== null && (!Number.isInteger(f.plataformas) || f.plataformas < 0 || f.plataformas > 60))) { Pamex.aviso('Los cupos deben ser enteros entre 0 y 60.', 'error'); return; }
  const sinCausa = filas.filter(f => f.plataformas !== null && f.plataformas !== META() && !f.causa);
  if (sinCausa.length) { Pamex.aviso('Indique la causa del ajuste para: ' + sinCausa.map(f => etiquetaDia(f.fecha)).join(', ') + ' (la meta es ' + META() + ').', 'error'); return; }
  const { data, error } = await sb.rpc('desp_guardar_cupos', { p_filas: filas });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  Pamex.aviso(data ? 'Cupos guardados (' + data + ' cambio/s en la bitácora). Vuelva a correr el motor.' : 'Sin cambios en los cupos.', 'ok');
  await cargarSemana();
}

// ---------------------------------------------------------------- pedido de flota
// Sugerido: lo que devuelve el motor (más barato primero, con el tope de unidades de cada transportista).
// Pedido: lo que Importaciones decide pedir. Estados: tentativo → firme → enviado → confirmado (unidades capturadas).
function filasFlota() {
  const m = new Map(); const k = (f, d, t) => f + '|' + d + '|' + (t || '');
  ((P.plan && P.plan.pedido) || []).forEach(s => m.set(k(s.fecha, s.destino, s.transportista),
    { fecha: s.fecha, destino: s.destino, transportista: s.transportista || null, sugerido: s.camiones, numeros: s.numeros || [], pedido: null }));
  P.pedidos.forEach(p => {
    const key = k(p.fecha, p.destino, p.transportista);
    const x = m.get(key) || { fecha: p.fecha, destino: p.destino, transportista: p.transportista, sugerido: 0, numeros: [] };
    x.pedido = p; m.set(key, x);
  });
  const od = d => (DESTINOS.indexOf(d) + 1) || 99;
  return [...m.values()].sort((a, b) => a.fecha.localeCompare(b.fecha) || od(a.destino) - od(b.destino) || a.destino.localeCompare(b.destino) ||
    (a.transportista === null) - (b.transportista === null) || String(a.transportista).localeCompare(String(b.transportista)));
}
function asunto(x, n) {
  const d = new Date(x.fecha + 'T12:00:00Z');
  return n + ' ' + (x.transportista || '?') + ' ' + x.destino + ' ' + DIA_LARGO[d.getUTCDay()] + ' ' + x.fecha.slice(8, 10) + '-' + x.fecha.slice(5, 7);
}
function opcionesTransportista(destino, elegido) {
  const sirve = t => (t.destinos || []).indexOf(destino) >= 0 || (DESTINOS.indexOf(destino) < 0 && (t.destinos || []).indexOf('DIRECTA') >= 0);
  const ts = P.transportistas.filter(t => t.activo);
  return '<option value="">Elegir…</option>' + ts.sort((a, b) => sirve(b) - sirve(a)).map(t => '<option value="' + esc(t.nombre) + '"' + (t.nombre === elegido ? ' selected' : '') + '>' +
    esc(t.nombre) + (sirve(t) ? '' : ' (no suele ir a ' + esc(destino) + ')') + '</option>').join('');
}
function pintarFlota() {
  pintarDisponibilidad(); pintarCorreo();
  const fs = filasFlota();
  $('flota-plan').innerHTML = P.plan ? 'Sugerido del plan <b>v' + esc(P.plan.version) + '</b> (' + esc(P.plan.estado) + ')' +
    (P.plan.estado === 'borrador' ? ' · <span class="mal">el plan todavía no está confirmado</span>' : '') : 'No hay plan: el pedido se captura a mano.';
  $('btn-flota-sugerido').disabled = !P.plan || !(P.plan.pedido || []).some(s => s.transportista);
  const tb = $('tabla-flota').querySelector('tbody');
  if (!fs.length) { tb.innerHTML = '<tr><td colspan="10" class="vacio">Sin pedido para ' + esc(P.semana) + '. Corra el motor o agregue filas.</td></tr>'; return; }
  let previo = '';
  tb.innerHTML = fs.map((x, i) => {
    const p = x.pedido; const n = p ? p.camiones : x.sugerido;
    const uds = p ? P.unidades.filter(u => u.pedido_id === p.id).length : 0;
    const dif = p && p.camiones !== x.sugerido;
    const dh = diasHasta(x.fecha);
    const aviso = p && p.estado === 'tentativo' && dh >= 0 && dh <= 2 ? '<div class="mal nota">pasar a firme</div>' : '';
    const cab = x.fecha !== previo ? ' class="flota-dia"' : ''; previo = x.fecha;
    return '<tr' + cab + ' data-i="' + i + '"><td>' + (p ? '<input type="checkbox" class="flota-sel" value="' + p.id + '">' : '') + '</td>' +
      '<td>' + esc(etiquetaDia(x.fecha)) + '<div class="nota">' + (dh > 0 ? 'en ' + dh + ' día' + (dh > 1 ? 's' : '') : dh === 0 ? 'hoy' : 'pasó') + '</div></td>' +
      '<td>' + esc(x.destino) + '</td>' +
      '<td>' + (x.transportista ? esc(x.transportista) : '<select class="flota-tr"' + (escribe() ? '' : ' disabled') + '>' + opcionesTransportista(x.destino, null) + '</select><div class="mal nota">por asignar</div>') + '</td>' +
      '<td class="n">' + num(x.sugerido) + (x.numeros.length ? '<div class="nota">#' + esc(x.numeros.join(', #')) + '</div>' : '') + '</td>' +
      '<td class="n"><input type="number" min="0" max="60" class="flota-n" value="' + esc(p ? p.camiones : '') + '" placeholder="' + esc(x.sugerido) + '"' + (escribe() ? '' : ' disabled') + '>' +
      (dif ? '<div class="mal nota">' + (p.camiones > x.sugerido ? '+' : '') + (p.camiones - x.sugerido) + ' vs plan</div>' : '') + '</td>' +
      '<td>' + (p ? '<span class="chip pedido-' + esc(p.estado) + '">' + esc(p.estado) + '</span>' + aviso : '<span class="nota">sin pedir</span>') + '</td>' +
      '<td class="n">' + (p ? '<b class="' + (uds >= p.camiones ? 'ok' : '') + '">' + uds + ' / ' + p.camiones + '</b>' : '') + '</td>' +
      '<td class="asunto">' + (n ? esc(asunto(x, n)) : '') + '</td>' +
      '<td>' + (p ? '<button class="btn btn-sutil flota-unid">Unidades…</button>' : '') + '</td></tr>';
  }).join('');
  tb.querySelectorAll('.flota-unid').forEach(b => b.addEventListener('click', () => abrirUnidades(fs[Number(b.closest('tr').dataset.i)])));
}

async function guardarPedido(filas, aviso) {
  if (!filas.length) { Pamex.aviso('No hay cambios que guardar.', 'error'); return; }
  const { error } = await sb.rpc('desp_guardar_pedido', { p_semana: P.semana, p_plan_id: P.plan ? P.plan.id : null, p_filas: filas });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  Pamex.aviso(aviso, 'ok');
  await recargarFlota();
}
async function recargarFlota() {
  const { data, error } = await sb.from('desp_pedido').select('*').gte('fecha', P.dias[0]).lte('fecha', P.dias[P.dias.length - 1])
    .order('fecha').order('destino').order('transportista');
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  P.pedidos = data;
  try { await cargarUnidades(); } catch (e) { Pamex.aviso(Pamex.error(e), 'error'); }
  pintarFlota(); pintarPlan(); cargarBitacora();
}
function tomarSugerido() {
  const fs = filasFlota(); const filas = [];
  fs.forEach(x => {
    if (!x.transportista) return;
    const p = x.pedido;
    if (p && (p.estado === 'enviado' || p.estado === 'confirmado')) return;          // lo ya enviado no se toca
    if (p && p.camiones === x.sugerido) return;
    if (!p && !x.sugerido) return;
    filas.push({ fecha: x.fecha, destino: x.destino, transportista: x.transportista, camiones: x.sugerido, estado: p ? p.estado : 'tentativo' });
  });
  const por = fs.filter(x => !x.transportista).reduce((s, x) => s + x.sugerido, 0);
  guardarPedido(filas, 'Pedido actualizado con el sugerido del plan (' + filas.length + ' fila/s).' + (por ? ' Quedan ' + por + ' camión/es por asignar: elija transportista.' : ''));
}
function guardarCambiosFlota() {
  const fs = filasFlota(); const filas = []; const errores = [];
  $('tabla-flota').querySelectorAll('tbody tr[data-i]').forEach(tr => {
    const x = fs[Number(tr.dataset.i)]; const inp = tr.querySelector('.flota-n'); const sel = tr.querySelector('.flota-tr');
    const tr_ = x.transportista || (sel && sel.value) || null;
    const v = inp.value === '' ? null : Number(inp.value);
    if (sel && sel.value && v === null) { filas.push({ fecha: x.fecha, destino: x.destino, transportista: tr_, camiones: x.sugerido }); return; }
    if (v === null || (x.pedido && v === x.pedido.camiones)) return;
    if (!tr_) { errores.push(etiquetaDia(x.fecha) + ' ' + x.destino + ': elija transportista'); return; }
    if (!Number.isInteger(v) || v < 0 || v > 60) { errores.push(etiquetaDia(x.fecha) + ' ' + x.destino + ': camiones entre 0 y 60'); return; }
    filas.push({ fecha: x.fecha, destino: x.destino, transportista: tr_, camiones: v });
  });
  if (errores.length) { Pamex.aviso(errores.join(' · '), 'error'); return; }
  guardarPedido(filas, 'Pedido guardado (' + filas.length + ' fila/s).');
}
async function cambiarEstadoPedido() {
  const ids = [...document.querySelectorAll('.flota-sel:checked')].map(c => Number(c.value));
  const estado = $('flota-estado').value;
  if (!ids.length) { Pamex.aviso('Marque las filas del pedido que cambian de estado.', 'error'); return; }
  const { data, error } = await sb.rpc('desp_estado_pedido', { p_ids: ids, p_estado: estado, p_nota: null });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  Pamex.aviso(data + ' fila/s del pedido pasan a ' + estado + '.', 'ok');
  await recargarFlota();
}
function agregarFilaFlota() {
  const f = prompt('Día (AAAA-MM-DD), destino y transportista separados por coma. Ej.: ' + P.dias[0] + ', HUB, ' + ((P.transportistas[0] || {}).nombre || 'LOPEZ'));
  if (!f) return;
  const [fecha, destino, tr] = f.split(',').map(s => (s || '').trim().toUpperCase());
  if (P.dias.indexOf(fecha) < 0 || !destino || !tr) { Pamex.aviso('Use un día de la semana, un destino y un transportista.', 'error'); return; }
  const n = Number(prompt('¿Cuántos camiones?', '1'));
  if (!Number.isInteger(n) || n < 1) return;
  guardarPedido([{ fecha, destino, transportista: tr, camiones: n }], 'Fila agregada al pedido.');
}
function copiarAsuntos() {
  const t = [...document.querySelectorAll('#tabla-flota td.asunto')].map(td => td.textContent).filter(Boolean).join('\n');
  if (navigator.clipboard) navigator.clipboard.writeText(t).then(() => Pamex.aviso('Asuntos copiados.', 'ok'));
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
  $('uni-lista').innerHTML = us.length ? us.map(u => '<tr><td>' + (u.camion ? '#' + esc(u.camion) : '—') + '</td><td>' + esc(u.piloto || '') + '</td><td>' + esc(u.licencia || '') +
    '</td><td>' + esc(u.cabezal || '') + '</td><td>' + esc(u.plataforma || '') + '</td><td>' + esc(u.pies || '') + '</td><td>' + esc(u.caat || '') + '</td><td>' + esc(u.economico || '') +
    '</td><td>' + esc(u.nota || '') + '</td><td>' + (escribe() ? '<button class="btn btn-sutil" data-ed="' + u.id + '">Editar</button> <button class="btn btn-sutil" data-bo="' + u.id + '">Quitar</button>' : '') + '</td></tr>').join('')
    : '<tr><td colspan="10" class="vacio">Sin unidades confirmadas.</td></tr>';
  $('uni-lista').querySelectorAll('[data-ed]').forEach(b => b.addEventListener('click', () => editarUnidad(Number(b.dataset.ed))));
  $('uni-lista').querySelectorAll('[data-bo]').forEach(b => b.addEventListener('click', () => borrarUnidad(Number(b.dataset.bo))));
  const usados = us.map(u => Number(u.camion));
  $('uni-camion').innerHTML = '<option value="">Sin ligar</option>' + camionesDisponibles(x).map(c => '<option value="' + c.n + '">#' + c.n + ' · ' +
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
  const us = P.unidades.filter(u => u.pedido_id === FLOTA_SEL.pedido.id).length;
  if (us >= FLOTA_SEL.pedido.camiones && FLOTA_SEL.pedido.estado !== 'confirmado') Pamex.aviso('Ya están todas las unidades: puede pasar el pedido a confirmado.', 'ok');
}
async function borrarUnidad(id) {
  if (!confirm('¿Quitar esta unidad del pedido?')) return;
  const { error } = await sb.rpc('desp_borrar_unidad', { p_id: id });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  await recargarFlota(); pintarUnidades();
}

// ---------------------------------------------------------------- configuración
const CAMPOS_PARAM = [
  ['peso_max_kg', 'Peso bruto máx. por plataforma (kg)', 'n'], ['tolerancia_kg', 'Tolerancia sobre el peso (kg)', 'n'],
  ['tarimas_max', 'Máx. tarimas por camión', 'n'], ['tarimas_blando', 'Tarimas como tope blando: para no dejar hueco manda el peso', 'b'],
  ['plataformas_default', 'Meta de plataformas por día (toda la operación)', 'n'], ['tope_semanal', 'Tope de plataformas por semana (vacío = sin tope)', 'n?'],
  ['atraso_dias', 'Días de espera para subir de prioridad (vacío = no aplica)', 'n?'], ['max_marcas', 'Máx. marcas por camión (vacío = sin tope)', 'n?'],
  ['permitir_mezcla', 'Permitir mezclar marcas para llenar', 'b'], ['excluir_descontinuado_de_urgente', 'Descontinuado no es urgente (regla anterior)', 'b']
];
const NOMBRE_CONCEPTO = { flete: 'Flete', custodio: 'Custodio', declaracion: 'Declaración (por CP)', despacho_primera: 'Despacho, 1.ª marca',
  despacho_adicional: 'Despacho, marca adicional', tipo_cambio: 'Tipo de cambio' };
function pintarConfig() {
  const c = P.config || { parametros: {} };
  const dis = esAdmin() ? '' : ' disabled';
  $('form-parametros').innerHTML = CAMPOS_PARAM.map(([k, l, t]) => '<label>' + esc(l) + (t === 'b'
    ? '<input type="checkbox" data-param="' + k + '"' + (c.parametros[k] ? ' checked' : '') + dis + '>'
    : '<input type="number" step="any" data-param="' + k + '" data-tipo="' + t + '" value="' + esc(c.parametros[k] ?? '') + '"' + dis + '>') + '</label>').join('');
  $('config-version').textContent = P.config ? 'Versión ' + P.config.id + ' · ' + Pamex.fecha(P.config.creado_en) + (P.config.nota ? ' · ' + P.config.nota : '') : 'Sin configuración: ejecute el script 07 en Supabase.';
  pintarTarifas(); pintarTransportistas();
}
function tarifaVigenteHoy(t) {
  const h = hoyIso();
  if (!t.activo || t.vigente_desde > h || (t.vigente_hasta && t.vigente_hasta < h)) return false;
  const mismas = P.tarifas.filter(x => x.concepto === t.concepto && (x.destino || '') === (t.destino || '') && (x.transportista || '') === (t.transportista || '') &&
    x.activo && x.vigente_desde <= h && (!x.vigente_hasta || x.vigente_hasta >= h));
  return mismas.every(x => x.vigente_desde <= t.vigente_desde);
}
function pintarTarifas() {
  const tb = $('tabla-tarifas').querySelector('tbody');
  tb.innerHTML = P.tarifas.length ? P.tarifas.map(t => '<tr' + (tarifaVigenteHoy(t) ? ' class="vigente"' : (t.activo ? '' : ' class="gris"')) + '><td>' + esc(NOMBRE_CONCEPTO[t.concepto] || t.concepto) +
    '</td><td>' + esc(t.destino || '') + '</td><td>' + esc(t.transportista || '') + '</td><td>' + esc(t.proveedor || '') + '</td><td class="n">' + num(t.monto, 2) + ' ' + esc(t.moneda) +
    '</td><td>' + esc(t.vigente_desde) + '</td><td>' + esc(t.vigente_hasta || '') + '</td><td><input type="checkbox" data-tarifa-activo="' + t.id + '"' + (t.activo ? ' checked' : '') + (esAdmin() ? '' : ' disabled') + '></td><td>' + esc(t.fuente || '') + '</td></tr>').join('')
    : '<tr><td colspan="9" class="vacio">Sin tarifas: el costo sale en cero. Agréguelas abajo.</td></tr>';
  tb.querySelectorAll('[data-tarifa-activo]').forEach(i => i.addEventListener('change', async () => {
    const { error } = await sb.rpc('desp_cambiar_tarifa', { p_id: Number(i.dataset.tarifaActivo), p_activo: i.checked, p_vigente_hasta: null });
    if (error) { Pamex.aviso(Pamex.error(error), 'error'); i.checked = !i.checked; return; }
    Pamex.aviso('Tarifa ' + (i.checked ? 'activada' : 'desactivada') + '. Aplica desde la próxima corrida.', 'ok');
    await recargarCatalogos();
  }));
}
async function agregarTarifa() {
  const p = { concepto: $('tf-concepto').value, destino: $('tf-destino').value.trim(), transportista: $('tf-transportista').value.trim(),
    proveedor: $('tf-proveedor').value.trim(), monto: $('tf-monto').value, moneda: $('tf-moneda').value,
    vigente_desde: $('tf-desde').value, vigente_hasta: $('tf-hasta').value, fuente: $('tf-fuente').value.trim() };
  if (p.monto === '' || isNaN(Number(p.monto)) || Number(p.monto) < 0) { Pamex.aviso('Indique el monto.', 'error'); return; }
  if (!p.vigente_desde) { Pamex.aviso('Indique desde cuándo vale la tarifa.', 'error'); return; }
  if (p.concepto === 'flete' && !p.destino) { Pamex.aviso('El flete necesita destino (y de preferencia transportista).', 'error'); return; }
  p.monto = Number(p.monto);
  const { error } = await sb.rpc('desp_guardar_tarifa', { p });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  ['tf-destino', 'tf-transportista', 'tf-proveedor', 'tf-monto', 'tf-hasta', 'tf-fuente'].forEach(i => { $(i).value = ''; });
  Pamex.aviso('Tarifa agregada. La anterior queda en el historial.', 'ok');
  await recargarCatalogos();
}
function pintarTransportistas() {
  const dis = esAdmin() ? '' : ' disabled';
  const fila = t => '<tr data-nombre="' + esc(t.nombre) + '"><td><b>' + esc(t.nombre) + '</b></td>' +
    '<td><input type="text" class="tr-destinos" value="' + esc((t.destinos || []).join(', ')) + '"' + dis + '></td>' +
    '<td class="n"><input type="number" min="0" max="60" class="tr-tope" value="' + esc(t.tope_dia ?? '') + '" placeholder="sin tope"' + dis + '></td>' +
    '<td><input type="checkbox" class="tr-activo"' + (t.activo ? ' checked' : '') + dis + '></td>' +
    '<td><input type="text" class="tr-nota" value="' + esc(t.nota || '') + '"' + dis + '></td>' +
    '<td>' + (esAdmin() ? '<button class="btn btn-sutil tr-guardar">Guardar</button>' : '') + '</td></tr>';
  const tb = $('tabla-transportistas').querySelector('tbody');
  tb.innerHTML = P.transportistas.length ? P.transportistas.map(fila).join('') : '<tr><td colspan="6" class="vacio">Sin transportistas: el pedido queda todo por asignar.</td></tr>';
  tb.querySelectorAll('.tr-guardar').forEach(b => b.addEventListener('click', () => {
    const tr = b.closest('tr');
    guardarTransportista(tr.dataset.nombre, tr.querySelector('.tr-destinos').value, tr.querySelector('.tr-tope').value, tr.querySelector('.tr-activo').checked, tr.querySelector('.tr-nota').value);
  }));
}
async function guardarTransportista(nombre, destinos, tope, activo, nota) {
  if (!nombre || !nombre.trim()) { Pamex.aviso('Indique el nombre del transportista.', 'error'); return; }
  const t = tope === '' ? null : Number(tope);
  if (t !== null && (!Number.isInteger(t) || t < 0 || t > 60)) { Pamex.aviso('El tope por día debe ser un entero entre 0 y 60.', 'error'); return; }
  const { error } = await sb.rpc('desp_guardar_transportista', { p_nombre: nombre, p_destinos: destinos.split(',').map(s => s.trim().toUpperCase()).filter(Boolean),
    p_tope_dia: t, p_activo: activo, p_nota: nota || null });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  Pamex.aviso('Transportista ' + nombre.toUpperCase() + ' guardado.', 'ok');
  await recargarCatalogos();
}
async function recargarCatalogos() {
  const [trf, trs] = await Promise.all([
    sb.from('desp_tarifa').select('*').order('concepto').order('vigente_desde', { ascending: false }),
    sb.from('desp_transportista').select('*').order('nombre')
  ]);
  if (trf.error || trs.error) { Pamex.aviso(Pamex.error(trf.error || trs.error), 'error'); return; }
  P.tarifas = trf.data; P.transportistas = trs.data;
  pintarTarifas(); pintarTransportistas(); cargarBitacora();
}
async function guardarConfig() {
  const parametros = {};
  document.querySelectorAll('[data-param]').forEach(i => {
    if (i.type === 'checkbox') parametros[i.dataset.param] = i.checked;
    else parametros[i.dataset.param] = i.value === '' ? (i.dataset.tipo === 'n?' ? null : undefined) : Number(i.value);
  });
  if (Object.values(parametros).some(v => v === undefined || (typeof v === 'number' && isNaN(v)))) { Pamex.aviso('Complete los parámetros con números.', 'error'); return; }
  const { error } = await sb.rpc('desp_guardar_config', { p_parametros: parametros, p_nota: $('config-nota').value || null });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  $('config-nota').value = '';
  Pamex.aviso('Configuración guardada. Se usa desde la próxima corrida.', 'ok');
  await cargarSemana();
}

// ---------------------------------------------------------------- bitácora
async function cargarBitacora() {
  const ids = P.planes.map(p => p.id);
  const { data, error } = await sb.from('desp_evento').select('*').order('creado_en', { ascending: false }).limit(300);
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  const globales = ['config', 'tarifa', 'transportista', 'pesos'];
  const ev = data.filter(e => ids.indexOf(e.plan_id) >= 0 || (e.detalle && e.detalle.semana === P.semana) || globales.indexOf(e.tipo) >= 0);
  const ver = id => { const p = P.planes.find(x => x.id === id); return p ? 'v' + p.version : ''; };
  $('tabla-bitacora').querySelector('tbody').innerHTML = ev.length ? ev.map(e => '<tr><td>' + esc(Pamex.fecha(e.creado_en)) + '</td><td>' + esc(e.tipo) +
    '</td><td>' + esc(ver(e.plan_id)) + '</td><td>' + esc(e.email || '') + '</td><td>' + resumenEvento(e) + '</td></tr>').join('')
    : '<tr><td colspan="5" class="vacio">Sin eventos en ' + esc(P.semana) + '.</td></tr>';
}
function resumenEvento(e) {
  const d = e.detalle || {}; const k = d.kpis;
  let s = '';
  if (k) s += esc((k.plataformas ?? k.camiones) + ' plataformas · ' + k.tarimas_plan + ' tarimas · ' + k.sin_cupo + ' sin cupo');
  if (e.tipo === 'carga' && d.tarimas !== undefined) s += esc(d.tarimas + ' tarimas cargadas' + (d.fuente ? ' · ' + d.fuente : ''));
  if (e.tipo === 'cupo') s += esc(etiquetaDia(String(d.fecha)) + ': ' + d.antes + ' → ' + d.despues + ' plataformas');
  if (e.tipo === 'tarifa') s += esc(d.accion === 'alta' ? 'Alta: ' + (NOMBRE_CONCEPTO[d.concepto] || d.concepto) + ' ' + [d.destino, d.transportista, d.proveedor].filter(Boolean).join(' ') + ' · ' + d.monto + ' ' + (d.moneda || 'GTQ') + ' desde ' + d.vigente_desde
    : 'Tarifa ' + d.tarifa_id + (d.activo ? ' activada' : ' desactivada'));
  if (e.tipo === 'transportista') s += esc(d.nombre + ' · ' + (d.destinos || []).join(', ') + ' · tope ' + (d.tope_dia ?? 'sin tope') + (d.activo === false ? ' · inactivo' : ''));
  if (e.tipo === 'pedido') s += esc(d.estado ? (d.ids || []).length + ' fila/s → ' + d.estado : (d.filas || []).map(f => etiquetaDia(f.fecha) + ' ' + f.destino + ' ' + f.transportista + ': ' + f.camiones).join(' · '));
  if (e.tipo === 'unidad') s += esc(d.accion === 'baja' ? 'Unidad quitada' : 'Unidad ' + (d.cabezal || '') + (d.camion ? ' → camión #' + d.camion : ''));
  if (e.tipo === 'disponibilidad') s += esc(etiquetaDia(String(d.fecha)) + ' ' + d.transportista + ': ' + (d.unidades === null ? 'vuelve a su tope' : d.unidades + ' unidades'));
  if (e.tipo === 'pesos') s += esc(d.skus + ' SKU con peso real');
  if (d.nota) s += esc(' · ' + d.nota);
  if (e.log && e.log.length) s += '<details><summary>' + e.log.length + ' líneas del motor</summary><ul>' + e.log.map(l => '<li>' + esc(l) + '</li>').join('') + '</ul></details>';
  return s;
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
  ['plan', 'correo', 'flota', 'tarimas', 'cupos', 'config', 'bitacora'].forEach(x => { $('vista-' + x).hidden = x !== v; });
  if (v === 'cupos') pintarCupos();
}

// ---------------------------------------------------------------- inicio
(async function () {
  const rol = await Pamex.exigirAcceso();
  if (!rol) return;
  document.querySelectorAll('.solo-escribe').forEach(e => { e.hidden = !escribe(); });
  document.querySelectorAll('.solo-admin').forEach(e => { e.hidden = rol !== 'admin'; });
  document.querySelectorAll('.pestana[data-vista]').forEach(b => b.addEventListener('click', () => cambiarVista(b.dataset.vista)));
  $('tf-concepto').innerHTML = Object.entries(NOMBRE_CONCEPTO).map(([k, v]) => '<option value="' + k + '">' + esc(v) + '</option>').join('');
  $('flota-estado').innerHTML = ESTADOS_PEDIDO.map(e => '<option value="' + e + '">' + e + '</option>').join('');
  $('tf-desde').value = hoyIso();
  $('semana').value = semanaActual();
  $('semana').addEventListener('change', cargarSemana);
  $('version').addEventListener('change', e => elegirPlan(e.target.value));
  $('btn-correr').addEventListener('click', correrMotor);
  $('btn-confirmar').addEventListener('click', () => cambiarEstado('desp_confirmar_plan', '¿Confirmar este plan? Nota opcional:'));
  $('btn-descartar').addEventListener('click', () => cambiarEstado('desp_descartar_plan', '¿Descartar este borrador? Motivo opcional:'));
  $('btn-csv-plan').addEventListener('click', csvPlan);
  $('btn-imprevisto').addEventListener('click', abrirImprevisto);
  $('archivo-imprevisto').addEventListener('change', leerImprevisto);
  $('btn-imp-correr').addEventListener('click', correrImprevisto);
  $('archivo-tarimas').addEventListener('change', leerArchivoTarimas);
  $('btn-plantilla-tarimas').addEventListener('click', plantillaTarimas);
  $('buscar-tarima').addEventListener('input', pintarTarimas);
  $('tabla-cupos').addEventListener('input', sumarCupos);
  $('btn-guardar-cupos').addEventListener('click', guardarCupos);
  $('btn-guardar-config').addEventListener('click', guardarConfig);
  $('btn-agregar-tarifa').addEventListener('click', agregarTarifa);
  $('btn-agregar-transportista').addEventListener('click', () => guardarTransportista($('nt-nombre').value, $('nt-destinos').value, $('nt-tope').value, true, null));
  $('btn-flota-sugerido').addEventListener('click', tomarSugerido);
  $('btn-flota-guardar').addEventListener('click', guardarCambiosFlota);
  $('btn-flota-estado').addEventListener('click', cambiarEstadoPedido);
  $('btn-flota-agregar').addEventListener('click', agregarFilaFlota);
  $('btn-flota-copiar').addEventListener('click', copiarAsuntos);
  $('btn-uni-guardar').addEventListener('click', guardarUnidad);
  $('btn-uni-limpiar').addEventListener('click', limpiarUnidad);
  iniciarEntradas();
  await cargarSemana();
})();

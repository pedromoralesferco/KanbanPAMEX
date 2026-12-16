// Planificación · entradas: correo de Importaciones (Graph), repedido en Excel, disponibilidad de flota y unidades.
// Todo lo que se lee es una PROPUESTA: el servidor la deja lista cada 30 minutos (/api/lectura → desp_lectura) o se pide al
// momento (/api/correo); aquí se muestra y una persona la confirma.
// Se carga antes de planificacion.js (usa P, $, esc, num y sb cuando ya existen).
'use strict';

async function apiCorreo(cuerpo) {
  const s = await Pamex.sesion();
  if (!s) { window.location.replace('index.html'); throw new Error('Sin sesión'); }
  const r = await fetch('/api/correo', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + s.access_token }, body: JSON.stringify(cuerpo)
  });
  let d = null;
  try { d = await r.json(); } catch (e) { /* respuesta no JSON */ }
  if (!r.ok) throw new Error((d && d.error) || ('El lector respondió ' + r.status + '.'));
  return d;
}
async function aBase64(f) {
  if (f.size > 2.8 * 1024 * 1024) throw new Error(f.name + ': el archivo pasa de 2.8 MB.');
  const b = new Uint8Array(await f.arrayBuffer()); let s = '';
  for (let i = 0; i < b.length; i += 32768) s += String.fromCharCode.apply(null, b.subarray(i, i + 32768));
  return { nombre: f.name, base64: btoa(s) };
}
const claveP = (v, t) => (v || '').toUpperCase().replace(/[^A-Z0-9]/g, '').replace(new RegExp('^' + t + '0?(?=\\d)'), '');   // C-222BBB = 222BBB
const claveUnidad = u => u.cabezal ? claveP(u.cabezal, 'C') : (u.piloto || '').toUpperCase().replace(/[^A-Z0-9]/g, '');

// ---------------------------------------------------------------- repedido → tarimas
function htmlRepedido(r, i) {
  const ya = P.tarimas.filter(t => t.fuente === r.fuente).length;
  const otras = P.tarimas.filter(t => !/^repedido /.test(t.fuente || '')).length;
  return '<div class="propuesta"><h3>' + esc(r.destino) + ' · corte ' + esc(etiquetaDia(r.corte)) + '</h3>' +
    '<p>' + num(r.tarimas.length) + ' tarimas · ' + num(r.skus) + ' SKU · ' + num(r.kg) + ' kg · ' + num(r.urgentes) + ' urgentes · entran a la cola el ' + esc(etiquetaDia(r.disponible)) +
    '<br><span class="nota">' + esc(r.archivo) + (r.recibido ? ' · recibido ' + esc(r.recibido.replace('T', ' ')) : '') + '</span></p>' +
    (r.sin_peso_real.length ? '<details><summary class="mal">' + num(r.tarimas_sin_peso_real) + ' tarimas (' + r.sin_peso_real.length + ' SKU) usan el peso del repedido, sin confirmar con un armado</summary><p class="nota">' + esc(r.sin_peso_real.join(', ')) + '</p></details>' : '') +
    (r.pesos_corregidos.length ? '<details><summary>' + r.pesos_corregidos.length + ' SKU con el peso corregido según los armados</summary><p class="nota">' +
      r.pesos_corregidos.map(c => esc(c.codigo) + ': ' + num(c.kg_repedido) + ' → ' + num(c.kg_real) + ' kg por tarima').join(' · ') + '</p></details>' : '') +
    (r.avisos.length ? '<p class="mal">' + esc(r.avisos.join(' · ')) + '</p>' : '') +
    (ya ? '<p class="nota">Este corte ya está cargado (' + ya + ' tarimas)' + (cargaVieja(r) ? '. <span class="mal">Este correo llegó después: es una versión más nueva.</span>' : ': se reemplaza.') + '</p>' : '') +
    (otras ? '<p class="mal">La semana ya tiene ' + num(otras) + ' tarimas cargadas por CSV; revise que no sean las mismas.</p>' : '') +
    (escribe() ? '<button class="btn btn-primario" data-rep="' + i + '">Cargar en ' + esc(P.semana) + '</button>' : '') + '</div>';
}
function pintarRepedidos(caja, lista) {
  caja.hidden = !lista.length;
  caja.innerHTML = lista.map(htmlRepedido).join('');
  caja.querySelectorAll('[data-rep]').forEach(b => b.addEventListener('click', async () => {
    const r = lista[Number(b.dataset.rep)]; b.disabled = true;
    const { data, error } = await sb.rpc('desp_cargar_tarimas', { p_semana: P.semana, p_filas: r.tarimas, p_fuente: r.fuente });
    if (error) { Pamex.aviso(Pamex.error(error), 'error'); b.disabled = false; return; }
    Pamex.aviso(data + ' tarimas del ' + r.fuente + ' cargadas en ' + P.semana + '. Corra el motor para planificarlas.', 'ok');
    await cargarSemana();
    await cargasDeRepedidos(); pintarCorreo(); pintarRepedidos(caja, lista);
  }));
}
async function leerRepedidos(ev) {
  const fs = [...ev.target.files]; if (!fs.length) return;
  const ok = [], mal = [];
  for (const f of fs) {
    try { ok.push(await apiCorreo({ accion: 'repedido', archivo: await aBase64(f), pesos: P.pesos })); }
    catch (e) { mal.push(f.name + ': ' + e.message); }
  }
  ev.target.value = '';
  if (mal.length) Pamex.aviso(mal.join(' · '), 'error');
  pintarRepedidos($('repedido-previa'), ok);
}
async function leerPesos(ev) {
  const fs = [...ev.target.files]; if (!fs.length) return;
  const m = {}; const mal = [];
  for (const f of fs) {
    try { (await apiCorreo({ accion: 'armado', archivo: await aBase64(f) })).pesos.forEach(p => { m[p.codigo] = p.kg_caja; }); }
    catch (e) { mal.push(f.name + ': ' + e.message); }
  }
  ev.target.value = '';
  const filas = Object.entries(m).map(([codigo, kg_caja]) => ({ codigo, kg_caja }));
  if (filas.length) {
    const { data, error } = await sb.rpc('desp_guardar_pesos', { p_filas: filas, p_fuente: fs.length + ' armado/s' });
    if (error) mal.push(Pamex.error(error));
    else {
      Object.assign(P.pesos, m); pintarPesos(); cargarBitacora();
      if (!mal.length) Pamex.aviso(data + ' SKU con peso real actualizado.', 'ok');
    }
  }
  if (mal.length) Pamex.aviso(mal.join(' · '), 'error');
}
function pintarPesos() { $('pesos-cuenta').textContent = num(Object.keys(P.pesos).length) + ' SKU con peso real.'; }

// ---------------------------------------------------------------- disponibilidad de flota
function dispDe(f, tr) { return P.disponibilidad.find(d => d.fecha === f && d.transportista === tr) || null; }
function pintarDisponibilidad() {
  const trs = P.transportistas.filter(t => t.activo); const t = $('tabla-disp');
  if (!trs.length) { t.innerHTML = '<tbody><tr><td class="vacio">Sin transportistas en el catálogo (Configuración).</td></tr></tbody>'; return; }
  const cams = P.plan ? camionesDe(P.filas) : [];
  const pie = P.dias.map(f => {
    const hay = trs.reduce((s, x) => { const d = dispDe(f, x.nombre); const n = d ? d.unidades : x.tope_dia; return n === null || n === undefined ? Infinity : s + n; }, 0);
    const pide = cams.filter(c => c.fecha === f).length;
    return '<td class="n"><b class="' + (hay < pide ? 'mal' : '') + '">' + (hay === Infinity ? 'sin tope' : hay) + '</b>' + (P.plan ? '<div class="nota">plan: ' + pide + '</div>' : '') + '</td>';
  }).join('');
  t.innerHTML = '<thead><tr><th>Transportista</th>' + P.dias.map(f => '<th class="n">' + esc(etiquetaDia(f)) + '</th>').join('') + '</tr></thead><tbody>' +
    trs.map(x => '<tr><td><b>' + esc(x.nombre) + '</b><div class="nota">' + esc((x.destinos || []).join(', ')) + '</div></td>' + P.dias.map(f => {
      const d = dispDe(f, x.nombre);
      return '<td class="n"><input type="number" min="0" max="60" data-f="' + f + '" data-tr="' + esc(x.nombre) + '" value="' + (d ? d.unidades : '') + '" placeholder="' + esc(x.tope_dia ?? '—') +
        '" aria-label="Unidades de ' + esc(x.nombre) + ' el ' + esc(etiquetaDia(f)) + '"' + (escribe() ? '' : ' disabled') + '></td>';
    }).join('') + '</tr>').join('') + '<tr><td>Total del día</td>' + pie + '</tr></tbody>';
}
async function guardarDisponibilidad() {
  const filas = []; let mal = false;
  $('tabla-disp').querySelectorAll('input').forEach(i => {
    const d = dispDe(i.dataset.f, i.dataset.tr); const v = i.value === '' ? null : Number(i.value);
    if (i.validity.badInput || (v !== null && (!Number.isInteger(v) || v < 0 || v > 60))) { mal = true; i.classList.add('falta'); return; }
    i.classList.remove('falta');
    if (v !== (d ? d.unidades : null)) filas.push({ fecha: i.dataset.f, transportista: i.dataset.tr, unidades: v });
  });
  if (mal) { Pamex.aviso('Las unidades van de 0 a 60, sin decimales.', 'error'); return; }
  if (!filas.length) { Pamex.aviso('No hay cambios de disponibilidad.', 'error'); return; }
  const { error } = await sb.rpc('desp_guardar_disponibilidad', { p_filas: filas });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  const r = await sb.from('desp_disponibilidad').select('*').gte('fecha', P.dias[0]).lte('fecha', P.dias[P.dias.length - 1]);
  if (r.error) { Pamex.aviso(Pamex.error(r.error), 'error'); return; }
  P.disponibilidad = r.data; pintarDisponibilidad(); cargarBitacora();
  Pamex.aviso('Disponibilidad guardada (' + filas.length + ' cambio/s).' + (P.plan ? ' Corra el motor para repartir los camiones con estos datos.' : ''), 'ok');
}
function disponibilidadMotor() { return P.disponibilidad.map(d => ({ fecha: d.fecha, transportista: d.transportista, unidades: d.unidades })); }

// ---------------------------------------------------------------- unidades: pegar, Excel y catálogo
let UNI_PREVIA = [];
async function cargarCatalogoUnidades() {            // el catálogo son las unidades ya confirmadas antes: no se mantiene aparte
  const { data, error } = await sb.from('desp_unidad').select('*').order('id', { ascending: false }).limit(1000);
  if (error) return;
  P.catUnidades = data;
  const unicos = c => [...new Set(data.map(u => u[c]).filter(Boolean))].sort();
  $('lista-pilotos').innerHTML = unicos('piloto').map(v => '<option value="' + esc(v) + '">').join('');
  $('lista-cabezales').innerHTML = unicos('cabezal').map(v => '<option value="' + esc(v) + '">').join('');
}
function completarUnidad(campo) {
  const v = $('uni-' + campo).value.trim().toUpperCase(); if (!v) return;
  const u = P.catUnidades.find(x => (x[campo] || '').toUpperCase() === v); if (!u) return;
  ['piloto', 'licencia', 'cabezal', 'plataforma', 'pies', 'caat', 'economico'].forEach(c => { if (!$('uni-' + c).value) $('uni-' + c).value = u[c] || ''; });
}
function avisosCatalogo(u) {
  const av = []; const cat = P.catUnidades;
  const p = u.piloto && cat.find(x => (x.piloto || '').toUpperCase() === u.piloto.toUpperCase() && x.licencia);
  if (p && u.licencia && p.licencia.replace(/\D/g, '') !== u.licencia.replace(/\D/g, '')) av.push('antes venía con licencia ' + p.licencia);
  const conocido = cat.some(x => claveP(x.cabezal, 'C') === claveP(u.cabezal, 'C'));
  const c = u.cabezal && u.plataforma && !conocido && cat.find(x => claveP(x.plataforma, 'TC') === claveP(u.plataforma, 'TC') && x.cabezal);
  if (c) av.push('esa plataforma venía con el cabezal ' + c.cabezal);
  return av;
}
async function leerUnidades(cuerpo) {
  const b = $('btn-uni-leer'); b.disabled = true;
  try {
    const r = await apiCorreo({ accion: 'unidades', ...cuerpo });
    if (!r.unidades.length) throw new Error('No se encontraron unidades. Se necesita al menos el cabezal o la plataforma de cada una.');
    previaUnidades(r.unidades);
  } catch (e) { Pamex.aviso(e.message, 'error'); $('uni-previa').hidden = true; }
  finally { b.disabled = false; }
}
function previaUnidades(us) {
  const x = FLOTA_SEL; const ya = P.unidades.filter(u => u.pedido_id === x.pedido.id);
  let cupo = x.pedido.camiones - ya.length;
  UNI_PREVIA = us.map(u => {
    const igual = ya.find(y => claveUnidad(y) === claveUnidad(u));
    const accion = u.baja ? (igual ? 'quitar' : 'nada') : (igual ? 'nada' : 'agregar');
    if (accion === 'quitar') cupo++;
    return { u, igual, accion };
  });
  UNI_PREVIA.forEach(p => { p.marcar = p.accion === 'quitar' || (p.accion === 'agregar' && cupo-- > 0); });
  const texto = { quitar: 'Dar de baja', agregar: 'Agregar' };
  $('uni-previa').hidden = false;
  $('uni-previa').innerHTML = '<h3>Se leyeron ' + us.length + ' unidades</h3><div class="tabla-envoltura"><table class="tabla"><thead><tr><th></th><th>Acción</th><th>Piloto</th><th>Licencia</th><th>Cabezal</th><th>TC</th><th>Pies</th><th>CAAT</th><th>Económico</th><th>Revisar</th></tr></thead><tbody>' +
    UNI_PREVIA.map((p, i) => {
      const u = p.u; const av = p.accion === 'agregar' ? [...(u.avisos || []), ...avisosCatalogo(u)] : [];
      if (p.accion === 'agregar' && !p.marcar) av.push('pasa de las ' + x.pedido.camiones + ' pedidas');
      return '<tr class="' + (u.baja ? 'uni-baja' : '') + '"><td>' + (p.accion === 'nada' ? '' : '<input type="checkbox" data-i="' + i + '"' + (p.marcar ? ' checked' : '') + ' aria-label="' + esc(texto[p.accion] + ' ' + (u.cabezal || u.piloto || '')) + '">') + '</td><td>' +
        (texto[p.accion] || (u.baja ? 'Cancelada, no estaba cargada' : 'Ya está')) + '</td><td>' + esc(u.piloto || '') + '</td><td>' + esc(u.licencia || '') + '</td><td>' + esc(u.cabezal || '') + '</td><td>' +
        esc(u.plataforma || '') + '</td><td>' + esc(u.pies || '') + '</td><td>' + esc(u.caat || '') + '</td><td>' + esc(u.economico || '') + '</td><td>' +
        (av.length ? '<span class="mal">' + esc(av.join('; ')) + '</span>' : '') + (u.nota ? '<div class="nota">' + esc(u.nota) + '</div>' : '') + '</td></tr>';
    }).join('') + '</tbody></table></div>' +
    (escribe() && UNI_PREVIA.some(p => p.accion !== 'nada') ? '<button class="btn btn-primario" id="btn-uni-aplicar">Guardar las marcadas</button>' : '');
  if ($('btn-uni-aplicar')) $('btn-uni-aplicar').onclick = aplicarUnidades;
}
async function aplicarUnidades() {
  const sel = [...$('uni-previa').querySelectorAll('input:checked')].map(i => UNI_PREVIA[Number(i.dataset.i)]);
  if (!sel.length) { Pamex.aviso('Marque al menos una unidad.', 'error'); return; }
  $('btn-uni-aplicar').disabled = true;
  const x = FLOTA_SEL; let altas = 0, bajas = 0, sinCamion = 0;
  try {
    for (const p of sel.filter(s => s.accion === 'quitar')) {
      const { error } = await sb.rpc('desp_borrar_unidad', { p_id: p.igual.id }); if (error) throw error;
      bajas++; P.unidades = P.unidades.filter(u => u.id !== p.igual.id);
    }
    const usados = P.unidades.filter(u => u.pedido_id === x.pedido.id).map(u => Number(u.camion));
    const libres = camionesDisponibles(x).filter(c => c.transportista === x.transportista && usados.indexOf(c.n) < 0).map(c => c.n);
    for (const p of sel.filter(s => s.accion === 'agregar')) {
      const d = { id: null, pedido_id: x.pedido.id, camion: libres.length ? libres[0] : null };
      CAMPOS_UNIDAD.forEach(c => { d[c] = p.u[c] || null; });
      const { error } = await sb.rpc('desp_guardar_unidad', { p: d }); if (error) throw error;
      altas++; if (libres.length) libres.shift(); else sinCamion++;
    }
    Pamex.aviso([altas ? altas + ' unidad/es agregadas' : '', bajas ? bajas + ' dada/s de baja' : '', sinCamion ? sinCamion + ' sin ligar a un camión del plan' : ''].filter(Boolean).join(' · ') + '.', 'ok');
    $('uni-previa').hidden = true; $('uni-texto').value = '';
  } catch (e) { Pamex.aviso(Pamex.error(e) + (altas + bajas ? ' (antes se guardaron ' + (altas + bajas) + ' cambios)' : ''), 'error'); $('uni-previa').hidden = true; }
  await recargarFlota(); await cargarCatalogoUnidades(); pintarUnidades();
}

// ---------------------------------------------------------------- correo: lectura automática
const CADA_MIN = 30; const ATRASO_MIN = 100;          // tres lecturas perdidas: algo no está corriendo
let LECTURA = null;                                   // última fila de desp_lectura
const haceCuanto = t => { const m = Math.max(0, Math.round((Date.now() - new Date(t)) / 60000));
  return m < 1 ? 'hace un momento' : m < 60 ? 'hace ' + m + ' min' : m < 2880 ? 'hace ' + Math.round(m / 60) + ' h' : 'hace ' + Math.round(m / 1440) + ' días'; };

// Cuándo se cargó cada repedido, en cualquier semana: {fuente: fecha}. Con eso se sabe qué falta confirmar.
async function cargasDeRepedidos() {
  const m = {};
  await Promise.all(((P.correo && P.correo.repedidos) || []).map(async r => {
    const { data } = await sb.from('desp_tarima').select('cargado_en').eq('fuente', r.fuente).order('cargado_en', { ascending: false }).limit(1);
    if (data && data.length) m[r.fuente] = data[0].cargado_en;
  }));
  P.cargas = m;
}
function cargaVieja(r) { const c = (P.cargas || {})[r.fuente]; return !!(c && r.recibido && new Date(c) < new Date(r.recibido + ':00-06:00')); }
function unidadesPendientes(g) {                      // altas sin cargar o bajas que siguen cargadas, de hoy en adelante
  if (!g.fecha || g.fecha < hoyIso() || P.dias.indexOf(g.fecha) < 0) return false;
  const ped = P.pedidos.find(p => p.fecha === g.fecha && p.destino === g.destino && p.transportista === g.transportista);
  const esta = u => !!ped && P.unidades.some(y => y.pedido_id === ped.id && claveUnidad(y) === claveUnidad(u));
  return g.unidades.some(u => u.baja ? esta(u) : !esta(u));
}
function pintarPendientes() {
  const c = P.correo; const b = $('correo-pend'); if (!b) return;
  const n = !c || !escribe() ? 0 : c.repedidos.filter(r => !(P.cargas || {})[r.fuente] || cargaVieja(r)).length + c.unidades.filter(unidadesPendientes).length;
  b.hidden = !n; b.textContent = n; b.title = n + ' por confirmar';
}
function pintarLectura() {
  const l = LECTURA; const e = $('correo-auto'); if (!e) return;
  if (!escribe()) { e.textContent = ''; return; }
  if (!l) { e.innerHTML = '<span class="mal">La lectura automática todavía no está activa.</span>'; return; }
  const vieja = !l.leido_en || Date.now() - new Date(l.leido_en) > ATRASO_MIN * 60000;
  e.innerHTML = (l.leido_en ? '<span class="' + (vieja ? 'mal' : '') + '">Lectura automática: ' + haceCuanto(l.leido_en) + '</span> (' + Pamex.fecha(l.leido_en) + '), cada ' + CADA_MIN + ' min.' : '<span class="mal">La lectura automática todavía no ha funcionado.</span>') +
    (l.error ? ' <span class="mal">El último intento falló: ' + esc(l.error) + '</span>' : vieja && l.leido_en ? ' <span class="mal">Está atrasada: avise al administrador.</span>' : '');
}
async function cargarLectura() {
  if (!escribe()) return;
  const { data, error } = await sb.from('desp_lectura').select('*').limit(1);
  if (error) { LECTURA = null; pintarLectura(); return; }                 // sin el script 09: solo búsqueda manual
  const antes = LECTURA; LECTURA = data[0] || null; pintarLectura();
  if (!LECTURA || !LECTURA.datos || (antes && antes.leido_en === LECTURA.leido_en)) return;
  if (P.correoManual && new Date(LECTURA.leido_en) - P.correoManual < CADA_MIN * 60000) return;   // no quita de la vista lo que se acaba de buscar a mano
  P.correo = LECTURA.datos; P.correoManual = null;
  await cargasDeRepedidos(); pintarCorreo();
}

// ---------------------------------------------------------------- correo: búsqueda al momento
async function estadoCorreo() {
  if (!escribe()) { $('correo-estado').textContent = 'Solo aprobador o administrador lee el buzón.'; return; }
  try {
    const r = await apiCorreo({ accion: 'estado' });
    $('correo-estado').innerHTML = r.simulado ? '<span class="mal">Simulado: correos de muestra guardados en esta computadora, no es el buzón en vivo.</span>'
      : r.configurado ? 'Buzón conectado (solo lectura).'
        : '<span class="mal">El buzón todavía no está conectado: falta que IT autorice la lectura. Mientras tanto, suba el repedido en Tarimas y pegue las unidades en Pedido de flota.</span>';
    $('btn-correo-buscar').disabled = !r.configurado;
  } catch (e) { $('correo-estado').textContent = e.message; }
}
async function buscarCorreo() {
  const b = $('btn-correo-buscar'); b.disabled = true; b.textContent = 'Buscando…';
  try {
    const r = await apiCorreo({ accion: 'buscar', desde: $('correo-desde').value, pesos: P.pesos });
    P.correo = r; P.correoManual = new Date();
    await cargasDeRepedidos(); pintarCorreo();
  } catch (e) { Pamex.aviso(e.message, 'error'); }
  finally { b.disabled = false; b.textContent = 'Buscar ahora'; }
}
function filaUnidadesCorreo(g, i) {
  const ped = P.pedidos.find(p => p.fecha === g.fecha && p.destino === g.destino && p.transportista === g.transportista);
  const altas = g.unidades.filter(u => !u.baja); const bajas = g.unidades.length - altas.length;
  const cargadas = ped ? altas.filter(u => P.unidades.some(y => y.pedido_id === ped.id && claveUnidad(y) === claveUnidad(u))).length : 0;
  const av = altas.filter(u => u.avisos.length).length;
  const fuera = !g.fecha || P.dias.indexOf(g.fecha) < 0;
  return '<tr><td>' + esc(g.recibido.replace('T', ' ')) + '</td><td><b>' + esc(g.transportista) + '</b></td><td>' + esc(g.destino) + '</td><td>' +
    (g.fecha ? esc(etiquetaDia(g.fecha)) : '<span class="mal">sin fecha</span>') + '</td><td class="n">' + altas.length + (g.camiones ? ' de ' + g.camiones : '') + '</td><td>' +
    [bajas ? '<span class="mal">' + bajas + ' cancelada/s</span>' : '', av ? '<span class="mal">' + av + ' con datos por revisar</span>' : '', cargadas ? cargadas + ' ya cargada/s' : ''].filter(Boolean).join(' · ') +
    '</td><td>' + (fuera ? '<span class="nota">fuera de ' + esc(P.semana) + '</span>' : '<button class="btn" data-uni="' + i + '">' + (ped ? 'Revisar' : 'Crear pedido y revisar') + '</button>') + '</td></tr>';
}
function filaEstatus(f) {
  const u = P.unidades.find(x => claveP(x.cabezal, 'C') === claveP(f.cabezal, 'C'));
  const casi = !u && P.unidades.find(x => x.plataforma && claveP(x.plataforma, 'TC') === claveP(f.plataforma, 'TC'));
  return '<tr>' + ['cabezal', 'plataforma', 'transportista', 'destino', 'estatus', 'ubicacion', 'ingreso', 'salida', 'despacho', 'carta_porte'].map(c => '<td>' + esc(f[c] || '') + '</td>').join('') + '<td>' +
    (u ? 'Confirmada' : casi ? '<span class="mal">la plataforma coincide, pero se confirmó con el cabezal ' + esc(casi.cabezal || '?') + '</span>' : '<span class="nota">no está en ' + esc(P.semana) + '</span>') + '</td></tr>';
}
function pintarCorreo() {
  pintarPendientes();
  const c = P.correo; if (!c) return;
  $('correo-resumen').textContent = (P.correoManual ? 'Búsqueda manual. ' : '') + 'Se revisaron los asuntos de ' + num(c.revisados) + ' correos y se abrieron ' + num(c.abiertos) + '.';
  $('correo-avisos').innerHTML = c.avisos.map(a => '<li>' + esc(a) + '</li>').join('');
  const cr = $('correo-repedidos');
  if (c.repedidos.length) pintarRepedidos(cr, c.repedidos);
  else cr.innerHTML = '<p class="vacio">Sin repedidos de HUB o Totonicapán en esas fechas.</p>';
  const tu = $('correo-unidades').querySelector('tbody');
  tu.innerHTML = c.unidades.map(filaUnidadesCorreo).join('') || '<tr><td colspan="7" class="vacio">Sin confirmaciones de unidades en esas fechas.</td></tr>';
  tu.querySelectorAll('[data-uni]').forEach(b => b.addEventListener('click', () => revisarUnidades(c.unidades[Number(b.dataset.uni)])));
  $('correo-estatus-titulo').textContent = 'Estatus en el predio' + (c.estatus ? ' · ' + c.estatus.recibido.replace('T', ' ') : '');
  $('correo-estatus').querySelector('tbody').innerHTML = c.estatus ? c.estatus.filas.map(filaEstatus).join('') : '<tr><td colspan="11" class="vacio">Sin estatus del predio en esas fechas.</td></tr>';
}
async function revisarUnidades(g) {
  const buscar = () => filasFlota().find(x => x.pedido && x.fecha === g.fecha && x.destino === g.destino && x.transportista === g.transportista);
  let x = buscar();
  if (!x) {
    const n = Math.max(g.camiones || 0, g.unidades.filter(u => !u.baja).length) || 1;
    await guardarPedido([{ fecha: g.fecha, destino: g.destino, transportista: g.transportista, camiones: n, estado: 'enviado' }], 'Pedido creado desde el correo: ' + n + ' camión/es.');
    x = buscar(); if (!x) return;
  }
  cambiarVista('flota'); abrirUnidades(x); previaUnidades(g.unidades);
}

function iniciarEntradas() {
  const hace = n => { const d = new Date(hoyIso() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - n); return iso(d); };
  $('correo-desde').max = hace(0); $('correo-desde').min = hace(14); $('correo-desde').value = hace(4);
  $('btn-correo-buscar').addEventListener('click', buscarCorreo);
  $('archivo-repedido').addEventListener('change', leerRepedidos);
  $('archivo-pesos').addEventListener('change', leerPesos);
  $('btn-disp-guardar').addEventListener('click', guardarDisponibilidad);
  $('btn-uni-leer').addEventListener('click', () => leerUnidades({ texto: $('uni-texto').value }));
  $('uni-archivo').addEventListener('change', async ev => {
    const f = ev.target.files[0]; if (!f) return;
    try { await leerUnidades({ archivo: await aBase64(f) }); } catch (e) { Pamex.aviso(e.message, 'error'); }
    ev.target.value = '';
  });
  $('uni-piloto').addEventListener('change', () => completarUnidad('piloto'));
  $('uni-cabezal').addEventListener('change', () => completarUnidad('cabezal'));
  estadoCorreo(); cargarCatalogoUnidades(); cargarLectura();
  setInterval(() => { if (!document.hidden) cargarLectura(); }, 5 * 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) cargarLectura(); });
}

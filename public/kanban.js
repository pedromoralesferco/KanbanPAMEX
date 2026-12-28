// PAMEX Kanban · Tablero de lotes, detalle, aprobar / eliminar y saldos.
// Lee las vistas pamex.v_kanban_lotes y pamex.v_saldos (respetan la RLS del usuario).
// Aprobar y eliminar se hacen SOLO con las funciones de la base (pamex.aprobar_lote,
// pamex.eliminar_lote), que vuelven a revisar el rol y las reglas.
'use strict';

const ESTADOS = { 1: 'Pendiente', 2: 'Factura GB', 3: 'OC destino', 4: 'Completado' };
const SEMAFOROS = { 0: ['Sin validar', 's0'], 1: ['OK', 's1'], 2: ['Alerta', 's2'], 3: ['Error', 's3'] };
let lotes = [];
let saldos = [];
let temporizador = null;

function semaforo(v) {
  const s = SEMAFOROS[v] || ['—', 's0'];
  return '<span class="semaforo ' + s[1] + '">' + s[0] + '</span>';
}

// ------------------------------------------------------------------ Tablero
async function cargarLotes() {
  const { data, error } = await sb.from('v_kanban_lotes').select('*').order('cargado_en', { ascending: false });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  lotes = data || [];
  document.getElementById('actualizado').textContent = 'Actualizado ' + new Date().toLocaleTimeString('es-GT');
  pintarTablero();
}

function coincide(l) {
  const q = document.getElementById('buscar').value.trim().toLowerCase();
  const pais = document.getElementById('filtro-pais').value;
  const sem = document.getElementById('filtro-semaforo').value;
  if (pais && l.pais !== pais) return false;
  if (sem !== '' && String(l.semaforo) !== sem) return false;
  if (document.getElementById('ocultar-completados').checked && l.estado === 4) return false;
  if (!q) return true;
  return [l.id_lote, l.facturas_gb, l.oc_destino, l.archivo_origen, l.ultimo_error].join(' ').toLowerCase().indexOf(q) >= 0;
}

function tarjeta(l) {
  const err = l.ultimo_error ? '<div class="t-error" title="' + Pamex.esc(l.ultimo_error) + '">⚠ ' + Pamex.esc(l.ultimo_error) + '</div>' : '';
  const docs = [];
  if (l.facturas_gb) docs.push('Factura ' + Pamex.esc(l.facturas_gb));
  if (l.oc_destino) docs.push('OC ' + Pamex.esc(l.oc_destino));
  const aprob = l.aprobado
    ? '<span class="chip chip-ok" title="' + Pamex.esc((l.aprobado_por_email || '') + ' · ' + Pamex.fecha(l.aprobado_en)) + '">Aprobado</span>'
    : '<span class="chip">Sin aprobar</span>';
  return '<article class="tarjeta borde-' + Pamex.esc(l.semaforo) + '" data-lote="' + Pamex.esc(l.id_lote) + '" data-pais="' + Pamex.esc(l.pais) + '" tabindex="0">' +
    '<div class="t-cabeza"><strong>' + Pamex.esc(l.id_lote) + '</strong><span>' + Pamex.chipAmbiente(l.ambiente) + ' <span class="pais">' + Pamex.esc(l.pais) + '</span></span></div>' +
    '<div class="t-fila">' + semaforo(l.semaforo) + aprob + '</div>' +
    '<div class="t-dato">' + Pamex.esc(l.lineas) + ' línea(s) · ' + Pamex.num(l.qty_total) + ' unid.</div>' +
    (docs.length ? '<div class="t-dato t-docs">' + docs.join(' · ') + '</div>' : '') +
    err +
    '<div class="t-pie">' + Pamex.esc(Pamex.fecha(l.ultima_actividad || l.cargado_en)) + '</div>' +
    '</article>';
}

function pintarTablero() {
  for (let e = 1; e <= 4; e++) {
    const del = lotes.filter(l => (l.estado || 1) === e && coincide(l));
    document.getElementById('col-' + e).innerHTML = del.length ? del.map(tarjeta).join('') : '<p class="vacio">Sin lotes</p>';
    document.getElementById('c' + e).textContent = del.length;
  }
  document.querySelectorAll('.tarjeta').forEach(t => {
    const abrir = () => abrirDetalle(t.dataset.lote, t.dataset.pais);
    t.addEventListener('click', abrir);
    t.addEventListener('keydown', ev => { if (ev.key === 'Enter') abrir(); });
  });
}

// ------------------------------------------------------------------ Detalle
async function abrirDetalle(idLote, pais) {
  const l = lotes.find(x => x.id_lote === idLote && x.pais === pais);
  if (!l) return;
  const { data, error } = await sb.from('control_lineas').select('*').eq('id_lote', idLote).eq('pais', pais).order('num_fila');
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  const lineas = data || [];

  document.getElementById('det-titulo').textContent = l.id_lote + ' · ' + l.pais;
  document.getElementById('det-sub').innerHTML = 'Estado: <b>' + Pamex.esc(l.estado_nombre || ESTADOS[l.estado] || '') + '</b> · ' + semaforo(l.semaforo) +
    ' · Archivo: ' + Pamex.esc(l.archivo_origen || '—') + ' · Cargado ' + Pamex.esc(Pamex.fecha(l.cargado_en));
  document.getElementById('det-resumen').innerHTML =
    '<div><span>Líneas</span><b>' + Pamex.esc(l.lineas) + '</b></div>' +
    '<div><span>Cantidad</span><b>' + Pamex.num(l.qty_total) + '</b></div>' +
    '<div><span>Con error</span><b>' + Pamex.esc(l.lineas_error_validacion || 0) + '</b></div>' +
    '<div><span>Con alerta</span><b>' + Pamex.esc(l.lineas_alerta || 0) + '</b></div>' +
    '<div><span>Aprobado</span><b>' + (l.aprobado ? Pamex.esc((l.aprobado_por_email || 'Sí') + ' · ' + Pamex.fecha(l.aprobado_en)) : 'No') + '</b></div>' +
    '<div><span>Factura GB</span><b>' + Pamex.esc(l.facturas_gb || '—') + '</b></div>' +
    '<div><span>OC destino</span><b>' + Pamex.esc(l.oc_destino || '—') + '</b></div>';

  // Acciones: la base vuelve a validar todo; aquí solo se muestra lo que tiene sentido
  const acc = [];
  const todasPendientes = lineas.length > 0 && lineas.every(x => x.estado === 1);
  const validas = lineas.every(x => x.semaforo === 1 || x.semaforo === 2);
  if (Pamex.puedeAprobar() && !l.aprobado && todasPendientes) {
    if (validas) acc.push('<button class="btn btn-primario" id="btn-aprobar">Aprobar lote</button>');
    else acc.push('<span class="nota">No se puede aprobar: hay líneas con error o sin validar. Para corregir, elimine el lote y vuelva a cargar el CSV.</span>');
    acc.push('<button class="btn btn-peligro" id="btn-eliminar">Eliminar lote</button>');
  } else if (l.aprobado && l.estado < 4) {
    acc.push('<span class="nota">Aprobado: el robot lo procesará en su próxima corrida (PAMEX_Procesar en modo Crear).</span>');
  } else if (!Pamex.puedeAprobar()) {
    acc.push('<span class="nota">Su rol (' + Pamex.esc(Pamex.rol) + ') es de solo lectura.</span>');
  }
  document.getElementById('det-acciones').innerHTML = acc.join(' ');
  const ba = document.getElementById('btn-aprobar');
  if (ba) ba.onclick = () => aprobar(l);
  const be = document.getElementById('btn-eliminar');
  if (be) be.onclick = () => eliminar(l);

  document.getElementById('det-lineas').innerHTML = lineas.map(x => {
    const msg = [x.ultimo_error ? '<div class="msg-error">Error: ' + Pamex.esc(x.ultimo_error) + '</div>' : '',
                 x.validacion_mensajes ? '<div class="msg">' + Pamex.esc(x.validacion_mensajes).replace(/ \| /g, '<br>') + '</div>' : ''].join('');
    return '<tr><td>' + Pamex.esc(x.num_fila) + '</td><td>' + Pamex.esc(x.ov_docnum) + '</td><td>' + Pamex.esc(x.itemcode) + '</td><td class="n">' + Pamex.num(x.qty) +
      '</td><td>' + Pamex.esc(x.ofc_docnum) + '</td><td>' + Pamex.esc(ESTADOS[x.estado] || x.estado) + '</td><td>' + semaforo(x.semaforo) +
      '</td><td>' + Pamex.esc(x.factura_docnum || '') + '</td><td>' + Pamex.esc(x.oc_docnum ? x.oc_docnum + ' (' + (x.oc_cardcode || '') + ')' : '') +
      '</td><td class="msgs">' + (msg || '<span class="ok">Sin observaciones</span>') + '</td></tr>';
  }).join('');
  document.getElementById('detalle').showModal();
}

async function aprobar(l) {
  if (!confirm('¿Aprobar el lote ' + l.id_lote + ' / ' + l.pais + '?\n\nEl robot creará la factura en GB y la OC en el país destino en su próxima corrida en modo Crear.')) return;
  const { data, error } = await sb.rpc('aprobar_lote', { p_id_lote: l.id_lote, p_pais: l.pais });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  document.getElementById('detalle').close();
  Pamex.aviso('Lote ' + l.id_lote + ' aprobado (' + data + ' línea(s)).', 'ok');
  cargarLotes();
}

async function eliminar(l) {
  const escrito = prompt('Esto elimina el lote ' + l.id_lote + ' / ' + l.pais + ' de la tabla de control (no toca SAP).\nPara confirmar, escriba el ID del lote:');
  if (escrito === null) return;
  if (escrito.trim() !== l.id_lote) { Pamex.aviso('El ID escrito no coincide. No se eliminó nada.', 'error'); return; }
  const { data, error } = await sb.rpc('eliminar_lote', { p_id_lote: l.id_lote, p_pais: l.pais });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  document.getElementById('detalle').close();
  Pamex.aviso('Lote ' + l.id_lote + ' eliminado (' + data + ' línea(s)). Ya puede volver a cargar el CSV corregido.', 'ok');
  cargarLotes();
}

// ------------------------------------------------------------------ Saldos
async function cargarSaldos() {
  const { data, error } = await sb.from('v_saldos').select('*').order('tipo').order('docnum');
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  saldos = data || [];
  pintarSaldos();
}

function pintarSaldos() {
  const q = document.getElementById('buscar-saldo').value.trim().toLowerCase();
  const tipo = document.getElementById('filtro-tipo').value;
  const soloAlertas = document.getElementById('solo-alertas').checked;
  const filas = saldos.filter(s => (!tipo || s.tipo === tipo) && (!soloAlertas || s.alerta !== 'OK') &&
    (!q || [s.docnum, s.itemcode, s.empresa].join(' ').toLowerCase().indexOf(q) >= 0));
  document.querySelector('#tabla-saldos tbody').innerHTML = filas.length ? filas.map(s => {
    const cls = s.alerta === 'OK' ? 'ok' : (s.alerta === 'SIN LECTURA DE SAP' ? 'gris' : 'mal');
    return '<tr><td>' + Pamex.esc(s.tipo) + '</td><td>' + Pamex.esc(s.empresa) + '</td><td>' + Pamex.esc(s.docnum) + '</td><td>' + Pamex.esc(s.itemcode) +
      '</td><td class="n">' + Pamex.num(s.cantidad_pedida) + '</td><td class="n">' + Pamex.num(s.open_qty_sap) + '</td><td class="n">' + Pamex.num(s.qty_tomada_pamex) +
      '</td><td class="n">' + Pamex.num(s.qty_en_cola) + '</td><td class="n ' + cls + '">' + Pamex.num(s.saldo_despues_cola) + '</td><td>' + Pamex.esc(s.lotes) +
      '</td><td class="' + cls + '">' + Pamex.esc(s.alerta) + '</td><td>' + Pamex.esc(Pamex.fecha(s.leido_en)) + '</td></tr>';
  }).join('') : '<tr><td colspan="12" class="vacio">Sin datos</td></tr>';
}

// ------------------------------------------------------------------ Inicio
function cambiarVista(v) {
  document.querySelectorAll('.pestana[data-vista]').forEach(b => b.classList.toggle('activa', b.dataset.vista === v));
  document.getElementById('vista-tablero').hidden = v !== 'tablero';
  document.getElementById('vista-saldos').hidden = v !== 'saldos';
  document.getElementById('vista-cargas').hidden = v !== 'cargas';
  if (v === 'saldos') cargarSaldos();
  if (v === 'cargas') Cargas.cargar();
}

(async () => {
  const rol = await Pamex.exigirAcceso();
  try { localStorage.setItem('pamex_modulo', 'kanban.html'); } catch (e) { /* sin almacenamiento */ }
  if (!rol) return;
  document.querySelectorAll('.pestana[data-vista]').forEach(b => b.addEventListener('click', () => cambiarVista(b.dataset.vista)));
  ['buscar', 'filtro-pais', 'filtro-semaforo', 'ocultar-completados'].forEach(id => document.getElementById(id).addEventListener('input', pintarTablero));
  ['buscar-saldo', 'filtro-tipo', 'solo-alertas'].forEach(id => document.getElementById(id).addEventListener('input', pintarSaldos));
  document.getElementById('btn-actualizar').addEventListener('click', cargarLotes);
  document.getElementById('btn-actualizar-saldos').addEventListener('click', cargarSaldos);
  Cargas.iniciar();
  await cargarLotes();
  temporizador = setInterval(() => {
    if (document.hidden || document.getElementById('detalle').open || Cargas.abierto()) return;
    if (!document.getElementById('vista-cargas').hidden) Cargas.cargar(); else cargarLotes();
  }, (window.PAMEX_CONFIG.refrescoSegundos || 60) * 1000);
  sb.auth.onAuthStateChange((ev) => { if (ev === 'SIGNED_OUT') window.location.replace('index.html'); });
})();

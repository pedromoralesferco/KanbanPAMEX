// Planificación · mudanza: vaciado de la bodega de Ciudad Hidalgo hacia el HUB Escuintla. Es temporal, por eso va como anexo con
// su propio interruptor: apagada (parametros.mudanza_activa = false) el motor no la ve, la meta del día es solo de prioridades y
// ninguna otra pestaña la menciona. La lista de tarimas (fuente MUDANZA) se carga y se quita aquí sin tocar las demás.
// Se carga antes de planificacion.js (usa P, $, esc, num y sb cuando ya existen).
'use strict';

const mudanzaActiva = () => PARAM('mudanza_activa') === true;
const planConMudanza = () => !!(P.plan && ((P.plan.parametros || {}).mudanza_activa === true || (P.plan.kpis || {}).cuadros_mudanza));

function pintarMudanza() {
  const si = mudanzaActiva();
  document.body.classList.toggle('sin-mudanza', !si && !planConMudanza());
  const ts = P.mudanza; const kg = ts.reduce((s, t) => s + Number(t.peso_bruto), 0);
  const viejas = ts.map(t => t.disponible).sort();
  $('mud-resumen').innerHTML = [['Tarimas en la lista', num(ts.length)], ['Peso', num(kg) + ' kg'], ['Cuadros que necesita (aprox.)', num(Math.ceil(kg / PESO_MAX()))], ['La más antigua', viejas[0] || '—']]
    .map(x => '<div><span>' + esc(x[0]) + '</span><b>' + esc(x[1]) + '</b></div>').join('');
  $('btn-mud-quitar').disabled = !ts.length;
  $('mud-tabla').querySelector('tbody').innerHTML = ts.length ? ts.slice(0, 500).map(t => '<tr><td>' + esc(t.tarima_id) + '</td><td>' + esc(t.disponible) + '</td><td>' + esc(t.codigo) + '</td><td>' + esc(t.descripcion) + '</td><td>' + esc(t.proveedor) +
    '</td><td class="n">' + num(t.cajas) + '</td><td class="n">' + num(t.peso_bruto) + '</td><td>' + esc(t.ov) + '</td><td>' + esc(t.ofc) + '</td></tr>').join('') + (ts.length > 500 ? '<tr><td colspan="9" class="nota">Se muestran 500 de ' + ts.length + '.</td></tr>' : '')
    : '<tr><td colspan="9" class="vacio">No hay lista de mudanza para ' + esc(P.semana) + '.</td></tr>';
  const dias = planConMudanza() && (P.plan.kpis || {}).por_dia;
  $('mud-plan-caja').hidden = !dias;
  if (dias) {
    const fuera = P.filas.filter(t => t.clase === 'MUDANZA' && !/^\d{4}-/.test(t.fecha_plan)).length;
    $('mud-plan').innerHTML = '<thead><tr>' + P.dias.map(d => '<th>' + esc(etiquetaDia(d)) + '</th>').join('') + '</tr></thead><tbody><tr>' + P.dias.map(d => '<td>' + num((dias[d] || {}).mudanza) + '</td>').join('') + '</tr></tbody>';
    $('mud-plan-nota').textContent = 'Cuadros de mudanza en el plan v' + P.plan.version + (fuera ? ' · ' + fuera + ' tarimas no caben esta semana' : '') + '. Su OV y su OFC se escriben arriba, en «OV y OFC por repedido y marca».';
  }
}

async function leerMudanza(ev) {
  const f = ev.target.files[0]; if (!f) return;
  const prev = $('mud-previa');
  try {
    const filas = normalizarTarimas(parsearCsv(await f.text()).map(x => ({ ...x, tipo: 'MUDANZA', destino: x.destino || 'HUB' })))
      .map(t => { ['urgente', 'crit', 'adu', 'meses', 'disp'].forEach(c => delete t[c]); return t; });        // se escoge por antigüedad, no por demanda
    const ya = new Set(P.tarimas.map(t => t.tarima_id)); const rep = filas.filter(t => ya.has(t.tarima_id)).length;
    prev.hidden = false;
    prev.innerHTML = '<h3>' + esc(f.name) + ': ' + filas.length + ' tarimas, ' + num(filas.reduce((s, t) => s + t.peso_bruto, 0)) + ' kg</h3>' +
      (rep ? '<p>' + rep + ' ya están en el repedido o booking de esta semana: se quedan allá.</p>' : '') + (P.mudanza.length ? '<p class="mal">Reemplaza la lista anterior (' + P.mudanza.length + ' tarimas).</p>' : '') +
      '<button class="btn btn-primario" id="btn-mud-subir">Cargar en ' + esc(P.semana) + '</button>';
    $('btn-mud-subir').onclick = async () => { $('btn-mud-subir').disabled = true; if (await subirMudanza(filas)) { prev.hidden = true; ev.target.value = ''; } else $('btn-mud-subir').disabled = false; };
  } catch (e) { prev.hidden = false; prev.innerHTML = '<p class="mal">' + esc(e.message) + '</p>'; }
}
async function subirMudanza(filas) {
  const { data, error } = await sb.rpc('desp_cargar_tarimas', { p_semana: P.semana, p_filas: filas, p_fuente: 'MUDANZA' });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return false; }
  Pamex.aviso(filas.length ? data + ' tarimas en la lista de mudanza de ' + P.semana + (mudanzaActiva() ? '.' : '. La mudanza sigue apagada.') : 'Lista de mudanza quitada.', 'ok');
  await cargarSemana();
  return true;
}
function iniciarMudanza() {
  $('archivo-mudanza').addEventListener('change', leerMudanza);
  $('btn-mud-plantilla').addEventListener('click', () => descargar('PlantillaMudanza.csv', 'tarima_id;codigo;descripcion;proveedor;cajas;peso_bruto;disponible;ov;ofc\r\n'));
  $('btn-mud-quitar').addEventListener('click', () => { if (confirm('¿Quitar la lista de mudanza de ' + P.semana + '? Las demás tarimas no se tocan.')) subirMudanza([]); });
}

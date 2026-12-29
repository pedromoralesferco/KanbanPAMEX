// Planificación · salidas: qué camiones de los armados ya salieron de México, por su factura de GB.
// El estado sale de la vista pamex.v_desp_factura (correos «Estatus de unidades» del predio + marcas a mano) y las tarimas de la
// semana que ya salieron, de pamex.v_desp_tarima_salida: el motor no las vuelve a planificar. Se carga antes de planificacion.js.
'use strict';

const ESTADO_SALIDA = {
  ENTREGADO: ['Entregada', 'sal-entregado'], DESPACHADO: ['Despachada', 'sal-despachado'], SALIO: ['Salió (deducido)', 'sal-deducido'],
  'EN PREDIO': ['En predio', 'sal-predio'], 'SIN ESTATUS': ['Sin estatus', 'sal-sin'], ANULADA: ['Anulada', 'sal-sin']
};
const salio = t => !!(P.salio && P.salio.has(t.tarima_id));

async function cargarSalidas() {                        // de la semana elegida
  P.salio = new Map(); P.facturas = null; P.ultimoEstatus = null;
  let ts;
  try { ts = await todo(() => sb.from('v_desp_tarima_salida').select('tarima_id,factura,estado,como,salio_el').eq('semana', P.semana)); }
  catch (e) { return; }              // sin el script 12 instalado, no hay facturas
  ts.forEach(t => P.salio.set(t.tarima_id, t));
  const desde = new Date(P.dias[0] + 'T12:00:00Z'); desde.setUTCDate(desde.getUTCDate() - 7);
  const ini = iso(desde), fin = P.dias[P.dias.length - 1];
  const [a, b, u] = await Promise.all([
    todo(() => sb.from('v_desp_factura').select('*').gte('fecha_armado', ini).lte('fecha_armado', fin)),
    todo(() => sb.from('v_desp_factura').select('*').gte('ultima_vez', ini + 'T00:00:00-06:00').lte('ultima_vez', fin + 'T23:59:59-06:00')),
    sb.from('desp_estatus').select('recibido').order('recibido', { ascending: false }).limit(1)
  ]);
  const m = new Map(); a.concat(b).forEach(f => m.set(f.factura, f));
  P.facturas = [...m.values()].sort((x, y) => String(x.fecha_armado || '9').localeCompare(String(y.fecha_armado || '9')) ||
    String(x.transportista || '').localeCompare(String(y.transportista || '')) || String(x.destino || '').localeCompare(String(y.destino || '')) ||
    (x.camion || 0) - (y.camion || 0) || x.factura.localeCompare(y.factura));
  P.ultimoEstatus = !u.error && u.data[0] ? u.data[0].recibido : null;
}

const horaGT = s => s ? new Date(new Date(s).getTime() - 6 * 3600e3).toISOString().slice(0, 16).replace('T', ' ') : '';

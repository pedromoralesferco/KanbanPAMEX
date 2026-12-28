// Planificación · lotes: cada cuadro (camión) del plan con la estructura que usa Operación (plantilla de Cargas).
// Las líneas salen de la vista pamex.v_desp_lote; la OV de GB y la OFC se toman del repedido y la marca (desp_documento).
// Aquí no se manda nada a Operación: se revisa qué falta y se descarga el CSV. Se carga antes de planificacion.js.
'use strict';

const MUDANZA_DESDE = 100;                              // igual que motor.MUDANZA_DESDE: los cuadros de mudanza se numeran aparte
const esMudanza = n => Number(n) > MUDANZA_DESDE;
const nCam = n => esMudanza(n) ? 'M' + (Number(n) - MUDANZA_DESDE) : String(n);
const COLS_LOTE = [['OV_GB', 'ov_gb'], ['ItemCode', 'itemcode'], ['Qty', 'qty'], ['OFC_Destino', 'ofc_destino'], ['Pais', 'pais'], ['ID_Lote', 'id_lote'],
  ['Tarimas', 'tarimas'], ['PesoBruto', 'peso_bruto'], ['PesoNeto', 'peso_neto'], ['Incoterm', 'incoterm'], ['FechaLlegada', 'fecha_llegada']];   // = PlantillaPAMEX.csv

async function cargarLotes() {                          // del plan seleccionado
  P.lotes = null; P.documentos = [];
  const d = await sb.from('desp_documento').select('*').order('referencia').order('proveedor');
  if (d.error) return;                                  // sin el script 11 instalado, no hay lotes
  P.documentos = d.data;
  P.lotes = P.plan ? await todo(() => sb.from('v_desp_lote').select('*').eq('plan_id', P.plan.id).order('fecha').order('destino').order('camion').order('num_fila')) : [];
  const v = P.dias.length ? await sb.from('desp_vobo').select('*').gte('fecha', P.dias[0]).lte('fecha', P.dias[P.dias.length - 1]) : { data: [] };
  P.vobos = v.error ? null : v.data;                    // sin el script 13, no hay columna de VOBO
  const fg = P.dias.length ? await sb.from('desp_factura_gb').select('factura,fecha,transportista,destino,camion,cuadra,tarimas,cp,mn,recibido' + (window.PAMEX_INVITADO ? ',anulada_por,anulada_en' : ',anulada_por,anulada_en,anulada_asunto,anulada_de'))
    .gte('fecha', P.dias[0]).lte('fecha', P.dias[P.dias.length - 1]).order('factura') : { data: [] };
  const gb = fg.error ? [] : fg.data;                   // sin el script 14, sin facturas
  P.facturasGB = gb.filter(f => !f.anulada_por);        // una factura anulada no cuenta en su camión: solo queda en el historial
  P.anuladas = gb.filter(f => f.anulada_por);
  const li = P.plan ? await sb.from('v_desp_camion_factura').select('*').eq('plan_id', P.plan.id) : { data: [] };
  P.liga = li.error ? [] : li.data;                     // qué factura es de qué camión, por lo que lleva (script 17)
}

// ---------------------------------------------------------------- correos de VOBO: uno por día, destino y transportista, con sus camiones
// (cada camión es una hoja de ruta: planificacion_hojas.js)
const DIAS_VOBO = ['DOMINGO', 'LUNES', 'MARTES', 'MIERCOLES', 'JUEVES', 'VIERNES', 'SABADO'];
function hojasDeRuta(cs) {
  const m = new Map();
  cs.forEach(c => {
    const tr = (c.transportista || '').toUpperCase();
    const k = c.fecha + '|' + c.destino + '|' + tr;
    if (!m.has(k)) m.set(k, { k, fecha: c.fecha, destino: c.destino, transportista: tr, cuadros: [], tarimas: 0 });
    const h = m.get(k); h.cuadros.push(c); h.tarimas += c.tarimas;
  });
  // lo que de verdad se pidió o facturó y no está en el plan (otro transportista, otro día): también es una hoja de ruta
  const dias = new Set(P.dias || []);
  [...(P.vobos || []).filter(v => v.enviado_en), ...(P.facturasGB || [])].forEach(v => {
    const k = v.fecha + '|' + v.destino + '|' + v.transportista;
    if (!m.has(k) && dias.has(v.fecha)) m.set(k, { k, fecha: v.fecha, destino: v.destino, transportista: v.transportista, cuadros: [], tarimas: 0, fuera: true });
  });
  return [...m.values()].sort((a, b) => (a.fecha + a.destino).localeCompare(b.fecha + b.destino) || (a.fuera ? 1 : 0) - (b.fuera ? 1 : 0)).map(h => {
    const d = new Date(h.fecha + 'T12:00:00');
    h.asunto = h.cuadros.length + ' ' + (h.transportista || 'POR ASIGNAR') + ' ' + h.destino + ' ' + DIAS_VOBO[d.getDay()] + ' ' + h.fecha.slice(8) + '-' + h.fecha.slice(5, 7);
    h.vobo = (P.vobos || []).find(v => v.fecha === h.fecha && v.destino === h.destino && v.transportista === h.transportista) || null;
    h.facturas = (P.facturasGB || []).filter(v => v.fecha === h.fecha && v.destino === h.destino && v.transportista === h.transportista);
    if (h.fuera) {                                       // el nombre y las tarimas, de lo que pasó de verdad
      const cam = new Set(h.facturas.map(x => x.camion || x.factura));
      h.asunto = (h.vobo && h.vobo.enviado_asunto || '').replace(/^\s*((RE|RV|FW|FWD)\s*:\s*)+/i, '') ||
        (cam.size ? cam.size + ' ' : '') + h.transportista + ' ' + h.destino + ' ' + DIAS_VOBO[d.getDay()] + ' ' + h.fecha.slice(8) + '-' + h.fecha.slice(5, 7);
      h.tarimas = h.facturas.reduce((s, x) => s + (x.tarimas || 0), 0);
    }
    return h;
  });
}
// Por dónde va cada hoja de ruta, según sus facturas: el PDF del agente (facturada) y los estatus del predio (en predio,
// despachada) o la marca a mano (entregada): 0 facturada, 1 en predio, 2 despachada, 3 entregada.
function etapaFactura(f) {
  const e = (P.facturas || []).find(x => x.factura === f.factura);
  const est = e ? e.estado : 'SIN ESTATUS';
  return est === 'ENTREGADO' ? 3 : (est === 'DESPACHADO' || est === 'SALIO') ? 2 : est === 'EN PREDIO' ? 1 : 0;
}
function facturasHoja(h) {                               // las del PDF y las que el armado trae escritas
  const v = new Map((P.facturas || []).map(f => [f.factura, f]));      // el número de camión, el del armado vigente
  const m = new Map((h.facturas || []).map(f => [f.factura, Object.assign({}, f, { camion: (v.get(f.factura) || f).camion })]));
  (P.facturas || []).forEach(f => {
    if (f.estado !== 'ANULADA' && f.fecha_armado === h.fecha && f.destino === h.destino && f.transportista === h.transportista && !m.has(f.factura))
      m.set(f.factura, { factura: f.factura, camion: f.camion, tarimas: f.tarimas, cuadra: 'armado' });
  });
  return [...m.values()];
}
async function pedirVobo(h) {                           // abre el borrador en Outlook, sin enviarlo
  const s = (await sb.auth.getSession()).data.session;
  const r = await fetch('/dev/vobo', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pamex': '1', 'Authorization': 'Bearer ' + (s ? s.access_token : '') },
    body: JSON.stringify({ plan_id: P.plan.id, fecha: h.fecha, destino: h.destino, transportista: h.transportista }) });
  const j = await r.json(); if (!r.ok) throw new Error(j.error || 'No se pudo abrir el borrador.');
  return j;
}

function lotesDelPlan() {                               // una entrada por cuadro
  const m = new Map();
  (P.lotes || []).forEach(l => {
    const k = l.fecha + '|' + l.destino + '|' + l.camion;
    if (!m.has(k)) m.set(k, { k, id: l.id_lote, fecha: l.fecha, destino: l.destino, camion: l.camion, mudanza: l.mudanza, transportista: l.transportista, lineas: [], falta: new Set(), paises: new Set(), tarimas: 0, qty: 0, kg: 0 });
    const c = m.get(k); c.lineas.push(l); (l.falta || []).forEach(f => c.falta.add(f)); c.paises.add(l.pais);
    c.tarimas += Number(l.tarimas); c.qty += Number(l.qty) || 0; c.kg += Number(l.peso_bruto);
  });
  return [...m.values()];
}
const loteDe = k => lotesDelPlan().find(c => c.k === k) || null;
const completo = c => !c.falta.size && c.paises.size === 1;
function chipLote(c) {
  if (!c) return '';
  if (completo(c)) return '<span class="chip lote-ok">lote completo</span>';
  return '<span class="chip lote-falta">falta ' + esc([...c.falta].join(', ').replace(/, ([^,]*)$/, ' y $1') || 'separar países') + '</span>';
}

function pintarLoteCamion(k) {                          // dentro del detalle del camión
  const c = loteDe(k); $('cam-lote-caja').hidden = !c; if (!c) return;
  $('cam-lote-titulo').innerHTML = 'Lote ' + esc(c.id) + ' ' + chipLote(c);
  $('cam-lote-resumen').innerHTML = [['Líneas', c.lineas.length], ['Cantidad (cajas)', num(c.qty)], ['Tarimas', num(c.tarimas)], ['Peso bruto', num(c.kg) + ' kg'],
    ['País', [...c.paises].map(p => p || '—').join(', ')], ['Llegada', c.lineas[0].fecha_llegada ? etiquetaDia(c.lineas[0].fecha_llegada) : '—']]
    .map(x => '<div><span>' + esc(x[0]) + '</span><b>' + esc(x[1]) + '</b></div>').join('');
  const doc = (v, l, n) => (l.falta || []).indexOf(n) >= 0 ? '<span class="mal">' + esc(v || 'falta') + '</span>' : esc(v);
  $('cam-lote').innerHTML = c.lineas.map(l => '<tr><td>' + esc(l.num_fila) + '</td><td>' + doc(l.ov_gb, l, 'OV') + '</td><td>' + esc(l.itemcode) + '</td><td>' + esc(l.descripcion) + '</td><td class="n">' +
    ((l.falta || []).indexOf('cantidad') >= 0 ? '<span class="mal">' + (l.qty === null ? 'falta' : num(l.qty, 2)) + '</span>' : num(l.qty)) + '</td><td>' + doc(l.ofc_destino, l, 'OFC') + '</td><td>' + doc(l.pais, l, 'país') + '</td><td class="n">' + num(l.tarimas) +
    '</td><td class="n">' + num(l.peso_bruto, 2) + '</td><td class="n">' + num(l.peso_neto, 2) + '</td></tr>').join('');
}

function pintarLotes() {                                // los lotes se ven dentro de cada hoja de ruta; la OV y la OFC, en Entradas
  pintarEntradas();
  pintarHojasRuta();
}

// ---------------------------------------------------------------- OV y OFC por repedido y marca
const docRef = (ref, prov) => P.documentos.find(x => x.referencia === ref && x.proveedor === prov);
function claveDocumento(t) {                            // con qué se buscan la OV y la OFC de una tarima; null = no le hacen falta o no hay cómo
  if (t.ov && t.ofc) return null;
  // la mudanza también lleva factura de GB: sin repedido ni OV propia, sus documentos van por semana y destino (igual que en la vista)
  const ref = (t.referencia || (t.tipo === 'MUDANZA' ? 'MUDANZA ' + P.semana + ' ' + t.destino : '')).toUpperCase();
  if (t.ov) {                                           // ya trae su OV: solo falta la OFC, que se busca por esa OV
    if (!/^\d+$/.test(t.ov)) return null;               // una OV que no es número se corrige en la tarima
    const propio = docRef(ref, t.proveedor);
    return propio && propio.ov === t.ov ? { ref, prov: t.proveedor, propia: ref, porOv: false } : { ref: 'OV ' + t.ov, prov: '*', propia: ref, porOv: true };
  }
  return ref ? { ref, prov: t.proveedor, propia: ref, porOv: false } : null;
}
// ---------------------------------------------------------------- CSV con la plantilla de Cargas
function textoLotes(cs) {
  const v = x => x === null || x === undefined ? '' : String(x);
  return COLS_LOTE.map(c => c[0]).join(';') + '\r\n' + cs.map(c => c.lineas.map(l => COLS_LOTE.map(([, k]) => k === 'qty' ? String(Number(l.qty)) : v(l[k])).join(';')).join('\r\n')).join('\r\n') + '\r\n';
}

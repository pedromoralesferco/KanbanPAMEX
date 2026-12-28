// Planificación · entradas: las tarimas de la semana por repedido y marca, con su OV y su OFC, y lo que llegó al buzón.
// Lo del buzón se carga solo: en esta computadora con tools/local, en la nube con /api/buzon. Las unidades de los transportistas son una
// PROPUESTA que una persona confirma: el servidor la deja lista cada 30 minutos (/api/lectura → desp_lectura) o se pide al momento (/api/correo).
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

// ---------------------------------------------------------------- las tarimas: un renglón por repedido y marca
const EN = { q: '', abierta: null, cuantas: 10, borr: {}, editando: null, msj: null, antes: null, ocupado: null, mano: false, correr: false, previa: [] };
const entradasOcupada = () => !!(EN.ocupado || EN.mano || EN.antes || EN.editando || Object.keys(EN.borr).length);      // no refrescar sola
const enSemana = () => 'semana ' + Number(P.semana.slice(6));
function limpiarEntradas() { Object.assign(EN, { q: '', abierta: null, cuantas: 10, borr: {}, editando: null, msj: null, antes: null, mano: false, correr: false, previa: [] }); $('buscar-tarima').value = ''; }

function cortesEntradas() {
  const m = new Map();
  P.tarimas.forEach(t => {
    const ref = (t.referencia || '').toUpperCase(); const kc = (ref || t.tipo) + '|' + t.destino;
    const c = m.get(kc) || { nombre: ref || { BOOKING: 'Booking', DIRECTA: 'Entregas directas' }[t.tipo] || 'Sin repedido', destino: t.destino, n: 0, kg: 0, desde: '', marcas: new Map() }; m.set(kc, c);
    const x = claveDocumento(t); const km = kc + '|' + t.proveedor + '|' + (x ? x.ref + '|' + x.prov : 'propia');
    const r = c.marcas.get(km) || { id: km, marca: t.proveedor, corte: c.nombre, destino: t.destino, x, n: 0, urg: 0, ya: 0, ts: [] }; c.marcas.set(km, r);
    c.n++; c.kg += Number(t.peso_bruto || 0); if (t.disponible && (!c.desde || t.disponible < c.desde)) c.desde = t.disponible;
    r.n++; r.ts.push(t); if (salio(t)) r.ya++; else if (t.urgente === 1) r.urg++;
  });
  return [...m.values()].sort((a, b) => b.desde.localeCompare(a.desde) || ordenDestino(a.destino, b.destino)).map(c => {
    c.marcas = [...c.marcas.values()].map(conDocumentos).sort((a, b) => b.n - a.n || a.marca.localeCompare(b.marca)); return c;
  });
}
function conDocumentos(r) {                             // qué OV y OFC tiene cada renglón, y si todavía le hacen falta
  const x = r.x; const d = x ? docRef(x.ref, x.prov) : null; const g = x ? docRef(x.ref, '*') : null; const v = d || g || {};
  const varios = c => { const s = [...new Set(r.ts.map(t => t[c]).filter(Boolean))]; return s.length > 2 ? cuantos(s.length, 'distinta', 'distintas') : s.join(', '); };
  r.ov = x && !x.porOv ? v.ov || '' : varios('ov'); r.ofc = x ? v.ofc || '' : varios('ofc');
  r.pidePais = DESTINOS.indexOf(r.destino) < 0; r.pais = (x ? v.pais : varios('pais')) || (r.pidePais ? '' : 'GT');
  r.origen = !x ? 'La traía la tarima' : v.fuente ? 'Salió de ' + v.fuente : v.actualizado_email ? 'La escribió ' + v.actualizado_email : '';
  r.falta = r.ya < r.n && (!r.ov || !r.ofc || !r.pais);              // si ya salieron todas, ya no se usa
  return r;
}
const filasEntradas = () => cortesEntradas().flatMap(c => c.marcas);
const idCorto = t => { const p = t.destino + ' ' + (t.referencia || '') + ' '; return t.tarima_id.toUpperCase().startsWith(p.toUpperCase()) ? t.tarima_id.slice(p.length) : t.tarima_id; };      // el repedido ya va en su columna
function estadoTarima(t) {
  if (salio(t)) return '<span class="sm-pil sm-salio">Salió · ' + esc(P.salio.get(t.tarima_id).factura) + '</span>';
  return t.urgente === 1 ? '<span class="sm-pil sm-urg">Urgente</span>' : '';
}
function tablaDeTarimas(ts, quedan) {
  return '<div class="en-tarimas"><div class="en-tar en-tar-cab"><span>Tarima</span><span>Producto</span><span>Marca</span><span>Repedido</span><span class="n">Cajas</span><span class="n">Kg</span><span>Estado</span></div>' +
    ts.map(t => '<div class="en-tar"><b title="' + esc(t.tarima_id) + '">' + esc(idCorto(t)) + '</b><span title="' + esc(t.codigo + ' ' + (t.descripcion || '')) + '">' + esc(t.descripcion || t.codigo) + '</span><span>' + esc(t.proveedor) + '</span><span>' + esc(t.referencia || '') +
      '</span><span class="n">' + num(t.cajas) + '</span><span class="n">' + num(t.peso_bruto) + '</span><span>' + estadoTarima(t) + '</span></div>').join('') +
    (quedan > 0 ? '<button type="button" class="sm-texto" data-en="mas" data-foco="en-mas">Ver ' + Math.min(20, quedan) + ' más de ' + num(quedan) + '</button>' : '') + '</div>';
}
function campoDocumento(r, c) {
  const max = c === 'pais' ? 2 : 12; const dice = { ov: 'OV', ofc: 'OFC', pais: 'País' }[c]; const v = (EN.borr[r.id] || r)[c];
  return '<label class="en-campo"><i data-falta="' + c + '"' + (v ? ' hidden' : '') + '>' + triangulo(false, 18) + '</i><input type="text" maxlength="' + max + '"' + (c === 'pais' ? '' : ' inputmode="numeric"') + ' data-campo="' + c + '" data-foco="en-' + c + '-' + esc(r.id) +
    '" aria-label="' + esc(dice + ' de ' + r.marca + ', ' + r.corte) + '" placeholder="' + dice + '" value="' + esc(v) + '"></label>';
}
function filaMarca(r) {
  const ab = EN.abierta === r.id; const ed = escribe() && r.x && (r.falta || EN.editando === r.id || EN.borr[r.id]);
  const dato = c => {
    const fijo = !r.x || (c === 'ov' && r.x.porOv) || (c === 'pais' && !r.pidePais);
    if (ed && !fijo) return campoDocumento(r, c);
    const txt = r[c] ? esc(r[c]) : r.falta ? '<i class="en-falta">' + triangulo(false, 18) + 'Falta</i>' : '';
    return !fijo && escribe() ? '<button type="button" class="en-dato" data-editar="' + c + '" title="' + esc((r.origen ? r.origen + '. ' : '') + 'Tóquelo para corregirlo') + '">' + (txt || 'Agregar') + '</button>' : '<span title="' + esc(r.origen) + '">' + txt + '</span>';
  };
  const ts = ab ? r.ts.slice().sort((a, b) => (salio(a) ? 2 : a.urgente === 1 ? 0 : 1) - (salio(b) ? 2 : b.urgente === 1 ? 0 : 1)) : [];
  return '<div class="en-marca" data-id="' + esc(r.id) + '"><div class="en-fila"><div><button type="button" class="en-abrir" data-en="abrir" data-foco="en-' + esc(r.id) + '" aria-expanded="' + ab + '" title="Ver sus tarimas"><svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m4 2 4 4-4 4"/></svg>' +
    esc(r.marca) + '</button></div><div class="n">' + num(r.n) + '</div><div class="n en-urg">' + (r.urg || '') + '</div><div class="n en-ya">' + (r.ya || '') + '</div><div>' + dato('ov') + '</div><div>' + dato('ofc') + '</div><div>' + dato('pais') + '</div></div>' +
    (ab ? tablaDeTarimas(ts.slice(0, EN.cuantas), ts.length - EN.cuantas) : '') + '</div>';
}
function pintarEntradas() {
  if (!P.semana || !$('en-tabla')) return;
  const foco = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.foco : null;
  const kg = P.tarimas.reduce((s, t) => s + Number(t.peso_bruto || 0), 0); const q = EN.q.trim().toUpperCase(); const caja = $('en-tabla');
  $('en-total').textContent = P.tarimas.length ? cuantos(P.tarimas.length, 'tarima', 'tarimas') + ' · ' + num(kg) + ' kg' : '';
  if (q) {
    const xs = P.tarimas.filter(t => [t.tarima_id, t.codigo, t.descripcion, t.ov, t.proveedor, t.referencia, t.destino, t.tipo, salio(t) ? P.salio.get(t.tarima_id).factura : ''].join(' ').toUpperCase().includes(q));
    EN.halladas = xs.length;
    caja.innerHTML = '<div class="en-cuadro">' + (xs.length ? tablaDeTarimas(xs.slice(0, 100), 0) : '<p class="hr-vacio">Ninguna tarima de la ' + enSemana() + ' coincide con «' + esc(EN.q.trim()) + '».</p>') + '</div>';
  } else {
    const cs = cortesEntradas();
    caja.innerHTML = '<div class="en-cuadro"><div class="en-fila en-cab"><div>Marca</div><div class="n">Tarimas</div><div class="n">Urgentes</div><div class="n">Salieron</div><div>OV de GB</div><div>OFC destino</div><div>País</div></div>' + (cs.length ? cs.map(c =>
      '<div class="hr-titulo en-corte">' + esc(c.nombre) + '<span>para ' + esc(c.destino) + (c.desde ? ', disponible desde el ' + esc(cortoDia(c.desde).toLowerCase()) : '') + ' · ' + cuantos(c.n, 'tarima', 'tarimas') + ' · ' + num(c.kg) + ' kg</span></div>' + c.marcas.map(filaMarca).join('')).join('')
      : '<p class="hr-vacio">Todavía no hay tarimas en la ' + enSemana() + '. Llegan solas con el repedido; si no, use «Cargar a mano».</p>') + '</div>';
  }
  conectarEntradas(caja); pintarBuzon(); pintarPieEntradas();
  if (foco) { const e = [...$('vista-entradas').querySelectorAll('[data-foco]')].find(x => x.dataset.foco === foco); if (e) e.focus({ preventScroll: true }); }
}
function conectarEntradas(caja) {
  const fila = e => filasEntradas().find(r => r.id === e.closest('.en-marca').dataset.id);
  caja.querySelectorAll('[data-en=abrir]').forEach(b => b.addEventListener('click', () => { const id = b.closest('.en-marca').dataset.id; EN.abierta = EN.abierta === id ? null : id; EN.cuantas = 10; pintarEntradas(); }));
  caja.querySelectorAll('[data-en=mas]').forEach(b => b.addEventListener('click', () => { EN.cuantas += 20; pintarEntradas(); }));
  caja.querySelectorAll('[data-editar]').forEach(b => b.addEventListener('click', () => {
    const id = b.closest('.en-marca').dataset.id; const c = b.dataset.editar; EN.editando = id; pintarEntradas();
    const i = [...caja.querySelectorAll('.en-marca')].find(x => x.dataset.id === id).querySelector('[data-campo=' + c + ']'); if (i) { i.focus(); i.select(); }
  }));
  caja.querySelectorAll('[data-campo]').forEach(i => {
    i.addEventListener('input', () => {                 // sin volver a pintar la tabla: no se pierde lo que se está escribiendo
      const r = fila(i); const b = EN.borr[r.id] || { ov: r.ov, ofc: r.ofc, pais: r.pais }; b[i.dataset.campo] = i.value.trim().toUpperCase();
      if (['ov', 'ofc', 'pais'].every(c => b[c] === r[c])) delete EN.borr[r.id]; else EN.borr[r.id] = b;
      i.closest('.en-campo').querySelector('[data-falta]').hidden = !!i.value.trim(); EN.msj = null; EN.antes = null; pintarPieEntradas();
    });
    i.addEventListener('keydown', e => { if (e.key === 'Enter' && Object.keys(EN.borr).length) guardarDocumentos(); else if (e.key === 'Escape') { const r = fila(i); delete EN.borr[r.id]; EN.editando = null; pintarEntradas(); } });
  });
}
const documentoDe = (r, v) => ({ referencia: r.x.ref, proveedor: r.x.prov, ov: v.ov || null, ofc: v.ofc || null, pais: (r.pidePais || v.pais !== 'GT') && v.pais || null });
async function escribirDocumentos(filas) {
  const { error } = await sb.rpc('desp_guardar_documentos', { p_filas: filas, p_fuente: null }); if (error) throw error;
  EN.borr = {}; EN.editando = null; await cargarLotes(); pintarPlan(); pintarLotes(); cargarBitacora();
}
async function guardarDocumentos() {
  const rs = filasEntradas().filter(r => EN.borr[r.id]);
  for (const r of rs) {
    const v = EN.borr[r.id]; const de = r.marca + ' de ' + r.corte;
    if ([v.ov, v.ofc].some(x => x && !/^\d+$/.test(x))) return avisarEntradas(de + ': la OV y la OFC son números.', true);
    if (v.pais && !/^[A-Z]{2}$/.test(v.pais)) return avisarEntradas(de + ': el país son dos letras, como GT o SV.', true);
    if (!v.ofc && v.pais && !v.ov) return avisarEntradas(de + ': falta la OV.', true);
  }
  // un renglón puede compartir documento con otro (la misma OV en dos repedidos): se manda una vez
  const unico = new Map(rs.map(r => [r.x.ref + '|' + r.x.prov, documentoDe(r, EN.borr[r.id])]));
  const antes = [...unico.values()].map(f => { const d = docRef(f.referencia, f.proveedor); return { referencia: f.referencia, proveedor: f.proveedor, ov: d ? d.ov : null, ofc: d ? d.ofc : null, pais: d ? d.pais : null }; });
  await hacerEnEntradas('Guardando…', async () => {
    await escribirDocumentos([...unico.values()]); EN.antes = antes;
    const f = filasEntradas().filter(r => r.falta).length;
    avisarEntradas('Guardado. ' + (f ? (f === 1 ? 'Todavía falta 1 marca.' : 'Todavía faltan ' + f + ' marcas.') : 'Todas las marcas tienen su OV y su OFC.'));
  });
}

// ---------------------------------------------------------------- lo que llegó al buzón
let BUZON = [];                                       // lo que el sistema ya cargó solo, del más nuevo al más viejo
async function cargarBuzon() {
  if (window.PAMEX_INVITADO) return;
  const { data, error } = await sb.from('desp_evento').select('id,tipo,detalle,creado_en').eq('origen', 'sistema').in('tipo', ['carga', 'salida', 'pesos', 'documentos', 'anulacion', 'disponibilidad', 'cupo']).order('id', { ascending: false }).limit(80);
  BUZON = error ? [] : tarjetasDelBuzon(data);
}
function tarjetasDelBuzon(evs) {
  const m = new Map(); const sinExt = n => String(n || '').replace(/\.(xlsx|csv|json)$/i, '');
  evs.forEach(e => {
    const d = e.detalle || {}; const armado = e.tipo === 'pesos' ? d.nota : e.tipo === 'documentos' ? d.fuente : d.armado; const minuto = e.creado_en.slice(0, 16);
    if (e.tipo === 'carga') {
      const r = /^repedido (\S+) (\d{4}-\d{2}-\d{2})$/.exec(d.fuente || '');
      m.set(e.id, { tipo: r || d.fuente === 'BI HUB' ? 'Repedido' : 'Tarimas', en: e.creado_en, titulo: r ? r[1] + ', corte del ' + cortoDia(r[2]).toLowerCase() : d.fuente === 'MUDANZA' ? 'Lista de mudanza' : d.fuente === 'BI HUB' ? 'Órdenes abiertas del BI' : 'Booking y directas', texto: cuantos(d.tarimas, 'tarima', 'tarimas') + ' en la semana ' + Number(String(d.semana).slice(6)) + '.', hecho: 'Cargado' });
    } else if (e.tipo === 'anulacion') {
      m.set(e.id, { tipo: 'Anulación', en: d.correo_en || e.creado_en, titulo: 'Se anuló la factura ' + d.anulada, texto: [d.transportista, 'a', d.destino, 'del', cortoDia(d.fecha).toLowerCase() + '.'].join(' ') + (d.correcta ? ' La correcta es la ' + d.correcta + '.' : ''), aviso: d.correcta ? '' : 'Todavía no llega la correcta', ver: [d.fecha, d.correcta || d.anulada], hecho: 'Leído' });
    } else if (d.estatus) m.set(e.id, { tipo: 'Estatus', en: d.estatus, titulo: 'Predio: ' + cuantos(d.camiones, 'camión', 'camiones'), texto: d.facturas ? 'Reporta ' + cuantos(d.facturas, 'factura', 'facturas') + '.' : 'No trae números de factura.', hecho: 'Leído' });
    else if (d.asunto) m.set(e.id, { tipo: 'Facturas', en: e.creado_en, titulo: d.asunto.replace(/^\s*((RE|RV|FW|FWD)\s*:\s*)+/i, '').replace(/\s*(REVISION URGENTE|GENERAR .*)$/i, ''), texto: cuantos(d.facturas, 'factura', 'facturas') + ' de ' + d.transportista + ' a ' + d.destino + '.', hecho: 'Leídas' });
    else if (e.tipo === 'cupo' || e.tipo === 'disponibilidad') { const k = e.tipo + minuto; if (!m.has(k)) m.set(k, { tipo: 'Capacidad', en: e.creado_en, titulo: e.tipo === 'cupo' ? 'Cupos por día' : 'Unidades por transportista', texto: '', hecho: 'Cargado' }); }
    else if (armado) {                                  // un armado deja hasta tres registros: tarimas, pesos y documentos
      const k = armado + minuto; const c = m.get(k) || { tipo: /\.xlsx$/i.test(armado) ? 'Armado' : 'OV y OFC', en: e.creado_en, titulo: sinExt(armado), partes: [], hecho: 'Leído' }; m.set(k, c);
      if (d.armado) c.partes.unshift(cuantos(d.tarimas, 'tarima', 'tarimas')); if (e.tipo === 'documentos') c.partes.push(cuantos(d.filas, 'OV con su OFC', 'OV con su OFC')); if (e.tipo === 'pesos') c.partes.push(cuantos(d.skus, 'peso real', 'pesos reales'));
      c.texto = lista(c.partes) + '.';
    }
  });
  return [...m.values()].sort((a, b) => new Date(b.en) - new Date(a.en)).slice(0, 8);
}
function tarjetasPorConfirmar() {                       // en la nube: lo que propone /api/lectura, si la carga automática (/api/buzon) no lo metió ya
  const c = P.correo; if (!c || window.PAMEX_LOCAL) return [];
  const xs = c.repedidos.map((r, i) => {
    const nuevo = !(P.cargas || {})[r.fuente] || cargaVieja(r);
    return { tipo: 'Repedido', en: r.recibido && r.recibido + ':00-06:00', titulo: r.destino + ', corte del ' + cortoDia(r.corte).toLowerCase(), texto: textoRepedido(r), notas: r.avisos, hecho: nuevo ? '' : 'Cargado', boton: nuevo && escribe() ? ['rep', i, 'Cargar en la ' + enSemana()] : null };
  }).concat(c.unidades.map((g, i) => {
    const pend = unidadesPendientes(g); const altas = g.unidades.filter(u => !u.baja).length; const bajas = g.unidades.length - altas;
    return { tipo: 'Unidades', en: g.recibido + ':00-06:00', titulo: g.transportista + (g.fecha ? ', ' + enTexto(g.fecha) : '') + ' a ' + g.destino, texto: cuantos(altas, 'unidad', 'unidades') + (g.camiones ? ' para ' + cuantos(g.camiones, 'camión', 'camiones') : '') + (bajas ? ' y ' + cuantos(bajas, 'cancelada', 'canceladas') : '') + '.',
      hecho: pend ? '' : P.dias.indexOf(g.fecha) < 0 ? 'Otra semana' : 'Guardadas', boton: pend && escribe() ? ['uni', i, 'Revisar'] : null };
  }));
  if (c.estatus) {
    const casi = c.estatus.filas.filter(f => !P.unidades.some(x => claveP(x.cabezal, 'C') === claveP(f.cabezal, 'C')) && P.unidades.some(x => x.plataforma && claveP(x.plataforma, 'TC') === claveP(f.plataforma, 'TC')));
    xs.push({ tipo: 'Estatus', en: c.estatus.recibido + ':00-06:00', titulo: 'Predio: ' + cuantos(c.estatus.filas.length, 'camión', 'camiones'), texto: '', notas: casi.map(f => 'El cabezal ' + (f.cabezal || '?') + ' no es el que confirmó el transportista'), hecho: 'Leído' });
  }
  return xs;
}
function tarjetasConError() {                           // lo que no se pudo cargar
  const e = P.local || (P.nube && { archivos: P.nube.archivos.filter(x => Date.now() - new Date(x.en) < 3 * 864e5), semanas: {} }); if (!e) return []; const s = e.semanas[P.semana];
  return e.archivos.filter(x => !x.ok).slice(0, 4).map(x => ({ tipo: 'No se cargó', en: x.en, titulo: x.nombre, texto: x.detalle, rojo: true }))
    .concat(s && s.error ? [{ tipo: 'Motor', en: s.en, titulo: 'No pudo armar el plan de la ' + enSemana(), texto: s.error, rojo: true }] : []);
}
function pintarBuzon() {
  const xs = [...tarjetasConError(), ...tarjetasPorConfirmar().sort((a, b) => !!b.boton - !!a.boton), ...BUZON]; const leyendo = !!(P.local && P.local.outlook && P.local.outlook.leyendo) || EN.leyendo;
  const puede = escribe() && (window.PAMEX_LOCAL ? P.local && P.local.outlook : P.buzon && P.buzon.configurado);
  $('en-buzon').innerHTML = '<div class="sm-fijo"><div class="sm-panel-cab"><h2>Buzón</h2>' + (puede ? '<button type="button" class="sm-texto" id="btn-buzon" data-foco="btn-buzon"' + (leyendo ? ' disabled' : '') + '>' + (leyendo ? 'Leyendo…' : 'Buscar ahora') + '</button>' : '') + '</div>' + (xs.length ? xs.map((k, i) =>
    '<article class="en-correo' + (k.boton || k.rojo ? ' en-pide' : '') + '"><div><span class="sm-pil sm-vobo">' + esc(k.tipo) + '</span>' + (k.en ? esc(cuandoCorto(k.en)) : '') + (k.hecho ? '<em>' + esc(k.hecho) + '</em>' : '') + '</div><b>' + (k.rojo ? triangulo(true, 18) : '') + esc(k.titulo) + '</b>' + (k.texto ? '<p>' + esc(k.texto) + '</p>' : '') +
    (k.notas && k.notas.length ? avisosHtml(k.notas) : '') + (k.ver ? '<button type="button" class="en-ver" data-ver="' + i + '">' + (k.aviso ? triangulo(false, 18) + esc(k.aviso) : 'Ver el camión') + '</button>' : '') + (k.boton ? '<button type="button" class="btn" data-hacer="' + i + '">' + esc(k.boton[2]) + '</button>' : '') + '</article>').join('') : '<p class="nota">Todavía no ha llegado nada.</p>') + '</div>';
  if ($('btn-buzon')) $('btn-buzon').addEventListener('click', buscarEnBuzon);
  $('en-buzon').querySelectorAll('[data-ver]').forEach(b => b.addEventListener('click', () => verFactura(...xs[b.dataset.ver].ver)));
  $('en-buzon').querySelectorAll('[data-hacer]').forEach(b => b.addEventListener('click', () => { const [que, i] = xs[b.dataset.hacer].boton; if (que === 'rep') cargarRepedido(P.correo.repedidos[i]); else revisarUnidades(P.correo.unidades[i]); }));
}
async function verFactura(fecha, factura) {             // la semana de esa factura, buscada en Hojas de ruta
  if (P.dias.indexOf(fecha) < 0) await irASemana(semanaIso(new Date(fecha + 'T12:00:00Z')));
  Object.assign(HR, { dia: null, anul: false, sel: null, q: String(factura) }); $('hoja-buscar').value = factura; cambiarVista('hojas'); pintarHojasRuta();
}
async function buscarEnBuzon() {
  if (EN.leyendo) return; EN.leyendo = true; EN.msj = null; pintarBuzon(); pintarPieEntradas();
  try {
    if (window.PAMEX_LOCAL) {
      const antes = (P.local.outlook || {}).ultima; const r = await fetch('/dev/buzon', { method: 'POST', headers: { 'X-Pamex': '1' } }); if (!r.ok) throw new Error((await r.json()).error);
      let o = {};
      for (let i = 0; i < 90; i++) { await new Promise(f => setTimeout(f, 1000)); P.local = await (await fetch('/dev/local')).json(); o = P.local.outlook; if (!o.leyendo && (o.ultima !== antes || o.error)) break; }
      if (o.error) throw new Error(o.error);
      const n = o.ultima === antes ? null : o.traidos.filter(x => x.en === o.ultima).length;
      avisarEntradas(n === null ? 'El buzón está tardando. Lo que llegue aparece aquí solo.' : n ? 'Llegó ' + cuantos(n, 'correo nuevo', 'correos nuevos') + '. Se está cargando.' : 'No hay correos nuevos.');
    } else {
      const d = new Date(hoyIso() + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 4);
      P.correo = await apiCorreo({ accion: 'buscar', desde: iso(d), pesos: P.pesos }); P.correoManual = new Date(); await cargasDeRepedidos();
      avisarEntradas('Buzón leído. ' + (tarjetasPorConfirmar().some(x => x.boton) ? 'Hay correos por confirmar.' : 'No hay nada por confirmar.'));
    }
  } catch (e) { avisarEntradas(e.message || 'No se pudo leer el buzón.', true); }
  finally { EN.leyendo = false; pintarBuzon(); pintarPieEntradas(); }
}

// ---------------------------------------------------------------- barra de abajo: mensajes, guardar y cargar a mano
function avisarEntradas(txt, mal) { EN.msj = { txt, mal }; pintarPieEntradas(); }
async function hacerEnEntradas(txt, hacer) {
  if (EN.ocupado) return; EN.ocupado = txt; EN.msj = null; pintarPieEntradas();
  try { await hacer(); } catch (e) { EN.msj = { txt: Pamex.error(e), mal: true }; } finally { EN.ocupado = null; pintarEntradas(); }
}
function mensajeEntradas() {
  const n = Object.keys(EN.borr).length; if (n) return 'OV y OFC sin guardar en ' + cuantos(n, 'marca', 'marcas') + '.';
  if (EN.q.trim()) return cuantos(EN.halladas || 0, 'tarima coincide', 'tarimas coinciden') + (EN.halladas > 100 ? '. Se muestran 100.' : '.');
  if (window.PAMEX_INVITADO) return '';
  if (window.PAMEX_LOCAL) {
    const e = P.local; const o = e && e.outlook; if (!e) return '';
    if (e.error) return e.error; if (e.corriendo) return 'El motor está armando el plan de la semana ' + Number(e.corriendo.slice(6)) + '…';
    return !o ? 'El buzón no se está leyendo: falta configurar Outlook en esta computadora.' : o.error ? 'No se pudo leer el buzón: ' + o.error : o.ultima ? 'Última lectura del buzón: ' + cuandoCorto(o.ultima) + '. Se lee solo cada 5 minutos.' : 'Leyendo el buzón por primera vez…';
  }
  if (!escribe()) return ''; const nube = P.nube && P.nube.leido_en; const l = nube ? P.nube : LECTURA; const cada = nube ? 5 : CADA_MIN;
  if (P.buzon && !P.buzon.configurado) return 'El buzón todavía no está conectado: falta que IT autorice la lectura. Mientras tanto, cargue los archivos a mano.';
  if (!l || !l.leido_en) return 'La lectura automática del buzón todavía no está activa.';
  return 'Última lectura del buzón: ' + cuandoCorto(l.leido_en) + '. ' + (l.error ? 'El último intento falló: ' + l.error : Date.now() - new Date(l.leido_en) > (nube ? 20 : ATRASO_MIN) * 60000 ? 'Está atrasada: avise al administrador.' : 'Se lee solo cada ' + cada + ' minutos.');
}
function pintarPieEntradas() {
  const pie = $('en-pie'); if (!pie) return; const n = Object.keys(EN.borr).length; const quieto = !EN.ocupado;
  const b = (que, txt, cl, extra) => '<button type="button" class="btn ' + (cl || '') + '" data-ep="' + que + '" data-foco="ep-' + que + '"' + (extra || '') + '>' + txt + '</button>';
  pie.classList.toggle('sm-activo', n > 0);
  $('en-mano').hidden = !EN.mano;
  $('en-pie-barra').innerHTML = '<span role="status" class="' + (EN.msj && EN.msj.mal ? 'sm-rojo' : '') + '">' + esc(EN.ocupado || (EN.msj ? EN.msj.txt : mensajeEntradas())) + '</span><span class="sm-acciones">' + (!quieto || !escribe() ? '' :
    (n || EN.antes ? b('deshacer', 'Deshacer') : '') + b('mano', 'Cargar a mano', 'btn-sutil', ' aria-expanded="' + EN.mano + '"') + (n ? b('guardar', 'Guardar OV y OFC', 'btn-primario') : EN.correr && (!window.PAMEX_LOCAL || P.retenido) ? b('correr', 'Ir a correr el motor', 'btn-primario') : '')) + '</span>';
  $('en-pie-barra').querySelectorAll('[data-ep]').forEach(x => x.addEventListener('click', () => {
    const que = x.dataset.ep;
    if (que === 'guardar') guardarDocumentos();
    else if (que === 'mano') { EN.mano = !EN.mano; pintarPieEntradas(); }
    else if (que === 'correr') { EN.correr = false; cambiarVista('plan'); }
    else if (n) { EN.borr = {}; EN.editando = null; EN.msj = null; pintarEntradas(); }
    else { const f = EN.antes; EN.antes = null; hacerEnEntradas('Deshaciendo…', async () => { await escribirDocumentos(f); avisarEntradas('Quedó como estaba.'); }); }
  }));
}

// ---------------------------------------------------------------- repedido → tarimas
const textoRepedido = r => cuantos(r.tarimas.length, 'tarima', 'tarimas') + ', ' + num(r.kg) + ' kg' + (r.urgentes ? ', ' + cuantos(r.urgentes, 'urgente', 'urgentes') : '') + '. Disponibles desde el ' + cortoDia(r.disponible).toLowerCase() + '.' +
  (P.tarimas.some(t => t.fuente === r.fuente) ? ' Reemplaza al que está cargado' + (cargaVieja(r) ? ', que es más viejo.' : '.') : '');
async function cargarRepedido(r) {
  await hacerEnEntradas('Cargando ' + r.destino + '…', async () => {
    const { data, error } = await sb.rpc('desp_cargar_tarimas', { p_semana: P.semana, p_filas: r.tarimas, p_fuente: r.fuente }); if (error) throw error;
    EN.previa = EN.previa.filter(x => x !== r); await cargarSemana(); await cargasDeRepedidos(); EN.correr = true; pintarPrevia();
    avisarEntradas(cuantos(data, 'tarima cargada', 'tarimas cargadas') + ' en la ' + enSemana() + '. ' + (window.PAMEX_LOCAL && !P.retenido ? 'El motor vuelve a armar el plan solo.' : 'Entran al plan cuando corra el motor.'));
  });
}
function pintarPrevia() {
  const caja = $('repedido-previa'); caja.hidden = !EN.previa.length;
  caja.innerHTML = EN.previa.map((r, i) => {
    const notas = [...r.avisos]; const otras = P.tarimas.filter(t => t.fuente === null).length;
    if (r.tarimas_sin_peso_real) notas.push(cuantos(r.tarimas_sin_peso_real, 'tarima usa', 'tarimas usan') + ' el peso del repedido, sin confirmar con un armado'); if (otras) notas.push('La semana ya tiene ' + cuantos(otras, 'tarima cargada', 'tarimas cargadas') + ' por CSV: revise que no sean las mismas');
    return '<div class="en-previa"><b>' + esc(r.destino) + ', corte del ' + esc(cortoDia(r.corte).toLowerCase()) + '</b><p>' + esc(textoRepedido(r)) + '</p>' + avisosHtml(notas) + '<button type="button" class="btn" data-rep="' + i + '">Cargar en la ' + enSemana() + '</button></div>';
  }).join('');
  caja.querySelectorAll('[data-rep]').forEach(b => b.addEventListener('click', () => cargarRepedido(EN.previa[b.dataset.rep])));
}
async function leerRepedidos(ev) {
  const fs = [...ev.target.files]; if (!fs.length) return; const mal = []; EN.previa = [];
  for (const f of fs) { try { EN.previa.push(await apiCorreo({ accion: 'repedido', archivo: await aBase64(f), pesos: P.pesos })); } catch (e) { mal.push(f.name + ': ' + e.message); } }
  ev.target.value = ''; pintarPrevia();
  if (mal.length) avisarEntradas(mal.join(' · '), true); else avisarEntradas('Revise el repedido y cárguelo.');
}
async function leerPesos(ev) {
  const fs = [...ev.target.files]; if (!fs.length) return;
  const m = {}; const mal = [];
  for (const f of fs) {
    try {
      const r = await apiCorreo({ accion: 'armado', archivo: await aBase64(f) });
      r.pesos.forEach(p => { m[p.codigo] = p.kg_caja; });
      if (P.facturas && r.armado) {                                   // y la factura de cada camión (pestaña Salidas)
        const a = r.armado;
        const { error } = await sb.rpc('desp_guardar_armado', { p_fecha: a.fecha, p_transportista: a.transportista, p_destino: a.destino, p_entrega: a.entrega, p_filas: a.filas, p_archivo: f.name });
        if (error) mal.push(f.name + ': ' + Pamex.error(error));
      }
      if (P.lotes && r.documentos && r.documentos.length) {          // de paso, la OV y la OFC de cada repedido
        const { error } = await sb.rpc('desp_guardar_documentos', { p_filas: r.documentos, p_fuente: f.name, p_solo_vacios: true });
        if (error) mal.push(Pamex.error(error)); else await cargarLotes().then(() => { pintarPlan(); pintarLotes(); });
      }
    }
    catch (e) { mal.push(f.name + ': ' + e.message); }
  }
  ev.target.value = '';
  const filas = Object.entries(m).map(([codigo, kg_caja]) => ({ codigo, kg_caja }));
  if (filas.length) {
    const { data, error } = await sb.rpc('desp_guardar_pesos', { p_filas: filas, p_fuente: fs.length + ' armado/s' });
    if (error) mal.push(Pamex.error(error));
    else {
      Object.assign(P.pesos, m); cargarBitacora();
      if (P.facturas) await cargarSalidas().then(() => { pintarHojasRuta(); pintarEntradas(); });
      if (!mal.length) avisarEntradas('Armados leídos: ' + cuantos(data, 'producto', 'productos') + ' con peso real nuevo.');
    }
  }
  if (mal.length) Pamex.aviso(mal.join(' · '), 'error');
}

// ---------------------------------------------------------------- disponibilidad de flota
function dispDe(f, tr) { return P.disponibilidad.find(d => d.fecha === f && d.transportista === tr) || null; }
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

// ---------------------------------------------------------------- la lectura automática en la nube
const CADA_MIN = 30; const ATRASO_MIN = 100;          // tres lecturas perdidas: algo no está corriendo
let LECTURA = null;                                   // última fila de desp_lectura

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
async function cargarLectura() {
  if (!escribe() || window.PAMEX_LOCAL) return;         // aquí lo lee Outlook (tools/local)
  if (!P.buzon) { try { P.buzon = await apiCorreo({ accion: 'estado' }); } catch (e) { P.buzon = null; } }
  const [{ data, error }, nube] = await Promise.all([sb.from('desp_lectura').select('*').limit(1), sb.from('desp_buzon').select('id,archivos,leido_en,intento_en,error').limit(1)]);
  P.nube = nube.error ? null : nube.data[0] || null;
  const antes = LECTURA; LECTURA = error ? null : data[0] || null;
  if (LECTURA && LECTURA.datos && !(antes && antes.leido_en === LECTURA.leido_en) && !(P.correoManual && new Date(LECTURA.leido_en) - P.correoManual < CADA_MIN * 60000)) {   // no quita de la vista lo que se acaba de buscar a mano
    P.correo = LECTURA.datos; P.correoManual = null; await cargasDeRepedidos();
  }
  pintarBuzon(); pintarPieEntradas();
}
async function revisarUnidades(g) {                  // la confirmación del transportista, sobre su hoja de ruta
  const buscar = () => P.pedidos.find(p => p.fecha === g.fecha && p.destino === g.destino && p.transportista === g.transportista);
  let ped = buscar();
  if (!ped) {
    const n = Math.max(g.camiones || 0, g.unidades.filter(u => !u.baja).length) || 1;
    if (!await guardarPedido([{ fecha: g.fecha, destino: g.destino, transportista: g.transportista, camiones: n }], '')) return;
    ped = buscar(); if (!ped) return;
  }
  abrirUnidades({ fecha: g.fecha, destino: g.destino, transportista: g.transportista, pedido: ped }); previaUnidades(g.unidades);
}

function iniciarEntradas() {
  $('buscar-tarima').addEventListener('input', () => { EN.q = $('buscar-tarima').value; EN.msj = null; pintarEntradas(); });
  $('archivo-repedido').addEventListener('change', leerRepedidos);
  $('archivo-pesos').addEventListener('change', leerPesos);
  $('btn-uni-leer').addEventListener('click', () => leerUnidades({ texto: $('uni-texto').value }));
  $('uni-archivo').addEventListener('change', async ev => {
    const f = ev.target.files[0]; if (!f) return;
    try { await leerUnidades({ archivo: await aBase64(f) }); } catch (e) { Pamex.aviso(e.message, 'error'); }
    ev.target.value = '';
  });
  $('uni-piloto').addEventListener('change', () => completarUnidad('piloto'));
  $('uni-cabezal').addEventListener('change', () => completarUnidad('cabezal'));
  cargarCatalogoUnidades(); cargarLectura();
  setInterval(() => { if (!document.hidden) cargarLectura(); }, 5 * 60000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) cargarLectura(); });
}

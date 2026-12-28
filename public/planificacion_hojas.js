// Planificación · hojas de ruta: una hoja de ruta es UN camión, con un solo camino de etapas:
// propuesta → VOBO pedido → facturada → en predio → despachada → entregada.
// El correo del VOBO junta los camiones de un transportista en un día y destino («9 REYES HUB VIERNES 18-12»). La factura se liga
// al camión del plan que lleva lo mismo (17_liga_facturas.sql), no al que tiene su número: lo que no se parece a ninguno sale
// aparte, como «Fuera del plan». La tabla es un camión por fila, con una barra de etapas y lo que
// sigue; al pasar el cursor sobre la barra salen sus fechas y facturas, y al tocar el camión, su detalle a la derecha.
// Se carga después de planificacion_lotes.js y planificacion_salidas.js, y antes de planificacion.js.
'use strict';

const PASOS = ['Propuesta', 'VOBO pedido', 'Facturada', 'En predio', 'Despachada', 'Entregada'];
// dia: fecha o 'todo'; fase: null o lo que se está preguntando abajo ('entrega', 'despacho', 'quitar')
const HR = { dia: null, q: '', anul: false, sel: null, abierto: null, fase: null, objetivo: [], fecha: null, nota: '', tar: false, msj: null, antes: null, ocupado: null };

// ---------------------------------------------------------------- los datos: un camión por hoja, con su lote, su VOBO y sus facturas
function hojasDeLaSemana() {
  const lotes = new Map(lotesDelPlan().map(c => [c.k, c]));
  const liga = new Map((P.liga || []).map(l => [l.factura, l]));
  const cams = P.plan ? camionesDe(P.filas).filter(c => /^\d{4}-/.test(c.fecha)) : [];
  const grupos = hojasDeRuta(cams.map(c => ({ fecha: c.fecha, destino: c.destino, transportista: c.transportista, tarimas: c.tarimas.length, camion: c.n, cam: c,
    lote: lotes.get(c.fecha + '|' + c.destino + '|' + c.n) || null })));
  const out = [];
  grupos.forEach(g => {
    const fs = facturasHoja(g); fs.forEach(f => { f.etapa = etapaFactura(f); f.v = (P.facturas || []).find(x => x.factura === f.factura) || null; });
    const cuadros = g.cuadros.slice().sort((a, b) => a.camion - b.camion);
    const base = { fecha: g.fecha, destino: g.destino, transportista: g.transportista, grupo: g, de: cuadros.length };
    const suya = (f, c) => { const l = liga.get(f.factura); return !!l && l.fecha === c.fecha && l.destino === c.destino && Number(l.camion) === Number(c.camion); };
    const resto = fs.filter(f => !cuadros.some(c => suya(f, c)));
    cuadros.forEach((c, i) => {
      const mias = fs.filter(f => suya(f, c));
      // el VOBO se pidió para otra carga si ya llegaron sus facturas y ninguna es de este camión (salvo que saliera de aquí)
      const vobo = g.vobo && g.vobo.enviado_en && !mias.length && resto.length && !g.vobo.borrador_en ? null : g.vobo;
      out.push(Object.assign({}, base, { k: c.fecha + '|' + c.destino + '|' + c.camion, camion: c.camion, orden: i + 1, cam: c.cam, lote: c.lote, tarimas: c.tarimas, vobo, fs: mias }));
    });
    const porArmado = agrupar(resto, f => f.camion ? 'A' + f.camion : 'SIN');
    porArmado.forEach((xs, a) => out.push(Object.assign({}, base, { k: g.k + '|' + a, camion: null, armado: a === 'SIN' ? null : Number(a.slice(1)), fs: xs, vobo: g.vobo,
      tarimas: xs.reduce((s, x) => s + (x.tarimas || 0), 0), fuera: true, sinCamion: a === 'SIN' })));
    if (!cuadros.length && !resto.length && g.vobo && g.vobo.enviado_en)              // se pidió fuera del plan y todavía no hay facturas
      out.push(Object.assign({}, base, { k: g.k + '|VOBO', camion: null, armado: null, fs: [], tarimas: 0, vobo: g.vobo, fuera: true, soloVobo: true }));
  });
  const lugares = new Map();                               // el mismo número que se ve en Semana: su lugar en el día y destino
  agrupar(cams, c => c.fecha + '|' + c.destino).forEach(cs => ordenarCelda(cs).forEach((c, i) => lugares.set(c.fecha + '|' + c.destino + '|' + c.n, i + 1)));
  return out.map(h => {
    h.paso = h.fs.length ? 2 + Math.min(...h.fs.map(f => f.etapa)) : h.vobo && h.vobo.enviado_en ? 1 : 0;
    h.incompleto = !!(h.lote && !completo(h.lote));
    h.sinTr = !h.transportista || h.transportista === 'POR ASIGNAR';
    h.lugar = h.camion ? lugares.get(h.k) : null;
    h.nombre = h.camion ? h.destino + ' ' + h.lugar : h.destino + (h.armado ? ', camión ' + h.armado + ' del armado' : '');
    h.anul = anuladasDe(h);
    h.porRevisar = h.anul.map(situacionAnulada).filter(s => s.revisar);
    return h;
  }).sort((a, b) => a.fecha.localeCompare(b.fecha) || (a.fuera ? 1 : 0) - (b.fuera ? 1 : 0) || ordenDestino(a.destino, b.destino) ||
    (a.fuera ? (a.transportista || '').localeCompare(b.transportista || '') || (a.armado || 999) - (b.armado || 999) : a.lugar - b.lugar));
}

// Las facturas anuladas que llevó este camión: la correcta es una de las suyas, por una o varias correcciones
function anuladasDe(h) {
  const suyas = new Set(h.fs.map(f => f.factura)); const out = [];
  for (let antes = -1; antes !== out.length;) {
    antes = out.length;
    (P.anuladas || []).forEach(f => { if (!suyas.has(f.factura) && suyas.has(f.anulada_por)) { suyas.add(f.factura); out.push(f); } });
  }
  return out;
}
// Qué falta para cerrar una anulación. revisar = true si alguien tiene que hacer algo (docs/procesos_puntuales.md)
function situacionAnulada(f) {
  const ver = n => (P.facturas || []).find(x => x.factura === n) || null;
  const mala = ver(f.factura), buena = ver(f.anulada_por);
  const hora = s => s ? new Date(s).getTime() : 0;
  if (mala && hora(mala.ultima_vez) > hora(f.anulada_en) && hora(mala.ultima_vez) >= hora(P.ultimoEstatus))
    return { revisar: true, factura: f.factura, txt: 'El predio todavía reporta la ' + f.factura + ': pídales corregirla' };
  const otra = (P.anuladas || []).some(x => x.factura === f.anulada_por);
  if (!otra && !(P.facturasGB || []).some(x => x.factura === f.anulada_por) && !buena) return { revisar: true, falta: true, factura: f.factura, txt: 'Falta recibir la factura ' + f.anulada_por };
  return { revisar: false, txt: otra ? 'La ' + f.anulada_por + ' también se anuló' : 'Reemplazada' };
}

// Lo que le ha pasado a la hoja, de los datos (VOBO, facturas, estatus) y de lo que hizo alguien (prioridad, marcas a mano)
function historialHoja(h) {
  const ev = []; const una = h.fs.length === 1; const la = f => una ? 'la factura' : 'la ' + f.factura;
  const v = h.vobo; const quien = e => e && e !== 'local@pamex' ? '. ' + e : '';
  if (v && v.borrador_en) ev.push([v.borrador_en, 'Se abrió el correo del VOBO' + quien(v.borrador_email)]);
  if (v && v.enviado_en) ev.push([v.enviado_en, 'Se pidió el VOBO a ' + h.transportista]);
  h.fs.forEach(f => {
    if (f.recibido) ev.push([f.recibido, 'Llegó la factura ' + f.factura]);
    const x = f.v; if (!x) return;
    if (x.primera_vez) ev.push([x.primera_vez, 'El predio reportó ' + la(f) + ' por primera vez']);
    if (x.salio_el && x.estado !== 'EN PREDIO') ev.push([x.salio_el + 'T23:00:00', x.como === 'manual' ? 'Se marcó despachada a mano' : x.estado === 'SALIO' ? 'Salió: el predio dejó de reportarla' : 'Despachada de México', cortoDia(x.salio_el) + (x.hora_despacho && x.como === 'correo' ? ', ' + x.hora_despacho : '')]);
    if (x.entregado) ev.push([x.entregado + 'T23:30:00', 'Entregada' + (x.nota ? '. ' + x.nota : ''), cortoDia(x.entregado)]);
  });
  h.anul.forEach(f => {
    if (f.recibido) ev.push([f.recibido, 'Llegó la factura ' + f.factura]);
    ev.push([f.anulada_en, 'Se anuló la ' + f.factura + ' por correo' + (f.anulada_de ? ' de ' + f.anulada_de : '') + '. La correcta es la ' + f.anulada_por]);
  });
  (P.eventos || []).forEach(e => {
    const d = e.detalle || {}; if (!h.camion || d.destino !== h.destino) return;
    const mio = (d.fecha === h.fecha && Number(d.camion) === Number(h.camion)) || (d.fecha_nueva === h.fecha && Number(d.camion_nuevo) === Number(h.camion));
    if (mio && e.plan_id === (P.plan && P.plan.id) && (e.tipo === 'prioridad' || e.tipo === 'ajuste_manual' && d.transportista))
      ev.push([e.creado_en, (d.transportista ? 'Se asignó a ' + d.transportista : d.fecha_nueva && d.fecha_nueva !== d.fecha ? 'Pasó del ' + enTexto(d.fecha) + ' al ' + enTexto(d.fecha_nueva) : 'Prioridad del día: de ' + (d.orden_antes || '—') + ' a ' + d.orden) + quien(e.email)]);
  });
  if (!ev.length && h.camion) ev.push([P.plan.creado_en, 'El motor lo propuso']);
  const t = x => String(x[0]).length > 19 ? new Date(x[0]).getTime() : new Date(x[0] + '-06:00').getTime();
  return ev.sort((a, b) => t(b) - t(a)).map(x => ({ cuando: x[2] || cuandoCorto(x[0]), que: x[1] }))
    .filter((x, i, xs) => xs.findIndex(y => y.cuando === x.cuando && y.que === x.que) === i);
}
const partesGT = s => { const t = horaGT(s); return { dia: t.slice(0, 10), hora: String(Number(t.slice(11, 13))) + t.slice(13, 16) }; };
const cuandoCorto = s => { const p = partesGT(s); return cortoDia(p.dia).toLowerCase() + ', ' + p.hora; };
const horaCelda = (s, dia) => { if (!s) return ''; const p = partesGT(s); return p.dia === dia ? p.hora : cortoDia(p.dia).toLowerCase() + ' ' + p.hora; };

// ---------------------------------------------------------------- qué se puede hacer
const puedeVobo = () => !!(escribe() && P.plan && P.plan.estado === 'confirmado');
const vaEnVobo = h => h.camion && !h.sinTr && h.paso === 0 && !pasado(h.fecha);
const hermanos = (hs, h) => hs.filter(x => x.grupo === h.grupo && vaEnVobo(x));
const marcables = (h, que) => h.fs.filter(f => f.v && (que === 'entrega' ? f.v.estado !== 'ENTREGADO' : ['EN PREDIO', 'SIN ESTATUS'].includes(f.v.estado)));
function avisosHoja(h) {
  const out = h.camion ? avisosCamion(h.cam, h, h.lote).filter(a => a.tipo !== 'anul' && a.tipo !== 'peso') : [];
  h.porRevisar.forEach(s => out.push({ tipo: 'anul', txt: s.txt, factura: s.factura, falta: s.falta }));
  return out;
}

// ---------------------------------------------------------------- la tabla
function pintarHojasRuta() {
  const caja = $('hr-tabla'); if (!caja || !P.dias.length) return;
  quitarGlobo();
  const act = document.activeElement; const foco = act && act.dataset && $('vista-hojas').contains(act) ? act.dataset.foco : null; const x0 = caja.scrollLeft;
  const hs = hojasDeLaSemana(); P.hojas = hs;
  if (!HR.dia || HR.dia !== 'todo' && P.dias.indexOf(HR.dia) < 0) HR.dia = P.dias.indexOf(hoyIso()) >= 0 ? hoyIso() : hs.length ? hs[0].fecha : P.dias[0];
  if (HR.sel && !hs.some(h => h.k === HR.sel)) HR.sel = null;
  const q = HR.q.trim(); const junto = !!q || HR.anul || HR.dia === 'todo';
  const ver = hs.filter(h => q ? coincide(h, q) : HR.anul ? h.anul.length : HR.dia === 'todo' || h.fecha === HR.dia);
  $('hr-dias').innerHTML = P.dias.concat('todo').map(f => {
    const on = !q && !HR.anul && HR.dia === f; const av = f === 'todo' ? [] : hs.filter(h => h.fecha === f).flatMap(avisosHoja); const rojo = av.some(a => a.rojo);
    return '<button type="button" data-dia="' + f + '" data-foco="hr-dia|' + f + '" aria-pressed="' + on + '">' + (f === 'todo' ? 'Toda la semana' : cortoDia(f) + (f === hoyIso() ? ' · hoy' : '')) + (av.length ? triangulo(rojo, 15) : '') + '</button>';
  }).join('');
  const verDatos = { cams: P.plan ? camionesDe(P.filas) : [] };
  let h = '<div role="table" class="hr-cuadro" aria-label="Camiones y en qué etapa va cada uno"><div role="row" class="hr-fila hr-cab">' + ['Día', 'Camión', 'Transportista', 'Tarimas', '<small>Propuesta · VOBO · Facturada · En predio · Despachada · Entregada</small>', 'Siguiente paso'].map(t => '<div role="columnheader">' + t + '</div>').join('') + '</div>';
  let antes = null;
  ver.forEach(x => { h += filaHoja(x, hs, verDatos, !!antes && (antes.fecha !== x.fecha || antes.destino !== x.destino)); antes = x; });
  if (!ver.length) h += '<p class="hr-vacio">' + (q ? 'Nada coincide con «' + esc(q) + '».' : HR.anul ? 'Ninguna factura anulada en la semana.' : !P.plan ? 'Todavía no hay plan para esta semana.' : 'No hay hojas de ruta aquí.') + '</p>';
  caja.innerHTML = h + '</div>' + (HR.anul ? anuladasSueltas(hs) : ''); caja.scrollLeft = x0;
  conectarHojas(hs);
  pintarPanelHoja(hs.find(x => x.k === HR.sel), hs); pintarPieHojas(hs, ver, junto);
  if (HR.cursor) mirarBarra(document.elementFromPoint(HR.cursor[0], HR.cursor[1]));
  if (foco && document.activeElement === document.body) { const e = document.querySelector('#vista-hojas [data-foco="' + CSS.escape(foco) + '"]'); if (e) e.focus({ preventScroll: true }); }
}
function anuladasSueltas(hs) {                            // las que ya no se pueden mostrar en un camión: su correcta no ha llegado
  const en = new Set(hs.flatMap(h => h.anul.map(f => f.factura))); const xs = (P.anuladas || []).filter(f => !en.has(f.factura));
  return xs.length ? '<ul class="hr-sueltas">' + xs.map(f => '<li>' + triangulo(false, 16) + '<span><b>' + nombreDia(f.fecha) + ' · ' + esc(f.transportista + ' ' + f.destino) + '</b> Se anuló la ' + esc(f.factura) + '. ' + esc(situacionAnulada(f).txt) + '.</span></li>').join('') + '</ul>' : '';
}

// Las fechas y facturas de cada etapa, para la barra. Si las facturas del camión no van iguales, cada una dice lo suyo
function detalleEtapas(h) {
  const v = h.vobo || {}; const varias = h.fs.length > 1;
  const junta = xs => { const ys = xs.filter(x => x.txt); const igual = ys.length === h.fs.length && ys.every(y => y.txt === ys[0].txt); return !ys.length ? [] : igual || !varias ? [ys[0].txt] : ys.map(y => y.f.factura + ': ' + y.txt); };
  const de = hacer => junta(h.fs.map(f => ({ f, txt: hacer(f, f.v || {}) || '' })));
  const salio = x => !x.salio_el ? 'Sí' : cortoDia(x.salio_el).toLowerCase() + (x.como === 'deducido' ? ' (deducido)' : x.como === 'correo' && x.hora_despacho ? ', ' + x.hora_despacho : '');
  return [
    ['VOBO', v.enviado_en ? [cuandoCorto(v.enviado_en)] : h.paso >= 1 ? ['Sin registro'] : [], []],
    ['Factura', h.fs.map(f => f.factura + (f.recibido ? ': ' + cuandoCorto(f.recibido) : '')), h.anul.map(f => f.factura)],
    ['En predio', de((f, x) => f.etapa < 1 ? '' : x.primera_vez || x.ultima_vez ? cuandoCorto(x.primera_vez || x.ultima_vez) : 'Sin reporte'), []],
    ['Despachada', de((f, x) => f.etapa < 2 ? '' : salio(x)), []],
    ['Entregada', de((f, x) => x.entregado ? cortoDia(x.entregado).toLowerCase() + (x.nota ? ', ' + x.nota : '') : ''), []]
  ].map(e => ({ nombre: e[0], datos: e[1], viejas: e[2] }));
}
function barraHoja(h) {
  const dice = PASOS[h.paso] + '. ' + detalleEtapas(h).filter(e => e.datos.length).map(e => e.nombre + ' ' + e.datos.join(', ')).join('. ');
  return '<span class="hr-barra" data-barra="' + esc(h.k) + '" role="img" aria-label="' + esc(dice) + '"><span class="hr-tramos">' + PASOS.map((p, i) => '<i class="' + (i < h.paso || h.paso === 5 ? 'hr-hecho' : i === h.paso ? 'hr-va' : '') + '"></i>').join('') + '</span><span class="hr-en">' + PASOS[h.paso] + '</span></span>';
}
function quitarGlobo() { HR.globo = null; $('hr-globo').hidden = true; }
function mirarBarra(donde) {                              // lo que hay bajo el cursor, también si la tabla se volvió a pintar
  const b = donde && donde.closest ? donde.closest('#hr-tabla [data-barra]') : null; const h = b && (P.hojas || []).find(x => x.k === b.dataset.barra);
  if (!h) quitarGlobo(); else if (HR.globo !== h.k) verGlobo(b, h);
}
function verGlobo(barra, h) {
  const g = $('hr-globo'); HR.globo = h.k;
  g.innerHTML = '<b>' + esc(h.nombre) + '</b><dl>' + detalleEtapas(h).map((e, i) => '<div class="' + (e.datos.length ? '' : 'hr-nada') + '"><dt><i class="' + (i + 1 < h.paso || h.paso === 5 ? 'hr-hecho' : i + 1 === h.paso ? 'hr-va' : '') + '"></i>' + e.nombre + '</dt><dd>' +
    (e.datos.map(esc).join('<br>') || 'Pendiente') + e.viejas.map(n => '<br><s>' + esc(n) + '</s> anulada').join('') + '</dd></div>').join('') + '</dl>';
  g.hidden = false; const r = barra.getBoundingClientRect(); const pie = $('hr-pie').getBoundingClientRect().top;
  const abajo = r.bottom + 6 + g.offsetHeight <= pie; g.style.top = (abajo ? r.bottom + 6 : Math.max(6, r.top - 6 - g.offsetHeight)) + 'px';
  g.style.left = Math.max(6, Math.min(r.left, document.documentElement.clientWidth - g.offsetWidth - 6)) + 'px';
}

// Lo que toca hacer con el camión: { txt, tarde } o { txt, accion, ayuda }, y su aviso si falta un dato
function siguienteHoja(h, hs) {
  const d = diasHasta(h.fecha); const av = avisosHoja(h); const tr = av.find(a => a.tipo === 'tr'), doc = av.find(a => a.tipo === 'doc'), anul = av.find(a => a.tipo === 'anul' && !a.falta);
  const s = { aviso: anul ? { txt: 'El predio reporta la ' + anul.factura } : null };
  const espera = (txt, dias) => Object.assign(s, { txt, tarde: d < dias });
  if (h.sinTr) return tr && escribe() ? { aviso: { txt: 'Asignar transportista', rojo: true } } : { txt: 'Asignar transportista', tarde: true };
  if (h.paso === 0) {
    if (doc) return { aviso: { txt: doc.txt } };
    if (d < 0) return { txt: 'Sin VOBO registrado' };
    if (P.plan && P.plan.estado !== 'confirmado') return { txt: 'Confirmar el plan' };
    const her = vaEnVobo(h) ? hermanos(hs, h) : []; const ya = h.vobo && h.vobo.borrador_en;
    if (!puedeVobo() || !her.length) return { txt: 'Pedir VOBO' };
    return her[0] === h ? { txt: ya ? 'Ver correo' : 'Pedir VOBO', accion: 'vobo', suave: ya, ayuda: (ya ? 'El correo ya se abrió; falta enviarlo. ' : '') + 'Un solo correo por transportista, destino y día' } : { txt: 'Va en el correo de ' + her[0].nombre };
  }
  if (h.paso === 1) return espera('Esperando la factura', 0);
  if (h.paso === 2) return espera('Esperando el estatus del predio', -1);
  if (h.paso === 3) return espera('Esperando el despacho', -1);
  if (h.paso === 4) return Object.assign(s, escribe() ? { txt: 'Marcar entregada', accion: 'entrega', ayuda: 'Marcar entregada' } : { txt: 'Esperando la entrega' });
  return Object.assign(s, { txt: 'Completa' });
}
function filaHoja(h, hs, v, raya) {
  const el = HR.sel === h.k; const av = avisosHoja(h); const abierto = HR.abierto === h.k; const k = esc(h.k); const s = siguienteHoja(h, hs);
  const tr = av.find(a => a.tipo === 'tr'); const doc = av.find(a => a.tipo === 'doc'); const anul = av.find(a => a.tipo === 'anul');
  const extra = !abierto ? '' : tr ? '<div class="hr-arreglo sm-arreglo">' + arreglo(h.cam, tr, v) + '</div>' : doc && h.paso === 0 ? '<div class="hr-arreglo sm-arreglo">' + arreglo(h.cam, doc, v) + '</div>' :
    anul ? '<div class="hr-arreglo sm-arreglo"><span>' + esc(anul.txt) + '. La correcta es la ' + esc((h.anul.find(f => f.factura === anul.factura) || {}).anulada_por || '') + '. El aviso se quita solo cuando la reporten bien.</span></div>' : '';
  const nombre = h.nombre + (h.soloVobo ? ', VOBO pedido' : h.sinCamion ? ', sin camión en el armado' : '');
  return '<div class="hr-camion' + (el ? ' hr-elegido' : '') + (raya ? ' hr-raya' : '') + '"><div role="row" class="hr-fila" data-ver="' + k + '"><div role="cell">' + cortoDia(h.fecha) + '</div>' +
    '<div role="cell" class="hr-nombre"><button type="button" class="hr-ver" data-foco="hr|' + k + '" aria-pressed="' + el + '">' + esc(nombre) + '</button>' +
    (h.fuera ? '<span class="hr-chip" title="Se pidió o facturó, pero no lleva lo mismo que ningún camión del plan">fuera del plan</span>' : '') + (h.anul.length ? '<span class="hr-chip hr-anulada" title="' + esc('Se anuló ' + h.anul.map(f => 'la ' + f.factura).join(' y ')) + '">factura anulada</span>' : '') + '</div>' +
    '<div role="cell" class="' + (h.sinTr ? 'sm-rojo' : '') + '">' + esc(h.sinTr ? 'Sin transportista' : h.transportista) + '</div><div role="cell">' + (h.tarimas || '') + '</div><div role="cell">' + barraHoja(h) + '</div><div role="cell" class="hr-sigue">' +
    (s.aviso ? '<button type="button" class="hr-aviso' + (s.aviso.rojo ? ' sm-rojo' : '') + '" data-arregla="' + k + '" data-foco="av|' + k + '" aria-expanded="' + abierto + '">' + triangulo(!!s.aviso.rojo, 18) + esc(s.aviso.txt) + '</button>' : '') +
    (s.accion ? '<button type="button" class="btn hr-boton' + (s.suave ? '' : ' btn-primario') + '" data-accion="' + s.accion + '" data-k="' + k + '" data-foco="ac|' + k + '" title="' + esc(s.ayuda) + '">' + s.txt + '</button>' : s.txt && !s.aviso ? '<span class="' + (s.tarde ? 'sm-rojo' : '') + '">' + esc(s.txt) + '</span>' : '') +
    '</div></div>' + extra + '</div>';
}
function coincide(h, q) {
  const u = h.camion ? unidadDe(h.fecha, h.destino, h.camion) : null;
  const txt = [h.nombre, h.transportista, h.camion ? [...h.cam.marcas].join(' ') : '', h.grupo.asunto, h.lote ? h.lote.id : '', u ? u.cabezal + ' ' + u.plataforma : '',
    ...h.anul.map(f => f.factura), ...h.fs.map(f => f.factura + ' ' + (f.v ? [f.v.cabezal, f.v.plataforma, f.v.carta_porte].join(' ') : ''))].join(' ').toUpperCase();
  return txt.indexOf(q.toUpperCase()) >= 0;
}

function conectarHojas(hs) {
  const v = $('vista-hojas'); const al = (sel, f) => v.querySelectorAll(sel).forEach(b => b.addEventListener('click', e => { e.stopPropagation(); f(b); })); const h = b => hs.find(x => x.k === (b.dataset.k || b.dataset.arregla || b.dataset.ver));
  al('#hr-dias [data-dia]', b => { Object.assign(HR, { dia: b.dataset.dia, q: '', anul: false, sel: null, abierto: null, fase: null, msj: null, antes: null }); $('hoja-buscar').value = ''; pintarHojasRuta(); });
  al('#hr-tabla [data-ver]', b => { HR.sel = HR.sel === b.dataset.ver ? null : b.dataset.ver; HR.tar = false; pintarHojasRuta(); });
  al('#hr-tabla [data-arregla]', b => { HR.abierto = HR.abierto === b.dataset.arregla ? null : b.dataset.arregla; pintarHojasRuta(); });
  al('#hr-tabla [data-accion]', b => preguntar(b.dataset.accion, b.dataset.accion === 'vobo' ? hermanos(hs, h(b)) : [h(b)]));
  al('#hr-tabla [data-asigna]', b => asignarTransportista(b.dataset.k, b.dataset.asigna));
  al('#hr-tabla [data-documentos]', b => guardarDocumentosCamion(b.closest('.sm-arreglo')));
  al('#hr-tabla [data-hacer]', () => { cambiarVista('plan'); abrirCapacidad(); });
  v.querySelectorAll('.hr-arreglo').forEach(x => x.addEventListener('click', e => e.stopPropagation()));
}

// ---------------------------------------------------------------- el detalle, a la derecha
function pintarPanelHoja(h, hs) {
  const a = $('hr-panel'); const estaba = a.dataset.k; a.dataset.k = h ? h.k : ''; a.hidden = !h; if (!h) { a.innerHTML = ''; return; }
  const ed = escribe(); const max = PESO_MAX(); const y = a.firstChild ? a.firstChild.scrollTop : 0;
  const f0 = h.fs.find(x => x.v && x.v.cabezal);                                  // sin unidad capturada, la que reporta el predio
  const u = (h.camion && unidadDe(h.fecha, h.destino, h.camion)) || (f0 ? { cabezal: f0.v.cabezal, plataforma: (f0.v.plataforma || '').replace(/^TC-?/, '') } : null);
  const aMano = h.fs.some(f => f.v && (f.v.despachado_manual || f.v.entregado)); const b = (que, txt) => '<button type="button" data-hr="' + que + '" data-foco="hr-' + que + '">' + txt + '</button>';
  const uniEd = h.camion && !h.sinTr && ed && h.paso < 4;
  a.innerHTML = '<div class="sm-fijo"><div class="sm-panel-cab"><h2>' + esc(h.camion ? h.nombre : h.destino) + '</h2><button type="button" class="sm-equis" data-hr="cerrar" data-foco="hr-cerrar" aria-label="Cerrar">' + EQUIS + '</button></div>' +
    '<div class="sm-quien"><b>' + esc(h.camion ? [...h.cam.marcas].join(' + ') : 'Fuera del plan') + '</b><span>' + nombreDia(h.fecha) + '</span><span class="' + (h.sinTr ? 'sm-rojo' : '') + '">' + esc(h.sinTr ? 'Sin transportista' : h.transportista) + '</span></div>' +
    (h.camion ? '<div class="sm-peso"><div><span>' + cuantos(h.tarimas, 'tarima', 'tarimas') + '</span><span>' + num(h.cam.kg) + ' de ' + num(max) + ' kg</span></div><div class="sm-barra sm-gruesa"><i class="' + (h.cam.kg > max ? 'sm-rojo' : 'sm-verde') + '" style="width:' + Math.min(100, h.cam.kg / max * 100) + '%"></i></div></div>' :
      '<p class="sm-aclara">' + (h.sinCamion ? 'Su contenido no cuadra con ningún camión del armado de ese día.' : h.soloVobo ? 'Se pidió el VOBO, pero el plan no tiene camiones de ' + esc(h.transportista) + ' ese día.' : 'Es el camión ' + h.armado + ' del armado de ' + esc(h.transportista) + '. Ninguno del plan de ese día lleva lo mismo.') + '</p>') +
    avisosHtml(avisosHoja(h).map(x => ({ rojo: x.rojo, txt: x.txt.replace(/\.$/, '') + '.' }))) +
    (h.soloVobo ? '' : '<div class="hr-parte no-invitado"><div><b>Unidad</b>' + (uniEd ? '<button type="button" class="sm-texto" data-hr="unidad" data-foco="hr-unidad">' + (u ? 'Cambiar' : 'Agregar') + '</button>' : '') + '</div><span>' +
      esc(u ? [u.cabezal, u.plataforma && 'TC ' + u.plataforma, u.piloto].filter(Boolean).join(' · ') : h.sinTr ? 'Primero asigne transportista' : 'Sin unidad confirmada') + '</span></div>') +
    h.fs.map(f => '<div class="hr-parte"><b>Factura ' + esc(f.factura) + '</b>' + ((f.v && f.v.carta_porte) || f.cp ? '<span class="no-invitado">Carta porte ' + esc((f.v && f.v.carta_porte) || f.cp) + '</span>' : '') +
      (f.v && f.v.ultima_vez && f.etapa < 3 ? '<span>Último reporte: ' + esc([f.v.ultimo_estatus, f.v.ultima_ubicacion].filter(Boolean).join(', ').toLowerCase()) + ', ' + esc(cuandoCorto(f.v.ultima_vez)) + '</span>' : '') +
      h.anul.filter(x => x.anulada_por === f.factura).map(x => '<span class="sm-rojo">Reemplaza a la ' + esc(x.factura) + ', anulada por correo</span>').join('') + '</div>').join('') +
    '<div class="hr-parte"><b>Historial</b><ul class="hr-hist">' + historialHoja(h).map(e => '<li><span>' + esc(e.cuando) + '</span><span>' + esc(e.que) + '</span></li>').join('') + '</ul></div>' +
    '<div class="sm-filas">' + (ed && marcables(h, 'despacho').length ? b('despacho', 'Marcar despachada a mano') : '') + (ed && h.paso >= 2 && h.paso < 5 ? b('entrega', 'Marcar entregada') : '') + (ed && aMano ? b('quitar', 'Quitar lo marcado a mano') : '') +
    (h.camion ? '<button type="button" data-hr="tarimas" data-foco="hr-tarimas" aria-expanded="' + HR.tar + '">' + (HR.tar ? 'Ocultar tarimas' : 'Ver tarimas') + '</button>' + (HR.tar ? tarimasPorArticulo(h.cam.tarimas) : '') + b('semana', 'Ver en la semana') : '') +
    (h.camion && puedeVobo() && h.paso === 1 ? b('vobo', 'Ver el correo del VOBO') : '') +
    (h.lote && completo(h.lote) && P.plan.estado === 'confirmado' && !window.PAMEX_INVITADO ? b('lote', 'Descargar su lote') : '') + '</div></div>';
  a.firstChild.scrollTop = estaba === h.k ? y : 0;
  if (estaba !== h.k && window.innerWidth <= 1180) requestAnimationFrame(() => a.scrollIntoView({ block: 'start', behavior: 'smooth' }));
  a.querySelectorAll('[data-hr]').forEach(x => x.addEventListener('click', () => {
    const que = x.dataset.hr;
    if (que === 'cerrar') { HR.sel = null; pintarHojasRuta(); }
    else if (que === 'tarimas') { HR.tar = !HR.tar; pintarHojasRuta(); }
    else if (que === 'semana') { SEM.sel = null; verCamion(h.k); }
    else if (que === 'unidad') unidadesDeHoja(h.grupo);
    else if (que === 'lote') lotesDeHojas([h]);
    else preguntar(que, que === 'vobo' ? hs.filter(z => z.grupo === h.grupo && z.camion) : [h]);
  }));
}

// ---------------------------------------------------------------- la barra de abajo
function avisarHojas(txt, mal) {
  HR.msj = txt ? { txt, mal } : null; clearTimeout(HR.reloj);
  if (txt) HR.reloj = setTimeout(() => { HR.msj = HR.antes = null; if (!HR.fase) pintarHojasRuta(); }, 20000);
  pintarHojasRuta();
}
function preguntar(que, hs) {
  if (HR.ocupado || !hs.length) return;
  if (que === 'vobo') { verVobo(hs[0]); return; }       // con vista previa (planificacion_vobo.js)
  Object.assign(HR, { fase: que, objetivo: hs.map(h => h.k), fecha: que === 'entrega' || que === 'despacho' ? hoyIso() : null, nota: '', msj: null, antes: null, abierto: null }); pintarHojasRuta();
}
function mensajeHojas(hs, ver, junto) {
  if (HR.q.trim()) return cuantos(ver.length, 'camión coincide', 'camiones coinciden') + ' en la semana.';
  if (HR.anul) return 'Camiones con una factura anulada por correo. La tachada ya no cuenta.';
  const predio = P.ultimoEstatus ? 'Último estatus del predio: ' + cuandoCorto(P.ultimoEstatus) + '.' : 'Todavía no llega ningún estatus del predio.';
  if (junto) return 'Toda la semana, un camión por fila. ' + predio;
  const pend = ver.filter(h => vaEnVobo(h)); const n = ver.filter(h => h.paso === 4).length;
  if (n) return (n === ver.length ? n === 1 ? 'El camión del día ya salió. ' : 'Los ' + n + ' camiones del día ya salieron. ' : '') + 'Falta marcar la entrega de ' + n + '.';
  if (pend.length && P.plan && P.plan.estado !== 'confirmado') return 'El VOBO se pide con el plan confirmado. Este todavía es un borrador.';
  return predio;
}
function pintarPieHojas(hs, ver, junto) {
  const pie = $('hr-pie'); const ob = hs.filter(h => HR.objetivo.includes(h.k)); if (HR.fase && !ob.length) HR.fase = null;
  const b = (que, txt, cl, extra) => '<button type="button" class="btn ' + (cl || '') + '" data-hp="' + que + '" data-foco="hp-' + que + '"' + (extra || '') + '>' + txt + '</button>'; const h0 = ob[0]; const n = ob.length; const de = h0 ? h0.nombre : '';
  let txt = '', h = '';
  if (HR.ocupado) txt = HR.ocupado;
  else if (HR.fase === 'entrega' || HR.fase === 'despacho') {
    const en = HR.fase === 'entrega';
    txt = n === 1 ? '¿Cuándo ' + (en ? 'se entregó ' : 'salió de México ') + de + '?' : '¿Cuándo se entregaron los ' + n + ' camiones?';
    h = '<label class="hr-fecha">' + (en ? 'Día de entrega' : 'Día de salida') + '<input type="date" id="hr-fecha" data-foco="hr-fecha" value="' + HR.fecha + '" max="' + hoyIso() + '"></label><input type="text" id="hr-nota" data-foco="hr-nota" maxlength="200" aria-label="Quién confirmó" placeholder="Quién confirmó (opcional)" value="' + esc(HR.nota) + '">' +
      b('dejar', 'Todavía no') + b('si-marcar', n > 1 ? 'Marcar las ' + n : en ? 'Marcar entregada' : 'Marcar despachada', 'btn-primario');
  } else if (HR.fase === 'quitar') { txt = '¿Quitar lo marcado a mano en ' + de + '? Queda lo que digan los correos.'; h = b('dejar', 'Todavía no') + b('si-quitar', 'Sí, quitar', 'btn-primario'); }
  else {
    txt = HR.msj ? HR.msj.txt : mensajeHojas(hs, ver, junto);
    const sal = junto ? [] : ver.filter(x => x.paso === 4); const pide = junto || !puedeVobo() ? null : ver.find(x => vaEnVobo(x) && !(x.vobo && x.vobo.borrador_en));
    h = (HR.antes ? b('deshacer', 'Deshacer') : '') + ((P.anuladas || []).length ? b('anuladas', 'Facturas anuladas', 'btn-sutil', ' aria-pressed="' + HR.anul + '"') : '') +
      (P.plan && P.plan.estado === 'confirmado' && ver.some(x => x.lote) && !window.PAMEX_INVITADO ? b('lotes', 'Descargar lotes', 'btn-sutil') : '') +
      (escribe() && sal.length > 1 ? b('todas', 'Marcar las ' + sal.length + ' entregas', 'btn-primario') : pide ? b('pedir', 'Pedir VOBO a ' + esc(pide.transportista), 'btn-primario') : '');
  }
  pie.classList.toggle('sm-activo', !!HR.fase);
  pie.innerHTML = '<span role="status" class="' + (HR.msj && HR.msj.mal && !HR.fase ? 'sm-rojo' : '') + '">' + esc(txt) + '</span><span class="sm-acciones">' + h + '</span>';
  const f = $('hr-fecha'), t = $('hr-nota'); if (f) f.addEventListener('input', () => { HR.fecha = f.value; }); if (t) t.addEventListener('input', () => { HR.nota = t.value; });
  pie.querySelectorAll('[data-hp]').forEach(x => x.addEventListener('click', () => {
    const que = x.dataset.hp;
    if (que === 'dejar') { HR.fase = null; pintarHojasRuta(); }
    else if (que === 'si-marcar') marcarHojas(ob, HR.fase);
    else if (que === 'si-quitar') marcarHojas(ob, 'quitar');
    else if (que === 'deshacer') deshacerMarca();
    else if (que === 'anuladas') { Object.assign(HR, { anul: !HR.anul, q: '', sel: null, msj: null, antes: null }); $('hoja-buscar').value = ''; pintarHojasRuta(); }
    else if (que === 'lotes') lotesDeHojas(ver.filter(z => z.lote));
    else if (que === 'todas') preguntar('entrega', ver.filter(z => z.paso === 4));
    else if (que === 'pedir') preguntar('vobo', hermanos(hs, ver.find(z => vaEnVobo(z) && !(z.vobo && z.vobo.borrador_en))));
  }));
}

async function hacerEnHojas(txt, hacer) {                 // una cosa a la vez, con el error en la barra
  if (HR.ocupado) return; HR.ocupado = txt; pintarHojasRuta();
  let fin = null; try { fin = await hacer(); } catch (e) { fin = { txt: Pamex.error(e), mal: true }; }
  HR.ocupado = null; HR.fase = null; avisarHojas(fin.txt, fin.mal);
}
const guardarMarca = async m => { const { error } = await sb.rpc('desp_marcar_factura', { p_factura: m.factura, p_despachado: m.despachado, p_entregado: m.entregado, p_nota: m.nota }); if (error) throw error; };
const releerMarcas = async () => { await cargarSalidas(); pintarEntradas(); pintarPlan(); cargarBitacora(); };
function marcarHojas(hs, que) {
  if (que !== 'quitar' && !/^\d{4}-\d{2}-\d{2}$/.test(HR.fecha || '')) { avisarHojas('Ponga el día.', true); return; }
  if (que !== 'quitar' && HR.fecha > hoyIso()) { avisarHojas('Ese día todavía no llega.', true); return; }
  const fecha = HR.fecha, nota = HR.nota.trim();
  const fs = hs.flatMap(h => que === 'quitar' ? h.fs.filter(f => f.v && (f.v.despachado_manual || f.v.entregado || f.v.nota)) : marcables(h, que)).map(f => f.v);
  return hacerEnHojas('Guardando…', async () => {
    const antes = [];                                      // lo que había, para poder deshacer
    try {
      for (const v of fs) {
        const era = { factura: v.factura, despachado: v.despachado_manual || null, entregado: v.entregado || null, nota: v.nota || null };
        await guardarMarca(que === 'quitar' ? { factura: v.factura, despachado: null, entregado: null, nota: null } : Object.assign({}, era, { [que === 'entrega' ? 'entregado' : 'despachado']: fecha, nota: nota || era.nota })); antes.push(era);
      }
    } finally { await releerMarcas(); HR.antes = antes.length ? antes : null; }
    const uno = hs.length === 1 ? hs[0].nombre : 'Los ' + hs.length + ' camiones';
    return { txt: que === 'quitar' ? uno + ' quedó como dicen los correos.' : (hs.length === 1 ? uno + ' marcado como ' : uno + ' marcados como ') + (que === 'entrega' ? 'entregado' : 'despachado') + (hs.length === 1 ? '' : 's') + ' el ' + enTexto(fecha) + '.' };
  });
}
const deshacerMarca = () => { const xs = HR.antes || []; HR.antes = null; return hacerEnHojas('Deshaciendo…', async () => { try { for (const m of xs) await guardarMarca(m); } finally { await releerMarcas(); } return { txt: 'Quedó como estaba.' }; }); };

function lotesDeHojas(hs) {
  const ok = hs.filter(h => h.lote && completo(h.lote)), no = hs.filter(h => h.lote && !completo(h.lote)); const faltan = no.length ? ' A ' + lista(no.slice(0, 4).map(h => h.nombre)) + (no.length > 4 ? ' y ' + (no.length - 4) + ' más' : '') + ' le' + (no.length > 1 ? 's' : '') + ' falta OV u OFC.' : '';
  if (!ok.length) { avisarHojas('No hay lote completo que descargar.' + faltan, true); return; }
  descargar(ok.length === 1 ? 'Lote_' + ok[0].lote.id + '_v' + P.plan.version + '.csv' : 'Lotes_' + (HR.dia === 'todo' || HR.q || HR.anul ? P.semana : HR.dia) + '_v' + P.plan.version + '.csv', textoLotes(ok.map(h => h.lote)));
  avisarHojas((ok.length === 1 ? 'Lote de ' + ok[0].nombre + ' descargado.' : 'Lotes de ' + ok.length + ' camiones descargados en un archivo.') + ' Súbalo en Operación, Cargas.' + faltan, no.length > 0);
}

function abrirHoja(k) {                                   // desde Semana
  Object.assign(HR, { dia: k.split('|')[0], q: '', anul: false, sel: k, abierto: null, fase: null, msj: null, antes: null, tar: false }); $('hoja-buscar').value = '';
  cambiarVista('hojas'); pintarHojasRuta(); const t = document.querySelector('.hr-elegido'); if (t) t.scrollIntoView({ block: 'center' });
}
function limpiarHojas() { Object.assign(HR, { dia: null, q: '', anul: false, sel: null, abierto: null, fase: null, msj: null, antes: null, tar: false }); $('hoja-buscar').value = ''; }      // al cambiar de semana
const hojasOcupada = () => !!(HR.fase || HR.ocupado || HR.abierto || HR.antes);      // no refrescar sola
function iniciarHojas() {
  window.addEventListener('scroll', quitarGlobo, true);
  $('hr-tabla').addEventListener('pointermove', e => { if (e.pointerType === 'touch') return; HR.cursor = [e.clientX, e.clientY]; mirarBarra(e.target); });
  $('hr-tabla').addEventListener('pointerleave', () => { HR.cursor = null; quitarGlobo(); });
  $('hoja-buscar').addEventListener('input', () => { Object.assign(HR, { q: $('hoja-buscar').value, anul: false, sel: null, abierto: null, fase: null, msj: null, antes: null }); pintarHojasRuta(); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || document.querySelector('dialog[open]') || $('vista-hojas').hidden || HR.ocupado) return;
    if (HR.fase) HR.fase = null; else if (HR.abierto) HR.abierto = null; else if (HR.sel) HR.sel = null; else if (HR.q) { HR.q = ''; $('hoja-buscar').value = ''; } else return;
    pintarHojasRuta();
  });
}

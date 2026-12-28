// Planificación · hojas de ruta: una hoja de ruta es UN camión, con un solo camino de etapas:
// propuesta → VOBO pedido → facturada → en predio → despachada → entregada.
// El correo del VOBO junta los camiones de un transportista en un día y destino («9 REYES HUB VIERNES 18-12»). La factura se liga
// al camión del plan que lleva lo mismo (17_liga_facturas.sql), no al que tiene su número: lo que no se parece a ninguno sale
// aparte, como «Fuera del plan». La tabla es un camión por fila y una etapa por columna; al tocar uno, su detalle a la derecha.
// Se carga después de planificacion_lotes.js y planificacion_salidas.js, y antes de planificacion.js.
'use strict';

const PASOS = ['Propuesta', 'VOBO pedido', 'Facturada', 'En predio', 'Despachada', 'Entregada'];
// dia: fecha o 'todo'; fase: null o lo que se está preguntando abajo ('vobo', 'entrega', 'despacho', 'quitar')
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
  if (v && v.borrador_en) ev.push([v.borrador_en, 'Se abrió el borrador del VOBO' + quien(v.borrador_email)]);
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
const puedeVobo = () => !!(window.PAMEX_LOCAL && escribe() && P.plan && P.plan.estado === 'confirmado');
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
  let h = '<div role="table" class="hr-cuadro" aria-label="Camiones y en qué etapa va cada uno"><div role="row" class="hr-fila hr-cab">' + ['Camión', 'Transportista', 'VOBO', 'Factura', 'En predio', 'Despachada', 'Entregada'].map(t => '<div role="columnheader">' + t + '</div>').join('') + '</div>';
  let dia = null, fuera = null, dest = null;
  ver.forEach(x => {
    if (junto && x.fecha !== dia) { h += '<div role="row" class="hr-titulo"><span role="cell">' + nombreDia(x.fecha) + '</span></div>'; dest = null; }
    if (x.fecha !== dia) { dia = x.fecha; fuera = false; }
    if (x.fuera && !fuera) { fuera = true; dest = null; h += '<div role="row" class="hr-titulo hr-aparte"><span role="cell"><b>Fuera del plan</b> Se pidieron o facturaron, pero no llevan lo mismo que ningún camión del plan.</span></div>'; }
    h += filaHoja(x, hs, verDatos, dest !== null && dest !== x.destino); dest = x.destino;
  });
  if (!ver.length) h += '<p class="hr-vacio">' + (q ? 'Nada coincide con «' + esc(q) + '».' : HR.anul ? 'Ninguna factura anulada en la semana.' : !P.plan ? 'Todavía no hay plan para esta semana.' : 'No hay hojas de ruta aquí.') + '</p>';
  caja.innerHTML = h + '</div>' + (HR.anul ? anuladasSueltas(hs) : ''); caja.scrollLeft = x0;
  conectarHojas(hs);
  pintarPanelHoja(hs.find(x => x.k === HR.sel), hs); pintarPieHojas(hs, ver, junto);
  if (foco && document.activeElement === document.body) { const e = document.querySelector('#vista-hojas [data-foco="' + CSS.escape(foco) + '"]'); if (e) e.focus({ preventScroll: true }); }
}
function anuladasSueltas(hs) {                            // las que ya no se pueden mostrar en un camión: su correcta no ha llegado
  const en = new Set(hs.flatMap(h => h.anul.map(f => f.factura))); const xs = (P.anuladas || []).filter(f => !en.has(f.factura));
  return xs.length ? '<ul class="hr-sueltas">' + xs.map(f => '<li>' + triangulo(false, 16) + '<span><b>' + nombreDia(f.fecha) + ' · ' + esc(f.transportista + ' ' + f.destino) + '</b> Se anuló la ' + esc(f.factura) + '. ' + esc(situacionAnulada(f).txt) + '.</span></li>').join('') + '</ul>' : '';
}

function celdasHoja(h, hs) {                              // VOBO, factura, en predio, despachada, entregada
  const av = avisosHoja(h); const doc = av.find(a => a.tipo === 'doc'), anul = av.find(a => a.tipo === 'anul' && !a.falta);
  const v = h.vobo || {}; const her = vaEnVobo(h) ? hermanos(hs, h) : []; const primero = her[0] === h; const ed = escribe();
  const min = (c, g) => { const xs = h.fs.map(f => f.v && f.v[c]).filter(Boolean).sort(); return xs.length ? xs[g ? xs.length - 1 : 0] : null; };
  const espera = et => h.paso === et - 1 && !pasado(h.fecha) ? 'Esperando' : '';
  const cel = (et, txt, mas) => Object.assign({ et, txt, act: h.paso === et }, mas || {});
  const salio4 = min('salio_el', true); const horas = h.fs.map(f => f.v && f.v.como === 'correo' && f.v.hora_despacho).filter(Boolean); const como = h.fs.map(f => f.v && f.v.como);
  const ent = min('entregado', true); const faltan = h.fs.filter(f => f.etapa < 3).length;
  return [
    cel(1, h.paso >= 1 ? v.enviado_en ? horaCelda(v.enviado_en, h.fecha) : '' : v.borrador_en && h.camion ? 'Borrador abierto' : her.length && !primero && puedeVobo() ? 'En el mismo correo' : '',
      doc && h.paso === 0 ? { aviso: doc.txt } : primero && puedeVobo() ? { accion: 'vobo', dice: v.borrador_en ? 'Abrir otro' : 'Pedir VOBO', ayuda: 'Un solo correo por transportista, destino y día' } : {}),
    cel(2, h.paso >= 2 ? horaCelda(h.fs.map(f => f.recibido).filter(Boolean).sort().pop(), h.fecha) : espera(2), { nums: h.fs.map(f => f.factura), viejas: h.anul.map(f => f.factura) }),
    cel(3, h.paso >= 3 ? horaCelda(min('primera_vez') || min('ultima_vez'), h.fecha) || 'Sin reporte' : espera(3), anul ? { aviso: 'Reporta ' + anul.factura } : {}),
    cel(4, h.paso >= 4 && salio4 ? (salio4 === h.fecha ? '' : cortoDia(salio4).toLowerCase() + ' ') + (como.includes('deducido') ? '' : horas.sort().pop() || (salio4 === h.fecha ? 'Sí' : '')) + (como.includes('deducido') ? (salio4 === h.fecha ? 'Ese día' : '') + ' (deducido)' : '') : espera(4)),
    cel(5, ent && !faltan ? cortoDia(ent).toLowerCase() : '', h.paso === 4 && ed ? { accion: 'entrega', dice: 'Marcar', ayuda: 'Marcar entregada' } : {})
  ];
}
function filaHoja(h, hs, v, raya) {
  const el = HR.sel === h.k; const av = avisosHoja(h); const abierto = HR.abierto === h.k; const k = esc(h.k); const color = et => et >= 4 ? 'verde' : et >= 2 ? 'azul' : 'crema';
  const marcas = h.camion ? [...h.cam.marcas].join(' + ') : h.soloVobo ? 'VOBO pedido' : h.sinCamion ? 'Sin camión en el armado' : 'Camión ' + h.armado + ' del armado';
  const tr = av.find(a => a.tipo === 'tr'); const doc = av.find(a => a.tipo === 'doc'); const anul = av.find(a => a.tipo === 'anul');
  const extra = !abierto ? '' : tr ? '<div class="hr-arreglo sm-arreglo">' + arreglo(h.cam, tr, v) + '</div>' : doc && h.paso === 0 ? '<div class="hr-arreglo sm-arreglo">' + arreglo(h.cam, doc, v) + '</div>' :
    anul ? '<div class="hr-arreglo sm-arreglo"><span>' + esc(anul.txt) + '. La correcta es la ' + esc((h.anul.find(f => f.factura === anul.factura) || {}).anulada_por || '') + '. El aviso se quita solo cuando la reporten bien.</span></div>' : '';
  return '<div class="hr-camion' + (el ? ' hr-elegido' : '') + (raya ? ' hr-raya' : '') + '"><div role="row" class="hr-fila" data-ver="' + k + '"><div role="cell"><button type="button" class="hr-ver" data-foco="hr|' + k + '" aria-pressed="' + el + '"><b>' + esc(h.camion ? h.nombre : h.destino) +
    '</b><span><span>' + esc(marcas) + '</span><small>' + (h.tarimas ? cuantos(h.tarimas, 'tarima', 'tarimas') : '&nbsp;') + '</small></span></button></div>' +
    '<div role="cell">' + (!h.sinTr ? '<span>' + esc(h.transportista) + '</span>' : tr && escribe() ? '<button type="button" class="hr-aviso sm-rojo" data-arregla="' + k + '" data-foco="tr|' + k + '" aria-expanded="' + abierto + '">' + triangulo(true, 18) + 'Asignar</button>' : '<span class="sm-rojo">Sin transportista</span>') + '</div>' +
    celdasHoja(h, hs).map(c => '<div role="cell" class="' + (c.act ? 'hr-' + color(c.et) : '') + '">' +
      (c.aviso ? '<button type="button" class="hr-aviso" data-arregla="' + k + '" data-foco="av' + c.et + '|' + k + '" aria-expanded="' + abierto + '">' + triangulo(false, 18) + esc(c.aviso) + '</button>' :
        (c.nums && c.nums.length || c.viejas && c.viejas.length || c.txt ? '<span>' + (c.viejas || []).map(n => '<s title="Anulada">' + esc(n) + '</s> ').join('') + (c.nums || []).map(n => '<b>' + esc(n) + '</b> ').join('') + esc(c.txt) + '</span>' : '') +
        (c.accion ? '<button type="button" class="btn hr-boton" data-accion="' + c.accion + '" data-k="' + k + '" data-foco="ac' + c.et + '|' + k + '" title="' + esc(c.ayuda) + '">' + c.dice + '</button>' : '')) + '</div>').join('') + '</div>' + extra + '</div>';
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
    (h.camion && puedeVobo() && h.paso === 1 ? b('vobo', 'Abrir otro borrador de VOBO') : '') +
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
  if (pend.length && !puedeVobo() && escribe()) return 'El VOBO se pide desde la computadora que tiene el Outlook de Importaciones.';
  return predio;
}
function pintarPieHojas(hs, ver, junto) {
  const pie = $('hr-pie'); const ob = hs.filter(h => HR.objetivo.includes(h.k)); if (HR.fase && !ob.length) HR.fase = null;
  const b = (que, txt, cl, extra) => '<button type="button" class="btn ' + (cl || '') + '" data-hp="' + que + '" data-foco="hp-' + que + '"' + (extra || '') + '>' + txt + '</button>'; const h0 = ob[0]; const n = ob.length; const de = h0 ? h0.nombre : '';
  let txt = '', h = '';
  if (HR.ocupado) txt = HR.ocupado;
  else if (HR.fase === 'vobo') {
    const mal = ob.filter(x => x.incompleto).length; const ya = h0.vobo && h0.vobo.enviado_en;
    txt = (ya ? 'Ese VOBO ya se pidió el ' + cuandoCorto(ya) + '. ' : '') + 'El correo a ' + h0.transportista + ' lleva ' + (h0.de === 1 ? 'el camión' : 'los ' + h0.de + ' camiones') + ' de ' + h0.destino + ' del ' + enTexto(h0.fecha) + '. Se abre en Outlook sin enviarse.' + (mal ? ' A ' + mal + ' le falta OV u OFC.' : '');
    h = b('dejar', 'Todavía no') + b('si-vobo', 'Abrir borrador', 'btn-primario');
  } else if (HR.fase === 'entrega' || HR.fase === 'despacho') {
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
    else if (que === 'si-vobo') abrirVobo(h0);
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
const abrirVobo = h => hacerEnHojas('Abriendo Outlook…', async () => {
  const j = await pedirVobo(h.grupo); await cargarLotes();
  return { txt: 'Borrador abierto en Outlook con ' + cuantos(j.destinatarios, 'destinatario', 'destinatarios') + '. Al enviarlo, la hoja cambia sola.' + (j.avisos.length ? ' ' + j.avisos.join(' ') : ''), mal: j.avisos.length > 0 };
});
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
  $('hoja-buscar').addEventListener('input', () => { Object.assign(HR, { q: $('hoja-buscar').value, anul: false, sel: null, abierto: null, fase: null, msj: null, antes: null }); pintarHojasRuta(); });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || document.querySelector('dialog[open]') || $('vista-hojas').hidden || HR.ocupado) return;
    if (HR.fase) HR.fase = null; else if (HR.abierto) HR.abierto = null; else if (HR.sel) HR.sel = null; else if (HR.q) { HR.q = ''; $('hoja-buscar').value = ''; } else return;
    pintarHojasRuta();
  });
}

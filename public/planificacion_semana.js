// Planificación · Semana: la cuadrícula de camiones por día y destino, y todo lo que se hace sobre ella.
// Una tarjeta es un camión (= una hoja de ruta). Se arrastra para cambiarle la prioridad o el día; el triángulo sale donde falta
// un dato y ahí mismo se completa. Todo cambio se ve primero en la cuadrícula y se guarda o se deshace desde la barra de abajo:
// mientras hay uno sin guardar (P.cambio) no se empieza otro. Cada cambio guardado queda en la bitácora con su usuario.
// Se carga después de planificacion_prioridad.js y antes de planificacion.js (usa P, $, esc, num y sb cuando ya existen).
'use strict';

const SEM = { sel: null, panel: null, abierto: null, cupoDe: null, capa: false, tar: false, pregunta: null, resultado: null, msj: null, ocupado: false, imp: null, dias: new Set(), cerrados: new Set() };

const DIA_NOMBRE = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];
const MES_CORTO = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
const nombreDia = f => DIA_NOMBRE[new Date(f + 'T12:00:00Z').getUTCDay()] + ' ' + Number(f.slice(8, 10));
const enTexto = f => nombreDia(f).toLowerCase();
const cuando = t => Pamex.fecha(t).replace(/\.$/, '');       // «p. m.» ya trae punto
const cortoDia = f => DIA_NOMBRE[new Date(f + 'T12:00:00Z').getUTCDay()].slice(0, 3) + ' ' + Number(f.slice(8, 10));
const cuantos = (n, uno, varios) => num(n) + ' ' + (n === 1 ? uno : varios);
const lista = xs => xs.length < 2 ? xs.join('') : xs.slice(0, -1).join(', ') + ' y ' + xs[xs.length - 1];
const agrupar = (xs, k) => xs.reduce((m, x) => { const c = k(x); if (!m.has(c)) m.set(c, []); m.get(c).push(x); return m; }, new Map());

const pasado = f => diasHasta(f) < 0;
const semanaCerrada = () => P.dias.length > 0 && P.dias.every(pasado);
const cupoVisto = f => P.cambio && P.cambio.cupos && P.cambio.cupos[f] !== undefined ? P.cambio.cupos[f] : cupoDe(f);
const ordenDestino = (a, b) => (DESTINOS.indexOf(a) + 1 || 99) - (DESTINOS.indexOf(b) + 1 || 99) || a.localeCompare(b);

// ---------------------------------------------------------------- dibujos
const triangulo = (rojo, lado) => '<svg width="' + (lado || 20) + '" height="' + (lado || 20) + '" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.6 15 14H1z" fill="' + (rojo ? '#B3322B' : '#F2A03D') + '" stroke="' + (rojo ? '#B3322B' : '#F2A03D') +
  '" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6v4m0 2v.2" stroke="' + (rojo ? '#FFFFFF' : '#101820') + '" stroke-width="1.6" stroke-linecap="round"/></svg>';
const EQUIS = '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m4 4 10 10M14 4 4 14"/></svg>';
const ASA = '<svg class="sm-asa" width="8" height="16" viewBox="0 0 8 16" aria-hidden="true"><path d="M2 3v.01M6 3v.01M2 8v.01M6 8v.01M2 13v.01M6 13v.01" stroke="#8A8371" stroke-width="2.2" stroke-linecap="round"/></svg>';
const ETAPA_SEMANA = { 1: ['VOBO', 'vobo'], 2: ['Facturada', 'fact'], 3: ['En predio', 'predio'], 4: ['Salió', 'salio'], 5: ['Entregada', 'salio'] };
const pildora = paso => ETAPA_SEMANA[paso] ? '<span class="sm-pil sm-' + ETAPA_SEMANA[paso][1] + '">' + ETAPA_SEMANA[paso][0] + '</span>' : '';

// ---------------------------------------------------------------- lo que se ve: el plan guardado o, con un cambio pendiente, cómo quedaría
const claveCam = c => c.k0 || c.fecha + '|' + c.destino + '|' + c.n;
function verPlan() {
  const cams = camionesDe((P.cambio && P.cambio.filas) || P.filas);
  const destinos = [...new Set([...DESTINOS, ...cams.map(c => c.destino)])].sort(ordenDestino);
  const celdas = P.cambio && P.cambio.celdas;
  const celda = (f, d) => (celdas && celdas.get(f + '|' + d)) || ordenarCelda(cams.filter(c => c.fecha === f && c.destino === d));
  const todas = []; P.dias.forEach(f => destinos.forEach(d => celda(f, d).forEach((c, i) => todas.push({ c, fecha: f, destino: d, lugar: i + 1, k: claveCam(c) }))));
  return { cams, destinos, celda, todas, delDia: f => todas.filter(x => x.fecha === f) };
}
const buscarCam = k => { const [f, d, n] = k.split('|'); return camionesDe(P.filas).find(c => c.fecha === f && c.destino === d && c.n === Number(n)) || null; };
const hojasPorCamion = () => new Map((P.plan ? hojasDeLaSemana() : []).filter(h => h.camion).map(h => [h.k, h]));

function avisosCamion(c, hoja, lote) {                   // qué le falta a un camión: tipo dice dónde se resuelve
  const out = []; const ya = pasado(c.fecha); const paso = hoja ? hoja.paso : 0;
  if (!c.transportista && !ya) out.push({ rojo: true, tipo: 'tr', txt: 'Sin transportista' });
  if (c.kg > PESO_MAX() + Number(PARAM('tolerancia_kg') || 0) && paso < 2 && !ya) out.push({ rojo: true, tipo: 'peso', txt: 'Se pasa del peso: ' + num(c.kg) + ' de ' + num(PESO_MAX()) + ' kg' });
  if (lote && !completo(lote) && paso < 2 && !ya) out.push({ tipo: 'doc', txt: lote.falta.size ? 'Falta ' + lista([...lote.falta]) : 'Lleva tarimas de dos países: sepárelas' });
  (hoja ? hoja.anul : []).forEach(f => { const s = situacionAnulada(f); if (s.revisar) out.push({ tipo: 'anul', txt: 'Factura ' + f.factura + ' anulada. ' + s.txt }); });
  return out;
}

// ---------------------------------------------------------------- transportistas: unidades del día y quién puede llevar un camión
const sirveA = (t, destino) => (t.destinos || []).some(d => d.toUpperCase() === destino.toUpperCase()) || (DESTINOS.indexOf(destino) < 0 && (t.destinos || []).indexOf('DIRECTA') >= 0);
function unidadesDe(t, f) {                              // null = sin tope
  const v = P.cambio && P.cambio.unidades && P.cambio.unidades[f + '|' + t.nombre];
  if (v !== undefined && v !== false && v !== null) return v;
  const d = dispDe(f, t.nombre); const n = d ? d.unidades : t.tope_dia;
  return n === undefined ? null : n;
}
const mismoTr = (c, t) => (c.transportista || '').toUpperCase() === t.nombre.toUpperCase();
function libresPara(c, cams) {
  return P.transportistas.filter(t => t.activo && sirveA(t, c.destino)).map(t => {
    const u = unidadesDe(t, c.fecha); return { nombre: t.nombre, quedan: u === null ? Infinity : u - cams.filter(x => x.fecha === c.fecha && mismoTr(x, t)).length };
  }).filter(x => x.quedan > 0);
}
function faltanUnidades(cams) {                          // [{f, t, usa, hay}] de hoy en adelante
  const out = [];
  P.dias.filter(f => !pasado(f)).forEach(f => P.transportistas.forEach(t => {
    const hay = unidadesDe(t, f); const usa = cams.filter(c => c.fecha === f && mismoTr(c, t)).length;
    if (hay !== null && usa > hay) out.push({ f, t: t.nombre, usa, hay });
  }));
  return out;
}

// ---------------------------------------------------------------- mensajes de la barra de abajo
function decir(txt, tipo) {
  if (txt) txt = txt.replace(/\b\d{4}-\d\d-\d\d\b/g, m => enTexto(m)).replace(/^El camión (\d+) de/, 'El cuadro #$1 de');       // la base habla con fechas y números de cuadro
  SEM.msj = txt ? { txt, tipo: tipo || '' } : null; clearTimeout(SEM.reloj);
  if (txt) SEM.reloj = setTimeout(() => { SEM.msj = null; pintarPie(); }, tipo === 'mal' ? 20000 : 12000);
  pintarPie();
}
const libreDeCambios = () => { if (!P.cambio) return true; decir('Guarde o deshaga el cambio antes de hacer otro.', 'mal'); return false; };
const semanaOcupada = () => !!(P.cambio || SEM.pregunta || SEM.resultado || SEM.abierto || SEM.ocupado || SEM.panel === 'imprevisto' || $('pie-mas').open);   // no refrescar sola

function limpiarSemana(todo) {                           // al cambiar de plan o de semana
  P.cambio = null; SEM.abierto = SEM.cupoDe = SEM.pregunta = null;
  if (SEM.sel && !(P.plan && buscarCam(SEM.sel))) SEM.sel = null;
  if (SEM.panel === 'camion' && !SEM.sel || SEM.panel === 'cambio') SEM.panel = null;
  if (todo) { SEM.sel = SEM.panel = SEM.resultado = SEM.msj = SEM.imp = null; SEM.capa = SEM.tar = false; SEM.dias = new Set(); SEM.cerrados = new Set(); }
}
function deshacerCambio() { const t = P.cambio && P.cambio.tipo; P.cambio = null; SEM.cupoDe = null; if (SEM.panel === 'cambio') SEM.panel = SEM.sel ? 'camion' : null; SEM.msj = null; pintarPlan(); return t; }
async function guardarCambio() {
  const x = P.cambio; if (!x || x.bloqueo || x.espera || SEM.ocupado) return;
  const motivo = (x.motivo || '').trim();
  if (x.causa && x.causa() && !motivo) { decir('Escriba la causa para guardarlo.', 'mal'); const i = $('pie-motivo'); if (i) i.focus(); return; }
  await ocupar('Guardando…', () => x.guardar(motivo || null));
}
async function ocupar(txt, hacer) {                      // una cosa a la vez, con el error en la barra
  if (SEM.ocupado) return; SEM.ocupado = txt; pintarPie();
  try { await hacer(); } catch (e) { decir(Pamex.error(e), 'mal'); }
  finally { SEM.ocupado = false; pintarPie(); }
}

// ---------------------------------------------------------------- la cuadrícula
function pintarPlan() {
  const g = $('plan-grilla'); const act = document.activeElement; const foco = act && act.dataset ? act.dataset.foco : null; const x0 = g.scrollLeft;
  if (!P.dias.length) { g.innerHTML = ''; pintarPie(); return; }
  const v = verPlan(); const hojas = hojasPorCamion(); const lotes = new Map(lotesDelPlan().map(c => [c.k, c]));
  const cerrada = semanaCerrada();
  // Un día que ya pasó solo se pliega si queda algo por ver después; si no, el cuadro se vería vacío.
  const adelante = P.dias.some(f => !pasado(f) && v.delDia(f).length);
  const plegado = f => !SEM.dias.has(f) && !cerrada && (SEM.cerrados.has(f) || (!v.delDia(f).length ? pasado(f) || cupoVisto(f) === 0 : pasado(f) && adelante));
  const columnas = 'grid-template-columns:56px ' + P.dias.map(f => plegado(f) ? '86px' : 'minmax(0,1fr)').join(' ');
  const angosto = SEM.panel ? ' tar.' : ' tarimas';
  let h = '<div class="sm-cuadro"><div class="sm-linea sm-dias" style="' + columnas + '"><div></div>' + P.dias.map(f => cabezaDia(f, v, plegado(f), hojas)).join('') + '</div>';
  if (SEM.capa) h += filasCapacidad(v, columnas, plegado);
  v.destinos.forEach(d => {
    h += '<div class="sm-linea" style="' + columnas + '"><div class="sm-destino">' + esc(d) + '</div>' + P.dias.map(f => {
      const cs = v.celda(f, d);
      if (plegado(f)) return '<div class="sm-celda sm-plegada' + (pasado(f) ? '' : ' sm-feriado') + '">' + (cs.length || '') + '</div>';
      return '<div class="sm-celda' + (f === hoyIso() ? ' sm-hoy' : '') + (pasado(f) ? ' sm-pasada' : '') + '" data-fecha="' + f + '" data-destino="' + esc(d) + '">' +
        cs.map((c, i) => tarjeta(c, i + 1, v, hojas.get(claveAntes(claveCam(c))), lotes.get(claveCam(c)), angosto)).join('') + '</div>';
    }).join('') + '</div>';
  });
  const fuera = ((P.cambio && P.cambio.filas) || P.filas).filter(t => !/^\d{4}-/.test(t.fecha_plan)).length;
  if (fuera) h += '<div class="sm-linea sm-fuera"><button type="button" data-hacer="fuera" data-foco="fuera" aria-expanded="' + (SEM.panel === 'fuera') + '">' + triangulo(true, 18) + '<b>' + cuantos(fuera, 'tarima no cabe', 'tarimas no caben') + ' en la semana</b><span>Ver cuáles</span></button></div>';
  g.innerHTML = h + '</div>'; g.scrollLeft = x0;
  conectarCuadro(g); if (sePuedeMover() && !P.cambio) conectarArrastre(g);
  pintarPanel(v, hojas, lotes); pintarPie();
  $('ent-falta').hidden = !v.todas.some(x => avisosCamion(x.c, hojas.get(x.k), lotes.get(x.k)).some(a => a.tipo === 'doc'));
  if (foco && document.activeElement === document.body) { const e = document.querySelector('#vista-plan [data-foco="' + CSS.escape(foco) + '"]'); if (e) e.focus({ preventScroll: true }); }
}

function cabezaDia(f, v, plegado, hojas) {
  const xs = v.delDia(f); const n = xs.length; const cu = cupoVisto(f); const hoy = f === hoyIso();
  const van = xs.filter(x => { const o = hojas.get(x.k); return o && o.paso >= 4; }).length;
  if (plegado) {
    const txt = !pasado(f) ? ((P.cambio && P.cambio.cupos && f in P.cambio.cupos ? P.cambio.motivo : causaCupo(f)) || 'Sin cupo') : van === n && n ? n + (n === 1 ? ' salió' : ' salieron') : n ? cuantos(n, 'camión', 'camiones') : 'Nada';
    return '<div class="sm-dia' + (pasado(f) ? '' : ' sm-feriado') + '"><button type="button" class="sm-abrir" data-dia="' + f + '" data-foco="dia|' + f + '" title="Ver el ' + enTexto(f) + '"><b>' + cortoDia(f) + '</b><span class="' + (van && van === n ? 'sm-verde' : '') + '">' + esc(txt) + '</span></button></div>';
  }
  const nota = hoy ? 'Hoy' : pasado(f) ? (van === n && n ? (n === 1 ? 'Salió' : 'Salieron todos') : 'Ya pasó') : !P.plan ? 'Sin plan' : n > cu ? (n - cu === 1 ? 'Sobra 1' : 'Sobran ' + (n - cu)) : n === cu ? 'Lleno' : 'Cabe' + (cu - n === 1 ? ' 1 más' : 'n ' + (cu - n) + ' más');
  const mud = planConMudanza() ? xs.filter(x => esMudanza(x.c.n)).length : 0;
  const deAntes = cupoPlan(f); const viejo = P.plan && !P.cambio && !pasado(f) && deAntes !== undefined && Number(deAntes) !== cu;
  const color = n > cu ? 'sm-rojo' : n && n === cu ? 'sm-verde' : ''; const cambia = escribe() && !pasado(f); const editando = SEM.cupoDe === f;
  const cuenta = (viejo ? triangulo(false, 15) : '') + n + ' / ' + cu;
  return '<div class="sm-dia' + (hoy ? ' sm-hoy' : '') + '"><div class="sm-dia-fila"><button type="button" class="sm-abrir" ' + (pasado(f) && !semanaCerrada() ? 'data-dia="' + f + '" data-plegar="1" title="Plegar este día"' : 'disabled') + ' data-foco="dia|' + f + '"><b>' + (SEM.panel ? cortoDia(f) : nombreDia(f)) + '</b><span>' + nota + (mud ? ' · ' + mud + ' de mudanza' : '') + '</span></button>' +
    (cambia ? '<button type="button" class="sm-cuenta ' + color + '" data-cupo="' + f + '" data-foco="cupo|' + f + '" aria-expanded="' + editando + '" aria-label="' + esc(cuantos(n, 'camión', 'camiones') + ' de ' + cu + '. Cambiar el cupo del ' + enTexto(f)) + '" title="' +
      (viejo ? 'El cupo cambió después de armar el plan (era ' + esc(deAntes) + '). Corra el motor.' : 'Cambiar el cupo del día') + '">' + cuenta + '</button>' : '<span class="sm-cuenta ' + color + '">' + cuenta + '</span>') +
    '</div><div class="sm-barra"><i class="' + color + '" style="width:' + Math.min(100, cu ? n / cu * 100 : n ? 100 : 0) + '%"></i></div>' +
    (editando ? '<div class="sm-cupo"><span>Cupo</span><span class="sm-paso"><button type="button" data-cupo-paso="-1" data-f="' + f + '" data-foco="cupo-|' + f + '" aria-label="Un camión menos">−</button><b>' + cu + '</b><button type="button" data-cupo-paso="1" data-f="' + f + '" data-foco="cupo+|' + f + '" aria-label="Un camión más">+</button></span>' +
      (cu ? '<button type="button" class="btn" data-feriado="' + f + '" data-foco="feriado|' + f + '">Es feriado</button>' : '<button type="button" class="btn" data-abrir="' + f + '" data-foco="feriado|' + f + '">Abrir el día</button>') + '</div>' : '') + '</div>';
}

function tarjeta(c, lugar, v, hoja, lote, medida) {
  const k = claveCam(c); const avisos = P.cambio && P.cambio.filas ? [] : avisosCamion(c, hoja, lote); const a = avisos[0]; const paso = hoja ? hoja.paso : 0;
  const elegido = SEM.panel === 'camion' && SEM.sel === k; const abierto = SEM.abierto === k && a; const toca = marcaDe(k);
  const mueve = sePuedeMover() && !P.cambio && paso < 4; const marcas = [...c.marcas].join(' + ');
  const urg = c.clases.URGENTE || 0; const book = c.clases.BOOKING || 0;
  const ayuda = [marcas, c.tarimas.length + ' tarimas', num(c.kg) + ' kg', 'cuadro ' + nCam(c.n), urg && cuantos(urg, 'urgente', 'urgentes'), book && book + ' de booking', c.atr && cuantos(c.atr, 'atrasada', 'atrasadas'), esMudanza(c.n) && 'mudanza'].filter(Boolean).join(' · ');
  return '<div class="sm-tarjeta' + (elegido ? ' sm-elegida' : '') + (toca ? ' sm-tocada' : '') + '" data-k="' + esc(k) + '"' + (mueve ? ' draggable="true"' : '') + '><div class="sm-tarjeta-fila">' +
    '<button type="button" class="sm-ver" data-ver="' + esc(k) + '" data-foco="ver|' + esc(k) + '" aria-pressed="' + elegido + '" title="' + esc(ayuda) + '">' + (mueve ? ASA : '') + '<b class="sm-n">' + lugar + '</b><span class="sm-dato"><span class="sm-marcas">' + esc(marcas) + '</span><span class="sm-sub"><span>' +
    esc((esMudanza(c.n) ? 'Mudanza · ' : '') + (c.transportista || 'Sin transportista')) + ' · ' + c.tarimas.length + ((a ? 1 : 0) + (paso ? 1 : 0) + (SEM.panel ? 1 : 0) > 1 ? '' : paso ? ' tar.' : medida) + '</span>' + pildora(paso) + '</span></span></button>' +
    (a ? '<button type="button" class="sm-aviso" data-aviso="' + esc(k) + '" data-foco="aviso|' + esc(k) + '" aria-expanded="' + !!abierto + '" aria-label="' + esc(avisos.map(x => x.txt).join('. ')) + '" title="' + esc(avisos.map(x => x.txt).join('. ')) + '">' + triangulo(a.rojo) + '</button>' : '') + '</div>' +
    (toca ? lineaMarca(toca) : '') + (abierto ? '<div class="sm-arreglo">' + arreglo(c, a, v) + '</div>' : '') + '</div>';
}

// Completar el dato que falta, dentro de la tarjeta
function arreglo(c, a, v) {
  if (a.tipo === 'tr') {
    const xs = libresPara(c, v.cams);
    if (!escribe()) return '<span>Sin transportista.</span>';
    return xs.length ? '<span>¿Quién lo lleva? Unidades libres ese día:</span>' + xs.map(x => '<button type="button" class="sm-opcion" data-asigna="' + esc(x.nombre) + '" data-k="' + esc(claveCam(c)) + '"><b>' + esc(x.nombre) + '</b><span class="sm-verde">' + (x.quedan === Infinity ? 'sin tope' : cuantos(x.quedan, 'unidad', 'unidades')) + '</span></button>').join('')
      : '<span>Nadie tiene unidades libres para ' + esc(c.destino) + ' el ' + enTexto(c.fecha) + '.</span><button type="button" class="sm-opcion" data-hacer="capacidad"><b>Ver capacidad</b></button>';
  }
  const pares = documentosQueFaltan(c);
  if (a.tipo !== 'doc' || !pares.length || !escribe()) return '<span>' + esc(a.txt) + '.</span>';
  return pares.map(p => '<div class="sm-doc" data-ref="' + esc(p.ref) + '" data-prov="' + esc(p.prov) + '"><span>' + esc(p.dice) + '</span><div><input type="text" inputmode="numeric" maxlength="12" data-c="ov" placeholder="OV" aria-label="OV de GB de ' + esc(p.dice) + '" value="' + esc(p.ov) + '"' + (p.porOv ? ' readonly' : '') + '>' +
    '<input type="text" inputmode="numeric" maxlength="12" data-c="ofc" placeholder="OFC" aria-label="OFC de ' + esc(p.dice) + '" value="' + esc(p.ofc) + '">' + (p.pideP ? '<input type="text" maxlength="2" data-c="pais" placeholder="País" aria-label="País de ' + esc(p.dice) + '" value="' + esc(p.pais) + '">' : '') + '</div></div>').join('') +
    '<button type="button" class="btn btn-primario" data-documentos>Guardar</button>';
}
function documentosQueFaltan(c) {                        // un renglón por repedido y marca del camión
  const m = new Map();
  c.tarimas.forEach(t => {
    const x = claveDocumento(t); if (!x) return;
    const d = P.documentos.find(y => y.referencia === x.ref && y.proveedor === x.prov) || P.documentos.find(y => y.referencia === x.ref && y.proveedor === '*') || {};
    const pideP = DESTINOS.indexOf(c.destino) < 0;
    if ((d.ov || x.porOv) && d.ofc && (d.pais || !pideP)) return;
    m.set(x.ref + '|' + x.prov, { ref: x.ref, prov: x.prov, porOv: x.porOv, pideP, dice: (x.porOv ? 'OV ' + t.ov : t.referencia || c.destino) + ' · ' + t.proveedor, ov: x.porOv ? t.ov : d.ov || '', ofc: d.ofc || '', pais: d.pais || '' });
  });
  return [...m.values()];
}
async function guardarDocumentosCamion(caja) {
  const filas = [];
  for (const d of caja.querySelectorAll('.sm-doc')) {
    const val = c => { const i = d.querySelector('[data-c=' + c + ']'); return i ? i.value.trim() : ''; };
    if (!val('ov') || !val('ofc')) { decir('Escriba la OV y la OFC.', 'mal'); return; }
    if (![val('ov'), val('ofc')].every(x => /^\d+$/.test(x))) { decir('La OV y la OFC son números.', 'mal'); return; }
    const antes = P.documentos.find(y => y.referencia === d.dataset.ref && y.proveedor === d.dataset.prov) || {};
    filas.push({ referencia: d.dataset.ref, proveedor: d.dataset.prov, ov: val('ov'), ofc: val('ofc'), pais: (val('pais') || antes.pais || '').toUpperCase() || null });
  }
  await ocupar('Guardando…', async () => {
    const { error } = await sb.rpc('desp_guardar_documentos', { p_filas: filas, p_fuente: null }); if (error) throw error;
    SEM.abierto = null; await cargarLotes(); pintarPlan(); pintarLotes(); cargarBitacora();
    decir('OV y OFC guardadas. Sirven para todos los camiones con ese repedido y marca.', 'ok');
  });
}
async function asignarTransportista(k, tr) {
  const [f, d, n] = k.split('|');
  await ocupar('Guardando…', async () => {
    const { error } = await sb.rpc('desp_asignar_transportista', { p_plan_id: P.plan.id, p_fecha: f, p_destino: d, p_camion: Number(n), p_transportista: tr, p_nota: null }); if (error) throw error;
    SEM.abierto = null; await elegirPlan(P.plan.id); cargarBitacora();
    decir(d + ' del ' + enTexto(f) + ' asignado a ' + tr + '.', 'ok');
  });
}

function conectarCuadro(g) {
  const al = (sel, f) => g.querySelectorAll(sel).forEach(b => b.addEventListener('click', e => f(b, e)));
  al('[data-dia]', b => { const f = b.dataset.dia; const [quita, pone] = b.dataset.plegar ? [SEM.dias, SEM.cerrados] : [SEM.cerrados, SEM.dias]; quita.delete(f); pone.add(f); pintarPlan(); });
  al('[data-cupo]', b => { SEM.cupoDe = SEM.cupoDe === b.dataset.cupo ? null : b.dataset.cupo; pintarPlan(); });
  al('[data-cupo-paso]', b => moverCupo(b.dataset.f, Number(b.dataset.cupoPaso)));
  al('[data-feriado]', b => ponerCupo(b.dataset.feriado, 0, 'Feriado'));
  al('[data-abrir]', b => ponerCupo(b.dataset.abrir, META()));
  al('[data-ver]', b => verCamion(b.dataset.ver, true));
  al('[data-aviso]', b => { SEM.abierto = SEM.abierto === b.dataset.aviso ? null : b.dataset.aviso; pintarPlan(); });
  al('[data-asigna]', b => asignarTransportista(b.dataset.k, b.dataset.asigna));
  al('[data-documentos]', b => guardarDocumentosCamion(b.closest('.sm-arreglo')));
  al('[data-unidad]', b => moverUnidades(b.dataset.f, b.dataset.unidad, Number(b.dataset.paso)));
  al('[data-hacer]', b => hacerSemana(b.dataset.hacer));
}
function hacerSemana(que) {
  if (que === 'fuera') { SEM.panel = SEM.panel === 'fuera' ? null : 'fuera'; pintarPlan(); }
  if (que === 'capacidad') { SEM.capa = !SEM.capa; pintarPlan(); if (SEM.capa) $('plan-grilla').scrollIntoView({ block: 'start', behavior: 'smooth' }); }
  if (que === 'cerrar') { if (SEM.panel === 'imprevisto' && P.cambio) P.cambio = null; SEM.panel = null; SEM.sel = null; pintarPlan(); }
  if (que === 'tarimas') { SEM.tar = !SEM.tar; pintarPlan(); }
  if (que === 'topes') cambiarVista('config');
}
function abrirCapacidad() { SEM.capa = true; pintarPlan(); }

// ---------------------------------------------------------------- arrastrar: dentro del día cambia la prioridad; a otro día, lo pasa
function puedeCaer(k, fecha, destino) {                  // '' = sí; si no, el motivo
  const [f, d] = k.split('|'); const h = hojasPorCamion().get(k);
  if (d !== destino) return 'Un camión no cambia de destino.';
  if (h && h.paso >= 4) return 'Ese camión ya salió.';
  if (f === fecha) return '';
  if (pasado(fecha)) return 'El ' + enTexto(fecha) + ' ya pasó.';
  if (cupoDe(fecha) === 0) return 'El ' + enTexto(fecha) + ' no tiene cupo.';
  const c = buscarCam(k);
  if (h && h.paso >= 2) return 'Ese camión ya tiene factura: no se puede cambiar de día.';
  if (c && c.tarimas.some(salio)) return 'Ese camión ya salió.';
  return '';
}
function conectarArrastre(g) {
  const limpiar = () => g.querySelectorAll('[data-cae]').forEach(x => { delete x.dataset.cae; });
  const abajo = (t, y) => { const r = t.getBoundingClientRect(); return y > r.top + r.height / 2; };
  let no = null;                                         // por celda, si puede caer ahí (se calcula una vez por arrastre)
  g.querySelectorAll('.sm-tarjeta[draggable]').forEach(t => {
    t.addEventListener('dragstart', e => { P.arrastre = t.dataset.k; no = new Map(); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', t.dataset.k); setTimeout(() => t.classList.add('sm-va'), 0); });
    t.addEventListener('dragend', () => { P.arrastre = null; t.classList.remove('sm-va'); limpiar(); });
  });
  g.querySelectorAll('.sm-celda[data-fecha]').forEach(c => {
    const motivo = () => { const k = c.dataset.fecha + '|' + c.dataset.destino; if (!no.has(k)) no.set(k, puedeCaer(P.arrastre, c.dataset.fecha, c.dataset.destino)); return no.get(k); };
    const encima = e => e.target.closest ? e.target.closest('.sm-tarjeta') : null;
    c.addEventListener('dragover', e => {
      if (!P.arrastre) return; e.preventDefault(); limpiar();
      const mal = motivo(); c.dataset.cae = mal ? 'no' : 'si';
      const t = encima(e); if (!mal && t && t.dataset.k !== P.arrastre) t.dataset.cae = abajo(t, e.clientY) ? 'despues' : 'antes';
    });
    c.addEventListener('dragleave', e => { if (!c.contains(e.relatedTarget)) limpiar(); });
    c.addEventListener('drop', e => {
      e.preventDefault(); const k = P.arrastre; limpiar(); if (!k) return;
      const mal = motivo(); if (mal) { decir(mal, 'mal'); return; }
      const t = encima(e); if (t && t.dataset.k === k) return;
      const otras = [...c.querySelectorAll('.sm-tarjeta')].filter(x => x.dataset.k !== k);
      const lugar = t ? otras.indexOf(t) + (abajo(t, e.clientY) ? 2 : 1) : otras.length + 1;
      proponerMovimiento(k, c.dataset.fecha, lugar);
    });
  });
}

// ---------------------------------------------------------------- cupo del día (regla 7) y unidades de cada transportista
function moverCupo(f, paso) { ponerCupo(f, Math.max(0, Math.min(60, cupoVisto(f) + paso))); }
function ponerCupo(f, n, causa) {                         // con causa: «Es feriado» la deja escrita y solo falta guardar
  if (P.cambio && P.cambio.tipo !== 'cupo') { libreDeCambios(); return; }
  const cupos = Object.assign({}, P.cambio && P.cambio.cupos); cupos[f] = n;
  if (cupos[f] === cupoDe(f)) delete cupos[f];
  const fs = Object.keys(cupos).sort(); const motivo = causa || P.cambio && P.cambio.motivo;
  const antes = P.cambio || {}; const dice = lista(fs.map(x => nombreDia(x) + (cupos[x] ? ': cupo ' + cupoDe(x) + ' → ' + cupos[x] : ' cerrado')));
  P.cambio = fs.length ? { tipo: 'cupo', cupos, motivo, dice, pide: 'Causa', causa: () => fs.some(x => cupos[x] !== META()), msj: dice + '.',
    filas: antes.filas, marcas: antes.marcas, era: antes.era, propuesta: antes.propuesta,      // mientras calcula sigue a la vista lo anterior
    guardar: async nota => {
      const { error } = await sb.rpc('desp_guardar_cupos', { p_filas: fs.map(x => ({ fecha: x, plataformas: cupos[x], causa: nota })) }); if (error) throw error;
      const x = P.cambio, plan = P.plan, conf = P.planes.find(p => p.estado === 'confirmado'); let id = null, mal = null;
      if (x.propuesta) try { id = await guardarPropuesta(x, nota); } catch (e) { mal = Pamex.error(e); }
      SEM.cupoDe = null; P.cambio = null; if (SEM.panel === 'cambio' || SEM.panel === 'camion') SEM.panel = SEM.sel = null;
      await cargarSemana(); if (id) await elegirPlan(id);
      if (mal) throw new Error('El cupo quedó guardado, pero el plan no se actualizó: ' + mal);
      decir(!x.propuesta ? 'Cupo guardado.' + (plan ? ' Corra el motor para que el plan lo tome en cuenta.' : '') : 'Cupo guardado y semana reacomodada en el borrador v' + P.plan.version + '.' + (conf ? ' Confírmelo para que reemplace al v' + conf.version + '.' : ''), 'ok');
    } } : null;
  if (P.cambio) proponerCupo(P.cambio, fs); else { clearTimeout(SEM.calculo); if (SEM.panel === 'cambio') SEM.panel = SEM.sel ? 'camion' : null; }
  SEM.msj = null; pintarPlan();
}
function filasCapacidad(v, columnas, plegado) {
  const trs = P.transportistas.filter(t => t.activo);
  return '<section class="sm-capa" aria-label="Capacidad de los transportistas"><div class="sm-capa-cab"><span><b>Unidades de cada transportista</b> <span class="sm-azul">En azul, distinto de su tope normal</span></span><span>' +
    (window.PAMEX_INVITADO ? '' : '<button type="button" class="sm-texto" data-hacer="topes">Topes normales</button>') + '<button type="button" class="sm-equis" data-hacer="capacidad" data-foco="cerrar-capa" aria-label="Cerrar capacidad">' + EQUIS + '</button></span></div>' +
    (trs.length ? trs.map(t => '<div class="sm-linea" style="' + columnas + '"><b class="sm-tr">' + esc(t.nombre) + '</b>' + P.dias.map(f => {
      if (plegado(f)) return '<div class="sm-uni"></div>';
      const u = unidadesDe(t, f); const usa = v.todas.filter(x => x.fecha === f && mismoTr(x.c, t)).length; const cambia = escribe() && !pasado(f);
      const de = esc(t.nombre) + ' el ' + enTexto(f); const normal = t.tope_dia ?? null;
      const boton = (p, s, dice) => cambia ? '<button type="button" data-unidad="' + esc(t.nombre) + '" data-f="' + f + '" data-paso="' + p + '" data-foco="uni' + p + '|' + f + '|' + esc(t.nombre) + '" aria-label="' + dice + ' de ' + de + '">' + s + '</button>' : '';
      return '<div class="sm-uni"><span class="' + (u !== null && usa > u ? 'sm-rojo' : '') + '">usa ' + usa + '</span><span class="sm-paso">' + boton(-1, '−', 'Una unidad menos') + '<b class="' + (u !== normal ? 'sm-azul' : '') + '" title="Tope normal: ' + (normal === null ? 'sin tope' : normal) + '">' + (u === null ? '—' : u) + '</b>' + boton(1, '+', 'Una unidad más') + '</span></div>';
    }).join('') + '</div>').join('') : '<p class="vacio">No hay transportistas. Se agregan en Ajustes.</p>') + '</section>';
}
function moverUnidades(f, tr, paso) {
  if (P.cambio && P.cambio.tipo !== 'unidades') { libreDeCambios(); return; }
  const t = P.transportistas.find(x => x.nombre === tr); const d = dispDe(f, tr); const guardado = d ? d.unidades : t.tope_dia ?? null; const k = f + '|' + tr;
  const usa = verPlan().todas.filter(x => x.fecha === f && mismoTr(x.c, t)).length; const ahora = unidadesDe(t, f);
  const unidades = Object.assign({}, P.cambio && P.cambio.unidades); unidades[k] = Math.max(0, Math.min(60, (ahora === null ? usa : ahora) + paso));
  if (unidades[k] === guardado) delete unidades[k];
  const ks = Object.keys(unidades).sort();
  P.cambio = ks.length ? { tipo: 'unidades', unidades, msj: lista(ks.map(x => { const [g, n] = x.split('|'); return n + ' el ' + enTexto(g) + ': ' + cuantos(unidades[x], 'unidad', 'unidades'); })) + '.',
    guardar: async () => {
      const p_filas = ks.map(x => { const [fecha, transportista] = x.split('|'); const n = P.transportistas.find(y => y.nombre === transportista).tope_dia; return { fecha, transportista, unidades: unidades[x] === n ? null : unidades[x] }; });
      const { error } = await sb.rpc('desp_guardar_disponibilidad', { p_filas }); if (error) throw error;
      P.cambio = null; await cargarSemana();
      decir('Unidades guardadas.' + (P.plan ? ' Corra el motor para repartir los camiones con estos datos.' : ''), 'ok');
    } } : null;
  SEM.msj = null; pintarPlan();
}

// ---------------------------------------------------------------- panel de la derecha
function verCamion(k, alternar) {                        // desde la tarjeta o desde Hojas de ruta
  if (SEM.panel === 'imprevisto' && P.cambio) { libreDeCambios(); return; }
  if ($('vista-plan').hidden) cambiarVista('plan');
  const cierra = alternar && SEM.panel === 'camion' && SEM.sel === k;
  SEM.sel = cierra ? null : k; SEM.panel = cierra ? null : 'camion'; SEM.dias.add(k.split('|')[0]); SEM.cerrados.delete(k.split('|')[0]);
  pintarPlan();
  if (!alternar) { const t = document.querySelector('.sm-tarjeta[data-k="' + CSS.escape(k) + '"]'); if (t) t.scrollIntoView({ block: 'center' }); }
}
function pintarPanel(v, hojas, lotes) {
  const a = $('sem-panel'); const estaba = a.dataset.que; a.dataset.que = SEM.panel ? SEM.panel + (SEM.sel || '') : ''; const cab = t => '<div class="sm-panel-cab"><h2>' + esc(t) + '</h2><button type="button" class="sm-equis" data-hacer="cerrar" data-foco="cerrar" aria-label="Cerrar">' + EQUIS + '</button></div>';
  let h = '', nombre = '';
  if (SEM.panel === 'camion') { const x = v.todas.find(y => y.k === SEM.sel); if (x) { h = panelCamion(x, v, hojas.get(claveAntes(x.k)), P.cambio && P.cambio.era ? null : lotes.get(x.k), cab); nombre = 'Detalle del camión'; } }
  else if (SEM.panel === 'fuera') { h = cab('No caben en la semana') + panelFuera(); nombre = 'Tarimas sin cupo'; }
  else if (SEM.panel === 'cambio' && P.cambio && P.cambio.detalle) { h = cab('Qué cambia') + renglones(P.cambio.detalle) + avisosHtml(P.cambio.avisos); nombre = 'Qué cambia'; }
  else if (SEM.panel === 'motor' && SEM.resultado) { h = cab('Qué cambió') + renglones(SEM.resultado.cambios) + (SEM.resultado.log.length ? '<details class="sm-notas"><summary>Notas del motor</summary><ul>' + SEM.resultado.log.map(l => '<li>' + esc(l.replace(/\d{4}-\d{2}-\d{2}/g, m => enTexto(m))) + '</li>').join('') + '</ul></details>' : ''); nombre = 'Qué cambió'; }
  else if (SEM.panel === 'imprevisto' && SEM.imp) { h = cab('Imprevisto') + panelImprevisto(); nombre = 'Imprevisto'; }
  a.hidden = !h; $('vista-plan').classList.toggle('sm-con-panel', !!h); a.setAttribute('aria-label', nombre || 'Detalle'); a.classList.toggle('sm-ancho', SEM.panel === 'imprevisto');
  const y = a.firstChild ? a.firstChild.scrollTop : 0;
  a.innerHTML = h ? '<div class="sm-fijo">' + h + '</div>' : ''; if (h) a.firstChild.scrollTop = y;
  if (SEM.panel === 'imprevisto' && h) conectarImprevisto(a);
  if (h && a.dataset.que !== estaba && window.innerWidth <= 1180) requestAnimationFrame(() => a.scrollIntoView({ block: 'start', behavior: 'smooth' }));      // en pantalla angosta queda debajo de la semana
  a.querySelectorAll('[data-hacer]').forEach(b => b.addEventListener('click', () => hacerSemana(b.dataset.hacer)));
  a.querySelectorAll('[data-paso-prio]').forEach(b => b.addEventListener('click', () => pasoPrioridad(Number(b.dataset.pasoPrio))));
  a.querySelectorAll('[data-a-dia]').forEach(b => b.addEventListener('click', () => proponerMovimiento(SEM.sel, b.dataset.aDia, 999)));
  a.querySelectorAll('[data-lote]').forEach(b => b.addEventListener('click', () => abrirLote(SEM.sel)));
  a.querySelectorAll('[data-hoja]').forEach(b => b.addEventListener('click', () => abrirHoja(SEM.sel)));
}
const renglones = xs => '<div class="sm-renglones">' + xs.map(x => '<div><b>' + esc(x.t) + '</b><span>' + esc(x.q) + '</span>' + (x.p ? '<small>' + esc(x.p) + '</small>' : '') + '</div>').join('') + '</div>';
const avisosHtml = xs => (xs || []).length ? '<ul class="sm-avisos">' + xs.map(x => '<li>' + triangulo(x.rojo, 16) + '<span>' + esc(x.txt || x) + '</span></li>').join('') + '</ul>' : '';

function panelCamion(x, v, hoja, lote, cab) {
  const c = x.c; const k = x.k; const paso = hoja ? hoja.paso : 0; const [f0, , n0] = (claveAntes(k) || '').split('|'); const u = f0 ? unidadDe(f0, c.destino, Number(n0)) : null;
  const avisos = avisosCamion(c, hoja, lote); const max = PESO_MAX(); const mueve = sePuedeMover() && (!P.cambio || P.cambio.tipo === 'mover' && P.cambio.k === k) && paso < 4;
  const enCelda = v.celda(x.fecha, x.destino).length; const fact = hoja ? hoja.fs.map(f => f.factura) : [];
  const dias = P.dias.filter(f => f !== x.fecha && !pasado(f) && cupoDe(f) > 0);
  return cab(x.destino + ' ' + x.lugar) + '<div class="sm-quien"><b>' + esc([...c.marcas].join(' + ')) + '</b><span>' + nombreDia(x.fecha) + '</span><span class="' + (c.transportista ? '' : 'sm-rojo') + '">' + esc(c.transportista || 'Sin transportista') + (u && u.cabezal ? '<span class="no-invitado"> · ' + esc(u.cabezal) + '</span>' : '') + '</span></div>' +
    (paso ? '<div class="sm-etapa">' + pildora(paso) + (fact.length ? '<span>' + (fact.length > 1 ? 'Facturas ' : 'Factura ') + esc(lista(fact)) + '</span>' : '') + '</div>' : '') +
    (marcaDe(k) ? lineaMarca(marcaDe(k)) : '') + '<div class="sm-peso"><div><span>' + cuantos(c.tarimas.length, 'tarima', 'tarimas') + '</span><span>' + num(c.kg) + ' de ' + num(max) + ' kg</span></div><div class="sm-barra sm-gruesa"><i class="' + (c.kg > max ? 'sm-rojo' : 'sm-verde') + '" style="width:' + Math.min(100, c.kg / max * 100) + '%"></i></div></div>' +
    avisosHtml(avisos.map(a => ({ rojo: a.rojo, txt: a.txt.replace(/\.$/, '') + '.' }))) +
    (mueve && paso >= 2 ? '<p class="sm-aclara">Ya tiene factura: puede cambiar de lugar en el día, pero no de día.</p>' : '') +
    (mueve && enCelda > 1 ? '<div class="sm-grupo"><span>Prioridad en el día</span><div><button type="button" class="btn" data-paso-prio="-1" data-foco="subir"' + (x.lugar === 1 ? ' disabled' : '') + '>Subir</button><button type="button" class="btn" data-paso-prio="1" data-foco="bajar"' + (x.lugar === enCelda ? ' disabled' : '') + '>Bajar</button></div></div>' : '') +
    (mueve && paso < 2 && dias.length ? '<div class="sm-grupo"><span>Pasar a otro día</span><div>' + dias.map(f => '<button type="button" class="btn" data-a-dia="' + f + '" data-foco="ir|' + f + '">' + cortoDia(f) + '</button>').join('') + '</div></div>' : '') +
    '<div class="sm-filas"><button type="button" data-hacer="tarimas" data-foco="tarimas" aria-expanded="' + SEM.tar + '">' + (SEM.tar ? 'Ocultar tarimas' : 'Ver tarimas') + '</button>' + (SEM.tar ? tarimasPorArticulo(c.tarimas) : '') +
    (lote ? '<button type="button" data-lote>Ver lote ' + esc(lote.id) + '</button>' : '') + '<button type="button" data-hoja>Ver hoja de ruta</button></div>';
}
const CLASE_VISTA = { URGENTE: ['Urgente', 'urg'], BOOKING: ['Booking', 'fact'] };
function tarimasPorArticulo(ts, conDestino) {
  const orden = { BOOKING: 0, URGENTE: 1 };
  const g = [...agrupar(ts, t => [t.codigo, t.proveedor, t.clase, t.movido === 'IMPREVISTO' ? 'I' : '', conDestino ? t.destino : ''].join('|')).values()].sort((a, b) => (orden[a[0].clase] ?? 2) - (orden[b[0].clase] ?? 2) || b.length - a.length);
  return '<div class="sm-tarimas">' + g.map(xs => {
    const t = xs[0]; const s = c => xs.reduce((a, x) => a + (Number(x[c]) || 0), 0); const cl = CLASE_VISTA[t.clase];
    return '<div><div><b title="' + esc(t.codigo) + '">' + esc(sinRaros(t.descripcion || t.codigo)) + '</b><span>' + cuantos(xs.length, 'tarima', 'tarimas') + '</span></div><div><small>' + esc([conDestino && t.destino, t.proveedor, s('cajas') && num(s('cajas')) + ' cajas', num(s('peso_bruto')) + ' kg'].filter(Boolean).join(' · ')) + '</small>' +
      (t.movido === 'IMPREVISTO' ? '<span class="sm-pil sm-fact">Imprevisto</span>' : cl ? '<span class="sm-pil sm-' + cl[1] + '">' + cl[0] + '</span>' : t.atrasado ? '<span class="sm-pil sm-vobo">Atrasada</span>' : '') + '</div></div>';
  }).join('') + '</div>';
}
function panelFuera() {
  const ts = ((P.cambio && P.cambio.filas) || P.filas).filter(t => !/^\d{4}-/.test(t.fecha_plan));
  return '<p class="sm-aclara">Decide Importaciones. Para que entren, suba el cupo de algún día en su encabezado y corra el motor.</p>' + tarimasPorArticulo(ts, true);
}
function abrirLote(k) {                                  // el lote completo, como lo pide Operación
  const [f, dest, n] = k.split('|'); const c = buscarCam(k); if (!c) return; const u = unidadDe(f, dest, c.n);
  $('cam-titulo').textContent = dest + ' · ' + nombreDia(f) + ' · cuadro ' + nCam(n) + ' · ' + (c.transportista || 'sin transportista');
  $('cam-sub').textContent = c.tarimas.length + ' tarimas · ' + num(c.kg) + ' kg de ' + num(PESO_MAX()) + ' · ' + [...c.marcas].join(', ') + (u && !window.PAMEX_INVITADO ? ' · ' + [u.cabezal, u.plataforma && 'TC ' + u.plataforma, u.piloto].filter(Boolean).join(' · ') : '');
  const orden = { BOOKING: 0, URGENTE: 1, REPEDIDO: 2, MUDANZA: 3, DIRECTA: 4 };
  const ts = c.tarimas.slice().sort((a, b) => (orden[a.clase] - orden[b.clase]) || String(a.proveedor).localeCompare(b.proveedor));
  $('cam-tarimas').innerHTML = tablaTarimas(ts, false).replace(/^.*<tbody>/s, '').replace(/<\/tbody>.*$/s, '');
  pintarLoteCamion(k); $('dlg-camion').showModal();
}

// ---------------------------------------------------------------- motor
// El motor no planifica días cerrados: necesita la hora y qué días ya tenían camiones en los planes anteriores (servicio._desde).
const horaLocal = d => iso(new Date(d - d.getTimezoneOffset() * 6e4)) + 'T' + d.toTimeString().slice(0, 5);
const planPrevio = p => ({ en: horaLocal(new Date(p.creado_en)), dias: Object.entries((p.kpis || {}).por_dia || {}).filter(([, n]) => (n.prioridad || 0) + (n.mudanza || 0)).map(([f]) => f), conserva: (p.kpis || {}).conserva || [] });
async function correrMotor() {
  SEM.pregunta = null; const antes = P.plan; const filasAntes = P.filas; const prioAntes = P.prioridad;
  const todas = mudanzaActiva() ? P.tarimas.concat(P.mudanza) : P.tarimas;
  const quedan = todas.filter(t => !salio(t)); const salieron = todas.length - quedan.length;   // lo que ya salió no se vuelve a planificar
  if (!quedan.length) { decir(todas.length ? 'Todas las tarimas de la semana ya salieron.' : 'No hay tarimas cargadas para esta semana. Se cargan en Entradas.', 'mal'); return; }
  await ocupar('Armando el plan…', async () => {
    const total = cupoTotal(); const parametros = (P.config && P.config.parametros) || {}; const tarifas = tarifasMotor();
    const r = await api({ accion: 'planificar', dias: P.dias, cupo_total: total, parametros, tarifas, transportistas: transportistasMotor(), disponibilidad: disponibilidadMotor(),
      tarimas: quedan.map(tarimaMotor), cortes: cortes(P.tarimas), hasta: lunesSiguiente(), ahora: horaLocal(new Date()), planes_previos: P.planes.map(planPrevio) });
    const { data: id, error } = await sb.rpc('desp_guardar_plan', { p_semana: P.semana, p_dias: P.dias, p_config_id: P.config ? P.config.id : null, p_parametros: parametros,
      p_cupos: r.cupos || { total }, p_kpis: r.kpis, p_filas: r.plan, p_tipo: 'corrida', p_origen_id: null, p_log: r.log || [], p_nota: null, p_tarifas: tarifas, p_pedido: r.pedido || [] });
    if (error) throw error;
    await recargarPlanes(id);
    const cams = camionesDe(P.filas).length; const fuera = P.filas.filter(t => !/^\d{4}-/.test(t.fecha_plan)).length;
    const cambios = antes ? diferencias(filasAntes, P.filas) : [];
    SEM.resultado = { antes, marcas: antes ? compararPlanes(filasAntes, P.filas).marcas : null, log: r.log || [], cambios: cambios.length ? cambios : [{ t: 'Sin cambios', q: antes ? 'El motor llegó al mismo plan.' : 'Es el primer plan de la semana.' }],
      txt: 'El motor armó el v' + P.plan.version + ': ' + cuantos(cams, 'camión', 'camiones') + ' y ' + num(P.filas.length - fuera) + ' tarimas' + (fuera ? '; ' + num(fuera) + (fuera === 1 ? ' no cabe' : ' no caben') : '') + '.' + (salieron ? ' ' + num(salieron) + ' ya habían salido.' : '') +
        (prioAntes && prioAntes.length ? ' Los cambios de prioridad a mano no pasan al nuevo.' : '') };
    SEM.msj = null; pintarPlan();
  });
}
function diferencias(a, b) {                             // qué cambió de un plan a otro, en frases
  const out = []; const dia = t => /^\d{4}-/.test(t.fecha_plan) ? t.fecha_plan : ''; const ca = camionesDe(a), cb = camionesDe(b); const antes = new Map(a.map(t => [t.tarima_id, t]));
  P.dias.forEach(f => {
    const na = ca.filter(c => c.fecha === f), nb = cb.filter(c => c.fecha === f); const que = [];
    if (na.length !== nb.length) que.push('de ' + na.length + ' a ' + cuantos(nb.length, 'camión', 'camiones'));
    const trs = new Set([...na, ...nb].map(c => c.transportista || ''));
    trs.forEach(t => { const x = na.filter(c => (c.transportista || '') === t).length, y = nb.filter(c => (c.transportista || '') === t).length; if (x !== y) que.push((t || 'sin transportista') + ' de ' + x + ' a ' + y); });
    if (que.length) out.push({ t: nombreDia(f), q: que.join(', ').replace(/^./, m => m.toUpperCase()) });
  });
  const mov = b.filter(t => antes.has(t.tarima_id) && dia(antes.get(t.tarima_id)) && dia(t) && dia(antes.get(t.tarima_id)) !== dia(t));
  [...agrupar(mov, t => t.destino + '|' + dia(antes.get(t.tarima_id)) + '|' + dia(t)).entries()].sort().forEach(([k, xs]) => { const [d, x, y] = k.split('|'); out.push({ t: cuantos(xs.length, 'tarima', 'tarimas') + ' de ' + d, q: 'Del ' + enTexto(x) + ' al ' + enTexto(y) }); });
  const fuera = b.filter(t => !dia(t) && antes.has(t.tarima_id) && dia(antes.get(t.tarima_id))).length, dentro = b.filter(t => dia(t) && antes.has(t.tarima_id) && !dia(antes.get(t.tarima_id))).length;
  if (fuera) out.push({ t: cuantos(fuera, 'tarima', 'tarimas'), q: 'Ya no caben en la semana' });
  if (dentro) out.push({ t: cuantos(dentro, 'tarima', 'tarimas'), q: 'No cabían y ahora sí' });
  const ids = new Set(b.map(t => t.tarima_id)); const nuevas = b.filter(t => !antes.has(t.tarima_id)).length, menos = a.filter(t => !ids.has(t.tarima_id)).length;
  if (nuevas) out.push({ t: cuantos(nuevas, 'tarima nueva', 'tarimas nuevas'), q: 'Llegaron después del plan anterior' });
  if (menos) out.push({ t: cuantos(menos, 'tarima menos', 'tarimas menos'), q: 'Ya salieron o las quitó el último repedido' });
  return out;
}
async function volverAlAnterior() {
  const r = SEM.resultado; if (!r || !r.antes) return;
  await ocupar('Volviendo…', async () => {
    const { error } = await sb.rpc('desp_descartar_plan', { p_plan_id: P.plan.id, p_nota: 'Se prefirió el v' + r.antes.version }); if (error) throw error;
    SEM.resultado = null; SEM.panel = null; await recargarPlanes(r.antes.id); decir('Sigue el v' + r.antes.version + '. El nuevo quedó descartado.', 'ok');
  });
}
async function confirmarPlan() {
  SEM.pregunta = null;
  await ocupar('Confirmando…', async () => {
    const { error } = await sb.rpc('desp_confirmar_plan', { p_plan_id: P.plan.id, p_nota: null }); if (error) throw error;
    await recargarPlanes(P.plan.id); decir('Plan v' + P.plan.version + ' confirmado. Ya puede pedir el VOBO en Hojas de ruta.', 'ok');
  });
}
async function descartarPlan() {
  SEM.pregunta = null;
  await ocupar('Descartando…', async () => {
    const v = P.plan.version; const { error } = await sb.rpc('desp_descartar_plan', { p_plan_id: P.plan.id, p_nota: null }); if (error) throw error;
    const otro = P.planes.find(p => p.id !== P.plan.id && p.estado === 'confirmado') || P.planes.find(p => p.id !== P.plan.id && p.estado === 'borrador');
    await recargarPlanes(otro ? otro.id : P.plan.id); await recargarTarimas(); decir('El borrador v' + v + ' quedó descartado.', 'ok');
  });
}
async function recargarTarimas() {
  const t = await todo(() => sb.from('desp_tarima').select('*').eq('semana', P.semana).order('disponible').order('tarima_id'));
  P.tarimas = t.filter(x => x.tipo !== 'MUDANZA'); P.mudanza = t.filter(x => x.tipo === 'MUDANZA'); pintarEntradas();
}

// ---------------------------------------------------------------- la barra de abajo
function estadoPlan() {
  const p = P.plan; const conf = P.planes.find(x => x.estado === 'confirmado'); const xs = [];
  if (!p) return P.tarimas.length ? 'Todavía no hay plan. Corra el motor para armarlo.' : 'Todavía no hay plan. Primero se carga el repedido en Entradas.';
  if (semanaCerrada()) { const hs = [...hojasPorCamion().values()]; const ya = hs.filter(h => h.paso >= 4).length; const otros = hojasDeLaSemana().filter(h => h.fuera && h.paso >= 4).length; return 'Semana cerrada: ' + cuantos(hs.length, 'camión', 'camiones') + (hs.length ? ya === hs.length ? ', todos salieron' : ', ' + ya + ' con salida registrada' : '') + '.' + (otros ? ' Además ' + (otros === 1 ? 'salió 1' : 'salieron ' + otros) + ' fuera del plan: se ven en Hojas de ruta.' : ''); }
  const quien = p.confirmado_email && p.confirmado_email !== 'local@pamex' ? ' por ' + p.confirmado_email : '';
  if (p.estado === 'confirmado') xs.push('Plan v' + p.version + ', confirmado' + quien + ' el ' + cuando(p.confirmado_en) + '.');
  else xs.push((p.estado === 'descartado' ? 'Plan v' + p.version + ', descartado.' : 'Borrador v' + p.version + ', armado el ' + cuando(p.creado_en) + '.') + ' ' + (conf ? 'El confirmado es el v' + conf.version + '.' : 'Todavía no hay plan confirmado.'));
  if (P.retenido && p.escenario && p.estado === 'borrador') xs.push('Llegaron datos nuevos: corra el motor para tomarlos.');
  else if (P.dias.some(f => !pasado(f) && cupoPlan(f) !== undefined && Number(cupoPlan(f)) !== cupoDe(f))) xs.push('El cupo cambió: corra el motor.');
  return xs.join(' ');
}
function pintarPie() {
  const pie = $('sem-pie'); if (!pie || !P.dias.length) return;
  const b = (que, txt, cl, extra) => '<button type="button" class="btn ' + (cl || '') + '" data-pie="' + que + '" data-foco="pie|' + que + '"' + (extra || '') + '>' + txt + '</button>';
  const p = P.plan; const e = escribe(); const cerrada = semanaCerrada(); const x = P.cambio; const habia = pie.contains(document.activeElement);
  let txt = SEM.msj ? SEM.msj.txt : null, mal = SEM.msj && SEM.msj.tipo === 'mal', h = '', activo = false;
  if (SEM.ocupado) txt = SEM.ocupado;
  else if (x) {
    activo = true; txt = txt || x.bloqueo || (x.espera ? x.dice + '. Acomodando la semana…' : x.msj); mal = mal || !!x.bloqueo;
    h = (x.pide ? '<input type="text" id="pie-motivo" maxlength="200" aria-label="' + (x.pide === 'Causa' ? 'Causa del cambio' : 'Motivo del cambio') + '" placeholder="' + esc(x.pide === 'Causa' ? 'Causa' : 'Motivo (opcional)') + '" value="' + esc(x.motivo || '') + '">' : '') +
      (x.detalle && SEM.panel !== 'cambio' ? b('detalle', 'Qué cambia', 'btn-sutil') : '') + b('deshacer', 'Deshacer') + b('guardar', 'Guardar cambio', 'btn-primario', x.bloqueo || x.espera ? ' disabled' : '');
  } else if (SEM.pregunta) {
    activo = true; const sin = camionesDe(P.filas).filter(c => !c.transportista && !pasado(c.fecha)).length;
    const q = { motor: ['El motor vuelve a armar la semana con los datos de ahora. ' + (p ? 'El plan que está viendo no se borra.' : ''), 'Sí, correr'],
      confirmar: ['¿Confirmar el v' + (p && p.version) + '? ' + (P.planes.some(y => y.estado === 'confirmado') ? 'Reemplaza al confirmado. ' : '') + (sin ? 'Hay ' + cuantos(sin, 'camión', 'camiones') + ' sin transportista.' : 'Después se pide el VOBO en Hojas de ruta.'), 'Sí, confirmar'],
      descartar: ['¿Descartar el borrador v' + (p && p.version) + '? Queda en el historial, pero ya no se puede confirmar.', 'Sí, descartar'] }[SEM.pregunta];
    txt = q[0]; mal = false; h = b('todavia', 'Todavía no') + b('si-' + SEM.pregunta, q[1], 'btn-primario');
  } else if (SEM.resultado) {
    activo = true; txt = txt || SEM.resultado.txt;
    h = b('cambios', 'Qué cambió', 'btn-sutil', ' aria-expanded="' + (SEM.panel === 'motor') + '"') + (SEM.resultado.antes ? b('volver', 'Volver al v' + SEM.resultado.antes.version) : '') + b('usar', 'Usar el v' + (p && p.version), 'btn-primario');
  } else {
    txt = txt || estadoPlan(); const falta = p && !cerrada && faltanUnidades(camionesDe(P.filas));
    if (cerrada) h = '';
    else {
      if (!p && !P.tarimas.length) h += b('entradas', 'Ir a Entradas');
      if (e && P.tarimas.length) h += b('motor', 'Correr motor', p ? 'btn-sutil' : 'btn-primario');
      h += b('capacidad', (falta && falta.length ? triangulo(true, 16) : '') + 'Capacidad', 'btn-sutil', ' aria-pressed="' + SEM.capa + '"' + (falta && falta.length ? ' title="' + esc(falta.map(y => y.t + ' el ' + enTexto(y.f) + ': ' + y.usa + ' camiones y ' + y.hay + ' unidades').join('. ')) + '"' : ''));
      if (e && p && p.estado !== 'descartado') h += b('imprevisto', 'Imprevisto', '', ' aria-pressed="' + (SEM.panel === 'imprevisto') + '"');
      if (e && p && p.estado === 'borrador') h += b('confirmar', 'Confirmar plan', 'btn-primario');
    }
    if ($('semana').value !== semanaActual()) h += b('hoy', 'Volver a esta semana');
  }
  pie.classList.toggle('sm-activo', activo);
  $('pie-msj').textContent = txt; $('pie-msj').className = mal ? 'sm-rojo' : '';
  $('pie-acciones').innerHTML = h; $('pie-mas').hidden = activo || !!SEM.ocupado || !P.planes.length && !(cerrada && P.tarimas.length);
  $('btn-csv-plan').disabled = !p; $('btn-descartar').hidden = !e || !p || p.estado !== 'borrador';
  $('mas-correr').hidden = !(e && cerrada && P.tarimas.length); $('mas-confirmar').hidden = !(e && cerrada && p && p.estado === 'borrador');
  $('pie-acciones').querySelectorAll('[data-pie]').forEach(y => y.addEventListener('click', () => accionPie(y.dataset.pie)));
  const m = $('pie-motivo'); if (m) { m.addEventListener('input', () => { P.cambio.motivo = m.value; }); m.addEventListener('keydown', ev => { if (ev.key === 'Enter') guardarCambio(); }); }
  if (habia && document.activeElement === document.body) { const y = $('pie-acciones').querySelector('button'); if (y) y.focus({ preventScroll: true }); }
}
function accionPie(que) {
  if (!SEM.msj || SEM.msj.tipo === 'mal' || que !== 'capacidad') SEM.msj = null;
  if (que === 'guardar') guardarCambio();
  else if (que === 'deshacer') deshacerCambio();
  else if (que === 'detalle') { SEM.panel = 'cambio'; pintarPlan(); }
  else if (que === 'cambios') { SEM.panel = SEM.panel === 'motor' ? null : 'motor'; pintarPlan(); }
  else if (que === 'volver') volverAlAnterior();
  else if (que === 'usar') { SEM.resultado = null; if (SEM.panel === 'motor') SEM.panel = null; pintarPlan(); }
  else if (que === 'todavia') { SEM.pregunta = null; pintarPie(); }
  else if (que === 'si-motor') correrMotor();
  else if (que === 'si-confirmar') confirmarPlan();
  else if (que === 'si-descartar') descartarPlan();
  else if (que === 'motor' || que === 'confirmar' || que === 'descartar') { SEM.pregunta = que; pintarPie(); }
  else if (que === 'capacidad') { SEM.capa = !SEM.capa; pintarPlan(); }
  else if (que === 'imprevisto') abrirImprevisto();
  else if (que === 'entradas') cambiarVista('entradas');
  else if (que === 'hoy') irASemana(semanaActual());
}

// ---------------------------------------------------------------- semana: flechas y calendario
function pintarCabezaSemana() {
  const a = P.dias[0], z = P.dias[P.dias.length - 1]; if (!a) return; const mes = f => MES_CORTO[Number(f.slice(5, 7)) - 1];
  $('sem-nombre').textContent = 'Semana ' + Number(P.semana.slice(-2));
  $('dias-semana').textContent = Number(a.slice(8)) + (mes(a) === mes(z) ? '' : ' ' + mes(a)) + ' a ' + Number(z.slice(8)) + ' ' + mes(z) + (a.slice(0, 4) === hoyIso().slice(0, 4) ? '' : ' ' + z.slice(0, 4));
}
async function irASemana(valor) {
  if (!valor || SEM.ocupado) { $('semana').value = P.semana.replace('-S', '-W'); return; }
  if (P.cambio) { $('semana').value = P.semana.replace('-S', '-W'); libreDeCambios(); return; }
  $('semana').value = valor; limpiarSemana(true); limpiarHojas(); limpiarEntradas(); BT.q = ''; $('bt-buscar').value = ''; await cargarSemana();
}
const pasarSemana = n => { const d = new Date(P.dias[0] + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 7 * n); return irASemana(semanaIso(d)); };

function iniciarSemana() {
  $('sem-antes').addEventListener('click', () => pasarSemana(-1)); $('sem-despues').addEventListener('click', () => pasarSemana(1));
  $('sem-elegir').addEventListener('click', () => { try { $('semana').showPicker(); } catch (e) { $('semana').focus(); } });
  $('semana').addEventListener('change', () => irASemana($('semana').value));
  const cerrar = f => () => { $('pie-mas').open = false; f(); };
  $('btn-csv-plan').addEventListener('click', cerrar(csvPlan)); $('btn-descartar').addEventListener('click', cerrar(() => accionPie('descartar')));
  $('mas-correr').addEventListener('click', cerrar(() => accionPie('motor'))); $('mas-confirmar').addEventListener('click', cerrar(() => accionPie('confirmar')));
  $('version').addEventListener('change', e => { $('pie-mas').open = false; limpiarSemana(true); elegirPlan(e.target.value); });
  document.addEventListener('click', e => { if ($('pie-mas').open && !e.target.closest('#pie-mas')) $('pie-mas').open = false; });
  document.addEventListener('keydown', e => {
    if (e.key !== 'Escape' || document.querySelector('dialog[open]') || $('vista-plan').hidden) return;
    if ($('pie-mas').open) $('pie-mas').open = false;
    else if (SEM.pregunta) { SEM.pregunta = null; pintarPie(); }
    else if (P.cambio) deshacerCambio();
    else if (SEM.abierto || SEM.cupoDe) { SEM.abierto = SEM.cupoDe = null; pintarPlan(); }
    else if (SEM.panel) hacerSemana('cerrar');
  });
}

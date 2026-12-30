// Planificación · qué cambia en el plan antes de guardarlo.
// Compara dos planes camión por camión y marca en la cuadrícula los que cambian: «mar 5 → mié 6», «entran 2», «antes REYES».
// La usan los cuatro cambios que se ven antes de guardar o al terminar: cupo de un día, imprevisto, mover un camión y correr el motor.
// También hace la propuesta al cambiar el cupo: el motor reacomoda la semana (servicio.reacomodar) y nada se guarda hasta que
// una persona lo acepta. Se carga después de planificacion_semana.js y antes de planificacion.js.
'use strict';

// Un camión de b es el mismo de a si comparten al menos la mitad de sus tarimas (el número de cuadro cambia al reacomodar).
// Devuelve: marcas {clave de b: qué le cambió} y era {clave de b: clave que tenía en a}
function compararPlanes(a, b) {
  const A = camionesDe(a), B = camionesDe(b); const donde = new Map(); const marcas = new Map(), era = new Map();
  A.forEach(c => c.tarimas.forEach(t => donde.set(t.tarima_id, c)));
  const pares = [];
  B.forEach(c => { const m = new Map(); c.tarimas.forEach(t => { const x = donde.get(t.tarima_id); if (x) m.set(x, (m.get(x) || 0) + 1); }); m.forEach((n, x) => { if (n * 2 >= Math.max(x.tarimas.length, c.tarimas.length)) pares.push({ c, x, n }); }); });
  pares.sort((p, q) => q.n - p.n || (q.c.fecha === q.x.fecha) - (p.c.fecha === p.x.fecha));
  const usado = new Set(), par = new Map(); pares.forEach(p => { if (!usado.has(p.x) && !par.has(p.c)) { usado.add(p.x); par.set(p.c, p); } });
  B.forEach(c => {
    const k = claveCam(c); const p = par.get(c);
    if (!p) { marcas.set(k, c.tarimas.some(t => donde.has(t.tarima_id)) ? { rearmado: true } : { nuevo: true }); return; }
    era.set(k, claveCam(p.x)); const m = {};
    if (p.x.fecha !== c.fecha) { m.de = p.x.fecha; m.a = c.fecha; }
    const imp = c.tarimas.filter(t => t.movido === 'IMPREVISTO' && !donde.has(t.tarima_id)).length; if (imp) m.imprevisto = imp;
    if (c.tarimas.length - p.n > imp) m.entran = c.tarimas.length - p.n - imp;
    if (p.x.tarimas.length > p.n) m.salen = p.x.tarimas.length - p.n;
    if ((p.x.transportista || '') !== (c.transportista || '')) m.antes = p.x.transportista || 'sin transportista';
    if (Object.keys(m).length) marcas.set(k, m);
  });
  return { marcas, era, quedaron: new Set([...usado].map(claveCam)) };
}
const diaMarca = f => cortoDia(f).toLowerCase();
function partesMarca(m) {                                // lo que se escribe debajo de los días
  return [m.nuevo && 'Camión nuevo', m.rearmado && 'Carga rearmada', m.imprevisto && (m.imprevisto === 1 ? 'Entra el imprevisto' : 'Entran ' + m.imprevisto + ' del imprevisto'), m.prioridad && 'Prioridad ' + m.prioridad[0] + ' → ' + m.prioridad[1],
    m.entran && (m.entran === 1 ? 'entra 1' : 'entran ' + m.entran) + (m.salen ? '' : m.entran === 1 ? ' tarima' : ' tarimas'), m.salen && (m.salen === 1 ? 'sale 1' : 'salen ' + m.salen) + (m.entran || m.imprevisto ? '' : m.salen === 1 ? ' tarima' : ' tarimas'), m.antes && 'antes ' + m.antes].filter(Boolean);
}
function lineaMarca(m) {
  const mas = partesMarca(m).join(' · ');
  return '<div class="sm-cambio">' + (m.de ? '<s>' + diaMarca(m.de) + '</s><span aria-hidden="true"> → </span><span class="solo-lector"> pasa al </span><b>' + diaMarca(m.a) + '</b>' + (mas ? ' · ' : '') : '') + esc(m.de ? mas.replace(/^E/, 'e') : mas.replace(/^./, x => x.toUpperCase())) + '</div>';
}
const marcaDe = k => { const x = P.cambio ? P.cambio.marcas : SEM.resultado && SEM.resultado.marcas; return x ? x.get(k) : null; };
const claveAntes = k => P.cambio && P.cambio.era ? P.cambio.era.get(k) : k;      // en la propuesta, la hoja de ruta es la del camión que era

// ---------------------------------------------------------------- al cambiar el cupo: cómo quedaría la semana
const puedeProponer = () => !!P.plan && P.plan.estado !== 'descartado' && P.filas.length > 0 && P.tarimas.length > 0;
function proponerCupo(x, dias) {                         // x = P.cambio; se espera un momento por si siguen cambiando el cupo
  clearTimeout(SEM.calculo); if (!puedeProponer()) return;
  x.espera = true; SEM.calculo = setTimeout(() => calcularCupo(x, dias), 500);
}
async function calcularCupo(x, dias) {
  const plan = P.plan, filas = P.filas; const vigente = () => P.cambio === x;
  const conMudanza = mudanzaActiva() ? P.tarimas.concat(P.mudanza) : P.tarimas; const hojas = hojasPorCamion();
  const cerrados = [...hojas.values()].filter(h => h.paso >= 2 || h.cam.tarimas.some(salio)).map(h => { const [fecha, destino, camion] = h.k.split('|'); return { fecha, destino, camion: Number(camion) }; });
  const parametros = (P.config && P.config.parametros) || {}, tarifas = tarifasMotor();
  try {
    const [r, ajustes] = await Promise.all([api({ accion: 'reacomodar', plan: filas, cerrados, cambian: dias, dias: P.dias, cupo_total: Object.assign(cupoTotal(), x.cupos), parametros, tarifas, transportistas: transportistasMotor(),
      disponibilidad: disponibilidadMotor(), tarimas: conMudanza.filter(t => !salio(t)).map(tarimaMotor), cortes: cortes(P.tarimas), hasta: lunesSiguiente(), ahora: horaLocal(new Date()), planes_previos: P.planes.map(planPrevio) }), ajustesAMano(plan)]);
    if (!vigente()) return;
    const c = compararPlanes(filas, r.plan); const cams = camionesDe(r.plan);
    Object.assign(x, { espera: false, filas: r.plan, marcas: c.marcas, era: c.era, detalle: diferencias(filas, r.plan), avisos: avisosCupo(x, dias, r, c, hojas, ajustes),
      msj: x.dice + '. ' + resumenMarcas(c.marcas, cams.length) + cabenTodas(filas, r.plan), propuesta: { r, plan, parametros, tarifas, limpio: !ajustes.length && !r.fijos.length } });
    if (!x.detalle.length) x.detalle = null;
  } catch (e) {                                          // el feriado se tiene que poder guardar aunque el motor no conteste
    if (!vigente()) return;
    Object.assign(x, { espera: false, filas: null, marcas: null, era: null, detalle: null, propuesta: null, msj: x.dice + '. No se pudo reacomodar el plan: ' + Pamex.error(e).replace(/\.$/, '') + '. Si guarda, solo cambia el cupo.' });
  }
  const i = document.activeElement, cursor = i && i.id === 'pie-motivo' ? i.selectionStart : null;
  if (x.avisos && x.avisos.length && SEM.panel !== 'cambio') SEM.panel = 'cambio';
  pintarPlan();
  if (cursor !== null && $('pie-motivo')) { $('pie-motivo').focus(); $('pie-motivo').setSelectionRange(cursor, cursor); }
}
function resumenMarcas(marcas, total) {
  const xs = [...marcas.values()]; const dia = xs.filter(m => m.de).length, otros = xs.length - dia;
  if (!xs.length) return 'El plan queda igual.';
  return (dia ? dia + ' de ' + cuantos(total, 'camión', 'camiones') + (dia === 1 ? ' cambia' : ' cambian') + ' de día' : '') + (otros ? (dia ? ' y ' + otros + (otros === 1 ? ' cambia' : ' cambian') : cuantos(otros, 'camión cambia', 'camiones cambian')) + ' de carga o transportista' : '') + '.';
}
function cabenTodas(a, b) {
  const fuera = ts => ts.filter(t => !/^\d{4}-/.test(t.fecha_plan)).length; const x = fuera(a), y = fuera(b);
  return y > x ? ' ' + cuantos(y - x, 'tarima ya no cabe', 'tarimas ya no caben') + ' en la semana.' : y ? '' : ' Todo cabe en la semana.';
}
function avisosCupo(x, dias, r, c, hojas, ajustes) {     // lo que hay que saber antes de aceptarla
  const out = []; const lugar = k => { const h = hojas.get(k); return h ? h.nombre + ' del ' + enTexto(k.slice(0, 10)) : k; };
  const varios = ks => ks.length <= 3 ? lista(ks.map(lugar)) : [...agrupar(ks, k => k.slice(0, 10)).entries()].map(([f, xs]) => cuantos(xs.length, 'camión', 'camiones') + ' del ' + enTexto(f)).join(' y ');
  const quietos = dias.filter(f => x.cupos[f] < cupoDe(f)).flatMap(f => r.fijos.filter(k => k.startsWith(f)));
  if (quietos.length) out.push({ rojo: true, txt: varios(quietos) + (quietos.length === 1 ? ' ya tiene factura o ya salió: se queda en su día.' : ' ya tienen factura o ya salieron: se quedan en su día.') });
  if (ajustes.length) out.push({ txt: (ajustes.length === 1 ? 'Se pierde un cambio hecho a mano: ' : 'Se pierden ' + ajustes.length + ' cambios hechos a mano: ') + ajustes.slice(0, 5).join('; ') + (ajustes.length > 5 ? ' y ' + (ajustes.length - 5) + ' más' : '') + '.' });
  const movidos = new Set([...hojas.keys()].filter(k => !c.quedaron.has(k))); c.era.forEach((antes, k) => { if (c.marcas.has(k)) movidos.add(antes); });
  const vobo = [...movidos].filter(k => hojas.has(k) && hojas.get(k).paso === 1);
  if (vobo.length) out.push({ txt: 'El VOBO ya se pidió para ' + varios(vobo) + ': avise a ' + lista([...new Set(vobo.map(k => hojas.get(k).transportista))]) + '.' });
  const u = [...movidos].filter(k => { const [f, d, n] = k.split('|'); return unidadDe(f, d, Number(n)); });
  if (u.length) out.push({ txt: (u.length === 1 ? 'La unidad asignada a ' : 'Las unidades asignadas a ') + varios(u) + (u.length === 1 ? ' queda libre.' : ' quedan libres.') });
  return out;
}
// Lo que alguien movió a mano en este plan (y en el que le dio origen, si salió de un imprevisto): el motor arma de nuevo y no lo conserva
async function ajustesAMano(plan) {
  const { data, error } = await sb.from('desp_evento').select('id,tipo,plan_id,detalle').in('plan_id', P.planes.map(p => p.id)).in('tipo', ['prioridad', 'ajuste_manual', 'imprevisto']).order('id', { ascending: true });
  if (error) throw error;
  const out = []; let p = plan, hasta = Infinity;
  while (p) {
    const suyos = data.filter(e => Number(e.plan_id) === p.id && e.id < hasta); out.unshift(...suyos.filter(e => e.tipo !== 'imprevisto'));
    const nace = suyos.find(e => e.tipo === 'imprevisto'); hasta = nace ? nace.id : 0; p = nace && p.origen_id ? P.planes.find(y => y.id === p.origen_id) : null;
  }
  return [...new Set(out.map(e => { const d = e.detalle || {};
    if (e.tipo === 'ajuste_manual') return 'transportista de ' + d.destino + ' del ' + diaMarca(d.fecha) + (d.transportista ? ' a ' + d.transportista : '');
    return d.fecha_nueva && d.fecha_nueva !== d.fecha ? d.destino + ' del ' + diaMarca(d.fecha) + ' al ' + diaMarca(d.fecha_nueva) : 'el orden de ' + d.destino + ' del ' + diaMarca(d.fecha); }))];
}
async function guardarPropuesta(x, nota) {               // ya con el cupo guardado. Devuelve el plan que queda en pantalla
  const { r, plan, parametros, tarifas, limpio } = x.propuesta; const config = P.config ? P.config.id : null; const txt = x.dice + (nota ? ' (' + nota + ')' : '');
  if (plan.escenario && plan.estado === 'borrador' && limpio) {        // nadie lo ha tocado: sigue siendo el plan del motor y se actualiza solo
    const { data: n, error } = await sb.rpc('desp_guardar_escenarios', { p_semana: P.semana, p_dias: P.dias, p_config_id: config, p_huella: null, p_motivo: txt,
      p_planes: [{ escenario: 'base', parametros, cupos: r.cupos, kpis: r.kpis, filas: r.plan, log: r.log || [], tarifas, pedido: r.pedido || [], nota: null }] });
    if (error) throw error; if (n) return null;
  }
  const { data: id, error } = await sb.rpc('desp_guardar_plan', { p_semana: P.semana, p_dias: P.dias, p_config_id: config, p_parametros: parametros, p_cupos: r.cupos, p_kpis: r.kpis, p_filas: r.plan,
    p_tipo: 'corrida', p_origen_id: plan.id, p_log: r.log || [], p_nota: txt, p_tarifas: tarifas, p_pedido: r.pedido || [] });
  if (error) throw error; return id;
}

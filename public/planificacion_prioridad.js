// Planificación · prioridad de los camiones en cada día y destino (script 15_prioridad.sql).
// Al arrastrar un camión (o con Subir, Bajar y «Pasar a otro día» en su panel) el motor de la base calcula cómo queda la semana sin
// guardar nada; la cuadrícula lo enseña y la barra de abajo pide Guardar o Deshacer. El número de cuadro no cambia al reordenar: el
// ID del lote, la unidad, el VOBO y las facturas siguen ligados a él. Se carga antes de planificacion_semana.js.
'use strict';

async function cargarPrioridad() {
  P.prioridad = null;
  if (!P.plan) return;
  const { data, error } = await sb.from('desp_prioridad').select('fecha,destino,camion,orden').eq('plan_id', P.plan.id);
  P.prioridad = error ? null : data;                     // sin el script 15, el plan se ve como antes y no se mueve
}

function ordenarCelda(cs) {                              // camiones de un día y destino en su orden
  const o = new Map((P.cambio && P.cambio.propuesta ? [] : P.prioridad || []).map(p => [p.fecha + '|' + p.destino + '|' + p.camion, p.orden]));
  const de = c => o.has(c.fecha + '|' + c.destino + '|' + c.n) ? o.get(c.fecha + '|' + c.destino + '|' + c.n) : Infinity;
  return cs.slice().sort((a, b) => de(a) - de(b) || a.n - b.n);
}

const sePuedeMover = () => P.prioridad !== null && escribe() && P.plan && P.plan.estado !== 'descartado';

function pasoPrioridad(n) {                              // Subir y Bajar: se puede repetir antes de guardar
  const v = verPlan(); const x = v.todas.find(y => y.k === SEM.sel); if (!x) return;
  proponerMovimiento(SEM.sel, x.fecha, x.lugar + n);
}

// Calcula el cambio y lo deja pendiente en P.cambio. k = 'fecha|destino|cuadro' de como está guardado
async function proponerMovimiento(k, fechaNueva, lugar) {
  if (P.cambio && !(P.cambio.tipo === 'mover' && P.cambio.k === k)) { libreDeCambios(); return; }
  const mal = puedeCaer(k, fechaNueva, k.split('|')[1]); if (mal) { decir(mal, 'mal'); return; }
  const [fecha, destino, n0] = k.split('|'); const n = Number(n0); const cams = camionesDe(P.filas); const enDia = (f, menos) => ordenarCelda(cams.filter(x => x.fecha === f && x.destino === destino)).filter(x => x !== menos);
  const c = cams.find(x => x.fecha === fecha && x.destino === destino && x.n === n); if (!c) { P.cambio = null; pintarPlan(); return; }
  const otroDia = fechaNueva !== fecha; const lugarAntes = enDia(fecha).indexOf(c) + 1; const motivo = P.cambio && P.cambio.motivo;
  lugar = Math.max(1, Math.min(lugar, enDia(fechaNueva, c).length + 1));
  if (!otroDia && lugar === lugarAntes) { P.cambio = null; SEM.msj = null; if (SEM.panel === 'cambio') SEM.panel = null; pintarPlan(); return; }
  await ocupar('Acomodando la semana…', async () => {
    const args = { p_plan_id: P.plan.id, p_fecha: fecha, p_destino: destino, p_camion: n, p_fecha_nueva: fechaNueva, p_orden: lugar };
    const sim = await sb.rpc('desp_mover_camion', { ...args, p_nota: null, p_simular: true }); if (sim.error) throw sim.error;       // lo mismo que se guardará
    const r = sim.data; const pasos = r.pasos || []; lugar = r.orden;
    const celdas = new Map(); const celda = f => { const q = f + '|' + destino; if (!celdas.has(q)) celdas.set(q, enDia(f)); return celdas.get(q); };
    const pasa = (x, de, a, i) => { const cs = celda(de); cs.splice(cs.indexOf(x), 1); if (a) { x.k0 = x.fecha + '|' + x.destino + '|' + x.n; x.fecha = a; celda(a).splice(i, 0, x); } };
    celda(fecha); celda(fechaNueva); pasa(c, fecha, fechaNueva, lugar - 1);
    const movidos = [{ c, de: fecha, a: fechaNueva }]; const detalle = [];
    pasos.forEach(p => {
      const x = cams.find(y => !y.k0 && y.fecha === p.de && y.destino === destino && y.n === p.camion); if (!x) return;
      const era = celda(p.de).indexOf(x) + 1; pasa(x, p.de, p.a, 0); movidos.push({ c: x, de: p.de, a: p.a });
      detalle.push({ t: destino + ' ' + era + ' del ' + enTexto(p.de), q: p.a ? 'Pasa al ' + enTexto(p.a) + ', en primer lugar' : 'Pasa a la semana siguiente', p: [...x.marcas].join(' + ') + ' · ' + cuantos(p.tarimas, 'tarima', 'tarimas') });
    });
    if (detalle.length) detalle.unshift({ t: destino + ' ' + lugarAntes + ' del ' + enTexto(fecha), q: 'Pasa al ' + enTexto(fechaNueva) + ', prioridad ' + lugar, p: [...c.marcas].join(' + ') + ' · el día ya estaba en su cupo, por eso se recorren los demás' });
    const avisos = avisosMovimiento(r, movidos, cams, destino);
    const marcas = new Map(movidos.filter(m => m.a && m.a !== m.de).map(m => [m.c.k0, { de: m.de, a: m.a }])); if (!otroDia) marcas.set(c.k0, { prioridad: [lugarAntes, lugar] });
    P.cambio = { tipo: 'mover', k, celdas, motivo, pide: 'Motivo', marcas, detalle: detalle.length || avisos.length ? (detalle.length ? detalle : [{ t: destino + ' ' + lugarAntes + ' del ' + enTexto(fecha), q: 'Pasa al ' + enTexto(fechaNueva) + ', prioridad ' + lugar }]) : null, avisos,
      msj: destino + ': de ' + enTexto(fecha) + ', prioridad ' + lugarAntes + ', a ' + (otroDia ? enTexto(fechaNueva) + ', ' : '') + 'prioridad ' + lugar + '.' + (pasos.length ? ' ' + (pasos.length === 1 ? 'Se recorre 1 camión' : 'Se recorren ' + pasos.length + ' camiones') + ' por el cupo.' : ''),
      guardar: async nota => {
        const { data, error } = await sb.rpc('desp_mover_camion', { ...args, p_nota: nota, p_simular: false }); if (error) throw error;
        const fuera = (data.pasos || []).filter(p => !p.a).length; P.cambio = null;
        if (SEM.sel === k) SEM.sel = fechaNueva + '|' + destino + '|' + data.camion;
        if (SEM.panel === 'cambio') SEM.panel = SEM.sel ? 'camion' : null;
        await elegirPlan(P.plan.id); cargarBitacora();
        decir('Cambio guardado: ' + destino + ' ' + data.orden + ' del ' + enTexto(fechaNueva) + '.' + (fuera ? ' ' + cuantos(fuera, 'camión pasó', 'camiones pasaron') + ' a la semana siguiente.' : ''), fuera ? 'mal' : 'ok');
      } };
    if (P.cambio.detalle) SEM.panel = 'cambio';          // hay algo más que ver antes de guardar
    SEM.msj = null; SEM.abierto = SEM.cupoDe = null; pintarPlan();
  });
}

function avisosMovimiento(r, movidos, cams, destino) {   // lo que hay que saber o avisar antes de guardarlo
  const avisos = (r.avisos || []).slice(); const origen = c => c.k0 || c.fecha + '|' + c.destino + '|' + c.n;
  movidos.filter(m => m.de !== m.a).forEach(m => {
    const tr = (m.c.transportista || '').toUpperCase(); const n = Number(origen(m.c).split('|')[2]);
    if (tr && m.a) {                                     // tope del transportista en el día que recibe (cams ya trae el cambio puesto)
      const t = P.transportistas.find(x => x.nombre.toUpperCase() === tr); const hay = t ? unidadesDe(t, m.a) : null; const lleva = cams.filter(x => x.fecha === m.a && (x.transportista || '').toUpperCase() === tr).length;
      if (hay !== null && lleva > hay) avisos.push(m.c.transportista + ' queda con ' + cuantos(lleva, 'camión', 'camiones') + ' el ' + enTexto(m.a) + ' y tiene ' + cuantos(hay, 'unidad', 'unidades') + '.');
    }
    const u = unidadDe(m.de, destino, n);
    if (u) avisos.push('La unidad ' + [u.cabezal, u.piloto].filter(Boolean).join(' · ') + ' del ' + enTexto(m.de) + ' queda libre.');
    const v = (P.vobos || []).find(x => x.fecha === m.de && x.destino === destino && (x.transportista || '') === tr && x.enviado_en);
    if (v) avisos.push('El VOBO de ' + destino + ' del ' + enTexto(m.de) + ' ya se pidió: avise a Grupo Barro del cambio.');
  });
  if (P.plan.estado === 'confirmado') avisos.push('El plan ya está confirmado: el cambio se aplica sobre él.');
  return [...new Set(avisos)];
}

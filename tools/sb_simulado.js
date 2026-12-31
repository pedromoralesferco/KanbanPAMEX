// Base simulada para probar Planificación en local (tools/dev_server.py --simulado). No se publica.
// Reemplaza window.sb con un cliente en memoria que imita lo que usa la página: auth, from().select()..., rpc().
// Los datos (tarimas, cupos, tarifas de prueba y transportistas) vienen de datos_privados/simulado.json.
'use strict';
(function () {
  const db = { desp_tarima: [], desp_cupo: [], desp_config: [], desp_tarifa: [], desp_transportista: [], desp_plan: [],
    desp_plan_tarima: [], desp_pedido: [], desp_unidad: [], desp_evento: [], desp_disponibilidad: [], desp_peso: [], desp_lectura: [],
    desp_escenario: [] };
  let seq = 1;
  const ahora = () => new Date().toISOString();
  const yo = { id: 'u1', email: 'prueba@local' };
  const err = m => { throw { message: 'PAMEX: ' + m }; };
  const evento = (tipo, detalle, extra) => db.desp_evento.push({ id: seq++, tipo, detalle, email: yo.email, creado_en: ahora(), ...(extra || {}) });
  const carga = fetch('/dev/simulado.json').then(r => r.json()).then(d => {
    Object.keys(d || {}).forEach(k => { db[k] = d[k]; });
    db.desp_tarifa.forEach(t => { t.id = t.id || seq++; });
    db.desp_pedido.forEach(t => { t.id = t.id || seq++; });
    if (!db.desp_config.length) db.desp_config.push({ id: seq++, creado_en: ahora(), nota: 'Inicial: reglas del 14/12/2026',
      parametros: { peso_max_kg: 23500, tolerancia_kg: 0, tarimas_max: 21, tarimas_blando: true, plataformas_default: 20, tope_semanal: 120, prioridades_min: 12, prioridades_max: 15,
        excluir_descontinuado_de_urgente: false, atraso_dias: 7, permitir_mezcla: true, max_marcas: null } });
  });

  // La lectura automática corre en el servidor local con el mismo código que en Vercel; se espera a que carguen los pesos.
  const lectura = carga.then(() => fetch('/dev/lectura', { method: 'POST', body: JSON.stringify(Object.fromEntries(db.desp_peso.map(p => [p.codigo, p.kg_caja]))) }))
    .then(r => r.json()).then(f => { db.desp_lectura = f ? [f] : []; }).catch(() => {});

  function consulta(tabla) {
    const f = []; let orden = []; let lim = null; let rango = null;
    const q = {
      select() { return q; },
      eq(c, v) { f.push(r => String(r[c]) === String(v)); return q; },
      in(c, vs) { const s = vs.map(String); f.push(r => s.indexOf(String(r[c])) >= 0); return q; },
      gte(c, v) { f.push(r => r[c] >= v); return q; },
      lte(c, v) { f.push(r => r[c] <= v); return q; },
      order(c, o) { orden.push([c, !o || o.ascending !== false]); return q; },
      limit(n) { lim = n; return q; },
      range(a, b) { rango = [a, b]; return q; },
      then(ok, mal) {
        return (tabla === 'desp_lectura' ? lectura : carga).then(() => {
          if (!db[tabla]) return { data: null, error: { message: 'No existe ' + tabla } };      // p. ej. los lotes: una vista, solo en la base local
          let d = db[tabla].filter(r => f.every(fn => fn(r)));
          d.sort((a, b) => { for (const [c, asc] of orden) { if (a[c] < b[c]) return asc ? -1 : 1; if (a[c] > b[c]) return asc ? 1 : -1; } return 0; });
          if (rango) d = d.slice(rango[0], rango[1] + 1);
          if (lim !== null) d = d.slice(0, lim);
          return { data: JSON.parse(JSON.stringify(d)), error: null };
        }).then(ok, mal);
      }
    };
    return q;
  }
  const semanaDe = f => { const d = new Date(f + 'T12:00:00Z'); const dn = d.getUTCDay() || 7; d.setUTCDate(d.getUTCDate() + 4 - dn);
    const a = d.getUTCFullYear(); return a + '-S' + String(Math.ceil(((d - Date.UTC(a, 0, 1)) / 864e5 + 1) / 7)).padStart(2, '0'); };

  const rpcs = {
    rol_actual: () => 'admin', desp_rol_actual: () => 'admin', desp_usuarios: () => [],
    desp_cargar_tarimas: a => {
      db.desp_tarima = db.desp_tarima.filter(t => t.semana !== a.p_semana || (a.p_fuente ? t.fuente !== a.p_fuente : t.fuente === 'MUDANZA'))
        .concat(a.p_filas.map(t => ({ ...t, semana: a.p_semana, fuente: a.p_fuente || null, cargado_en: ahora() })));
      evento('carga', { semana: a.p_semana, fuente: a.p_fuente, tarimas: a.p_filas.length });
      return a.p_filas.length;
    },
    desp_guardar_cupos: a => {
      const par = db.desp_config[db.desp_config.length - 1].parametros || {}; let n = 0;
      const meta = par.mudanza_activa ? Number(par.plataformas_default || 20) : Math.min(par.plataformas_default || 20, par.prioridades_max || 60);
      a.p_filas.forEach(c => {
        const antes = db.desp_cupo.find(x => x.fecha === c.fecha);
        if (c.plataformas !== null && c.plataformas !== meta && !(c.causa || '').trim()) err('El cupo del ' + c.fecha + ' no es la meta de ' + meta + ': indique la causa.');
        db.desp_cupo = db.desp_cupo.filter(x => x.fecha !== c.fecha);
        if (c.plataformas !== null && !(c.plataformas === meta && !c.causa)) db.desp_cupo.push({ ...c, actualizado_email: yo.email, actualizado_en: ahora() });
        const va = antes ? antes.plataformas : meta; const vd = c.plataformas === null ? meta : c.plataformas;
        if (va !== vd) { n++; evento('cupo', { semana: semanaDe(c.fecha), fecha: c.fecha, antes: va, despues: vd, nota: c.causa }); }
      });
      return n;
    },
    desp_guardar_config: a => { const id = seq++; db.desp_config.push({ id, parametros: a.p_parametros, nota: a.p_nota, creado_en: ahora() }); evento('config', { config_id: id, nota: a.p_nota }); return id; },
    desp_guardar_tarifa: a => {
      const p = a.p; const id = seq++;
      db.desp_tarifa.push({ id, concepto: p.concepto, destino: (p.destino || '').toUpperCase() || null, transportista: (p.transportista || '').toUpperCase() || null,
        proveedor: p.proveedor || null, monto: Number(p.monto), moneda: (p.moneda || 'GTQ').toUpperCase(), activo: true, vigente_desde: p.vigente_desde,
        vigente_hasta: p.vigente_hasta || null, fuente: p.fuente || null, creado_email: yo.email, creado_en: ahora() });
      evento('tarifa', { tarifa_id: id, accion: 'alta', ...p });
      return id;
    },
    desp_cambiar_tarifa: a => {
      const t = db.desp_tarifa.find(x => x.id === a.p_id); if (!t) err('La tarifa no existe.');
      t.activo = a.p_activo; if (a.p_vigente_hasta) t.vigente_hasta = a.p_vigente_hasta;
      evento('tarifa', { tarifa_id: a.p_id, accion: 'cambio', activo: a.p_activo });
    },
    desp_guardar_transportista: a => {
      const nombre = a.p_nombre.trim().toUpperCase();
      db.desp_transportista = db.desp_transportista.filter(t => t.nombre !== nombre);
      db.desp_transportista.push({ nombre, destinos: a.p_destinos, tope_dia: a.p_tope_dia, activo: a.p_activo !== false, nota: a.p_nota });
      evento('transportista', { nombre, destinos: a.p_destinos, tope_dia: a.p_tope_dia, activo: a.p_activo });
    },
    desp_guardar_disponibilidad: a => {
      a.p_filas.forEach(f => {
        if (!db.desp_transportista.some(t => t.nombre === f.transportista)) err('El transportista ' + f.transportista + ' no está en el catálogo.');
        db.desp_disponibilidad = db.desp_disponibilidad.filter(d => !(d.fecha === f.fecha && d.transportista === f.transportista));
        if (f.unidades !== null) db.desp_disponibilidad.push({ ...f, actualizado_en: ahora() });
        evento('disponibilidad', { semana: semanaDe(f.fecha), ...f });
      });
      return a.p_filas.length;
    },
    desp_guardar_pesos: a => {
      const cs = a.p_filas.map(f => f.codigo);
      db.desp_peso = db.desp_peso.filter(p => cs.indexOf(p.codigo) < 0).concat(a.p_filas.map(f => ({ ...f, fuente: a.p_fuente })));
      evento('pesos', { skus: a.p_filas.length, nota: a.p_fuente });
      return a.p_filas.length;
    },
    desp_guardar_plan: a => {
      const id = seq++; const version = db.desp_plan.filter(p => p.semana === a.p_semana).length + 1;
      db.desp_plan.push({ id, semana: a.p_semana, version, dias: a.p_dias, config_id: a.p_config_id, parametros: a.p_parametros, cupos: a.p_cupos,
        kpis: a.p_kpis, estado: 'borrador', origen_id: a.p_origen_id, nota: a.p_nota, tarifas: a.p_tarifas, pedido: a.p_pedido,
        creado_email: yo.email, creado_en: ahora() });
      a.p_filas.forEach(t => db.desp_plan_tarima.push({ plan_id: id, tarima_id: t.tarima_id, datos: t }));
      evento(a.p_tipo, { semana: a.p_semana, version, kpis: a.p_kpis }, { plan_id: id, log: a.p_log });
      return id;
    },
    desp_confirmar_plan: a => {
      const p = db.desp_plan.find(x => x.id === a.p_plan_id);
      if (!p || p.estado !== 'borrador') err('Solo se confirma un plan en borrador.');
      db.desp_plan.filter(x => x.semana === p.semana && x.estado === 'confirmado').forEach(x => { x.estado = 'descartado'; });
      Object.assign(p, { estado: 'confirmado', confirmado_email: yo.email, confirmado_en: ahora() });
      evento('confirmacion', { nota: a.p_nota }, { plan_id: p.id });
    },
    desp_descartar_plan: a => {
      const p = db.desp_plan.find(x => x.id === a.p_plan_id);
      if (!p || p.estado !== 'borrador') err('Solo se descarta un plan en borrador.');
      p.estado = 'descartado';
      evento('descarte', { nota: a.p_nota }, { plan_id: p.id });
    },
    desp_guardar_pedido: a => {
      a.p_filas.forEach(f => {
        const tr = f.transportista.toUpperCase(); const de = f.destino.toUpperCase();
        if (!db.desp_transportista.some(t => t.nombre === tr)) err('El transportista ' + tr + ' no está en el catálogo.');
        const p = db.desp_pedido.find(x => x.fecha === f.fecha && x.destino === de && x.transportista === tr);
        const uds = p ? db.desp_unidad.filter(u => u.pedido_id === p.id).length : 0;
        if (f.camiones === 0 && !uds) { db.desp_pedido = db.desp_pedido.filter(x => x !== p); return; }
        if (f.camiones < uds) err(f.fecha + ' ' + de + ' ' + tr + ' ya tiene ' + uds + ' unidades confirmadas; no puede bajar a ' + f.camiones + ' camiones.');
        if (p) Object.assign(p, { camiones: f.camiones, estado: f.estado || p.estado, plan_id: a.p_plan_id || p.plan_id, actualizado_email: yo.email, actualizado_en: ahora() });
        else db.desp_pedido.push({ id: seq++, semana: a.p_semana, fecha: f.fecha, destino: de, transportista: tr, camiones: f.camiones,
          estado: f.estado || 'tentativo', plan_id: a.p_plan_id, actualizado_email: yo.email, actualizado_en: ahora() });
      });
      evento('pedido', { semana: a.p_semana, filas: a.p_filas }, { plan_id: a.p_plan_id });
      return a.p_filas.length;
    },
    desp_estado_pedido: a => {
      const ps = db.desp_pedido.filter(p => a.p_ids.indexOf(p.id) >= 0);
      ps.forEach(p => { p.estado = a.p_estado; p.actualizado_en = ahora(); });
      evento('pedido', { semana: ps.length ? ps[0].semana : null, ids: a.p_ids, estado: a.p_estado });
      return ps.length;
    },
    desp_guardar_unidad: a => {
      const p = a.p; const ped = db.desp_pedido.find(x => x.id === Number(p.pedido_id)); if (!ped) err('El pedido no existe.');
      const camion = p.camion ? Number(p.camion) : null;
      if (camion && db.desp_unidad.some(u => u.pedido_id === ped.id && u.camion === camion && u.id !== Number(p.id))) err('Ese camión ya tiene unidad.');
      const datos = { camion, piloto: p.piloto, licencia: p.licencia, cabezal: (p.cabezal || '').toUpperCase() || null, plataforma: (p.plataforma || '').toUpperCase() || null,
        pies: p.pies, caat: p.caat, economico: p.economico, nota: p.nota };
      let id = p.id ? Number(p.id) : null;
      if (id) Object.assign(db.desp_unidad.find(u => u.id === id) || err('La unidad no existe.'), datos);
      else {
        if (db.desp_unidad.filter(u => u.pedido_id === ped.id).length >= ped.camiones) err('Ya están las ' + ped.camiones + ' unidades del pedido.');
        id = seq++; db.desp_unidad.push({ id, pedido_id: ped.id, ...datos, creado_email: yo.email, creado_en: ahora() });
      }
      evento('unidad', { semana: ped.semana, pedido_id: ped.id, unidad_id: id, camion, cabezal: datos.cabezal });
      return id;
    },
    desp_borrar_unidad: a => {
      const u = db.desp_unidad.find(x => x.id === a.p_id); if (!u) err('La unidad no existe.');
      const ped = db.desp_pedido.find(x => x.id === u.pedido_id);
      db.desp_unidad = db.desp_unidad.filter(x => x !== u);
      evento('unidad', { semana: ped && ped.semana, unidad_id: a.p_id, accion: 'baja' });
    }
  };

  window.sb = {
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'simulado', user: yo } } }),
      signOut: async () => ({})
    },
    from: consulta,
    rpc: async (nombre, args) => {
      await carga;
      try { return { data: rpcs[nombre](args || {}), error: null }; }
      catch (e) { return { data: null, error: e }; }
    }
  };
  window.__db = db;
})();

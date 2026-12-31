// Planificación · bitácora: quién cambió qué en la semana, en frases. Solo lo que hizo una persona (desp_evento.origen = 'usuario'); lo que
// el sistema hace solo (carpeta, buzón, corridas automáticas) no entra, salvo las facturas anuladas: las pide una persona por correo.
// Se carga antes de planificacion.js (usa P, $, esc, num y sb cuando ya existen).
'use strict';

const BT = { f: 'todo', q: '', filas: [] };
const TIPO_BITACORA = { plan: ['Plan', 'vobo'], fac: ['Hoja de ruta', 'fact'], anu: ['Anulada', 'urg'], aj: ['Datos', 'salio'] };
const GRUPO_EVENTO = { corrida: 'plan', confirmacion: 'plan', descarte: 'plan', prioridad: 'plan', imprevisto: 'plan', cupo: 'plan', ajuste_manual: 'plan', vobo: 'fac', salida: 'fac', pedido: 'fac', unidad: 'fac', anulacion: 'anu',
  disponibilidad: 'aj', tarifa: 'aj', transportista: 'aj', config: 'aj', documentos: 'aj', carga: 'aj', pesos: 'aj', rol: 'aj' };

// una anulación vale desde la hora de su correo, aunque la app lo lea después
function cuandoEvento(e) { return new Date(e.tipo === 'anulacion' && e.detalle && e.detalle.correo_en || e.creado_en).getTime(); }
async function cargarBitacora() {
  const ult = await sb.from('desp_evento').select('id').order('id', { ascending: false }).limit(1);
  if (!ult.error) P.evento = ult.data.length ? ult.data[0].id : 0;            // para notar cambios hechos fuera de esta pantalla
  if (window.PAMEX_INVITADO) { P.eventos = []; return; }
  // Todo lo de la semana, sin tope: lo que la toca (semana), lo de sus planes y lo que se hizo en esos días.
  const ids = P.planes.map(p => p.id); const fin = new Date(P.dias[0] + 'T12:00:00Z'); fin.setUTCDate(fin.getUTCDate() + 6);
  const suyos = f => todo(() => f(sb.from('desp_evento').select('*').eq('origen', 'usuario')).order('id'));
  let partes, an; try {
    [partes, an, P.configs] = await Promise.all([
      Promise.all([suyos(q => q.eq('semana', P.semana)), ids.length ? suyos(q => q.in('plan_id', ids)) : [], suyos(q => q.gte('creado_en', P.dias[0] + 'T00:00:00-06:00').lte('creado_en', iso(fin) + 'T23:59:59.999-06:00'))]),
      todo(() => sb.from('desp_evento').select('*').eq('tipo', 'anulacion').order('id')), todo(() => sb.from('desp_config').select('id,parametros').order('id', { ascending: false }))]);
  } catch (e) { Pamex.aviso(Pamex.error(e), 'error'); return; }
  const data = [...new Map(partes.flat().filter(e => e.tipo !== 'anulacion').concat(an).map(e => [e.id, e])).values()].sort((a, b) => cuandoEvento(b) - cuandoEvento(a) || b.id - a.id);
  P.eventos = data;                                        // también para el historial de cada hoja de ruta
  const enDias = f => f >= P.dias[0] && f <= iso(fin);
  // los feriados del año se guardan de una vez: un solo renglón en la semana en que se cargaron y uno en la semana de cada feriado
  const juntos = agrupar(data.filter(e => e.tipo === 'cupo' && (e.detalle || {}).nota === FERIADO_ANIO && enDias(partesGT(e.creado_en).dia)), e => e.creado_en);
  const junto = e => { const xs = juntos.get(e.creado_en); return xs && xs.length > 1 && xs.includes(e) ? xs : null; };
  BT.filas = data.filter(e => {                            // de esta semana: por su plan, por el día que toca o, si no toca ninguno, por cuándo se hizo
    const d = e.detalle || {}; if (!GRUPO_EVENTO[e.tipo]) return false; const xs = junto(e); if (xs) return xs[0] === e;
    if (e.plan_id) return ids.indexOf(e.plan_id) >= 0; if (d.semana) return d.semana === P.semana; if (d.fecha) return enDias(String(d.fecha));
    return enDias(partesGT(e.creado_en).dia);
  }).map((e, i, xs) => { const p = partesGT(new Date(cuandoEvento(e)).toISOString()); const [que, det] = junto(e) ? fraseFeriados(junto(e)) : fraseEvento(e, xs); return { dia: p.dia, hora: p.hora, tipo: GRUPO_EVENTO[e.tipo], que, det: det || '', motivo: motivoEvento(e), quien: quienEvento(e) }; });
  pintarBitacora();
}
const quienEvento = e => e.tipo === 'anulacion' ? 'Correo' + ((e.detalle || {}).correo_de ? ' de ' + e.detalle.correo_de : '') : !e.email || e.email === 'local@pamex' ? 'Esta computadora' : e.email;
function motivoEvento(e) {
  if (e.tipo === 'pesos' || e.tipo === 'escenarios') return '';
  const p = e.tipo === 'imprevisto' ? P.planes.find(x => x.id === e.plan_id) : null;
  return p && p.nota || (e.detalle || {}).nota || (e.tipo === 'tarifa' ? (e.detalle || {}).fuente || '' : '');
}
function fraseFeriados(xs) {
  const fs = xs.map(e => String(e.detalle.fecha)).sort();
  return [cuantos(fs.length, 'feriado', 'feriados') + ' de ' + fs[0].slice(0, 4) + ' cargados', fs.map(f => cortoDia(f).toLowerCase() + ' ' + MES_CORTO[Number(f.slice(5, 7)) - 1]).join(', ')];
}
const CAMPO_UNIDAD = { camion: 'camión', piloto: 'piloto', licencia: 'licencia', cabezal: 'cabezal', plataforma: 'plataforma', pies: 'pies', caat: 'CAAT', economico: 'número económico', nota: 'nota' };
function fraseDocumento(c) {                             // de un repedido y marca, lo de ahora y lo de antes
  const par = (ov, ofc, pais) => [ov && 'OV ' + ov, ofc && 'OFC ' + ofc, pais && pais !== 'GT' && 'país ' + pais].filter(Boolean).join(', ');
  const antes = par(c.ov_antes, c.ofc_antes, c.pais_antes);
  return c.referencia + (c.proveedor === '*' ? '' : ' · ' + c.proveedor) + ': ' + (par(c.ov, c.ofc, c.pais) || 'se quitaron') + (antes ? ' (antes ' + antes + ')' : '');
}
function fraseEvento(e, xs) {                            // [qué cambió, detalle]
  const d = e.detalle || {}; const k = d.kpis || {}; const sinRe = s => String(s || '').replace(/^\s*((RE|RV|FW|FWD)\s*:\s*)+/i, ''); const f = d.fecha ? enTexto(String(d.fecha)) : '';
  const plan = P.planes.find(p => p.id === e.plan_id); const v = d.version || plan && plan.version; const cams = k.plataformas ?? k.camiones;
  const llamado = (fecha, n) => { const h = P.plan && e.plan_id === P.plan.id && P.hojas ? P.hojas.find(x => x.camion && x.fecha === fecha && x.destino === d.destino && Number(x.camion) === Number(n)) : null; return h ? h.nombre : 'un camión a ' + d.destino; };
  switch (e.tipo) {
    case 'corrida': return ['Motor corrido: borrador v' + v, cams !== undefined ? cuantos(cams, 'camión', 'camiones') + ' y ' + cuantos(k.tarimas_plan || 0, 'tarima', 'tarimas') + (k.sin_cupo ? '. ' + cuantos(k.sin_cupo, 'tarima no cupo', 'tarimas no cupieron') : '') : ''];
    case 'imprevisto': return ['Imprevisto metido al plan: v' + v, cams !== undefined ? 'El plan queda con ' + cuantos(cams, 'camión', 'camiones') : ''];
    case 'confirmacion': return ['Plan v' + v + ' confirmado']; case 'descarte': return ['Plan v' + v + ' descartado'];
    case 'cupo': {
      const cambio = 'Cupo: de ' + d.antes + ' a ' + cuantos(d.despues, 'camión', 'camiones');
      if (d.despues === 0 && d.antes !== 0 && /^feriado/i.test(d.nota || '')) return ['El ' + f + ' es feriado', cambio];
      if (d.despues !== 0 && d.antes === 0) return ['Se abrió el ' + f, cambio + (d.causa_antes ? '. Estaba cerrado por: ' + d.causa_antes : '')];
      return d.antes === d.despues ? ['Causa del cupo del ' + f, 'Antes: ' + (d.causa_antes || 'sin causa')] : ['Cupo del ' + f + ': de ' + d.antes + ' a ' + cuantos(d.despues, 'camión', 'camiones')];
    }
    case 'prioridad': {
      const mov = d.fecha_nueva && d.fecha_nueva !== d.fecha; const pr = n => n ? 'prioridad ' + n : 'sin prioridad';
      const ac = (d.acomodo || []).map(p => 'uno del ' + enTexto(p.de) + (p.a ? ' pasó al ' + enTexto(p.a) : ' quedó para la semana siguiente'));
      return [mov ? d.destino + ': del ' + f + ', ' + pr(d.orden_antes) + ', al ' + enTexto(d.fecha_nueva) + ', ' + pr(d.orden) : d.destino + ', ' + f + ': de ' + pr(d.orden_antes) + ' a ' + d.orden, [d.tarimas ? cuantos(d.tarimas, 'tarima', 'tarimas') : '', ac.length ? 'Para hacerle lugar, ' + lista(ac) : '', ...(d.avisos || [])].filter(Boolean).join('. ')];
    }
    case 'ajuste_manual': return [d.transportista ? d.transportista + ' lleva ' + llamado(d.fecha, d.camion) + ' el ' + f : 'Cambio a mano en el plan' + (v ? ' v' + v : ''), d.transportista ? (d.transportista_antes ? 'Antes era de ' + d.transportista_antes : 'No tenía transportista') : ''];
    case 'vobo': return [d.enviado ? 'VOBO pedido' : 'Correo de VOBO abierto', sinRe(d.enviado || d.borrador)];
    case 'salida':
      if (d.armado) return ['Armado cargado', d.armado + ', ' + cuantos(d.tarimas, 'tarima', 'tarimas')]; if (d.estatus) return ['Estatus del predio cargado', cuantos(d.camiones, 'camión', 'camiones')]; if (d.asunto || d.facturas) return [cuantos(d.facturas, 'factura cargada', 'facturas cargadas'), sinRe(d.asunto)];
      return ['Factura ' + d.factura + (d.entregado ? ' entregada' : d.despachado ? ' despachada' : ': se quitó lo marcado a mano'), d.entregado ? 'El ' + enTexto(d.entregado) : d.despachado ? 'Salió de México el ' + enTexto(d.despachado) : ''];
    case 'pedido': return d.estado ? ['Pedido de unidades: ' + d.estado] : ['Unidades por confirmar', (d.filas || []).map(x => x.transportista + ' a ' + x.destino + ', ' + enTexto(x.fecha) + ': ' + x.camiones).join('. ')];
    case 'unidad': {
      const u = 'Unidad ' + (d.cabezal || 'sin placa'); if (d.accion === 'baja') return [d.cabezal === undefined ? 'Unidad quitada de una hoja de ruta' : u + ' quitada de una hoja de ruta'];
      return d.accion === 'cambio' ? [u + ' cambiada', (d.campos || []).length ? 'Cambió: ' + lista(d.campos.map(c => CAMPO_UNIDAD[c] || c)) + (d.cabezal_antes && d.cabezal_antes !== d.cabezal ? '. Antes era ' + d.cabezal_antes : '') : 'Se guardó sin cambios'] : [u + ' capturada'];
    }
    case 'anulacion': return ['Factura ' + d.anulada + ' anulada', d.transportista + ' a ' + d.destino + ', ' + f + '. ' + (d.correcta ? 'La correcta es la ' + d.correcta : 'Todavía no llega la correcta')];
    case 'disponibilidad': return [d.transportista + ', ' + f + ': ' + (d.unidades === null ? 'vuelve a su tope normal' : d.unidades === 0 ? 'sin unidades' : cuantos(d.unidades, 'unidad', 'unidades')), d.antes === undefined ? '' : 'Antes: ' + (d.antes === null ? 'su tope normal' : d.antes === 0 ? 'sin unidades' : cuantos(d.antes, 'unidad', 'unidades'))];
    case 'tarifa': {
      const t = d.accion === 'alta' ? Object.assign({ moneda: 'GTQ' }, d) : P.tarifas.find(x => x.id === Number(d.tarifa_id)); if (!t) return ['Tarifa ' + (d.activo ? 'activada' : 'quitada')];
      const n = quienTarifa(claveTarifa(Object.assign({}, t, { destino: (t.destino || '').toUpperCase() }))); return [d.accion === 'alta' ? (t.concepto === 'flete' ? 'Flete de ' : '') + n + ': ' + plata(t) : (t.concepto === 'flete' ? 'Flete de ' : '') + n + (d.activo ? ' otra vez en uso' : ' ya no se usa'), 'Vale desde el ' + fechaCorta(t.vigente_desde)];
    }
    case 'transportista': {
      const a = xs.slice(xs.indexOf(e) + 1).find(x => x.tipo === 'transportista' && x.detalle.nombre === d.nombre); const o = a && a.detalle;
      const va = 'Va a ' + lista((d.destinos || []).map(nombreDestino)); const tope = d.tope_dia === null ? 'sin tope por día' : cuantos(d.tope_dia, 'camión por día', 'camiones por día');
      return [d.activo === false && (!o || o.activo !== false) ? d.nombre + ' deja de recibir camiones' : d.nombre + ': ' + (o && o.tope_dia !== d.tope_dia ? 'de ' + (o.tope_dia ?? 'sin tope') + ' a ' : '') + tope, (d.destinos || []).length ? va : 'Sin destinos'];
    }
    case 'config': {
      const n = (P.configs || []).findIndex(c => c.id === Number(d.config_id)); const a = n >= 0 && P.configs[n].parametros, b = n >= 0 && P.configs[n + 1] && P.configs[n + 1].parametros; if (!a || !b) return ['Reglas del motor guardadas'];
      const dice = (x, c) => x === true ? 'sí' : x === false ? 'no' : x === null || x === undefined ? ES_SWITCH.has(c) ? 'no' : (VACIO_REGLA[c] || 'vacío').toLowerCase() : num(x);
      const xsc = Object.keys(NOMBRE_REGLA).filter(c => (a[c] ?? null) !== (b[c] ?? null)).map(c => NOMBRE_REGLA[c] + ': de ' + dice(b[c], c) + ' a ' + dice(a[c], c)); return xsc.length ? [xsc[0], xsc.slice(1).join('. ')] : ['Reglas del motor guardadas'];
    }
    case 'documentos': return ['OV y OFC guardadas en ' + cuantos(d.filas, 'marca', 'marcas'), [(d.cambios || []).map(fraseDocumento).join('. '), d.fuente ? 'De ' + d.fuente : ''].filter(Boolean).join('. ')];
    case 'carga': return [cuantos(d.tarimas, 'tarima cargada', 'tarimas cargadas'), d.fuente ? d.fuente === 'MUDANZA' ? 'Lista de mudanza' : d.fuente === 'BI HUB' ? 'Órdenes abiertas del BI para el HUB' : d.fuente.charAt(0).toUpperCase() + d.fuente.slice(1) : 'Por CSV'];
    case 'rol': return !d.despues ? ['Se quitó el acceso a ' + d.correo, 'Era ' + nombreRol(d.antes)] : !d.antes ? [d.correo + ' entra como ' + nombreRol(d.despues)] : [d.correo + ': de ' + nombreRol(d.antes) + ' a ' + nombreRol(d.despues)];
    case 'pesos': return ['Peso real de ' + cuantos(d.skus, 'producto', 'productos'), d.nota ? 'De ' + d.nota : ''];
  }
  return [e.tipo];
}
function pintarBitacora() {
  if (!$('bt-tabla')) return; const q = BT.q.trim().toUpperCase(); const hoy = hoyIso();
  const xs = BT.filas.filter(e => (BT.f === 'todo' || e.tipo === BT.f) && (!q || [nombreDia(e.dia), e.que, e.det, e.motivo, e.quien].join(' ').toUpperCase().includes(q)));
  $('bt-filtros').innerHTML = [['todo', 'Todo'], ['plan', 'Plan'], ['fac', 'Hojas de ruta'], ['anu', 'Facturas anuladas'], ['aj', 'Datos y ajustes']].map(([k, n]) => '<button type="button" data-bt="' + k + '" aria-pressed="' + (BT.f === k) + '">' + n + '</button>').join('');
  $('bt-filtros').querySelectorAll('[data-bt]').forEach(b => b.addEventListener('click', () => { BT.f = b.dataset.bt; pintarBitacora(); $('bt-filtros').querySelector('[aria-pressed=true]').focus(); }));
  const dias = agrupar(xs, e => e.dia);
  $('bt-tabla').innerHTML = '<div class="bt-cuadro"><div class="bt-fila bt-cab"><span>Hora</span><span>Qué cambió</span><span>Tipo</span><span>Motivo</span><span>Quién</span></div>' + (xs.length ? [...dias].map(([d, es]) => '<div class="hr-titulo bt-dia">' + (d === hoy ? 'Hoy, ' + enTexto(d) : nombreDia(d)) + '</div>' + es.map(e =>
    '<div class="bt-fila"><span>' + esc(e.hora) + '</span><span><b>' + esc(e.que) + '</b>' + (e.det ? '<small>' + esc(e.det) + '</small>' : '') + '</span><span><i class="sm-pil sm-' + TIPO_BITACORA[e.tipo][1] + '">' + TIPO_BITACORA[e.tipo][0] + '</i></span><span>' + esc(e.motivo) + '</span><span>' + esc(e.quien) + '</span></div>').join('')).join('')
    : '<p class="hr-vacio">' + (q ? 'Nada coincide con «' + esc(BT.q.trim()) + '».' : BT.f === 'todo' ? 'Nadie ha hecho cambios en la ' + enSemana() + '.' : 'Sin cambios de ese tipo.') + '</p>') + '</div>';
  $('bt-pie').textContent = cuantos(xs.length, 'cambio', 'cambios') + (q || BT.f !== 'todo' ? ' de ' + BT.filas.length : ' en la semana') + '. Solo lo que hizo una persona y las facturas anuladas por correo.';
}
function iniciarBitacora() { $('bt-buscar').addEventListener('input', e => { BT.q = e.target.value; pintarBitacora(); }); }

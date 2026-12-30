// Planificación · imprevisto: formulario para pedir que algo entre al plan ya armado (antes era un archivo CSV).
// Se escribe qué entra, para dónde y qué día; el motor calcula dónde cabe con su regla (holgura → bajar lo mínimo de menor clase →
// plataforma libre → sin cupo) y la cuadrícula lo enseña antes de guardar. Guardado, queda como versión nueva en borrador y sus
// tarimas se suman a la semana (script 16_semana.sql), para que la próxima corrida del motor también las tome.
// Se carga después de planificacion_semana.js y antes de planificacion.js.
'use strict';

// Un día se cierra al costearse: el día anterior a las 16:00 (igual que motor.primer_dia_abierto)
function diasAbiertos() {
  const h = new Date(); const ahora = hoyIso() + 'T' + h.toTimeString().slice(0, 5);
  return P.dias.filter(f => { const d = new Date(f + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() - 1); return ahora < iso(d) + 'T16:00' && cupoDe(f) > 0; });
}
function abrirImprevisto() {
  if (SEM.panel === 'imprevisto') { hacerSemana('cerrar'); return; }
  const dias = diasAbiertos();
  if (!dias.length) { decir('Todos los días de esta semana ya se cerraron. El imprevisto va en la semana siguiente.', 'mal'); return; }
  if (!SEM.imp || dias.indexOf(SEM.imp.dia) < 0) SEM.imp = { destino: 'HUB', clase: 'URGENTE', dia: dias[0], xs: [], q: '', quien: '', motivo: '', ov: '', ofc: '' };
  SEM.sel = null; SEM.panel = 'imprevisto'; pintarPlan(); cargarCatalogo(); const q = $('imp-q'); if (q) q.focus();
}
// Lo que ya se ha pedido antes: código, descripción, marca, cajas y peso por tarima
async function cargarCatalogo() {
  if (P.catalogo) return; P.catalogo = [];
  const junta = ts => { const m = new Map(P.catalogo.map(x => [x.codigo, x])); ts.forEach(t => { if (!m.has(t.codigo)) m.set(t.codigo, { codigo: t.codigo, nombre: sinRaros(t.descripcion || t.codigo), marca: t.proveedor, cajas: Number(t.cajas) || null, m2: Number(t.m2) || null, kg: P.pesos[t.codigo] && Number(t.cajas) ? P.pesos[t.codigo] * Number(t.cajas) : Number(t.peso_bruto), familia: t.familia || null }); }); P.catalogo = [...m.values()]; };
  const entera = ts => [...agrupar(ts, t => t.codigo).values()].map(xs => xs.reduce((a, b) => Number(b.peso_bruto) > Number(a.peso_bruto) ? b : a));       // la tarima completa, no la incompleta
  junta(entera(P.tarimas.concat(P.filas)));
  const { data } = await sb.from('desp_tarima').select('codigo,descripcion,proveedor,cajas,m2,peso_bruto,familia,semana').order('semana', { ascending: false }).limit(1000);
  if (data) junta(entera(data));
  if (SEM.panel === 'imprevisto') pintarBusqueda();
}

const botonesImp = (campo, xs) => '<div class="sm-segmento" role="group">' + xs.map(([v, n]) => '<button type="button" data-imp="' + campo + '" data-v="' + esc(v) + '" data-foco="imp|' + campo + '|' + esc(v) + '" aria-pressed="' + (SEM.imp[campo] === v) + '">' + esc(n) + '</button>').join('') + '</div>';
function panelImprevisto() {
  const m = SEM.imp; const r = P.cambio && P.cambio.tipo === 'imprevisto' ? P.cambio : null;
  const texto = (k, etiqueta, pista, extra) => '<label>' + etiqueta + '<input type="text" data-txt="' + k + '" value="' + esc(m[k]) + '" placeholder="' + pista + '"' + (extra || '') + '></label>';
  return '<div class="sm-dos"><div class="sm-grupo"><span>Destino</span>' + botonesImp('destino', DESTINOS.map(d => [d, d])) + '</div><div class="sm-grupo"><span>Clase</span>' + botonesImp('clase', [['URGENTE', 'Urgente'], ['REPEDIDO', 'Repedido']]) + '</div></div>' +
    '<div class="sm-grupo"><label for="imp-q">Qué entra</label>' + m.xs.map((x, i) => '<div class="sm-entra"><div><span><b>' + esc(x.nombre) + '</b><small>' + (x.nuevo ? 'No está en el catálogo' : esc([x.codigo, x.marca, num(x.kg) + ' kg por tarima'].join(' · '))) + '</small></span>' +
      '<span class="sm-paso"><button type="button" data-n="-1" data-i="' + i + '" data-foco="imp-|' + i + '" aria-label="Una tarima menos de ' + esc(x.nombre) + '">−</button><b>' + x.n + '</b><button type="button" data-n="1" data-i="' + i + '" data-foco="imp+|' + i + '" aria-label="Una tarima más de ' + esc(x.nombre) + '">+</button></span></div>' +
      (x.nuevo ? '<div class="sm-nuevo">' + [['codigo', 'Código', ''], ['marca', 'Marca', ' list="imp-marcas"'], ['kg', 'Kg por tarima', ' inputmode="decimal"'], ['cajas', 'Cajas por tarima', ' inputmode="numeric"']].map(([c, p, extra]) => '<input type="text" data-de="' + c + '" data-i="' + i + '" placeholder="' + p + '" aria-label="' + p + ' de ' + esc(x.nombre) + '" value="' + esc(x[c] ?? '') + '"' + extra + '>').join('') + '</div>' : '') + '</div>').join('') +
    '<datalist id="imp-marcas">' + [...new Set((P.catalogo || []).map(x => x.marca))].sort().map(x => '<option value="' + esc(x) + '">').join('') + '</datalist>' +
    '<input type="text" id="imp-q" autocomplete="off" value="' + esc(m.q) + '" placeholder="' + (m.xs.length ? 'Agregar otro artículo' : 'Código, artículo o marca') + '"><div id="imp-halla" class="sm-halla" hidden></div></div>' +
    '<div class="sm-grupo"><span>Entra el</span>' + botonesImp('dia', diasAbiertos().map(f => [f, cortoDia(f)])) + '</div>' +
    '<div class="sm-dos">' + texto('quien', 'Quién lo pide', 'Nombre o área', ' maxlength="80"') + texto('motivo', 'Motivo', 'Opcional', ' maxlength="150"') + '</div>' +
    '<div class="sm-dos">' + texto('ov', 'OV de GB', 'Si ya la tiene', ' inputmode="numeric" maxlength="12"') + texto('ofc', 'OFC destino', 'Si ya la tiene', ' inputmode="numeric" maxlength="12"') + '</div>' +
    '<div class="sm-pie-panel">' + (r ? '<div class="sm-resultado">' + r.lineas.map(l => '<div><b class="' + (l.c || '') + '">' + num(l.n) + '</b><span>' + esc(l.q) + '</span></div>').join('') + '</div>' + avisosHtml(r.avisos) : '<button type="button" class="btn btn-primario" id="imp-ver"' + (SEM.ocupado ? ' disabled' : '') + '>Ver en el plan</button>') + '</div>';
}
function conectarImprevisto(a) {
  const m = SEM.imp; const cambia = () => { if (P.cambio && P.cambio.tipo === 'imprevisto') P.cambio = null; SEM.msj = null; };     // si cambia lo pedido, el cálculo ya no vale
  a.querySelectorAll('[data-imp]').forEach(b => b.addEventListener('click', () => { m[b.dataset.imp] = b.dataset.v; cambia(); pintarPlan(); }));
  a.querySelectorAll('[data-n]').forEach(b => b.addEventListener('click', () => { const x = m.xs[Number(b.dataset.i)]; x.n = Math.min(200, x.n + Number(b.dataset.n)); if (x.n < 1) m.xs.splice(Number(b.dataset.i), 1); cambia(); pintarPlan(); }));
  const suelta = () => { if (P.cambio) { const i = document.activeElement; const sel = i.dataset.txt ? '[data-txt=' + i.dataset.txt + ']' : '[data-de=' + i.dataset.de + '][data-i="' + i.dataset.i + '"]'; cambia(); pintarPlan(); const n = $('sem-panel').querySelector(sel); if (n) { n.focus(); n.setSelectionRange(n.value.length, n.value.length); } } };
  a.querySelectorAll('[data-txt]').forEach(i => i.addEventListener('input', () => { m[i.dataset.txt] = i.value; if (i.dataset.txt === 'ov' || i.dataset.txt === 'ofc') suelta(); }));       // quién y motivo no cambian el cálculo
  a.querySelectorAll('[data-de]').forEach(i => i.addEventListener('input', () => { m.xs[Number(i.dataset.i)][i.dataset.de] = i.value; suelta(); }));
  const q = $('imp-q'); q.addEventListener('input', () => { m.q = q.value; pintarBusqueda(); });
  q.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); const b = $('imp-halla').querySelector('button'); if (b) b.click(); } else if (e.key === 'Escape' && m.q) { e.stopPropagation(); m.q = q.value = ''; pintarBusqueda(); } });
  const v = $('imp-ver'); if (v) v.addEventListener('click', verImprevisto);
  pintarBusqueda();
}
function pintarBusqueda() {
  const c = $('imp-halla'); if (!c) return; const m = SEM.imp; const q = m.q.trim().toUpperCase(); c.hidden = !q; if (!q) { c.innerHTML = ''; return; }
  const xs = (P.catalogo || []).filter(x => { const t = (x.codigo + ' ' + x.nombre + ' ' + x.marca).toUpperCase(); return q.split(/\s+/).every(p => t.indexOf(p) >= 0); }).slice(0, 5);
  c.innerHTML = xs.map((x, i) => '<button type="button" data-h="' + i + '"><b>' + esc(x.nombre) + '</b><small>' + esc([x.codigo, x.marca, x.cajas && num(x.cajas) + ' cajas'].filter(Boolean).join(' · ')) + '</small></button>').join('') ||
    '<button type="button" data-h="nuevo"><b>Agregar «' + esc(m.q.trim()) + '»</b><small>No está en el catálogo: pide código, marca, peso y cajas</small></button>';
  c.querySelectorAll('[data-h]').forEach(b => b.addEventListener('click', () => {
    if (b.dataset.h === 'nuevo') { const t = m.q.trim(); m.xs.push({ nuevo: true, nombre: t, codigo: /^\d+$/.test(t) ? t : '', marca: '', kg: '', cajas: '', n: 1 }); }
    else { const x = xs[Number(b.dataset.h)]; const y = m.xs.find(z => z.codigo === x.codigo && !z.nuevo); if (y) y.n++; else m.xs.push(Object.assign({ n: 1 }, x)); }
    m.q = ''; if (P.cambio && P.cambio.tipo === 'imprevisto') P.cambio = null; pintarPlan();
    const nuevo = b.dataset.h === 'nuevo' && $('sem-panel').querySelector('.sm-entra:last-of-type [data-de]'); (nuevo || $('imp-q')).focus();
  }));
}

function tarimasDelImprevisto() {                        // del formulario a las tarimas que lee el motor
  const m = SEM.imp; if (!m.xs.length) throw new Error('Agregue qué entra.');
  const h = new Date(); const dos = n => String(n).padStart(2, '0'); const sello = hoyIso().replace(/-/g, '') + '-' + dos(h.getHours()) + dos(h.getMinutes()) + dos(h.getSeconds());
  const ref = 'IMPREVISTO ' + hoyIso().slice(8) + '/' + hoyIso().slice(5, 7) + ' ' + dos(h.getHours()) + ':' + dos(h.getMinutes()); const out = [];
  if ([m.ov, m.ofc].some(x => x.trim() && !/^\d+$/.test(x.trim()))) throw new Error('La OV y la OFC son números.');
  m.xs.forEach(x => {
    const kg = aNumero(String(x.kg)); const cajas = x.cajas === '' || x.cajas === null ? null : aNumero(String(x.cajas)); const codigo = String(x.codigo).trim();
    if (!codigo || !String(x.marca).trim() || !(kg > 0)) throw new Error('A «' + x.nombre + '» le falta ' + lista([!codigo && 'el código', !String(x.marca).trim() && 'la marca', !(kg > 0) && 'el peso'].filter(Boolean)) + '.');
    if (kg > PESO_MAX()) throw new Error('Una tarima de «' + x.nombre + '» no puede pesar ' + num(kg) + ' kg.');
    if (cajas !== null && !(cajas > 0)) throw new Error('Las cajas de «' + x.nombre + '» son un número.');
    for (let i = 0; i < x.n; i++) out.push({ tarima_id: 'IMP-' + sello + '-' + dos(out.length + 1), codigo: /^\d{1,6}$/.test(codigo) ? codigo.padStart(6, '0') : codigo, descripcion: x.nombre, proveedor: String(x.marca).trim().toUpperCase(), cajas, m2: x.m2 || null,
      peso_bruto: Math.round(kg * 100) / 100, destino: m.destino, tipo: 'REPEDIDO', urgente: m.clase === 'URGENTE' ? 1 : 0, crit: 0, familia: x.familia || null, referencia: ref, disponible: m.dia, ov: m.ov.trim() || null, ofc: m.ofc.trim() || null });
  });
  return out;
}
const sinRaros = s => String(s).replace(/[\u0000-\u001f\u007f-\u009f]/g, '');        // caracteres invisibles que trae el repedido
const camDe = t => t && /^\d{4}-/.test(t.fecha_plan) && t.camion_plan !== null && t.camion_plan !== undefined ? t.fecha_plan + '|' + t.destino + '|' + Number(t.camion_plan) : null;
async function verImprevisto() {
  let nuevas; try { nuevas = tarimasDelImprevisto(); } catch (e) { decir(e.message, 'mal'); return; }
  if (P.cambio) { libreDeCambios(); return; }
  await ocupar('Buscando dónde cabe…', async () => {
    const m = SEM.imp; const plan = P.plan; const total = cupoTotal(); const tarifas = plan.tarifas || tarifasMotor();
    const r = await api({ accion: 'imprevisto', plan: P.filas, nuevas, dias: P.dias, cupo_total: total, parametros: plan.parametros, tarifas, transportistas: transportistasMotor(), disponibilidad: disponibilidadMotor(),
      destino: m.destino, cortes: cortes(P.filas), hasta: lunesSiguiente(), dia: m.dia,
      cerrados: [...hojasPorCamion().values()].filter(h => h.paso >= 2 || h.cam.tarimas.some(salio)).map(h => { const [fecha, destino, camion] = h.k.split('|'); return { fecha, destino, camion: Number(camion) }; }) });       // con factura o ya fuera: no se tocan
    P.cambio = Object.assign({ tipo: 'imprevisto', filas: r.plan, guardar: () => guardarImprevisto(plan, r, total, tarifas) }, resumenImprevisto(r, nuevas));
    SEM.msj = null; pintarPlan();
    const f = $('sem-panel').firstChild; if (f) f.scrollTop = f.scrollHeight;
  });
}
function resumenImprevisto(r, nuevas) {                  // en qué camiones entra, qué baja y a quién hay que avisar
  const ids = new Set(nuevas.map(t => t.tarima_id)); const antes = new Map(P.filas.map(t => [t.tarima_id, t])); const antesCam = new Set(P.filas.map(camDe)); const hojas = hojasPorCamion();
  const cams = camionesDe(r.plan); const lugar = k => { const [f, d, n] = k.split('|'); return d + ' ' + (ordenarCelda(cams.filter(c => c.fecha === f && c.destino === d)).findIndex(c => c.n === Number(n)) + 1); };
  const nombres = xs => lista([...new Set(xs.map(camDe))].map(lugar).sort((a, b) => a.localeCompare(b, 'es', { numeric: true })));
  const entran = r.plan.filter(t => ids.has(t.tarima_id)); const sin = entran.filter(t => !camDe(t)); const con = entran.filter(camDe);
  const nuevos = con.filter(t => !antesCam.has(camDe(t))), en = con.filter(t => antesCam.has(camDe(t)));
  const movidas = r.plan.filter(t => antes.has(t.tarima_id) && camDe(antes.get(t.tarima_id)) !== camDe(t)); const bajan = movidas.filter(t => (camDe(antes.get(t.tarima_id)) || '').slice(0, 10) === r.dia);
  const L = []; const v = (n, a, b) => n === 1 ? a : b;
  if (en.length) L.push({ n: en.length, c: 'sm-verde', q: v(en.length, 'entra', 'entran') + ' en ' + nombres(en) });
  if (nuevos.length) { const c = cams.find(x => x.fecha + '|' + x.destino + '|' + x.n === camDe(nuevos[0])); L.push({ n: nuevos.length, c: 'sm-azul', q: 'en ' + v(new Set(nuevos.map(camDe)).size, 'un camión más: ', 'camiones nuevos: ') + nombres(nuevos) + ', ' + (c && c.transportista ? 'con ' + c.transportista : 'sin transportista') }); }
  if (sin.length) L.push({ n: sin.length, c: 'sm-rojo', q: v(sin.length, 'no tiene', 'no tienen') + ' cupo ese día' });
  [...agrupar(bajan, t => camDe(t) ? t.fecha_plan : '').entries()].forEach(([f, xs]) => L.push({ n: xs.length, q: v(xs.length, 'baja', 'bajan') + ' del camión y ' + (f ? v(xs.length, 'pasa', 'pasan') + ' al ' + enTexto(f) : v(xs.length, 'queda', 'quedan') + ' para la semana siguiente') }));
  const otras = movidas.filter(t => !bajan.includes(t)); if (otras.length) L.push({ n: otras.length, q: v(otras.length, 'cambia', 'cambian') + ' de camión en los días siguientes para hacer lugar' });
  const cont = ts => { const m = new Map(); ts.forEach(t => { const k = camDe(t); if (k) m.set(k, (m.get(k) || []).concat(t.tarima_id)); }); return new Map([...m].map(([k, x]) => [k, x.sort().join()])); };
  const A = cont(P.filas), B = cont(r.plan); const tocados = new Set([...B.keys()].filter(k => A.get(k) !== B.get(k))); const quita = [...A.keys()].filter(k => !B.has(k));
  const fact = [...tocados, ...quita].filter(k => hojas.has(k) && hojas.get(k).paso >= 2); const vobo = [...tocados, ...quita].filter(k => hojas.has(k) && hojas.get(k).paso === 1);
  const avisos = vobo.length ? ['El VOBO ya se pidió: avise a ' + lista([...new Set(vobo.map(k => hojas.get(k).transportista))]) + '.'] : [];
  if (nuevas.some(t => !t.ov || !t.ofc)) avisos.push('Falta su OV o su OFC: el triángulo sale en el camión para completarlas.');
  return { lineas: L, marcas: compararPlanes(P.filas, r.plan).marcas, avisos, msj: 'Imprevisto del ' + enTexto(r.dia) + ': ' + con.length + ' de ' + cuantos(entran.length, 'tarima', 'tarimas') + (con.length === 1 ? ' entra' : ' entran') + '.',
    bloqueo: !con.length ? 'Nada cabe ese día. Elija otro día o suba el cupo.' : fact.length ? 'Cambiaría un camión que ya tiene factura (' + lista([...agrupar(fact, k => k.slice(0, 10)).entries()].map(([f, ks]) => lista(ks.map(lugar)) + ' del ' + enTexto(f))) + '). Elija otro día.' : null };
}
async function guardarImprevisto(plan, r, total, tarifas) {
  const m = SEM.imp;
  if (!m.quien.trim()) { decir('Escriba quién lo pide.', 'mal'); const i = $('sem-panel').querySelector('[data-txt=quien]'); if (i) i.focus(); return; }
  const { data: id, error } = await sb.rpc('desp_guardar_plan', { p_semana: P.semana, p_dias: P.dias, p_config_id: plan.config_id, p_parametros: plan.parametros, p_cupos: { total }, p_kpis: r.kpis, p_filas: r.plan,
    p_tipo: 'imprevisto', p_origen_id: plan.id, p_log: r.log || [], p_nota: 'Imprevisto del ' + enTexto(r.dia) + '. Lo pide ' + m.quien.trim() + (m.motivo.trim() ? ': ' + m.motivo.trim() : ''), p_tarifas: tarifas, p_pedido: r.pedido || [] });
  if (error) throw error;
  const l = await sb.rpc('desp_ligar_imprevisto', { p_origen_id: plan.id, p_plan_id: id });
  P.cambio = null; SEM.imp = null; SEM.panel = null; P.catalogo = null; await recargarPlanes(id); await recargarTarimas();
  if (l.error) throw new Error('El imprevisto quedó guardado en el v' + P.plan.version + ', pero no se heredó la prioridad de los camiones: ' + Pamex.error(l.error));
  decir('Imprevisto guardado en el borrador v' + P.plan.version + (plan.estado === 'confirmado' ? '. Confírmelo para que reemplace al v' + plan.version + '.' : '.'), 'ok');
}

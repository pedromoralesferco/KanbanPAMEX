// Planificación · ajustes: transportistas con sus fletes, los demás costos por camión y las reglas del motor.
// Una tarifa nueva es una fila nueva con su fecha y se guarda al momento (se puede deshacer). Topes, reglas y custodio se juntan y se
// guardan con el botón de abajo. Cada plan guarda con qué reglas y tarifas se hizo. Solo el administrador cambia algo.
// Se carga antes de planificacion.js (usa P, $, esc, num y sb cuando ya existen).
'use strict';

const AJ = { tr: {}, re: {}, cus: null, ab: null, f: null, agrega: false, nuevo: '', motivo: '', msj: null, antes: null, ocupado: null, correr: false,
  us: null, usMal: '', ur: null, rol: '' };       // cuentas y su rol en Planificación; la que está abierta y el rol elegido
const hayAjustes = () => cambiosAjustes().length > 0;
const ajustesOcupado = () => !!(AJ.ocupado || AJ.ab || AJ.ur || AJ.agrega || AJ.antes || Object.keys(AJ.re).length || Object.keys(AJ.tr).length || AJ.cus);      // no refrescar sola
const REGLAS = [                                        // [parámetro, nombre, aclaración, vacío = qué significa ('b' = interruptor)]
  ['Cada camión', [['peso_max_kg', 'Peso bruto máximo', 'En kg'], ['tolerancia_kg', 'Tolerancia sobre el peso', 'En kg'], ['tarimas_max', 'Tarimas'], ['tarimas_blando', 'Pasar de ese número si sobra peso', '', 'b'],
    ['permitir_mezcla', 'Mezclar marcas para llenarlo', '', 'b'], ['max_marcas', 'Máximo de marcas', '', 'Sin tope']]],
  ['Cada semana', [['prioridades_max', 'Camiones por día'], ['tope_semanal', 'Tope de la semana', '', 'Sin tope'], ['atraso_dias', 'Días de espera para subir de prioridad', '', 'No aplica'], ['excluir_descontinuado_de_urgente', 'Descontinuado no es urgente', '', 'b']]],
  ['Mudanza', [['mudanza_activa', 'Vaciar Ciudad Hidalgo al HUB', '', 'b']]]
];
const REGLAS_MUDANZA = [['plataformas_default', 'Camiones por día, en total'], ['prioridades_min', 'Mínimo de prioridades por día', 'Solo avisa', 'Sin mínimo'], ['cupo_mudanza_operador2', 'Segundo operador en Hidalgo', 'Camiones extra por día']];
const NOMBRE_REGLA = Object.fromEntries([...REGLAS.flatMap(g => g[1]), ...REGLAS_MUDANZA].map(r => [r[0], r[1]]));
const VACIO_REGLA = Object.fromEntries([...REGLAS.flatMap(g => g[1]), ...REGLAS_MUDANZA].filter(r => r[3] && r[3] !== 'b').map(r => [r[0], r[3]]));
const ES_SWITCH = new Set(REGLAS.flatMap(g => g[1]).filter(r => r[3] === 'b').map(r => r[0]));

// ---------------------------------------------------------------- tarifas: cuál vale
const NOMBRE_CONCEPTO = { flete: 'Flete', custodio: 'Custodio', declaracion: 'Declaración por carta porte', despacho_primera: 'Despacho, primera marca', despacho_adicional: 'Despacho, marca adicional', tipo_cambio: 'Tipo de cambio' };
const claveTarifa = t => t.concepto === 'flete' ? 'flete|' + t.destino + '|' + (t.transportista || '') : t.concepto === 'custodio' ? 'custodio|' + (t.proveedor || '') : t.concepto;
const plata = t => (t.moneda === 'USD' ? 'US$ ' : 'Q ') + Number(t.monto).toLocaleString('en-US', { maximumFractionDigits: 2 });
const fechaCorta = f => Number(f.slice(8, 10)) + ' ' + MES_CORTO[Number(f.slice(5, 7)) - 1] + (f.slice(0, 4) === hoyIso().slice(0, 4) ? '' : ' ' + f.slice(0, 4));
const tarifasDe = k => P.tarifas.filter(t => claveTarifa(t) === k).sort((a, b) => b.vigente_desde.localeCompare(a.vigente_desde) || b.id - a.id);
const vigente = t => t.activo && t.vigente_desde <= hoyIso() && (!t.vigente_hasta || t.vigente_hasta >= hoyIso());
const tarifaHoy = k => tarifasDe(k).find(vigente) || null;                                    // la activa y vigente más reciente, igual que el motor
const tarifaFutura = k => tarifasDe(k).filter(t => t.activo && t.vigente_desde > hoyIso()).pop() || null;
const custodioHoy = () => P.tarifas.filter(t => t.concepto === 'custodio' && vigente(t)).sort((a, b) => b.vigente_desde.localeCompare(a.vigente_desde) || b.id - a.id)[0] || null;
const enQuetzales = t => Number(t.monto) * (t.moneda === 'USD' ? Number((tarifaHoy('tipo_cambio') || { monto: 1 }).monto) : 1);
const quienTarifa = k => { const [c, a, b] = k.split('|'); return c === 'flete' ? (b || 'Cualquier transportista') + ' a ' + a : NOMBRE_CONCEPTO[c] + (a ? ', ' + a : ''); };

// ---------------------------------------------------------------- lo que se ve: lo guardado más lo que se está cambiando
const trVisto = t => Object.assign({}, t, AJ.tr[t.nombre]);
const transportistasVistos = () => P.transportistas.map(trVisto);
const sirveDestino = (t, d) => (t.destinos || []).indexOf(d) >= 0;
function ordenFlete(d) {                                // en qué orden los toma el motor: flete más bajo y, si empatan, por nombre
  return transportistasVistos().filter(t => t.activo && sirveDestino(t, d)).map(t => [t.nombre, tarifaHoy('flete|' + d + '|' + t.nombre)]).filter(x => x[1])
    .sort((a, b) => enQuetzales(a[1]) - enQuetzales(b[1]) || (a[0] < b[0] ? -1 : 1)).map(x => x[0]);
}
function reglaGuardada(k) {
  const v = PARAM(k); if (ES_SWITCH.has(k)) return v === true;
  if (v === null) return k === 'prioridades_max' ? String(META()) : k === 'cupo_mudanza_operador2' ? '0' : k in VACIO_REGLA ? '' : '';
  return String(v);
}
const reglaVista = k => k in AJ.re ? AJ.re[k] : reglaGuardada(k);
const numeroDe = v => String(v).replace(/,/g, '').trim();
const reglaMala = k => { if (ES_SWITCH.has(k)) return false; const v = numeroDe(reglaVista(k)); return v === '' ? !(k in VACIO_REGLA) : !/^\d+$/.test(v) || (k === 'peso_max_kg' && Number(v) < 1000) || (['tarimas_max', 'prioridades_max', 'plataformas_default'].includes(k) && Number(v) < 1); };
const nombreDestino = d => d === 'DIRECTA' ? 'entregas directas' : d;
function cambiosAjustes() {
  const out = []; const topeTxt = v => v === null || v === undefined ? 'sin tope' : v;
  P.transportistas.forEach(t => {
    const n = AJ.tr[t.nombre]; if (!n) return; const v = trVisto(t);
    if (v.tope_dia !== t.tope_dia) out.push(t.nombre + ': de ' + topeTxt(t.tope_dia) + ' a ' + topeTxt(v.tope_dia) + ' camiones por día');
    if (v.activo !== t.activo) out.push(t.nombre + (v.activo ? ' vuelve a recibir camiones' : ' deja de recibir camiones'));
    v.destinos.filter(d => !sirveDestino(t, d)).forEach(d => out.push(t.nombre + ' ahora va a ' + nombreDestino(d)));
    (t.destinos || []).filter(d => !sirveDestino(v, d)).forEach(d => out.push(t.nombre + ' ya no va a ' + nombreDestino(d)));
  });
  Object.keys(AJ.re).forEach(k => {
    const a = reglaGuardada(k), b = AJ.re[k]; const dice = v => numeroDe(v) === '' ? (VACIO_REGLA[k] || 'vacío').toLowerCase() : num(numeroDe(v)) || v;
    if (ES_SWITCH.has(k)) { if (a !== b) out.push(NOMBRE_REGLA[k] + ': ' + (b ? 'encendido' : 'apagado')); } else if (numeroDe(a) !== numeroDe(b)) out.push(NOMBRE_REGLA[k] + ': de ' + dice(a) + ' a ' + dice(b));
  });
  if (AJ.cus && AJ.cus !== ((custodioHoy() || {}).proveedor || '')) out.push('Custodio: ' + AJ.cus);
  return out;
}
function limpiarAjustes() { Object.assign(AJ, { tr: {}, re: {}, cus: null, ab: null, ur: null, f: null, agrega: false, nuevo: '', motivo: '', antes: null }); }

// ---------------------------------------------------------------- pantalla
const interruptor = (on, que, dato, dice) => '<button type="button" class="aj-switch" role="switch" aria-checked="' + !!on + '" aria-label="' + esc(dice) + '" data-aj="' + que + '" data-id="' + esc(dato) + '" data-foco="aj-' + que + '-' + esc(dato) + '"' + (esAdmin() ? '' : ' disabled') + '><span></span></button>';
function pintarConfig() {                               // la llama cargarSemana
  if (!$('aj-datos')) return;
  const foco = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.foco : null;
  const orden = {}; DESTINOS.forEach(d => { orden[d] = ordenFlete(d); }); const ab = AJ.ab ? AJ.ab.split('|') : []; const dis = esAdmin() ? '' : ' disabled';
  const celda = (t, d) => {
    const k = 'flete|' + d + '|' + t.nombre; const va = sirveDestino(t, d); const x = tarifaHoy(k), f = tarifaFutura(k); const o = orden[d].indexOf(t.nombre); const falta = va && !x && t.activo;
    return '<div class="aj-celda' + (AJ.ab === k ? ' aj-abierta' : '') + '"><button type="button" data-aj="tarifa" data-id="' + esc(k) + '" data-foco="aj-' + esc(k) + '" aria-expanded="' + (AJ.ab === k) + '"' + dis + '>' + (falta ? triangulo(false, 18) : '') +
      '<span class="' + (va && t.activo ? '' : 'aj-gris') + '"><b>' + (!va ? 'No va' : x ? esc(plata(x)) : falta ? 'Falta el flete' : f ? esc(plata(f)) : 'Sin flete') + '</b>' + (va && (x || f) ? '<small>' + (f ? (x ? esc(plata(f)) + ' ' : '') + 'desde el ' + fechaCorta(f.vigente_desde) : 'desde el ' + fechaCorta(x.vigente_desde)) + '</small>' : '') + '</span>' +
      (o >= 0 ? '<em' + (o ? '' : ' class="aj-uno"') + ' title="Orden en que lo toma el motor">' + (o + 1) + '.º</em>' : '') + '</button></div>';
  };
  const filas = transportistasVistos().map(t => '<div class="aj-tr"><div class="aj-fila"><b class="' + (t.activo ? '' : 'aj-gris') + '"' + (t.nota ? ' title="' + esc(t.nota) + '"' : '') + '>' + esc(t.nombre) + (sirveDestino(t, 'DIRECTA') ? '<small>También entregas directas</small>' : '') + '</b>' +
    '<div class="aj-tope">' + (esAdmin() ? '<button type="button" data-aj="menos" data-id="' + esc(t.nombre) + '" data-foco="aj-menos-' + esc(t.nombre) + '" aria-label="' + esc(t.nombre) + ': un camión menos por día">−</button>' : '') + '<b>' + (t.tope_dia === null ? 'Sin tope' : num(t.tope_dia)) + '</b>' +
    (esAdmin() ? '<button type="button" data-aj="mas" data-id="' + esc(t.nombre) + '" data-foco="aj-mas-' + esc(t.nombre) + '" aria-label="' + esc(t.nombre) + ': un camión más por día">+</button>' : '') + '</div>' + DESTINOS.map(d => celda(t, d)).join('') +
    '<div>' + interruptor(t.activo, 'activo', t.nombre, t.nombre + ' recibe camiones') + '</div></div>' + (ab[0] === 'flete' && ab[2] === t.nombre && DESTINOS.indexOf(ab[1]) >= 0 ? formTarifa(t) : '') + '</div>').join('');
  $('aj-datos').innerHTML = '<section aria-labelledby="aj-t1"><div class="aj-titulo"><h2 id="aj-t1">Transportistas y fletes</h2><span>El motor toma primero el flete más bajo, hasta su tope del día</span></div><div class="hr-tabla"><div class="aj-cuadro"><div class="aj-fila aj-cab"><span>Transportista</span><span>Camiones por día</span><span>Flete a HUB</span><span>Flete a TOTO</span><span>Activo</span></div>' +
    (filas || '<p class="hr-vacio">Sin transportistas: todos los camiones quedan por asignar.</p>') + (!esAdmin() ? '' : '<div class="aj-agrega">' + (AJ.agrega ? '<input type="text" id="aj-nuevo" data-foco="aj-nuevo" maxlength="40" placeholder="Nombre" aria-label="Nombre del transportista" value="' + esc(AJ.nuevo) + '"><button type="button" class="btn" data-aj="crear">Agregar</button><button type="button" class="btn btn-sutil" data-aj="agregar">Cancelar</button>'
      : '<button type="button" class="sm-texto" data-aj="agregar" data-foco="aj-agregar">Agregar transportista</button>') + '</div>') + '</div></div></section>' + costosHtml(ab, dis) + usuariosHtml();
  $('aj-reglas').innerHTML = '<div class="sm-fijo"><div class="sm-panel-cab"><h2>Reglas del motor</h2></div>' + REGLAS.map(([titulo, rs]) => '<div class="aj-reglas"><h3>' + titulo + '</h3>' + rs.concat(titulo === 'Mudanza' && reglaVista('mudanza_activa') ? REGLAS_MUDANZA : []).map(filaRegla).join('') + '</div>').join('') + '</div>';
  conectarAjustes(); pintarPieAjustes();
  if (foco) { const e = [...$('vista-config').querySelectorAll('[data-foco]')].find(x => x.dataset.foco === foco); if (e) e.focus({ preventScroll: true }); }
}
function filaRegla([k, nombre, sub, tipo]) {
  const v = reglaVista(k); if (k === 'mudanza_activa') sub = v ? 'Encendida: su lista se carga en Entradas' : 'Apagada: el motor la ignora';
  return '<div><span>' + esc(nombre) + (sub ? '<small>' + esc(sub) + '</small>' : '') + '</span>' + (tipo === 'b' ? interruptor(v, 'regla', k, nombre)
    : '<label class="en-campo"><i' + (reglaMala(k) ? '' : ' hidden') + '>' + triangulo(false, 18) + '</i><input type="text" inputmode="numeric" maxlength="7" data-regla="' + k + '" data-foco="aj-r-' + k + '" aria-label="' + esc(nombre) + '" placeholder="' + esc(tipo || '') + '" value="' + esc(k in AJ.re ? v : num(v) || v) + '" class="' + (k in AJ.re ? 'aj-cambio' : '') + '"' + (esAdmin() ? '' : ' disabled') + '></label>') + '</div>';
}
function costosHtml(ab, dis) {
  const hoy = AJ.cus !== null ? AJ.cus : (custodioHoy() || {}).proveedor || ''; const claves = [...new Set(P.tarifas.filter(t => t.concepto === 'custodio').map(claveTarifa))].concat(['declaracion', 'despacho_primera', 'despacho_adicional', 'tipo_cambio'],
    [...new Set(P.tarifas.filter(t => t.concepto === 'flete' && (DESTINOS.indexOf(t.destino) < 0 || !t.transportista || !P.transportistas.some(x => x.nombre === t.transportista))).map(claveTarifa))].sort());
  return '<section aria-labelledby="aj-t2"><div class="aj-titulo"><h2 id="aj-t2">Otros costos por camión</h2></div><div class="hr-tabla"><div class="aj-cuadro">' + claves.map(k => {
    const x = tarifaHoy(k), f = tarifaFutura(k), u = tarifasDe(k)[0]; const [c, a, b] = k.split('|'); const cus = c === 'custodio';
    return '<div class="aj-tr"><div class="aj-costo"><b>' + esc(c === 'flete' ? 'Flete a ' + a : NOMBRE_CONCEPTO[c]) + '</b><span>' + esc(c === 'flete' ? b || 'Cualquier transportista' : c === 'tipo_cambio' ? 'Quetzales por dólar' : (x || u || {}).proveedor || '') + '</span><div class="aj-celda' + (AJ.ab === k ? ' aj-abierta' : '') + '"><button type="button" data-aj="tarifa" data-id="' + esc(k) + '" data-foco="aj-' + esc(k) + '" aria-expanded="' + (AJ.ab === k) + '"' + dis + '>' +
      (!x && !f && !cus ? triangulo(false, 18) : '') + '<span><b>' + (x ? esc(plata(x)) : f ? esc(plata(f)) : cus ? 'Venció' : 'Falta') + '</b><small>' + (f ? (x ? esc(plata(f)) + ' ' : '') + 'desde el ' + fechaCorta(f.vigente_desde) : x ? 'desde el ' + fechaCorta(x.vigente_desde) : u && u.vigente_hasta ? 'el ' + fechaCorta(u.vigente_hasta) : '') + '</small></span></button></div><div>' +
      (!cus ? '' : a === hoy ? '<span class="sm-pil sm-salio">En uso</span>' : esAdmin() && u && (x || !u.activo || u.vigente_hasta) ? '<button type="button" class="sm-texto" data-aj="custodio" data-id="' + esc(a) + '" data-foco="aj-cus-' + esc(a) + '">Usar este</button>' : '') + '</div></div>' + (AJ.ab === k ? formTarifa(null) : '') + '</div>';
  }).join('') + (AJ.ab === 'flete|?|' ? formTarifa(null) : esAdmin() ? '<div class="aj-agrega"><button type="button" class="sm-texto" data-aj="tarifa" data-id="flete|?|" data-foco="aj-directo">Agregar flete de entrega directa</button></div>' : '') + '</div></div></section>';
}
function formTarifa(t) {
  const k = AJ.ab; const f = AJ.f; const hist = tarifasDe(k); const hoy = tarifaHoy(k); const nuevo = k === 'flete|?|'; const [c, d] = k.split('|');
  const campo = (id, dice, html) => '<label>' + dice + html + '</label>'; const inp = (id, extra) => '<input type="text" data-tf="' + id + '" data-foco="tf-' + id + '" value="' + esc(f[id] || '') + '" ' + extra + '>';
  return '<div class="aj-form"><p><b>' + (nuevo ? 'Flete de entrega directa' : 'Tarifa nueva: ' + esc(quienTarifa(k))) + '</b> ' + (hoy ? 'La de hoy se conserva en el historial.' : t && !sirveDestino(t, d) ? 'Con esto, ' + esc(t.nombre) + ' empieza a ir a ' + esc(d) + '.' : 'Con esto el motor ya lo puede usar.') + '</p><div class="aj-campos">' +
    (nuevo ? campo('destino', 'Cliente', inp('destino', 'maxlength="40" placeholder="Como viene en la tarima"')) + campo('transportista', 'Transportista', '<select data-tf="transportista" data-foco="tf-transportista"><option value="">Cualquiera</option>' + P.transportistas.map(x => '<option' + (f.transportista === x.nombre ? ' selected' : '') + '>' + esc(x.nombre) + '</option>').join('') + '</select>') : '') +
    (c === 'custodio' && !hist.length ? campo('proveedor', 'Quién cobra', inp('proveedor', 'maxlength="80"')) : '') +
    campo('monto', 'Monto', '<span class="aj-monto"><button type="button" data-aj="moneda" data-foco="tf-moneda" title="Cambiar de moneda"' + (c === 'tipo_cambio' ? ' disabled' : '') + '>' + (f.moneda === 'USD' ? 'US$' : 'Q') + '</button>' + inp('monto', 'inputmode="decimal" maxlength="12" aria-label="Monto nuevo"') + '</span>') +
    campo('desde', 'Vale desde', '<input type="date" data-tf="desde" data-foco="tf-desde" value="' + esc(f.desde) + '">') + campo('fuente', 'De dónde sale', inp('fuente', 'maxlength="200" placeholder="Tarifario, factura o correo"')) +
    '<button type="button" class="btn" data-aj="guardar-tarifa">Guardar tarifa</button><button type="button" class="btn btn-sutil" data-aj="cerrar">Cerrar</button></div>' +
    (hist.length ? '<ul>' + hist.map(x => '<li class="' + (hoy && x.id === hoy.id ? 'aj-hoy' : '') + '"' + (x.fuente ? ' title="' + esc(x.fuente) + '"' : '') + '><b>' + esc(plata(x)) + '</b> desde el ' + fechaCorta(x.vigente_desde) + (x.vigente_hasta ? ' hasta el ' + fechaCorta(x.vigente_hasta) : '') + (hoy && x.id === hoy.id ? ', la de hoy' : x.activo ? '' : ', quitada') + '</li>').join('') + '</ul>' : '') +
    (t ? '<div class="aj-extra">' + (sirveDestino(t, d) ? '<button type="button" class="sm-texto" data-aj="destino" data-id="' + esc(t.nombre + '|' + d) + '">' + esc(t.nombre) + ' ya no va a ' + d + '</button>' : hist.length ? '<button type="button" class="sm-texto" data-aj="destino" data-id="' + esc(t.nombre + '|' + d) + '">' + esc(t.nombre) + ' vuelve a ir a ' + d + '</button>' : '') +
      '<button type="button" class="sm-texto" data-aj="destino" data-id="' + esc(t.nombre) + '|DIRECTA">' + (sirveDestino(t, 'DIRECTA') ? 'Ya no hace entregas directas' : 'También hace entregas directas') + '</button></div>' : '') + '</div>';
}
function editarTr(nombre, x) {                          // guarda solo lo que cambió; si vuelve a como estaba, ya no hay cambio
  const o = P.transportistas.find(t => t.nombre === nombre); const n = Object.assign({}, AJ.tr[nombre], x); const juego = v => (v || []).slice().sort().join();
  Object.keys(n).forEach(k => { if (k === 'destinos' ? juego(n[k]) === juego(o[k]) : n[k] === o[k]) delete n[k]; });
  if (Object.keys(n).length) AJ.tr[nombre] = n; else delete AJ.tr[nombre];
  Object.assign(AJ, { msj: null, antes: null, correr: false }); pintarConfig();
}
function conectarAjustes() {
  const v = $('vista-config');
  v.querySelectorAll('[data-aj]').forEach(b => b.addEventListener('click', () => {
    const que = b.dataset.aj; const id = b.dataset.id; const t = P.transportistas.find(x => x.nombre === String(id).split('|')[0]); const tv = t && trVisto(t);
    if (que === 'menos') editarTr(id, { tope_dia: tv.tope_dia === null ? 60 : Math.max(0, tv.tope_dia - 1) });
    else if (que === 'mas') { if (tv.tope_dia !== null) editarTr(id, { tope_dia: tv.tope_dia >= 60 ? null : tv.tope_dia + 1 }); }
    else if (que === 'activo') editarTr(id, { activo: !tv.activo });
    else if (que === 'destino') { const d = id.split('|')[1]; editarTr(t.nombre, { destinos: sirveDestino(tv, d) ? tv.destinos.filter(x => x !== d) : tv.destinos.concat([d]) }); }
    else if (que === 'regla') { const n = !reglaVista(id); if (n === reglaGuardada(id)) delete AJ.re[id]; else AJ.re[id] = n; Object.assign(AJ, { msj: null, antes: null, correr: false }); pintarConfig(); }
    else if (que === 'custodio') { if (!tarifaHoy('custodio|' + id)) return abrirTarifa('custodio|' + id); AJ.cus = id === ((custodioHoy() || {}).proveedor || '') ? null : id; Object.assign(AJ, { msj: null, antes: null, correr: false }); pintarConfig(); }
    else if (que === 'tarifa') abrirTarifa(AJ.ab === id ? null : id);
    else if (que === 'cerrar') abrirTarifa(null);
    else if (que === 'moneda') { AJ.f.moneda = AJ.f.moneda === 'USD' ? 'GTQ' : 'USD'; pintarConfig(); }
    else if (que === 'guardar-tarifa') guardarTarifa();
    else if (que === 'agregar') { AJ.agrega = !AJ.agrega; AJ.nuevo = ''; pintarConfig(); if (AJ.agrega) $('aj-nuevo').focus(); }
    else if (que === 'crear') crearTransportista();
    else if (que === 'rol') abrirRol(AJ.ur === id ? null : id);
    else if (que === 'elegir-rol') { AJ.rol = id; pintarConfig(); }
    else if (que === 'guardar-rol') ponerRol(AJ.ur, AJ.rol);
    else if (que === 'quitar-rol') ponerRol(id, null);
  }));
  v.querySelectorAll('[data-tf]').forEach(i => i.addEventListener('input', () => { AJ.f[i.dataset.tf] = i.value; }));
  v.querySelectorAll('.aj-form input').forEach(i => i.addEventListener('keydown', e => { if (e.key === 'Enter') guardarTarifa(); else if (e.key === 'Escape') abrirTarifa(null); }));
  if ($('aj-nuevo')) { $('aj-nuevo').addEventListener('input', e => { AJ.nuevo = e.target.value; }); $('aj-nuevo').addEventListener('keydown', e => { if (e.key === 'Enter') crearTransportista(); }); }
  v.querySelectorAll('[data-regla]').forEach(i => i.addEventListener('input', () => {              // sin volver a pintar: no se pierde lo que se está escribiendo
    const k = i.dataset.regla; if (numeroDe(i.value) === numeroDe(reglaGuardada(k))) delete AJ.re[k]; else AJ.re[k] = i.value;
    i.previousElementSibling.toggleAttribute('hidden', !reglaMala(k)); i.classList.toggle('aj-cambio', k in AJ.re); Object.assign(AJ, { msj: null, antes: null, correr: false }); pintarPieAjustes();
  }));
}
function abrirTarifa(k) {
  const v = k ? tarifaHoy(k) || tarifasDe(k)[0] : null; AJ.ur = null; AJ.ab = k; AJ.f = k ? { monto: '', desde: hoyIso(), fuente: '', moneda: v ? v.moneda : 'GTQ', proveedor: v ? v.proveedor : '', destino: '', transportista: '' } : null; AJ.msj = null; pintarConfig();
  if (k) { const i = document.querySelector('.aj-form input'); if (i) i.focus(); }
}

// ---------------------------------------------------------------- usuarios: permisos propios de Planificación (los de Operación van aparte)
const ROLES_PLAN = [['lector', 'Lector', 'Solo ve', 've el plan, las hojas de ruta y la Bitácora. No cambia nada.'],
  ['operador', 'Operador', 'Trabaja el plan, sin cambiar Ajustes', 'corre el motor, cambia cupos, mueve camiones, confirma y lleva las hojas de ruta. No cambia Ajustes.'],
  ['admin', 'Administrador', 'También cambia Ajustes y usuarios', 'todo lo del operador; además cambia Ajustes y decide quién entra.']];
const nombreRol = r => (ROLES_PLAN.find(x => x[0] === r) || [r, String(r)])[1].toLowerCase();
async function leerUsuarios() { try { AJ.us = await mandar('desp_usuarios', {}); AJ.usMal = ''; } catch (e) { AJ.usMal = Pamex.error(e); } }
async function verUsuarios() { if (!esAdmin()) return; await leerUsuarios(); if (!AJ.ab && !AJ.agrega && !AJ.ocupado) pintarConfig(); }      // no se pierde lo que se está escribiendo
function usuariosHtml() {
  if (!esAdmin()) return '';
  const filas = (AJ.us || []).map(u => {
    const r = ROLES_PLAN.find(x => x[0] === u.rol); const ab = AJ.ur === u.correo; const c = esc(u.correo); const b = (que, txt) => '<button type="button" class="sm-texto" data-aj="' + que + '" data-id="' + c + '" data-foco="aj-' + que + '-' + c + '" aria-label="' + txt + ' a ' + c + '">' + txt + '</button>';
    return '<div class="aj-tr"><div class="aj-costo aj-usuario"><b>' + c + '</b><div class="aj-celda' + (ab ? ' aj-abierta' : '') + '"><button type="button" data-aj="rol" data-id="' + c + '" data-foco="aj-celda-' + c + '" aria-expanded="' + ab + '"' + (u.yo ? ' disabled' : '') + '><span class="' + (r ? '' : 'aj-gris') + '"><b>' + (r ? r[1] : 'Sin rol') + '</b><small>' + (r ? r[2] : 'Todavía no puede entrar') + '</small></span></button></div>' +
      '<span>' + (r ? 'desde el ' + fechaCorta(horaGT(u.desde)) : '') + '</span><div>' + (u.yo ? '<span class="aj-gris">Usted</span>' : r ? b('quitar-rol', 'Quitar acceso') : b('rol', 'Dar rol')) + '</div></div>' + (ab ? formRol(u) : '') + '</div>';
  }).join('');
  return '<section aria-labelledby="aj-t3"><div class="aj-titulo"><h2 id="aj-t3">Usuarios</h2><span>Quién entra a Planificación. Operación lleva sus permisos aparte</span></div><div class="hr-tabla"><div class="aj-cuadro"><div class="aj-costo aj-usuario aj-cab"><span>Correo</span><span>Rol</span><span>Asignado</span><span></span></div>' +
    (filas || '<p class="hr-vacio">' + (AJ.usMal ? 'No se pudo leer la lista. ' + esc(AJ.usMal) : 'Leyendo las cuentas…') + '</p>') + '</div></div></section>';
}
function formRol(u) {
  return '<div class="aj-form"><p><b>Rol de ' + esc(u.correo) + '</b> ' + (u.rol ? 'Vale desde que lo guarde.' : 'Entra a Planificación en cuanto lo guarde.') + '</p><div class="aj-campos"><div class="sm-segmento" role="group" aria-label="Rol">' + ROLES_PLAN.map(([k, n]) => '<button type="button" data-aj="elegir-rol" data-id="' + k + '" data-foco="aj-elegir-' + k + '" aria-pressed="' + (AJ.rol === k) + '">' + n + '</button>').join('') + '</div>' +
    '<button type="button" class="btn" data-aj="guardar-rol"' + (AJ.rol && AJ.rol !== u.rol ? '' : ' disabled') + '>Guardar rol</button><button type="button" class="btn btn-sutil" data-aj="rol" data-id="' + esc(u.correo) + '">Cerrar</button></div>' + ROLES_PLAN.filter(x => x[0] === AJ.rol).map(x => '<p>' + x[1] + ': ' + x[3] + '</p>').join('') + '</div>';
}
function abrirRol(correo) {
  const u = (AJ.us || []).find(x => x.correo === correo); Object.assign(AJ, { ur: correo, rol: u ? u.rol || 'operador' : '', ab: null, f: null, msj: null }); pintarConfig();
}
async function ponerRol(correo, rol) {                   // rol nulo = quitar el acceso
  const antes = ((AJ.us || []).find(x => x.correo === correo) || {}).rol || null; const poner = async r => { await mandar('desp_asignar_rol', { p_email: correo, p_rol: r }); await leerUsuarios(); cargarBitacora(); };
  await hacerEnAjustes('Guardando…', async () => {
    await poner(rol); AJ.ur = null; AJ.correr = false; AJ.antes = () => poner(antes);
    decirAjustes(rol ? correo + (antes ? ' ahora es ' : ' ya entra a Planificación como ') + nombreRol(rol) + '.' : correo + ' ya no entra a Planificación.');
  });
}

// ---------------------------------------------------------------- guardar
async function hacerEnAjustes(txt, hacer) {
  if (AJ.ocupado) return; AJ.ocupado = txt; AJ.msj = null; pintarPieAjustes();
  try { await hacer(); } catch (e) { AJ.msj = { txt: Pamex.error(e), mal: true }; } finally { AJ.ocupado = null; pintarConfig(); }
}
const decirAjustes = (txt, mal) => { AJ.msj = { txt, mal }; pintarPieAjustes(); };
const mandar = async (f, a) => { const { data, error } = await sb.rpc(f, a); if (error) throw error; return data; };
const mandarTr = t => mandar('desp_guardar_transportista', { p_nombre: t.nombre, p_destinos: t.destinos || [], p_tope_dia: t.tope_dia, p_activo: t.activo, p_nota: t.nota || null });
const mandarTarifaActiva = (id, si) => mandar('desp_cambiar_tarifa', { p_id: id, p_activo: si, p_vigente_hasta: null });
async function guardarTarifa() {
  const f = AJ.f; const k = AJ.ab; const n = Number(numeroDe(f.monto)); const [c, d, tr] = k.split('|');
  if (!numeroDe(f.monto) || isNaN(n) || n <= 0) return decirAjustes('Escriba el monto de la tarifa.', true);
  if (!f.desde) return decirAjustes('Ponga desde cuándo vale.', true);
  if (d === '?' && !f.destino.trim()) return decirAjustes('Escriba a qué cliente es la entrega.', true);
  const p = { concepto: c, destino: c !== 'flete' ? '' : d === '?' ? f.destino.trim() : d, transportista: c !== 'flete' ? '' : d === '?' ? f.transportista : tr, proveedor: f.proveedor || '', monto: n, moneda: c === 'tipo_cambio' ? 'GTQ' : f.moneda, vigente_desde: f.desde, vigente_hasta: null, fuente: (f.fuente || '').trim() };
  const quien = quienTarifa(c === 'flete' ? 'flete|' + p.destino.toUpperCase() + '|' + p.transportista : k); const antes = tarifaHoy(k); const primero = DESTINOS.indexOf(d) >= 0 ? ordenFlete(d)[0] : null; const t = P.transportistas.find(x => x.nombre === tr);
  await hacerEnAjustes('Guardando…', async () => {
    const id = await mandar('desp_guardar_tarifa', { p }); const suma = t && DESTINOS.indexOf(d) >= 0 && !sirveDestino(t, d);
    if (suma) await mandarTr(Object.assign({}, t, { destinos: (t.destinos || []).concat([d]) }));
    AJ.ab = null; AJ.f = null; await recargarCatalogos(); AJ.antes = async () => { await mandarTarifaActiva(id, false); if (suma) await mandarTr(t); await recargarCatalogos(); };
    const ahora = primero !== null ? ordenFlete(d)[0] : null; AJ.correr = f.desde <= hoyIso();
    decirAjustes(quien + ': ' + plata(p) + ' desde el ' + fechaCorta(f.desde) + '.' + (f.desde > hoyIso() ? antes ? ' Hasta entonces sigue la de hoy.' : '' : ahora && ahora !== primero ? ' Ahora el motor toma primero a ' + ahora + '.' : ''));
  });
}
async function crearTransportista() {
  const n = AJ.nuevo.trim().toUpperCase(); if (!n) return decirAjustes('Escriba el nombre del transportista.', true); if (P.transportistas.some(t => t.nombre === n)) return decirAjustes(n + ' ya está en la lista.', true);
  await hacerEnAjustes('Guardando…', async () => { await mandarTr({ nombre: n, destinos: ['HUB'], tope_dia: 1, activo: true }); AJ.agrega = false; AJ.nuevo = ''; await recargarCatalogos(); decirAjustes(n + ' agregado con 1 camión por día a HUB. Falta su flete para que el motor sepa en qué orden tomarlo.'); });
}
async function guardarAjustes() {
  const mala = Object.keys(AJ.re).find(reglaMala); if (mala) return decirAjustes(NOMBRE_REGLA[mala] + ': escriba un número entero.', true);
  await hacerEnAjustes('Guardando…', async () => {
    const pasos = []; const cambian = P.transportistas.filter(t => AJ.tr[t.nombre]); const antesTr = cambian.map(t => Object.assign({}, t)); const antesP = P.config ? P.config.parametros : {}; const nota = AJ.motivo.trim() || cambiosAjustes().join('; ').slice(0, 300);
    if (Object.keys(AJ.re).length) {
      const p = Object.assign({}, antesP); Object.entries(AJ.re).forEach(([k, v]) => { p[k] = ES_SWITCH.has(k) ? v : numeroDe(v) === '' ? null : Number(numeroDe(v)); });
      if (p.mudanza_activa !== true && p.prioridades_max > (p.plataformas_default || 20)) p.plataformas_default = p.prioridades_max;            // sin mudanza, la meta del día es la menor de las dos
      await mandar('desp_guardar_config', { p_parametros: p, p_nota: nota }); pasos.push(() => mandar('desp_guardar_config', { p_parametros: antesP, p_nota: 'Se deshizo: ' + nota }));
    }
    for (const t of cambian) await mandarTr(trVisto(t));
    if (antesTr.length) pasos.push(async () => { for (const t of antesTr) await mandarTr(t); });
    if (AJ.cus) {                                        // uno solo por camión: el elegido queda activo y los demás vigentes, apagados
      const xs = P.tarifas.filter(t => t.concepto === 'custodio' && t.activo && (!t.vigente_hasta || t.vigente_hasta >= hoyIso()) && (t.proveedor || '') !== AJ.cus);
      for (const t of xs) await mandarTarifaActiva(t.id, false); pasos.push(async () => { for (const t of xs) await mandarTarifaActiva(t.id, true); });
    }
    limpiarAjustes(); await cargarSemana(); AJ.correr = true; AJ.antes = async () => { for (const f of pasos) await f(); await cargarSemana(); };
    decirAjustes('Ajustes guardados. ' + (window.PAMEX_LOCAL && !P.retenido ? 'El motor vuelve a armar el plan solo.' : 'Valen desde la próxima corrida del motor.'));
  });
}
async function recargarCatalogos() {
  const [trf, trs] = await Promise.all([sb.from('desp_tarifa').select('*').order('concepto').order('vigente_desde', { ascending: false }), sb.from('desp_transportista').select('*').order('nombre')]);
  if (trf.error || trs.error) throw trf.error || trs.error;
  P.tarifas = trf.data; P.transportistas = trs.data; pintarConfig(); cargarBitacora();
}
function pintarPieAjustes() {
  const pie = $('aj-pie'); if (!pie) return; const cam = cambiosAjustes(); const b = (que, txt, cl) => '<button type="button" class="btn ' + (cl || '') + '" data-pa="' + que + '" data-foco="pa-' + que + '">' + txt + '</button>';
  const c = P.config; const txt = AJ.ocupado || (AJ.msj ? AJ.msj.txt : cam.length ? cam[0] + (cam.length > 1 ? ', y ' + (cam.length - 1) + (cam.length === 2 ? ' cambio más.' : ' cambios más.') : '.') : !esAdmin() ? 'Solo el administrador puede cambiar los ajustes.' : c ? 'Reglas versión ' + c.id + ', guardadas el ' + fechaCorta(horaGT(c.creado_en)) + '. Cada plan recuerda con cuáles se hizo.' : 'Todavía no hay reglas guardadas.');
  pie.classList.toggle('sm-activo', cam.length > 0);
  const poner = '<span role="status" class="' + (AJ.msj && AJ.msj.mal ? 'sm-rojo' : '') + '">' + esc(txt) + '</span>'; const n = cam.length > 0;
  if (n && pie.dataset.n === '1' && !AJ.ocupado) { pie.querySelector('[role=status]').outerHTML = poner; return; }          // no se pierde el motivo que se está escribiendo
  pie.dataset.n = n && !AJ.ocupado ? '1' : '';
  pie.innerHTML = poner + '<span class="sm-acciones">' + (AJ.ocupado ? '' : (n ? '<input type="text" id="aj-motivo" maxlength="200" placeholder="Motivo (opcional)" aria-label="Motivo del cambio" value="' + esc(AJ.motivo) + '">' : '') + (n || AJ.antes ? b('deshacer', 'Deshacer') : '') +
    (n ? b('guardar', 'Guardar ajustes', 'btn-primario') : AJ.correr && (!window.PAMEX_LOCAL || P.retenido) ? b('correr', 'Ir a correr el motor', 'btn-primario') : '')) + '</span>';
  if ($('aj-motivo')) $('aj-motivo').addEventListener('input', e => { AJ.motivo = e.target.value; });
  pie.querySelectorAll('[data-pa]').forEach(x => x.addEventListener('click', () => {
    if (x.dataset.pa === 'guardar') guardarAjustes();
    else if (x.dataset.pa === 'correr') { AJ.correr = false; cambiarVista('plan'); }
    else if (hayAjustes()) { Object.assign(AJ, { tr: {}, re: {}, cus: null, motivo: '', msj: null }); pintarConfig(); }
    else { const f = AJ.antes; AJ.antes = null; AJ.correr = false; hacerEnAjustes('Deshaciendo…', async () => { await f(); decirAjustes('Quedó como estaba.'); }); }
  }));
}

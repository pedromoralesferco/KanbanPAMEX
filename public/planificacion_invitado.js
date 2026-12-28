// Planificación · lo que ve quien abre el enlace compartido: el plan confirmado de la semana y en qué va cada camión, nada más.
// Solo corre con window.PAMEX_INVITADO (tools/local/compartir.py), que además no deja salir ningún otro dato. Se carga antes de planificacion.js.
'use strict';

const INV = { q: '', sel: null, dia: null, tar: false, abiertos: new Set(), cerrados: new Set(), hora: '', cams: [], hojas: [], error: false };

async function iniciarInvitado() {
  const flecha = (id, dice, d) => '<button type="button" id="' + id + '" class="sm-equis" aria-label="' + dice + '"><svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="' + d + '"/></svg></button>';
  document.querySelectorAll('dialog').forEach(d => d.remove());
  document.querySelector('header').innerHTML = '<b class="marca-mini">PAMEX</b><span id="inv-hora"></span>';
  document.querySelector('main').innerHTML = '<div class="sm-cuerpo"><section class="sm-plan" aria-label="Plan de la semana"><div class="sm-cabeza">' + flecha('sem-antes', 'Semana anterior', 'M11 4 6 9l5 5') + '<h1 id="sem-nombre">Semana</h1><span id="dias-semana"></span>' + flecha('sem-despues', 'Semana siguiente', 'm7 4 5 5-5 5') +
    '<input type="search" id="inv-buscar" placeholder="Factura, marca o transportista" aria-label="Buscar un camión"></div><p id="inv-hallados" role="status" hidden></p><div id="inv-semana"></div></section><aside id="inv-panel" class="sm-panel" aria-label="Detalle del camión" hidden></aside></div>';
  document.body.classList.add('invitado'); document.body.dataset.vista = 'plan';
  $('inv-buscar').addEventListener('input', e => { INV.q = e.target.value; INV.sel = null; pintarInvitado(); });
  $('sem-antes').addEventListener('click', () => pasarInvitado(-1)); $('sem-despues').addEventListener('click', () => pasarInvitado(1));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && INV.sel) { INV.sel = null; pintarInvitado(); } });
  await cargarInvitado(semanaActual());
  setInterval(refrescarInvitado, (window.PAMEX_CONFIG.refrescoSegundos || 10) * 1000);
}
function pasarInvitado(n) { const d = new Date(P.dias[0] + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + 7 * n); Object.assign(INV, { sel: null, dia: null, tar: false, abiertos: new Set(), cerrados: new Set() }); return cargarInvitado(semanaIso(d)); }
const leido = () => { INV.error = false; const d = new Date(); INV.hora = d.getHours() + ':' + String(d.getMinutes()).padStart(2, '0'); pintarHoraInvitado(); };
function pintarHoraInvitado() { $('inv-hora').textContent = 'Solo consulta · ' + (INV.error ? 'Sin conexión' + (INV.hora ? ', datos de las ' + INV.hora : '') : 'Actualizado ' + INV.hora); }
async function refrescarInvitado() {
  if (document.hidden || P.leyendo) return;
  try {
    const { data, error } = await sb.from('desp_evento').select('id').order('id', { ascending: false }).limit(1); if (error) throw error;
    if (data.length && data[0].id !== P.evento) await cargarInvitado(P.semana.replace('-S', '-W')); else leido();
  } catch (e) { INV.error = true; pintarHoraInvitado(); }
}
async function cargarInvitado(semana) {
  P.semana = semana.replace('-W', '-S'); P.dias = diasDeSemana(semana); P.leyendo = true; pintarCabezaSemana();
  try {
    const [ev, cup, cfg, pl] = await Promise.all([sb.from('desp_evento').select('id').order('id', { ascending: false }).limit(1), sb.from('desp_cupo').select('*').gte('fecha', P.dias[0]).lte('fecha', P.dias[5]),
      sb.from('desp_config').select('*').order('id', { ascending: false }).limit(1), sb.from('desp_plan').select('*').eq('semana', P.semana).eq('estado', 'confirmado').order('version', { ascending: false }).limit(1)]);
    for (const r of [ev, cup, cfg, pl]) if (r.error) throw r.error;
    P.cupos = {}; cup.data.forEach(c => { P.cupos[c.fecha] = c; }); P.config = cfg.data[0] || null; P.planes = pl.data; P.plan = pl.data[0] || null;
    P.filas = P.plan ? (await todo(() => sb.from('desp_plan_tarima').select('datos').eq('plan_id', P.plan.id))).map(r => r.datos) : [];
    await cargarSalidas(); await cargarPrioridad(); await cargarLotes();
    const hojas = hojasDeLaSemana(); const de = new Map(hojas.filter(h => h.camion).map(h => [h.k, h])); INV.hojas = hojas;
    const cams = camionesDe(P.filas); INV.cams = [];
    agrupar(cams, c => c.fecha + '|' + c.destino).forEach(cs => ordenarCelda(cs).forEach((c, i) => { const h = de.get(claveCam(c)); INV.cams.push({ c, k: claveCam(c), fecha: c.fecha, destino: c.destino, lugar: i + 1, hoja: h || null, paso: h ? h.paso : 0, marcas: [...c.marcas].join(' + ') }); }));
    INV.cams.sort((a, b) => a.fecha.localeCompare(b.fecha) || ordenDestino(a.destino, b.destino) || a.lugar - b.lugar);
    P.evento = ev.data.length ? ev.data[0].id : 0; leido();
  } catch (e) { INV.error = true; pintarHoraInvitado(); }
  finally { P.leyendo = false; }
  if (INV.sel && !INV.cams.some(x => x.k === INV.sel)) INV.sel = null;
  pintarInvitado();
}

// ---------------------------------------------------------------- pantalla
const quienInv = x => x.c.transportista || 'Transportista por asignar';
const facturasInv = x => x.hoja ? x.hoja.fs.map(f => f.factura) : [];
const pasaInv = (x, q) => !q || [x.marcas, quienInv(x), x.destino + ' ' + x.lugar, ...facturasInv(x), ...(x.hoja ? x.hoja.anul.map(f => f.factura) : [])].join(' ').toUpperCase().includes(q);
function tarjetaInv(x, op, conDestino) {
  return '<div class="sm-tarjeta' + (INV.sel === x.k ? ' sm-elegida' : '') + '"' + (op ? '' : ' style="opacity:.28"') + '><div class="sm-tarjeta-fila"><button type="button" class="sm-ver" data-ver="' + esc(x.k) + '" aria-pressed="' + (INV.sel === x.k) + '" title="' + esc(x.marcas) + '"><b class="sm-n">' + x.lugar + '</b><span class="sm-dato"><span class="sm-marcas">' + esc(x.marcas) + '</span><span class="sm-sub"><span>' +
    esc((conDestino ? x.destino + ' · ' : '') + quienInv(x)) + ' · ' + x.c.tarimas.length + ' tar.</span>' + pildora(x.paso) + '</span></span></button></div></div>';
}
function detalleInv(x) {
  const h = x.hoja; const max = PESO_MAX(); const fs = facturasInv(x); const f1 = h && h.fs.length ? h.fs : []; const menor = xs => xs.filter(Boolean).sort()[0]; const mayor = xs => xs.filter(Boolean).sort().pop();
  const sal = f1.map(f => f.v).filter(v => v && v.salio_el); const ult = sal.sort((a, b) => a.salio_el.localeCompare(b.salio_el))[sal.length - 1]; const an = h ? h.anul.map(f => f.factura) : [];
  const pasos = [[1, 'VOBO pedido', h && h.vobo && h.vobo.enviado_en ? cuandoCorto(h.vobo.enviado_en) : ''],
    [2, fs.length ? (fs.length > 1 ? 'Facturas ' : 'Factura ') + lista(fs) : 'Factura', mayor(f1.map(f => f.recibido)) ? cuandoCorto(mayor(f1.map(f => f.recibido))) : '', an.length ? 'Reemplaza a la ' + lista(an) + (an.length > 1 ? ', anuladas' : ', anulada') : ''],
    [3, 'En el predio', menor(f1.map(f => f.v && f.v.primera_vez)) ? cuandoCorto(menor(f1.map(f => f.v && f.v.primera_vez))) : ''],
    [4, 'Salió de México', ult ? cortoDia(ult.salio_el).toLowerCase() + (ult.hora_despacho ? ', ' + ult.hora_despacho : '') : ''],
    [5, 'Entregada', mayor(f1.map(f => f.v && f.v.entregado)) ? cortoDia(mayor(f1.map(f => f.v && f.v.entregado))).toLowerCase() : '']];
  return '<div class="sm-peso"><div><span>' + cuantos(x.c.tarimas.length, 'tarima', 'tarimas') + '</span><span>' + num(x.c.kg) + ' de ' + num(max) + ' kg</span></div><div class="sm-barra sm-gruesa"><i class="sm-verde" style="width:' + Math.min(100, x.c.kg / max * 100) + '%"></i></div></div>' +
    '<ol class="inv-pasos">' + pasos.map(([n, t, c, nota]) => '<li class="' + (x.paso >= n ? 'inv-ya' : '') + (x.paso === n ? ' inv-va' : '') + '"><i></i><span>' + esc(t) + (nota ? '<small>' + esc(nota) + '</small>' : '') + '</span><em>' + (x.paso >= n ? esc(c) : '') + '</em></li>').join('') + '</ol>' +
    '<div class="sm-filas"><button type="button" data-tar aria-expanded="' + INV.tar + '">' + (INV.tar ? 'Ocultar tarimas' : 'Ver tarimas') + '</button>' + (INV.tar ? tarimasPorArticulo(x.c.tarimas) : '') + '</div>';
}
function pintarInvitado() {
  const caja = $('inv-semana'); const q = INV.q.trim().toUpperCase(); const hallo = INV.cams.filter(x => pasaInv(x, q)); const hoy = hoyIso(); const x0 = caja.scrollLeft; const act = document.activeElement; const foco = act && act.dataset && act.dataset.ver;
  const aviso = $('inv-hallados'); aviso.hidden = !q;
  if (q) {                                               // una factura que salió en un camión que no estaba en el plan también se encuentra
    const otros = INV.hojas.filter(h => h.fuera && h.fs.some(f => String(f.factura).includes(q)));
    aviso.textContent = hallo.length ? cuantos(hallo.length, 'camión coincide', 'camiones coinciden') + ' en la semana.' : otros.length ? 'La factura ' + otros[0].fs.find(f => String(f.factura).includes(q)).factura + ' va en un camión fuera del plan: ' + otros[0].transportista + ' a ' + otros[0].destino + ', ' + enTexto(otros[0].fecha) + '. ' + PASOS[otros[0].paso] + '.' : 'Ningún camión coincide con «' + INV.q.trim() + '».';
  }
  if (!INV.dia || P.dias.indexOf(INV.dia) < 0) INV.dia = P.dias.indexOf(hoy) >= 0 ? hoy : (INV.cams[0] || { fecha: P.dias[0] }).fecha;
  const el = INV.cams.find(x => x.k === INV.sel); const panel = $('inv-panel');
  panel.hidden = !el; panel.innerHTML = el ? '<div class="sm-fijo"><div class="sm-panel-cab"><h2>' + esc(el.destino + ' ' + el.lugar) + '</h2><button type="button" class="sm-equis" data-cerrar aria-label="Cerrar">' + EQUIS + '</button></div><div class="sm-quien"><b>' + esc(el.marcas) + '</b><span>' + nombreDia(el.fecha) + '</span><span>' + esc(quienInv(el)) + '</span></div>' + detalleInv(el) + '</div>' : '';
  if (!P.plan) { caja.innerHTML = '<p class="hr-vacio">' + (INV.error ? 'No se pudo leer el plan. Se vuelve a intentar solo.' : 'El plan de la ' + enSemana() + ' todavía no está confirmado. Aparece aquí en cuanto lo confirmen.') + '</p>'; return; }
  const de = (f, d) => INV.cams.filter(x => x.fecha === f && (!d || x.destino === d)); const destinos = [...new Set([...DESTINOS, ...INV.cams.map(x => x.destino)])].sort(ordenDestino);
  const cupo0 = f => !de(f).length && P.cupos[f] && Number(P.cupos[f].plataformas) === 0; const salieron = f => de(f).length && de(f).every(x => x.paso >= 4);
  const plegado = f => q ? !hallo.some(x => x.fecha === f) : INV.abiertos.has(f) ? false : INV.cerrados.has(f) || cupo0(f) || f < hoy && P.dias.some(g => g >= hoy && de(g).length);
  const nota = f => f === hoy ? 'Hoy' : cupo0(f) ? P.cupos[f].causa || 'Sin salidas' : !de(f).length ? 'Nada' : salieron(f) ? cuantos(de(f).length, 'salió', 'salieron') : cuantos(de(f).length, 'camión', 'camiones');
  const cols = 'grid-template-columns:56px ' + P.dias.map(f => plegado(f) ? '86px' : 'minmax(0,1fr)').join(' ');
  const ancho = '<div class="inv-ancho sm-grilla"><div class="sm-cuadro"><div class="sm-linea sm-dias" style="' + cols + '"><div></div>' + P.dias.map(f => '<div class="sm-dia' + (f === hoy ? ' sm-hoy' : '') + (cupo0(f) ? ' sm-feriado' : '') + '"><button type="button" class="sm-abrir" data-dia="' + f + '"' + (de(f).length && !q && f < hoy ? ' aria-expanded="' + !plegado(f) + '"' : ' disabled') + '><b>' + (plegado(f) ? cortoDia(f) : nombreDia(f)) + '</b><span class="' + (salieron(f) ? 'sm-verde' : '') + '">' + esc(nota(f)) + '</span></button></div>').join('') + '</div>' +
    destinos.map(d => '<div class="sm-linea" style="' + cols + '"><div class="sm-destino">' + esc(d) + '</div>' + P.dias.map(f => plegado(f) ? '<div class="sm-celda sm-plegada' + (cupo0(f) ? ' sm-feriado' : '') + '">' + (de(f, d).length || '') + '</div>' : '<div class="sm-celda' + (f === hoy ? ' sm-hoy' : '') + '">' + de(f, d).map(x => tarjetaInv(x, hallo.includes(x))).join('') + '</div>').join('') + '</div>').join('') + '</div></div>';
  const ver = q ? hallo : de(INV.dia); const grupos = agrupar(ver, x => q ? x.fecha : x.destino);
  const angosto = '<div class="inv-angosto">' + (q ? '' : '<div class="inv-dias" role="group" aria-label="Día">' + P.dias.map(f => '<button type="button" data-un-dia="' + f + '" aria-pressed="' + (INV.dia === f) + '" aria-label="' + nombreDia(f) + '" class="' + (cupo0(f) ? 'inv-feriado' : '') + '"><span>' + (f === hoy ? 'Hoy' : cortoDia(f).slice(0, 3)) + '</span><b>' + Number(f.slice(8)) + '</b></button>').join('') + '</div>') +
    [...grupos].map(([g, xs]) => '<h2>' + esc(q ? nombreDia(g) : g) + '</h2>' + xs.map(x => tarjetaInv(x, true, !!q) + (INV.sel === x.k ? '<div class="inv-detalle">' + detalleInv(x) + '</div>' : '')).join('')).join('') + (!ver.length && !q ? '<p class="hr-vacio">' + (cupo0(INV.dia) ? esc(P.cupos[INV.dia].causa || 'Sin cupo') + ': no salen camiones.' : 'Ese día no hay camiones en el plan.') + '</p>' : '') + '</div>';
  caja.innerHTML = ancho + angosto; caja.scrollLeft = x0;
  const al = (s, f) => document.querySelectorAll('main ' + s).forEach(b => b.addEventListener('click', () => { f(b); pintarInvitado(); }));
  al('[data-ver]', b => { INV.sel = INV.sel === b.dataset.ver ? null : b.dataset.ver; INV.tar = false; }); al('[data-cerrar]', () => { INV.sel = null; }); al('[data-tar]', () => { INV.tar = !INV.tar; });
  al('[data-dia]', b => { const f = b.dataset.dia; const [quita, pone] = plegado(f) ? [INV.cerrados, INV.abiertos] : [INV.abiertos, INV.cerrados]; quita.delete(f); pone.add(f); INV.sel = null; });
  al('[data-un-dia]', b => { INV.dia = b.dataset.unDia; INV.sel = null; });
  if (foco && document.activeElement === document.body) { const e = [...caja.querySelectorAll('[data-ver]')].find(y => y.dataset.ver === foco && y.offsetParent); if (e) e.focus({ preventScroll: true }); }
}

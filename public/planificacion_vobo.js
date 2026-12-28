// Planificación · VOBO para facturación: enseña el correo y el armado de una hoja de ruta antes de pedirlo. Desde aquí se descarga el
// Excel o se abre el correo ya escrito; nada se envía solo. En la computadora que tiene el Outlook de Importaciones el borrador se abre
// con el Excel adjunto; en las demás, el Excel se descarga y se adjunta a mano. Se carga antes de planificacion_hojas.js.
'use strict';

const conOutlook = () => !!(window.PAMEX_LOCAL && P.local && P.local.outlook);
async function pedirAlServidor(ruta, h) {
  const s = (await sb.auth.getSession()).data.session;
  const r = await fetch(ruta, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pamex': '1', 'Authorization': 'Bearer ' + (s ? s.access_token : '') },
    body: JSON.stringify({ plan_id: P.plan.id, fecha: h.fecha, destino: h.destino, transportista: h.transportista }) });
  const j = await r.json().catch(() => ({})); if (!r.ok) throw new Error(j.error || 'No se pudo preparar el VOBO.');
  return j;
}

async function verVobo(h) {
  if (HR.ocupado) return; HR.ocupado = 'Preparando el correo y el Excel…'; pintarHojasRuta(); let v = null, mal = null;
  try { v = await pedirAlServidor('/api/vobo', h.grupo); } catch (e) { mal = Pamex.error(e); }
  HR.ocupado = null; HR.fase = null; avisarHojas(mal, true); if (!v) return;
  const ya = h.vobo && h.vobo.enviado_en; const ls = v.camiones.flatMap(c => c.lineas); const falta = ls.filter(l => !l.ov || !l.ofc).length;
  const avisos = v.avisos.filter(a => !a.startsWith('Faltan ')).concat(ya ? ['Este VOBO ya se pidió el ' + cuandoCorto(ya) + '.'] : [], falta ? ['Hay ' + cuantos(falta, 'línea', 'líneas') + ' sin OV u OFC. Se completan en Entradas.'] : []);
  const quien = conOutlook() ? 'Se copian del último VOBO al abrirlo en Outlook.' : 'No hay un VOBO anterior de ' + h.transportista + ' a ' + h.destino + ' de donde copiarlos. Agréguelos en el correo.';
  const dato = (n, x) => '<div><dt>' + n + '</dt><dd>' + x + '</dd></div>'; const hay = v.para.length + v.cc.length > 0;
  $('vobo-titulo').textContent = v.asunto;
  $('vobo-sub').textContent = cuantos(v.camiones.length, 'camión', 'camiones') + ' · ' + cuantos(v.tarimas, 'tarima', 'tarimas') + ' · ' + num(v.camiones.reduce((a, c) => a + c.kg, 0)) + ' kg';
  $('vobo-cuerpo').innerHTML = (avisos.length ? '<ul class="vb-avisos">' + avisos.map(a => '<li>' + triangulo(true, 15) + '<span>' + esc(a) + '</span></li>').join('') + '</ul>' : '') +
    '<div class="vb-dos"><section><h3>Correo</h3><dl>' + (hay ? dato('Para', esc(v.para.join('; ') || '—')) + dato('CC', esc(v.cc.join('; ') || '—')) : dato('Para', esc(quien))) + dato('Asunto', esc(v.asunto)) + '</dl><pre>' + esc(v.texto) + '</pre></section>' +
    '<section><h3>Excel: ' + esc(v.archivo) + '</h3>' + v.camiones.map(c => '<div class="vb-camion"><h4>Camión ' + c.camion + ' <span>' + cuantos(c.tarimas, 'tarima', 'tarimas') + ' · ' + num(c.kg) + ' kg</span></h4><div class="tabla-envoltura"><table class="tabla"><thead><tr><th>Marca</th><th>Producto</th><th>Tarimas</th><th>Cajas</th><th>OV</th><th>OFC</th></tr></thead><tbody>' +
      c.lineas.map(l => '<tr><td>' + esc(l.marca) + '</td><td>' + esc(l.codigo) + ' <small>' + esc(l.descripcion) + '</small></td><td class="n">' + num(l.tarimas) + '</td><td class="n">' + num(l.cajas) + '</td>' + [['OV', l.ov], ['OFC', l.ofc]].map(([n, x]) => '<td>' + (x ? esc(x) : triangulo(true, 15) + ' <span class="sm-rojo">Falta ' + n + '</span>') + '</td>').join('') + '</tr>').join('') +
      '</tbody></table></div></div>').join('') + '</section></div>';
  $('vobo-nota').textContent = conOutlook() ? 'Se abre en Outlook con el Excel adjunto. Usted lo revisa y lo envía.' : 'El Excel se descarga y el correo se abre ya escrito. Adjunte el Excel y envíelo desde el buzón de Importaciones.';
  $('vobo-excel').onclick = () => bajarExcel(v);
  $('vobo-correo').onclick = () => abrirCorreo(h, v);
  $('dlg-vobo').showModal(); $('dlg-vobo').scrollTop = 0;
}

function bajarExcel(v) {
  const datos = Uint8Array.from(atob(v.excel), c => c.charCodeAt(0)); const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([datos], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }));
  a.download = v.archivo; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
const MAX_ENLACE = 1900;                                   // Windows corta los enlaces de correo cerca de los 2,000 caracteres
function enlaceCorreo(v) {
  const arma = (para, cc) => 'mailto:' + para.map(encodeURIComponent).join(';') + '?' + (cc.length ? 'cc=' + cc.map(encodeURIComponent).join(';') + '&' : '') + 'subject=' + encodeURIComponent(v.asunto) + '&body=' + encodeURIComponent(v.texto.replace(/\n/g, '\r\n'));
  const todo = arma(v.para, v.cc); return todo.length <= MAX_ENLACE ? { url: todo } : { url: arma([], []), corto: true };
}
function abrirCorreo(h, v) {
  $('dlg-vobo').close();
  if (conOutlook()) return hacerEnHojas('Abriendo Outlook…', async () => {
    const j = await pedirAlServidor('/dev/vobo', h.grupo); await cargarLotes();
    return { txt: 'Borrador abierto en Outlook con ' + cuantos(j.destinatarios, 'destinatario', 'destinatarios') + '. Al enviarlo, la hoja cambia sola.' + (j.avisos.length ? ' ' + j.avisos.join(' ') : ''), mal: j.avisos.length > 0 };
  });
  bajarExcel(v); const e = enlaceCorreo(v); const a = document.createElement('a'); a.href = e.url; document.body.appendChild(a); a.click(); a.remove();
  return hacerEnHojas('Abriendo el correo…', async () => {
    const { error } = await sb.rpc('desp_vobo_borrador', { p_fecha: h.fecha, p_transportista: h.transportista, p_destino: h.destino, p_plan_id: P.plan.id, p_camiones: v.camiones.map(c => c.cuadro), p_tarimas: v.tarimas, p_asunto: v.asunto, p_archivo: v.archivo });
    if (error) throw error; await cargarLotes();
    return { txt: 'Correo abierto. Adjunte «' + v.archivo + '», que se acaba de descargar, y envíelo. La hoja cambia sola cuando salga.' + (e.corto ? ' Son muchos destinatarios para el enlace: cópielos de la vista previa.' : ''), mal: !!e.corto };
  });
}

// Planificación · novedades: la pantalla se actualiza sola cuando alguien (o el motor automático) cambia algo, y en esta
// computadora muestra qué llegó por la carpeta y el buzón. Se carga antes de planificacion.js (usa P, $, esc y sb cuando ya existen).
'use strict';

// Si hay un diálogo abierto o alguien está escribiendo, se espera para no borrar lo que se está capturando.
async function revisarNovedades() {
  if (document.hidden || !P.semana || P.leyendo) return;
  const { data, error } = await sb.from('desp_evento').select('id').order('id', { ascending: false }).limit(1);
  if (!error && data.length && P.evento !== null && data[0].id !== P.evento) P.novedad = true;
  if (window.PAMEX_LOCAL) await pintarLocal();
  const escribiendo = document.activeElement && /^(INPUT|SELECT|TEXTAREA)$/.test(document.activeElement.tagName);
  if (!P.novedad || document.querySelector('dialog[open]') || semanaOcupada() || hojasOcupada() || entradasOcupada() || ajustesOcupado() || escribiendo) return;
  P.novedad = false;
  await cargarSemana();
}

async function pintarLocal() {                         // solo en esta computadora (tools/dev_server.py --local): cómo van el buzón, la carpeta y el motor
  let e; try { e = await (await fetch('/dev/local')).json(); } catch (x) { return; }
  const s = e.semanas[P.semana]; const ret = !!(s && s.retenido); const huella = JSON.stringify(e); const cambio = P.huellaLocal !== huella;
  P.local = e; P.huellaLocal = huella;
  if (P.retenido !== ret) { P.retenido = ret; pintarPie(); }
  if (cambio && !EN.leyendo) { pintarBuzon(); if (!EN.msj) pintarPieEntradas(); }
}

function iniciarNovedades() {
  setInterval(() => revisarNovedades().catch(() => {}), window.PAMEX_LOCAL ? 4000 : (window.PAMEX_CONFIG.refrescoSegundos || 60) * 1000);
}

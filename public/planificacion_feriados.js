// Planificación · feriados del año: si faltan, se avisa cada vez que se abre la página y se cargan ahí mismo, tocando los días en
// un calendario. Un feriado es un cupo 0 con la causa FERIADO_ANIO; la del botón «Es feriado» de Semana es otra («Feriado»), para
// que un día suelto no cuente como el año ya cargado. Se carga antes de planificacion.js (usa P, $, esc y sb cuando ya existen).
'use strict';

const FERIADO_ANIO = 'Feriado oficial';
const DIAS_ANTES = 31;                                     // se avisa desde diciembre: el motor planifica tres semanas adelante
const MES_LARGO = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const FE = { anio: null, hoy: null, dias: new Set(), antes: new Set(), ocupado: false };

const causaCupo = f => { const c = (P.cupos[f] || {}).causa; return c === FERIADO_ANIO ? 'Feriado' : c; };       // la columna plegada es angosta

async function revisarFeriados(hoy) {
  if (!escribe()) return;                                  // solo se le avisa a quien puede cargarlos
  FE.hoy = hoy || hoyIso(); const d = new Date(FE.hoy + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + DIAS_ANTES); FE.anio = d.getUTCFullYear();
  const { data, error } = await sb.from('desp_cupo').select('fecha,causa').gte('fecha', FE.anio + '-01-01').lte('fecha', FE.anio + '-12-31').eq('plataformas', 0);
  if (error) throw error;
  if (data.some(c => c.causa === FERIADO_ANIO) || document.querySelector('dialog[open]')) return;
  FE.antes = new Set(data.filter(c => /^feriado/i.test(c.causa || '')).map(c => c.fecha)); FE.dias = new Set(FE.antes);
  pintarAvisoFeriados(); $('dlg-feriados').showModal(); $('fe-cargar').focus();
}

function pintarAvisoFeriados() {
  $('dlg-feriados').classList.remove('fe-ancho');
  $('fe-caja').innerHTML = '<div class="fe-aviso">' + triangulo(false, 34) + '<div><h2 id="fe-titulo">Faltan los feriados de ' + FE.anio + '</h2>' +
    '<p>Mientras no se carguen, el motor trata esos días como normales y les pone camiones.</p><p class="fe-nota">Este aviso sale cada vez que se abre Planificación, hasta que se carguen.</p></div></div>' +
    '<footer class="fe-pie"><span></span><span class="sm-acciones"><button type="button" class="btn" id="fe-luego">Ahora no</button><button type="button" class="btn btn-primario" id="fe-cargar">Cargar feriados</button></span></footer>';
  $('fe-luego').onclick = () => $('dlg-feriados').close();
  $('fe-cargar').onclick = () => { $('dlg-feriados').classList.add('fe-ancho'); pintarCalendario(); };
}

function mesFeriados(m) {
  const dos = n => String(n).padStart(2, '0'); const uno = new Date(Date.UTC(FE.anio, m, 1, 12)); const largo = new Date(Date.UTC(FE.anio, m + 1, 0, 12)).getUTCDate();
  let h = '<section><h3>' + MES_LARGO[m] + '</h3><div class="fe-mes">' + ['L', 'M', 'X', 'J', 'V', 'S', 'D'].map(x => '<span>' + x + '</span>').join('') + '<i></i>'.repeat((uno.getUTCDay() + 6) % 7);
  for (let n = 1; n <= largo; n++) {
    const f = FE.anio + '-' + dos(m + 1) + '-' + dos(n); const no = new Date(f + 'T12:00:00Z').getUTCDay() === 0 || f < FE.hoy;       // los domingos no se despacha
    h += '<button type="button" data-fe="' + f + '" aria-pressed="' + FE.dias.has(f) + '" aria-label="' + esc(enTexto(f) + ' de ' + MES_LARGO[m].toLowerCase()) + '"' + (no ? ' disabled' : '') + '>' + n + '</button>';
  }
  return h + '</div></section>';
}
function pintarCalendario() {
  $('fe-caja').innerHTML = '<div class="detalle-cabeza"><div><h2 id="fe-titulo">Feriados de ' + FE.anio + '</h2><div class="det-sub">Toque los días en que no se carga en Hidalgo. Otro toque lo quita.</div></div></div>' +
    '<div class="fe-meses">' + MES_LARGO.map((x, m) => mesFeriados(m)).join('') + '</div>' +
    '<footer class="fe-pie"><span id="fe-lista" aria-live="polite"></span><span class="sm-acciones"><button type="button" class="btn" id="fe-luego">Cancelar</button><button type="button" class="btn btn-primario" id="fe-guardar"></button></span></footer>';
  $('fe-caja').querySelectorAll('[data-fe]').forEach(b => b.addEventListener('click', () => {
    const f = b.dataset.fe; if (!FE.dias.delete(f)) FE.dias.add(f);
    b.setAttribute('aria-pressed', FE.dias.has(f)); pintarElegidos();
  }));
  $('fe-luego').onclick = () => $('dlg-feriados').close(); $('fe-guardar').onclick = guardarFeriados;
  pintarElegidos();
}
function pintarElegidos(error) {
  const fs = [...FE.dias].sort(); const l = $('fe-lista'); l.classList.toggle('fe-mal', !!error);
  l.textContent = error || (fs.length ? fs.map(f => cortoDia(f).toLowerCase() + ' ' + MES_CORTO[Number(f.slice(5, 7)) - 1]).join(', ') : 'Todavía no hay días marcados.');
  $('fe-guardar').textContent = FE.ocupado ? 'Guardando…' : fs.length ? 'Guardar ' + cuantos(fs.length, 'feriado', 'feriados') : 'Guardar';
  $('fe-guardar').disabled = FE.ocupado || !fs.length;
}

async function guardarFeriados() {
  if (FE.ocupado || !FE.dias.size) return;
  FE.ocupado = true; pintarElegidos();
  try {
    const filas = [...FE.dias].sort().map(f => ({ fecha: f, plataformas: 0, causa: FERIADO_ANIO })).concat([...FE.antes].filter(f => !FE.dias.has(f)).map(f => ({ fecha: f, plataformas: null, causa: null })));
    const { error } = await sb.rpc('desp_guardar_cupos', { p_filas: filas }); if (error) throw error;
    FE.ocupado = false; $('dlg-feriados').close(); await cargarSemana();
    decir(cuantos(FE.dias.size, 'feriado', 'feriados') + ' de ' + FE.anio + (FE.dias.size === 1 ? ' guardado.' : ' guardados.') + ' El motor los deja libres cuando arma el plan.', 'ok');
  } catch (e) { FE.ocupado = false; pintarElegidos(Pamex.error(e)); }
}

// Ventana «Compartir» de la versión local (la agrega tools/dev_server.py; no se publica). Prende o apaga tools/local/compartir.py.
'use strict';
(function () {
  const css = document.createElement('style');
  css.textContent = '#comp-caja{position:fixed;z-index:20;width:360px;max-width:calc(100vw - 24px);max-height:calc(100vh - 70px);overflow:auto;box-sizing:border-box;padding:8px 18px 16px;background:#FFFFFF;color:#101820;border:1px solid #101820;box-shadow:0 8px 24px rgba(16,24,32,.18);font-size:15px}' +
    '#comp-fondo{position:fixed;inset:0;z-index:19;background:rgba(16,24,32,.18)}#comp-caja[hidden],#comp-fondo[hidden]{display:none}#comp-caja h2{margin:0;font-size:20px;font-weight:700}#comp-caja .c-cab,#comp-caja .c-fila{display:flex;align-items:center;justify-content:space-between;gap:12px}' +
    '#comp-caja .c-fila{min-height:56px;line-height:1.3}#comp-caja .c-fila+.c-fila,#comp-caja .c-pie{border-top:1px solid #E8E0CC}#comp-caja .c-fila b{display:block;font-weight:600}#comp-caja .c-fila span span{font-size:13px;color:#595959}#comp-caja .c-fila .c-mal{color:#B3322B}' +
    '#comp-caja button{font:inherit;color:inherit;cursor:pointer;flex:none}#comp-caja .c-x{width:44px;height:44px;margin-right:-12px;border:0;background:transparent}#comp-caja .c-btn{min-height:40px;padding:0 12px;border:1px solid #101820;background:#FFFFFF;font-size:14px;font-weight:600}#comp-caja .c-btn:hover{background:#FBF6E8}#comp-caja .c-btn.c-si{background:#F0BE1A;border-color:#C99F0E;font-weight:700}#comp-caja .c-btn:disabled{opacity:.5;cursor:default}' +
    '#comp-caja .c-link{min-height:44px;padding:0;border:0;background:transparent;font-size:14px;font-weight:600;text-decoration:underline}#comp-caja .c-pie{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:6px 10px;min-height:48px;font-size:14px;color:#595959}#comp-caja .c-pie button{color:#101820}' +
    '#comp-caja [role=switch]{width:48px;height:44px;padding:0;border:0;background:transparent}#comp-caja [role=switch] i{display:block;width:44px;height:24px;border-radius:12px;background:#A89F86;position:relative}#comp-caja [role=switch] i::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:9px;background:#FFFFFF}#comp-caja [aria-checked=true] i{background:#101820}#comp-caja [aria-checked=true] i::after{left:23px}' +
    '#comp-caja dl{margin:0;padding:10px 0 0;border-top:1px solid #101820;display:grid;grid-template-columns:62px 1fr;gap:5px 8px;font-size:14px;line-height:1.35}#comp-caja dt{font-weight:600}#comp-caja dd{margin:0}#comp-caja p{margin:8px 0 0;font-size:13px;color:#595959;line-height:1.35}#comp-caja a{min-height:44px;display:flex;align-items:center;font-size:14px;font-weight:600;color:#101820}';
  document.head.append(css);
  const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-sutil'; b.id = 'btn-compartir'; b.textContent = 'Compartir'; b.setAttribute('aria-haspopup', 'dialog'); b.setAttribute('aria-expanded', 'false');
  document.querySelector('.barra-derecha').prepend(b);
  const fondo = document.createElement('div'); fondo.id = 'comp-fondo'; fondo.hidden = true;
  const d = document.createElement('div'); d.id = 'comp-caja'; d.hidden = true; d.setAttribute('role', 'dialog'); d.setAttribute('aria-label', 'Compartir'); document.body.append(fondo, d);
  let e = null, pregunta = false, copiado = null, espera = null, ocupado = false, error = null;
  const esc = Pamex.esc;

  function pintar() {
    b.textContent = e && e.activo ? 'Compartido' : 'Compartir'; if (d.hidden || !e) return;
    const foco = d.contains(document.activeElement) ? document.activeElement.dataset.que : null; const dis = ocupado ? ' disabled' : '';
    const f = e.fuera; const listo = !!f.enlace; const entrando = f.fase === 'sesion'; const mal = x => '<span class="c-mal">' + esc(x) + '</span>'; const gris = x => '<span>' + x + '</span>';
    const boton = (que, txt, si) => '<button type="button" class="c-btn' + (si ? ' c-si' : '') + '" data-que="' + que + '"' + dis + '>' + txt + '</button>';
    const fuera = !f.instalado ? [gris('Falta instalar Dev Tunnels de Microsoft'), ''] : entrando ? [gris('Termine de entrar en la ventana de Microsoft; puede estar detrás de esta'), ''] : listo ? [gris('Pide cuenta Microsoft de la empresa'), boton('copiar-fuera', copiado === 'fuera' ? 'Copiado' : 'Copiar enlace')]
      : f.activo && !f.error ? [gris('Conectando…'), ''] : !f.cuenta ? [f.error ? mal(f.error) : gris('Pide cuenta Microsoft de la empresa'), boton('sesion', 'Iniciar sesión')] : [f.error ? mal(f.error) : gris('Pide cuenta Microsoft de la empresa'), boton('abrir-fuera', f.error ? 'Reintentar' : 'Abrir')];
    d.innerHTML = '<div class="c-cab"><h2>Compartir</h2><button type="button" class="c-x" data-que="cerrar" aria-label="Cerrar"><svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="m4 4 10 10M14 4 4 14"/></svg></button></div>' +
      '<div class="c-fila"><span><b>Compartir por enlace</b>' + (error || e.error ? mal(error || e.error) : gris(e.activo ? 'Quien tenga el enlace ve el plan' : 'Nadie más puede verlo')) + '</span><button type="button" role="switch" aria-checked="' + e.activo + '" aria-label="Compartir por enlace" data-que="activo"' + dis + '><i></i></button></div>' +
      (!e.activo ? '' : '<div class="c-fila"><span><b>En esta red</b>' + gris(e.enlace ? 'Misma oficina o Wi-Fi' : 'Sin red: conéctese a una') + '</span>' + (e.enlace ? boton('copiar-red', copiado === 'red' ? 'Copiado' : 'Copiar enlace') : '') + '</div>' +
        '<div class="c-fila"><span><b>Desde cualquier lugar</b>' + fuera[0] + '</span>' + fuera[1] + '</div>' +
        '<div class="c-pie">' + (pregunta ? '<span>Quien tenga los de ahora deja de entrar. ¿Cambiarlos?</span><span>' + boton('no', 'Todavía no') + ' ' + boton('nuevo', 'Sí, cambiar', true) + '</span>'
          : '<span>' + (e.equipos ? 'Lo ' + (e.equipos === 1 ? 'ha abierto 1 equipo' : 'han abierto ' + e.equipos + ' equipos') : 'Todavía no lo ha abierto nadie') + '</span><span>' + (listo ? '<button type="button" class="c-link" data-que="cerrar-fuera"' + dis + '>Solo en esta red</button> &nbsp; ' : '') + '<button type="button" class="c-link" data-que="preguntar">Cambiar enlaces</button></span>') + '</div>') +
      '<dl><dt>Ve</dt><dd>El plan confirmado, en qué va cada camión y sus facturas</dd><dt>No ve</dt><dd>Costos, pilotos, placas ni correos. Tampoco puede cambiar nada</dd></dl>' +
      (e.activo && e.enlace ? '<a href="' + esc(e.enlace) + '" target="_blank" rel="noopener">Ver lo que ve el invitado</a>' : '') + '<p>Esta computadora tiene que quedarse encendida.</p>';
    d.querySelectorAll('[data-que]').forEach(x => x.addEventListener('click', () => hacer(x.dataset.que)));
    if (foco) { const x = d.querySelector('[data-que="' + foco + '"]') || d.querySelector('button'); x.focus({ preventScroll: true }); }
  }
  async function pedir(cuerpo, cuenta) {
    clearTimeout(espera); ocupado = !!cuerpo; error = null; if (cuerpo) pintar();
    try {
      const r = await fetch('/dev/compartir' + (cuenta ? '?cuenta=1' : ''), cuerpo ? { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Pamex': '1' }, body: JSON.stringify(cuerpo) } : {});
      if (!r.ok) throw new Error(); e = await r.json();
      const f = e.fuera; if (!d.hidden && (f.fase === 'sesion' || f.activo && !f.enlace && !f.error)) espera = setTimeout(() => pedir(), 2000);
    } catch (x) { error = 'No se pudo cambiar. Revise que Planificación local siga abierta'; }
    ocupado = false; pintar();
  }
  async function copiar(cual, enlace) {
    try { await navigator.clipboard.writeText(enlace); } catch (x) { const i = document.createElement('input'); i.value = enlace; d.append(i); i.select(); document.execCommand('copy'); i.remove(); }
    copiado = cual; pintar(); setTimeout(() => { copiado = null; pintar(); }, 2000);
  }
  function hacer(que) {
    if (que === 'cerrar') cerrar(); else if (que === 'activo') { pregunta = false; pedir({ activo: !e.activo }); } else if (que === 'copiar-red') copiar('red', e.enlace); else if (que === 'copiar-fuera') copiar('fuera', e.fuera.enlace);
    else if (que === 'sesion') pedir({ sesion: true }); else if (que === 'abrir-fuera') pedir({ fuera: true }); else if (que === 'cerrar-fuera') pedir({ fuera: false });
    else if (que === 'preguntar' || que === 'no') { pregunta = que === 'preguntar'; pintar(); } else if (que === 'nuevo') { pregunta = false; pedir({ activo: true }); }
  }
  function abrir() {
    const r = b.getBoundingClientRect(); d.style.top = r.bottom + 6 + 'px'; d.style.right = Math.max(12, Math.min(window.innerWidth - r.right, window.innerWidth - 372)) + 'px'; d.hidden = fondo.hidden = false; b.setAttribute('aria-expanded', 'true');
    pregunta = false; pintar(); pedir(null, true).then(() => { const x = d.querySelector('button'); if (x && !d.contains(document.activeElement)) x.focus(); });
  }
  function cerrar() { d.hidden = fondo.hidden = true; clearTimeout(espera); b.setAttribute('aria-expanded', 'false'); b.focus(); }
  b.onclick = () => d.hidden ? abrir() : cerrar(); fondo.onclick = cerrar; d.addEventListener('keydown', x => { if (x.key === 'Escape') { x.stopPropagation(); cerrar(); } });
  pedir();
})();

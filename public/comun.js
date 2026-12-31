// PAMEX Kanban · Funciones comunes: sesión, rol, mensajes y utilidades.
'use strict';

const Pamex = {
  rol: null,
  email: null,

  esc(v) {
    return String(v === null || v === undefined ? '' : v)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  },

  // 1.10.0: marca del ambiente (PRODUCCIÓN en rojo para que no se confunda con una prueba)
  chipAmbiente(a) {
    return a === 'PRODUCCION'
      ? '<span class="chip chip-prod" title="Bases productivas">PROD</span>'
      : '<span class="chip chip-test" title="Bases de prueba">TEST</span>';
  },

  num(v) {
    if (v === null || v === undefined || v === '') return '';
    const n = Number(v);
    return isNaN(n) ? String(v) : n.toLocaleString('es-GT', { maximumFractionDigits: 6 });
  },

  fecha(v) {
    if (!v) return '';
    const d = new Date(v);
    return isNaN(d) ? String(v) : d.toLocaleString('es-GT', { dateStyle: 'short', timeStyle: 'short' });
  },

  // Mensaje legible para errores de Supabase / PostgREST
  error(e) {
    if (!e) return 'Error desconocido.';
    const m = e.message || String(e);
    if (e.code === 'PGRST106' || /Invalid schema/i.test(m))
      return 'El esquema pamex no está expuesto en la API de Supabase (Project Settings → Data API → Exposed schemas). Avisar al administrador.';
    if (e.code === '42501' || /permission denied/i.test(m))
      return 'No tiene permiso para esta acción.';
    if (/Failed to fetch|NetworkError/i.test(m))
      return 'No hay conexión con Supabase. Revise su red e intente de nuevo.';
    return m.replace(/^PAMEX:\s*/, '');
  },

  aviso(texto, tipo) {
    const el = document.getElementById('aviso');
    if (!el) { alert(texto); return; }
    el.textContent = texto;
    el.className = 'aviso ' + (tipo || 'info');
    el.hidden = false;
    clearTimeout(Pamex._t);
    Pamex._t = setTimeout(() => { el.hidden = true; }, tipo === 'error' ? 12000 : 6000);
  },

  async sesion() {
    const { data } = await sb.auth.getSession();
    return data ? data.session : null;
  },

  // Exige sesión y rol en el módulo. Devuelve el rol o redirige.
  // Planificación y Operación tienen permisos aparte: modulo = 'planificacion' o, sin decirlo, Operación.
  async exigirAcceso(rolesPermitidos, modulo) {
    const s = await Pamex.sesion();
    if (!s) { window.location.replace('index.html'); return null; }
    Pamex.email = s.user && s.user.email;
    const { data, error } = await sb.rpc(modulo === 'planificacion' ? 'desp_rol_actual' : 'rol_actual');
    if (error) { Pamex.bloquear(Pamex.error(error)); return null; }
    if (!data) { Pamex.bloquear('Su usuario (' + Pamex.email + ') no tiene acceso a ' + (modulo === 'planificacion' ? 'Planificación' : 'Operación') + '. Pídaselo a un administrador de ese módulo.'); return null; }
    Pamex.rol = data;
    if (rolesPermitidos && rolesPermitidos.indexOf(data) < 0) { window.location.replace('menu.html'); return null; }
    Pamex.pintarUsuario();
    return data;
  },

  // El menú enseña solo los módulos a los que la persona entra
  async menu() {
    const s = await Pamex.sesion();
    if (!s) { window.location.replace('index.html'); return; }
    Pamex.email = s.user && s.user.email; document.getElementById('usuario').textContent = Pamex.email;
    const [pla, ope] = await Promise.all([sb.rpc('desp_rol_actual'), sb.rpc('rol_actual')]);
    if (pla.error || ope.error) { Pamex.bloquear(Pamex.error(pla.error || ope.error)); return; }
    if (!pla.data && !ope.data) { Pamex.bloquear('Su usuario (' + Pamex.email + ') todavía no tiene acceso a ningún módulo. Pídaselo a un administrador.'); return; }
    document.querySelector('[data-modulo=planificacion]').hidden = !pla.data; document.querySelector('[data-modulo=operacion]').hidden = !ope.data;
    document.querySelector('.menu-opciones').hidden = false;
  },

  pintarUsuario() {
    const el = document.getElementById('usuario');
    if (el) el.innerHTML = Pamex.esc(Pamex.email) + ' <span class="rol rol-' + Pamex.esc(Pamex.rol) + '">' + Pamex.esc(Pamex.rol) + '</span>';
    document.querySelectorAll('[data-solo-admin]').forEach(e => { e.hidden = Pamex.rol !== 'admin'; });
  },

  bloquear(texto) {
    const main = document.querySelector('main');
    if (main) main.innerHTML = '<div class="bloqueo"><h2>Sin acceso</h2><p>' + Pamex.esc(texto) + '</p>' + (document.querySelector('.menu-opciones') ? '' : '<a class="btn" href="menu.html">Ir al menú</a> ') + '<button class="btn" onclick="Pamex.salir()">Cerrar sesión</button></div>';
  },

  async salir() {
    await sb.auth.signOut();
    window.location.replace('index.html');
  },

  // Al entrar: el último módulo que se usó en esta computadora (Planificación u Operación); la primera vez, el menú
  inicio() { try { const m = localStorage.getItem('pamex_modulo'); return ['planificacion.html', 'kanban.html'].indexOf(m) >= 0 ? m : 'menu.html'; } catch (e) { return 'menu.html'; } },
  puedeAprobar() { return Pamex.rol === 'aprobador' || Pamex.rol === 'admin'; }
};

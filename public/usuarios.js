// PAMEX Kanban · Gestión de roles (solo admin). Usa pamex.asignar_rol y pamex.desactivar_usuario,
// que revisan en la base que quien llama sea admin y que siempre quede un admin activo.
'use strict';

async function cargar() {
  const { data, error } = await sb.from('usuarios_modulo').select('email, rol, activo, asignado_en').order('email');
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  document.getElementById('lista').innerHTML = (data || []).map(u =>
    '<tr><td>' + Pamex.esc(u.email) + '</td><td><span class="rol rol-' + Pamex.esc(u.rol) + '">' + Pamex.esc(u.rol) + '</span></td><td>' +
    (u.activo ? 'Sí' : '<span class="mal">No</span>') + '</td><td>' + Pamex.esc(Pamex.fecha(u.asignado_en)) + '</td><td>' +
    (u.activo ? '<button class="btn btn-sutil" data-quitar="' + Pamex.esc(u.email) + '">Quitar acceso</button>' : '') + '</td></tr>'
  ).join('') || '<tr><td colspan="5" class="vacio">Sin usuarios</td></tr>';
  document.querySelectorAll('[data-quitar]').forEach(b => b.addEventListener('click', () => quitar(b.dataset.quitar)));
}

async function quitar(email) {
  if (!confirm('¿Quitar el acceso al módulo PAMEX a ' + email + '?')) return;
  const { error } = await sb.rpc('desactivar_usuario', { p_email: email });
  if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
  Pamex.aviso('Acceso quitado a ' + email + '.', 'ok');
  cargar();
}

(async () => {
  const rol = await Pamex.exigirAcceso(['admin']);
  if (!rol) return;
  document.getElementById('form-rol').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const email = document.getElementById('email-rol').value.trim();
    const nuevo = document.getElementById('rol-nuevo').value;
    const { error } = await sb.rpc('asignar_rol', { p_email: email, p_rol: nuevo });
    if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
    Pamex.aviso('Rol ' + nuevo + ' asignado a ' + email + '.', 'ok');
    document.getElementById('email-rol').value = '';
    cargar();
  });
  cargar();
})();

// PAMEX Kanban · Configuración pública.
// Solo la URL del proyecto y la clave PUBLISHABLE (pública por diseño: sin sesión de un usuario
// del módulo no da acceso a datos; la seguridad está en la RLS y las funciones de Supabase).
// NUNCA poner aquí la service_role ni una sb_secret_.
window.PAMEX_CONFIG = {
  supabaseUrl: 'https://bxlmxedecchderpzkqyg.supabase.co',
  supabaseKey: 'sb_publishable_FA1zcW_uLZGX5EvaYgmCUg_PHUIqxRj',
  esquema: 'pamex',
  refrescoSegundos: 60
};

window.sb = window.supabase.createClient(window.PAMEX_CONFIG.supabaseUrl, window.PAMEX_CONFIG.supabaseKey, {
  db: { schema: window.PAMEX_CONFIG.esquema },
  auth: { persistSession: true, autoRefreshToken: true }
});

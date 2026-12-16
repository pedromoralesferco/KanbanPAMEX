-- =====================================================================================================
-- PAMEX · 09 · Lectura automática del buzón de Importaciones
-- Ejecutar una vez en el SQL Editor de Supabase, después de 07_planificacion_despachos.sql.
--
-- Cómo funciona: cada 30 minutos la base llama a /api/lectura (Vercel). Esa función lee el buzón por Microsoft Graph
-- (solo lectura), interpreta los correos y deja aquí las PROPUESTAS. Nadie tiene que tener la página ni su equipo
-- encendidos. Las propuestas no cambian tarimas ni unidades: una persona las confirma en la pestaña Correo.
--
-- Qué crea:
--   pamex.desp_lectura              una sola fila: la última lectura. Cada lectura reemplaza a la anterior, así los datos de
--                                   pilotos que nadie confirmó no se acumulan.
--   public.pamex_lector_pesos       pesos reales por SKU, para corregir el repedido        } solo con la clave del lector
--   public.pamex_lector_guardar     guarda el resultado de la lectura (o su error)         }
--   secreto «pamex_lector_clave»    en Vault, al azar. El mismo valor va en Vercel como LECTOR_CLAVE.
--
-- Por qué una clave propia y no la service_role: esta clave solo deja leer pesos y escribir esa fila. La service_role
-- abriría toda la base. Las dos funciones están en «public» para no abrirle el esquema pamex al rol anónimo.
-- =====================================================================================================

begin;

create extension if not exists pg_net;
create extension if not exists pg_cron;

create table if not exists pamex.desp_lectura (
  id          smallint    primary key default 1 check (id = 1),
  datos       jsonb,                                    -- repedidos, unidades, estatus y avisos de la última lectura buena
  leido_en    timestamptz,                              -- cuándo empezó esa lectura
  intento_en  timestamptz not null default now(),       -- último intento, bueno o malo
  error       text                                      -- motivo si el último intento falló
);

-- Trae nombre y licencia de pilotos: igual que la búsqueda manual, solo aprobador o admin.
alter table pamex.desp_lectura enable row level security;
drop policy if exists desp_lectura_leer on pamex.desp_lectura;
create policy desp_lectura_leer on pamex.desp_lectura for select to authenticated
  using (pamex.rol_actual() in ('aprobador','admin'));
revoke all on pamex.desp_lectura from anon, authenticated;
grant select on pamex.desp_lectura to authenticated;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'pamex_lector_clave') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'pamex_lector_clave',
                                'PAMEX: lectura automática del correo (= LECTOR_CLAVE en Vercel)');
  end if;
end $$;

create or replace function pamex._desp_exigir_lector(p_clave text) returns void
language plpgsql stable security definer set search_path = pamex, public as $$
declare v text;
begin
  select decrypted_secret into v from vault.decrypted_secrets where name = 'pamex_lector_clave';
  if v is null or length(v) < 32 or p_clave is null or sha256(convert_to(p_clave, 'UTF8')) <> sha256(convert_to(v, 'UTF8')) then
    raise exception 'PAMEX: Clave del lector no válida.' using errcode = '42501';
  end if;
end $$;
revoke all on function pamex._desp_exigir_lector(text) from public, anon, authenticated;

create or replace function public.pamex_lector_pesos(p_clave text) returns jsonb
language plpgsql stable security definer set search_path = pamex, public as $$
begin
  perform pamex._desp_exigir_lector(p_clave);
  return (select coalesce(jsonb_object_agg(codigo, kg_caja), '{}'::jsonb) from pamex.desp_peso);
end $$;

-- Si falla (p_error), se conserva la última lectura buena y la página muestra el motivo. Si dos lecturas se cruzan, queda
-- la que empezó después. Devuelve false si llegó tarde y no se guardó.
create or replace function public.pamex_lector_guardar(p_clave text, p_inicio timestamptz, p_datos jsonb, p_error text default null)
returns boolean language plpgsql security definer set search_path = pamex, public as $$
declare n integer;
begin
  perform pamex._desp_exigir_lector(p_clave);
  if p_inicio is null or p_inicio > now() + interval '10 minutes' then raise exception 'PAMEX: Hora de lectura inválida.'; end if;
  if p_error is null and (p_datos is null or jsonb_typeof(p_datos) <> 'object') then raise exception 'PAMEX: Lectura vacía.'; end if;
  insert into pamex.desp_lectura as l (id, datos, leido_en, intento_en, error)
  values (1, case when p_error is null then p_datos end, case when p_error is null then p_inicio end, p_inicio, left(p_error, 500))
  on conflict (id) do update set
    datos      = case when p_error is null then excluded.datos else l.datos end,
    leido_en   = case when p_error is null then excluded.leido_en else l.leido_en end,
    intento_en = excluded.intento_en,
    error      = excluded.error
  where l.intento_en <= excluded.intento_en;
  get diagnostics n = row_count;
  return n > 0;
end $$;

revoke all on function public.pamex_lector_pesos(text) from public, authenticated;
revoke all on function public.pamex_lector_guardar(text, timestamptz, jsonb, text) from public, authenticated;
grant execute on function public.pamex_lector_pesos(text) to anon;
grant execute on function public.pamex_lector_guardar(text, timestamptz, jsonb, text) to anon;

-- Llama al lector. La dirección del sitio se da al programar (abajo). pg_net no sigue redirecciones: use la definitiva.
create or replace function pamex.desp_pedir_lectura(p_sitio text) returns bigint
language plpgsql security definer set search_path = pamex, public as $$
begin
  if p_sitio !~ '^https://[a-z0-9.-]+$' then raise exception 'PAMEX: Dirección inválida (https://sitio, sin diagonal final).'; end if;
  return net.http_post(
    url := p_sitio || '/api/lectura',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name = 'pamex_lector_clave')),
    timeout_milliseconds := 58000);
end $$;
revoke all on function pamex.desp_pedir_lectura(text) from public, anon, authenticated;

commit;

-- ----------------------------------------------------------------------------------------------- para activarla
-- 1) Copiar la clave y guardarla en Vercel como LECTOR_CLAVE (Sensitive, Production); después volver a desplegar:
--      select decrypted_secret from vault.decrypted_secrets where name = 'pamex_lector_clave';
-- 2) Programarla (cambie la dirección). Repetir la instrucción solo la actualiza:
--      select cron.schedule('pamex-lectura-correo', '*/30 * * * *', $$select pamex.desp_pedir_lectura('https://SITIO.vercel.app')$$);
--
-- Revisar:  select leido_en, intento_en, error from pamex.desp_lectura;
--           select status_code, error_msg, created from net._http_response order by created desc limit 5;
-- Apagarla: select cron.unschedule('pamex-lectura-correo');

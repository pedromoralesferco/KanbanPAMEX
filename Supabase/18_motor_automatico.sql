-- =====================================================================================================
-- PAMEX · 18 · El motor corre solo en la nube
-- Ejecutar una vez en el SQL Editor de Supabase, después de 07 y de 09 a 17.
--
-- Cómo funciona: cada 5 minutos la base revisa si algo cambió (tarimas, cupos, reglas, tarifas, flota, salidas). Solo entonces
-- llama a /api/motor (Vercel), que arma el plan de las semanas abiertas y lo deja como borrador. Es lo mismo que hace la app en
-- la computadora (tools/local/corredor.py): no confirma nada y no toca un borrador que una persona ya ajustó.
--
-- Qué crea:
--   pamex.desp_motor                una sola fila: hasta qué evento de la bitácora ya revisó y cómo le fue
--   public.pamex_motor_pendiente    ¿hay algo nuevo?, y qué semanas          }
--   public.pamex_motor_datos        los datos de una semana                  } solo con la clave del motor
--   public.pamex_motor_guardar      guarda el borrador del motor             }
--   public.pamex_motor_visto        anota hasta dónde revisó                 }
--   secreto «pamex_motor_clave»     en Vault, al azar. El mismo valor va en Vercel como MOTOR_CLAVE.
--
-- Clave propia, distinta de la del lector del correo: esta solo deja leer lo que el motor necesita y guardar su borrador.
-- =====================================================================================================

begin;

create table if not exists pamex.desp_motor (
  id         smallint    primary key default 1 check (id = 1),
  visto      bigint,                                    -- último evento de la bitácora ya atendido
  corrido_en timestamptz not null default now(),
  semanas    text[]      not null default '{}',         -- a cuáles les hizo plan nuevo la última vez
  error      text
);
alter table pamex.desp_motor enable row level security;
drop policy if exists desp_motor_leer on pamex.desp_motor;
create policy desp_motor_leer on pamex.desp_motor for select to authenticated using (pamex.rol_actual() is not null);
revoke all on pamex.desp_motor from anon, authenticated;
grant select on pamex.desp_motor to authenticated;

do $$
begin
  if not exists (select 1 from vault.secrets where name = 'pamex_motor_clave') then
    perform vault.create_secret(replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''), 'pamex_motor_clave',
                                'PAMEX: motor automático (= MOTOR_CLAVE en Vercel)');
  end if;
end $$;

create or replace function pamex._desp_exigir_motor(p_clave text) returns void
language plpgsql stable security definer set search_path = pamex, public as $$
declare v text;
begin
  select decrypted_secret into v from vault.decrypted_secrets where name = 'pamex_motor_clave';
  if v is null or length(v) < 32 or p_clave is null or sha256(convert_to(p_clave, 'UTF8')) <> sha256(convert_to(v, 'UTF8')) then
    raise exception 'PAMEX: Clave del motor no válida.' using errcode = '42501';
  end if;
end $$;
revoke all on function pamex._desp_exigir_motor(text) from public, anon, authenticated;

-- Igual que en 07, más el motor: pamex_motor_guardar deja su marca solo para su propia transacción, después de revisar la clave.
create or replace function pamex._desp_exigir(roles text[]) returns text
language plpgsql stable security definer set search_path = pamex, public as $$
declare r text := pamex.rol_actual();
begin
  if current_setting('pamex.motor', true) = pg_current_xact_id()::text then return 'motor'; end if;
  if r is null or not (r = any(roles)) then
    raise exception 'PAMEX: No tiene permiso para esta acción.' using errcode = '42501';
  end if;
  return r;
end $$;
revoke all on function pamex._desp_exigir(text[]) from public, anon, authenticated;

create or replace function public.pamex_motor_pendiente(p_clave text, p_tipos text[]) returns jsonb
language plpgsql stable security definer set search_path = pamex, public as $$
declare v_visto bigint;
begin
  perform pamex._desp_exigir_motor(p_clave);
  select visto into v_visto from pamex.desp_motor;
  return jsonb_build_object(
    'ultimo', (select coalesce(max(id), 0) from pamex.desp_evento),
    'mueve', v_visto is null or exists (select 1 from pamex.desp_evento where id > v_visto and tipo = any(p_tipos)),
    'semanas', (select coalesce(jsonb_agg(distinct detalle ->> 'semana'), '[]') from pamex.desp_evento
                 where id > v_visto and tipo = any(p_tipos) and detalle ->> 'semana' is not null),
    'con_plan', (select coalesce(jsonb_agg(semana), '[]') from (select distinct semana from pamex.desp_plan
                  where escenario = 'base' and estado = 'borrador' order by semana desc limit 4) x));
end $$;

create or replace function public.pamex_motor_datos(p_clave text, p_semana text, p_desde date, p_hasta date) returns jsonb
language plpgsql stable security definer set search_path = pamex, public as $$
begin
  perform pamex._desp_exigir_motor(p_clave);
  return jsonb_build_object(
    'tarimas', (select coalesce(jsonb_agg(to_jsonb(t) order by t.disponible, t.tarima_id), '[]') from pamex.desp_tarima t where semana = p_semana),
    'cupos', (select coalesce(jsonb_agg(to_jsonb(c) order by c.fecha), '[]') from pamex.desp_cupo c where fecha between p_desde and p_hasta),
    'config', (select to_jsonb(c) from pamex.desp_config c order by id desc limit 1),
    'tarifas', (select coalesce(jsonb_agg(to_jsonb(t) order by t.concepto, t.vigente_desde desc, t.id), '[]') from pamex.desp_tarifa t),
    'transportistas', (select coalesce(jsonb_agg(to_jsonb(t) order by t.nombre), '[]') from pamex.desp_transportista t),
    'disponibilidad', (select coalesce(jsonb_agg(to_jsonb(d) order by d.fecha, d.transportista), '[]') from pamex.desp_disponibilidad d
                        where fecha between p_desde and p_hasta),
    'salidas', (select coalesce(jsonb_agg(to_jsonb(s) order by s.tarima_id), '[]') from pamex.v_desp_tarima_salida s where semana = p_semana),
    'planes', (select coalesce(jsonb_agg(jsonb_build_object('creado_en', p.creado_en, 'kpis', p.kpis) order by p.id), '[]')
                 from pamex.desp_plan p where semana = p_semana),
    'huella', (select huella from pamex.desp_plan where semana = p_semana and escenario = 'base' order by id desc limit 1));
end $$;

create or replace function public.pamex_motor_guardar(p_clave text, p_semana text, p_dias date[], p_config_id bigint, p_huella text, p_planes jsonb,
                                                      p_motivo text default null)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer;
begin
  perform pamex._desp_exigir_motor(p_clave);
  perform set_config('pamex.motor', pg_current_xact_id()::text, true);
  n := pamex.desp_guardar_escenarios(p_semana, p_dias, p_config_id, p_huella, p_planes, p_motivo);
  perform set_config('pamex.motor', '', true);
  return n;
end $$;

create or replace function public.pamex_motor_visto(p_clave text, p_visto bigint, p_semanas text[], p_error text default null) returns void
language plpgsql security definer set search_path = pamex, public as $$
begin
  perform pamex._desp_exigir_motor(p_clave);
  insert into pamex.desp_motor as m (id, visto, corrido_en, semanas, error) values (1, p_visto, now(), coalesce(p_semanas, '{}'), left(p_error, 500))
  on conflict (id) do update set visto = greatest(m.visto, excluded.visto), corrido_en = now(), semanas = excluded.semanas, error = excluded.error;
end $$;

revoke all on function public.pamex_motor_pendiente(text, text[])                                    from public, authenticated;
revoke all on function public.pamex_motor_datos(text, text, date, date)                              from public, authenticated;
revoke all on function public.pamex_motor_guardar(text, text, date[], bigint, text, jsonb, text)     from public, authenticated;
revoke all on function public.pamex_motor_visto(text, bigint, text[], text)                          from public, authenticated;
grant execute on function public.pamex_motor_pendiente(text, text[])                                 to anon;
grant execute on function public.pamex_motor_datos(text, text, date, date)                           to anon;
grant execute on function public.pamex_motor_guardar(text, text, date[], bigint, text, jsonb, text)  to anon;
grant execute on function public.pamex_motor_visto(text, bigint, text[], text)                       to anon;

-- Llama al motor solo si la bitácora avanzó desde la última vez. Devuelve null si no hacía falta.
create or replace function pamex.desp_pedir_motor(p_sitio text) returns bigint
language plpgsql security definer set search_path = pamex, public as $$
begin
  if p_sitio !~ '^https://[a-z0-9.-]+$' then raise exception 'PAMEX: Dirección inválida (https://sitio, sin diagonal final).'; end if;
  if (select max(id) from pamex.desp_evento) <= (select visto from pamex.desp_motor) then return null; end if;
  return net.http_post(
    url := p_sitio || '/api/motor',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name = 'pamex_motor_clave')),
    timeout_milliseconds := 58000);
end $$;
revoke all on function pamex.desp_pedir_motor(text) from public, anon, authenticated;

commit;

-- ----------------------------------------------------------------------------------------------- para activarlo
-- 1) Copiar la clave y guardarla en Vercel como MOTOR_CLAVE (Sensitive, Production); después volver a desplegar:
--      select decrypted_secret from vault.decrypted_secrets where name = 'pamex_motor_clave';
-- 2) Programarlo (cambie la dirección). Repetir la instrucción solo la actualiza:
--      select cron.schedule('pamex-motor', '*/5 * * * *', $$select pamex.desp_pedir_motor('https://SITIO.vercel.app')$$);
--
-- Revisar:  select * from pamex.desp_motor;
-- Apagarlo: select cron.unschedule('pamex-motor');

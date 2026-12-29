-- =====================================================================================================
-- PAMEX · 19 · El buzón se carga solo en la nube
-- Ejecutar una vez en el SQL Editor de Supabase, después de 18_motor_automatico.sql.
--
-- Cómo funciona: cada 5 minutos la base llama a /api/buzon (Vercel). Esa función lee el buzón de Importaciones por Microsoft
-- Graph (solo lectura) y carga lo mismo que la app en la computadora (tools/local/outlook.py y corredor.py): repedidos, armados,
-- facturas de GB con sus anulaciones, estatus del predio y qué VOBO ya se pidieron. No confirma planes.
-- Las unidades (piloto, placas) siguen como propuesta que confirma una persona: 09_lectura_automatica.sql.
--
-- Qué crea:
--   pamex.desp_buzon                una sola fila: qué ya se trajo, últimos archivos y último error
--   public.pamex_buzon_tomar        empieza una lectura (una a la vez)        }
--   public.pamex_buzon_leer         tres tablas, para ligar cada factura      } solo con la clave del motor (MOTOR_CLAVE)
--   public.pamex_buzon_guardar      una lista cerrada de funciones de carga   }
--   public.pamex_buzon_soltar       termina la lectura                        }
-- =====================================================================================================

begin;

create table if not exists pamex.desp_buzon (
  id         smallint    primary key default 1 check (id = 1),
  memoria    jsonb       not null default '{}',         -- qué correos y adjuntos ya se trajeron (huellas, no contenido)
  archivos   jsonb       not null default '[]',         -- los últimos 30: nombre, si se cargó, detalle
  leido_en   timestamptz,                               -- última lectura completa
  intento_en timestamptz,
  tomado_en  timestamptz,                               -- hay una lectura en curso
  error      text
);
alter table pamex.desp_buzon enable row level security;
drop policy if exists desp_buzon_leer on pamex.desp_buzon;
create policy desp_buzon_leer on pamex.desp_buzon for select to authenticated using (pamex.rol_actual() in ('aprobador', 'admin'));
revoke all on pamex.desp_buzon from anon, authenticated;
grant select (id, archivos, leido_en, intento_en, error) on pamex.desp_buzon to authenticated;

-- null = ya hay una lectura en curso (una que se cortó deja de contar a los 2 minutos).
create or replace function public.pamex_buzon_tomar(p_clave text) returns jsonb
language plpgsql security definer set search_path = pamex, public as $$
declare v jsonb;
begin
  perform pamex._desp_exigir_motor(p_clave);
  insert into pamex.desp_buzon (id) values (1) on conflict do nothing;
  update pamex.desp_buzon set tomado_en = now(), intento_en = now()
   where tomado_en is null or tomado_en < now() - interval '2 minutes'
  returning jsonb_build_object('memoria', memoria, 'leido_en', leido_en) into v;
  return v;
end $$;

-- p_memoria null: no se terminó; la próxima lectura repite lo que faltó.
create or replace function public.pamex_buzon_soltar(p_clave text, p_memoria jsonb, p_archivos jsonb, p_error text default null) returns void
language plpgsql security definer set search_path = pamex, public as $$
begin
  perform pamex._desp_exigir_motor(p_clave);
  update pamex.desp_buzon set
    memoria   = coalesce(nullif(p_memoria, 'null'::jsonb), memoria),
    leido_en  = case when p_error is null then now() else leido_en end,
    archivos  = (select coalesce(jsonb_agg(x order by n), '[]') from (
                  select x, n from jsonb_array_elements(coalesce(p_archivos, '[]') || archivos) with ordinality as t(x, n) limit 30) y),
    tomado_en = null, error = left(p_error, 500);
end $$;

create or replace function public.pamex_buzon_leer(p_clave text, p_tabla text, p_fecha date default null, p_transportista text default null, p_destino text default null)
returns jsonb language plpgsql stable security definer set search_path = pamex, public as $$
begin
  perform pamex._desp_exigir_motor(p_clave);
  return case p_tabla
    when 'desp_peso' then (select coalesce(jsonb_agg(jsonb_build_object('codigo', codigo, 'kg_caja', kg_caja) order by codigo), '[]') from pamex.desp_peso)
    when 'desp_armado' then (select coalesce(jsonb_agg(jsonb_build_object('camion', camion, 'codigo', codigo, 'cajas', cajas) order by archivo, fila), '[]')
                               from pamex.desp_armado where fecha = p_fecha and transportista = p_transportista and destino = p_destino)
    when 'desp_factura_gb' then (select coalesce(jsonb_agg(to_jsonb(f) order by f.factura), '[]')
                                   from pamex.desp_factura_gb f where fecha = p_fecha and transportista = p_transportista and destino = p_destino)
  end;
end $$;

create or replace function public.pamex_buzon_guardar(p_clave text, p_nombre text, a jsonb) returns integer
language plpgsql security definer set search_path = pamex, public as $$
declare n integer;
begin
  perform pamex._desp_exigir_motor(p_clave);
  perform set_config('pamex.motor', pg_current_xact_id()::text, true);
  case p_nombre
    when 'desp_cargar_tarimas' then
      if coalesce(a ->> 'p_fuente', '') !~ '^(repedido|booking) ' then raise exception 'PAMEX: Del buzón solo entran repedidos y booking.'; end if;
      n := pamex.desp_cargar_tarimas(a ->> 'p_semana', a -> 'p_filas', a ->> 'p_fuente');
    when 'desp_guardar_pesos'      then n := pamex.desp_guardar_pesos(a -> 'p_filas', a ->> 'p_fuente');
    when 'desp_guardar_documentos' then n := pamex.desp_guardar_documentos(a -> 'p_filas', a ->> 'p_fuente', true);      -- nunca pisa lo que alguien escribió
    when 'desp_guardar_armado'     then n := pamex.desp_guardar_armado((a ->> 'p_fecha')::date, a ->> 'p_transportista', a ->> 'p_destino', (a ->> 'p_entrega')::boolean,
                                                                       a -> 'p_filas', a ->> 'p_archivo');
    when 'desp_guardar_facturas'   then n := pamex.desp_guardar_facturas((a ->> 'p_fecha')::date, a ->> 'p_transportista', a ->> 'p_destino', a -> 'p_filas',
                                                                         a ->> 'p_asunto', (a ->> 'p_recibido')::timestamptz);
    when 'desp_anular_facturas'    then n := pamex.desp_anular_facturas((a ->> 'p_fecha')::date, a ->> 'p_transportista', a ->> 'p_destino', a -> 'p_filas',
                                                                        a ->> 'p_asunto', (a ->> 'p_recibido')::timestamptz, a ->> 'p_de');
    when 'desp_guardar_estatus'    then n := pamex.desp_guardar_estatus((a ->> 'p_recibido')::timestamptz, a ->> 'p_asunto', a -> 'p_filas', a ->> 'p_fuente');
    when 'desp_vobo_enviado'       then perform pamex.desp_vobo_enviado(a ->> 'p_transportista', a ->> 'p_destino', a ->> 'p_dia', (a ->> 'p_enviado')::timestamptz, a ->> 'p_asunto');
    else raise exception 'PAMEX: El buzón no puede hacer eso.' using errcode = '42501';
  end case;
  perform set_config('pamex.motor', '', true);
  return n;
end $$;

revoke all on function public.pamex_buzon_tomar(text)                               from public, authenticated;
revoke all on function public.pamex_buzon_soltar(text, jsonb, jsonb, text)          from public, authenticated;
revoke all on function public.pamex_buzon_leer(text, text, date, text, text)        from public, authenticated;
revoke all on function public.pamex_buzon_guardar(text, text, jsonb)                from public, authenticated;
grant execute on function public.pamex_buzon_tomar(text)                            to anon;
grant execute on function public.pamex_buzon_soltar(text, jsonb, jsonb, text)       to anon;
grant execute on function public.pamex_buzon_leer(text, text, date, text, text)     to anon;
grant execute on function public.pamex_buzon_guardar(text, text, jsonb)             to anon;

create or replace function pamex.desp_pedir_buzon(p_sitio text) returns bigint
language plpgsql security definer set search_path = pamex, public as $$
begin
  if p_sitio !~ '^https://[a-z0-9.-]+$' then raise exception 'PAMEX: Dirección inválida (https://sitio, sin diagonal final).'; end if;
  return net.http_post(
    url := p_sitio || '/api/buzon',
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'Authorization', 'Bearer ' ||
      (select decrypted_secret from vault.decrypted_secrets where name = 'pamex_motor_clave')),
    timeout_milliseconds := 58000);
end $$;
revoke all on function pamex.desp_pedir_buzon(text) from public, anon, authenticated;

commit;

-- ----------------------------------------------------------------------------------------------- para activarlo
-- Usa la misma MOTOR_CLAVE de 18 y las variables de Graph (docs/conexion_graph.md). Con el sitio publicado (cambie la dirección):
--      select cron.schedule('pamex-buzon', '2-59/5 * * * *', $$select pamex.desp_pedir_buzon('https://SITIO.vercel.app')$$);
-- La primera vez se pone al día con tres semanas de correo: puede tardar varias vueltas.
--
-- Revisar:  select leido_en, intento_en, error, archivos from pamex.desp_buzon;
-- Apagarlo: select cron.unschedule('pamex-buzon');

-- =====================================================================================================
-- PAMEX · 13 · VOBO para facturación por hoja de ruta (transportista, destino y día)
-- Ejecutar después de 12_salidas.sql. Se puede repetir.
--
-- Qué crea (esquema pamex):
--   desp_vobo              una fila por hoja de ruta: cuándo se abrió el borrador del correo «VOBO para facturación» desde
--                          Planificación y cuándo salió el correo del buzón de Importaciones (lo ve el lector del buzón).
--                          Un VOBO enviado a mano, sin el botón, también queda registrado.
--   desp_vobo_borrador     lo registra el botón (después de abrir el borrador en Outlook)
--   desp_vobo_enviado      lo registra el lector del buzón al ver el correo original en los enviados
-- =====================================================================================================

begin;

alter table pamex.desp_evento drop constraint if exists desp_evento_tipo_check;
alter table pamex.desp_evento add constraint desp_evento_tipo_check check (tipo in ('anulacion','corrida','imprevisto','ajuste_manual','confirmacion',
  'descarte','carga','cupo','config','tarifa','transportista','pedido','unidad','disponibilidad','pesos','escenario','escenarios','documentos',
  'salida','vobo','prioridad','rol'));

create table if not exists pamex.desp_vobo (
  fecha           date not null,                       -- día de carga en México
  transportista   text not null,
  destino         text not null,                       -- HUB o TOTO
  plan_id         bigint,
  camiones        integer[],                           -- cuadros del plan que van en el correo
  tarimas         integer,
  asunto          text,                                -- «5 LOPEZ HUB LUNES 21-12»
  archivo         text,                                -- el armado que se adjuntó
  borrador_en     timestamptz,
  borrador_email  text,
  enviado_en      timestamptz,                         -- el correo ya salió del buzón
  enviado_asunto  text,
  primary key (fecha, transportista, destino)
);

alter table pamex.desp_vobo enable row level security;
drop policy if exists desp_vobo_leer on pamex.desp_vobo;
create policy desp_vobo_leer on pamex.desp_vobo for select using (pamex.rol_actual() is not null);
revoke all on pamex.desp_vobo from anon, authenticated;
grant select on pamex.desp_vobo to authenticated;

create or replace function pamex.desp_vobo_borrador(p_fecha date, p_transportista text, p_destino text, p_plan_id bigint, p_camiones integer[],
                                                    p_tarimas integer, p_asunto text, p_archivo text)
returns void language plpgsql security definer set search_path = pamex, public as $$
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if nullif(trim(p_transportista), '') is null or upper(p_transportista) = 'POR ASIGNAR' then
    raise exception 'PAMEX: La hoja de ruta no tiene transportista.';
  end if;
  insert into pamex.desp_vobo (fecha, transportista, destino, plan_id, camiones, tarimas, asunto, archivo, borrador_en, borrador_email)
  values (p_fecha, upper(trim(p_transportista)), upper(p_destino), p_plan_id, p_camiones, p_tarimas, p_asunto, p_archivo, now(), auth.jwt() ->> 'email')
  on conflict (fecha, transportista, destino) do update set plan_id = excluded.plan_id, camiones = excluded.camiones, tarimas = excluded.tarimas,
     asunto = excluded.asunto, archivo = excluded.archivo, borrador_en = excluded.borrador_en, borrador_email = excluded.borrador_email;
  insert into pamex.desp_evento (tipo, detalle) values ('vobo', jsonb_build_object('borrador', p_asunto));
end $$;

-- p_dia: 'DD-MM' del asunto. El año es el que deja la fecha más cerca del envío.
create or replace function pamex.desp_vobo_enviado(p_transportista text, p_destino text, p_dia text, p_enviado timestamptz, p_asunto text)
returns date language plpgsql security definer set search_path = pamex, public as $$
declare
  f date;
  y integer := extract(year from p_enviado at time zone 'America/Guatemala')::integer;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if coalesce(p_dia, '') !~ '^\d{2}-\d{2}$' then raise exception 'PAMEX: Día no válido.'; end if;
  select d into f from (values (y - 1), (y), (y + 1)) a(yy)
    cross join lateral (select make_date(yy, split_part(p_dia, '-', 2)::integer, split_part(p_dia, '-', 1)::integer) as d) x
   order by abs(d - (p_enviado at time zone 'America/Guatemala')::date) limit 1;
  insert into pamex.desp_vobo (fecha, transportista, destino, asunto, enviado_en, enviado_asunto)
  values (f, upper(trim(p_transportista)), upper(p_destino), p_asunto, p_enviado, p_asunto)
  on conflict (fecha, transportista, destino) do update set enviado_en = excluded.enviado_en, enviado_asunto = excluded.enviado_asunto
   where pamex.desp_vobo.enviado_en is null or (case
      -- una respuesta del hilo solo adelanta la hora: cuando las primeras salen de la ventana de lectura, las que quedan son más nuevas
      when excluded.enviado_asunto ~* '^\s*(re|rv|fw|fwd)\s*:' then pamex.desp_vobo.enviado_asunto ~* '^\s*(re|rv|fw|fwd)\s*:' and excluded.enviado_en < pamex.desp_vobo.enviado_en
      else pamex.desp_vobo.enviado_asunto ~* '^\s*(re|rv|fw|fwd)\s*:' or excluded.enviado_en > pamex.desp_vobo.enviado_en end);
  if found then
    insert into pamex.desp_evento (tipo, detalle) values ('vobo', jsonb_build_object('enviado', p_asunto));
  end if;
  return f;
end $$;

revoke all on function pamex.desp_vobo_borrador(date, text, text, bigint, integer[], integer, text, text) from public, anon;
revoke all on function pamex.desp_vobo_enviado(text, text, text, timestamptz, text)                       from public, anon;
grant execute on function pamex.desp_vobo_borrador(date, text, text, bigint, integer[], integer, text, text) to authenticated;
grant execute on function pamex.desp_vobo_enviado(text, text, text, timestamptz, text)                       to authenticated;

commit;

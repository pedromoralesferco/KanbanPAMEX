-- =====================================================================================================
-- PAMEX · 21 · Permisos propios de Planificación
-- Ejecutar una vez en el SQL Editor de Supabase, después de 20_bitacora.sql. Se puede repetir. Si se repite uno anterior (07 a 20), correr
-- este otra vez al final: los anteriores todavía nombran el permiso de Operación.
--
-- Planificación y Operación comparten las cuentas (correo y contraseña), no los permisos. Operación sigue con pamex.usuarios_modulo y
-- pamex.rol_actual(), que aquí no se tocan. Planificación usa lo suyo:
--   desp_usuario       quién entra a Planificación y con qué rol
--                        lector    solo ve
--                        operador  trabaja el plan: cupos, motor, imprevistos, confirmar, hojas de ruta
--                        admin     además cambia Ajustes y da acceso a otros
--   desp_rol_actual()  rol en Planificación de quien tiene la sesión; nulo si no entra
--   desp_usuarios()    las cuentas y su rol en Planificación, para la pantalla de Ajustes (solo admin)
--   desp_asignar_rol() dar, cambiar o, con rol nulo, quitar el acceso (solo admin; nadie cambia el suyo, así siempre queda un admin)
-- Cada cambio de rol deja evento «rol» en la bitácora, con el rol de antes.
-- La primera vez copia a quienes hoy tienen rol en Operación, para que nadie pierda el acceso: admin igual, aprobador como operador.
-- =====================================================================================================

begin;

alter table pamex.desp_evento drop constraint if exists desp_evento_tipo_check;
alter table pamex.desp_evento add constraint desp_evento_tipo_check check (tipo in ('anulacion','corrida','imprevisto','ajuste_manual','confirmacion',
  'descarte','carga','cupo','config','tarifa','transportista','pedido','unidad','disponibilidad','pesos','escenario','escenarios','documentos',
  'salida','vobo','prioridad','rol'));

create table if not exists pamex.desp_usuario (
  user_id      uuid primary key references auth.users (id) on delete cascade,
  rol          text not null check (rol in ('lector', 'operador', 'admin')),
  asignado_por text,
  asignado_en  timestamptz not null default now()
);
alter table pamex.desp_usuario enable row level security;                 -- sin políticas: solo se lee y se cambia con las funciones de abajo
revoke all on pamex.desp_usuario from public, anon, authenticated;

do $$
begin
  if to_regclass('pamex.usuarios_modulo') is not null and not exists (select 1 from pamex.desp_usuario) then
    insert into pamex.desp_usuario (user_id, rol, asignado_por)
    select m.user_id, case m.rol when 'aprobador' then 'operador' else m.rol end, 'copiado de Operación'
      from pamex.usuarios_modulo m join auth.users u on u.id = m.user_id where m.activo;
  end if;
end $$;

create or replace function pamex.desp_rol_actual() returns text
language sql stable security definer set search_path = '' as $$
  select rol from pamex.desp_usuario where user_id = auth.uid()
$$;
revoke all on function pamex.desp_rol_actual() from public, anon;
grant execute on function pamex.desp_rol_actual() to authenticated;

-- ---------------------------------------------------------------- lo que ya existía pasa a preguntar por el permiso de Planificación
-- Igual que en 18. Las funciones pamex.desp_* piden array['aprobador','admin'] o array['admin']: en Planificación, el primero es el operador.
create or replace function pamex._desp_exigir(roles text[]) returns text
language plpgsql stable security definer set search_path = pamex, public as $$
declare r text := pamex.desp_rol_actual();
begin
  if current_setting('pamex.motor', true) = pg_current_xact_id()::text then return 'motor'; end if;
  if r is null or not ((r = 'operador' and 'aprobador' = any(roles)) or (r <> 'operador' and r = any(roles))) then
    raise exception 'PAMEX: No tiene permiso para esta acción.' using errcode = '42501';
  end if;
  return r;
end $$;
revoke all on function pamex._desp_exigir(text[]) from public, anon, authenticated;

do $$                                                                      -- leer: cualquier rol de Planificación; el buzón y lo que se leyó de él, quien trabaja el plan
declare t text;
begin
  for t in select tablename from pg_policies where schemaname = 'pamex' and tablename like 'desp\_%' and policyname = tablename || '_leer' loop
    execute format('drop policy %I on pamex.%I', t || '_leer', t);
    execute format('create policy %I on pamex.%I for select to authenticated using (%s)', t || '_leer', t,
      case when t in ('desp_buzon', 'desp_lectura') then '(select pamex.desp_rol_actual()) in (''operador'', ''admin'')' else '(select pamex.desp_rol_actual()) is not null' end);
  end loop;
end $$;

-- ---------------------------------------------------------------- usuarios de Planificación
create or replace function pamex.tg_desp_usuario() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_id uuid; v_antes text; v_ahora text;
begin
  if tg_op <> 'INSERT' then v_id := old.user_id; v_antes := old.rol; end if;
  if tg_op <> 'DELETE' then v_id := new.user_id; v_ahora := new.rol; end if;
  if v_antes is distinct from v_ahora then
    insert into pamex.desp_evento (tipo, detalle) values ('rol', jsonb_build_object('correo', coalesce((select email from auth.users where id = v_id), v_id::text),
      'antes', v_antes, 'despues', v_ahora));
  end if;
  return null;
end $$;
revoke all on function pamex.tg_desp_usuario() from public, anon, authenticated;
drop trigger if exists tr_desp_usuario on pamex.desp_usuario;
create trigger tr_desp_usuario after insert or update or delete on pamex.desp_usuario for each row execute function pamex.tg_desp_usuario();

create or replace function pamex.desp_usuarios() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  perform pamex._desp_exigir(array['admin']);
  return (select coalesce(jsonb_agg(jsonb_build_object('correo', lower(u.email), 'rol', d.rol, 'desde', d.asignado_en, 'yo', u.id = auth.uid())
                                    order by d.rol is null, lower(u.email)), '[]')
            from auth.users u left join pamex.desp_usuario d on d.user_id = u.id where u.email is not null);
end $$;

create or replace function pamex.desp_asignar_rol(p_email text, p_rol text) returns void
language plpgsql security definer set search_path = '' as $$
declare v_id uuid;
begin
  lock table pamex.desp_usuario in share row exclusive mode;               -- dos administradores a la vez: el segundo espera y se le vuelve a revisar el permiso
  perform pamex._desp_exigir(array['admin']);
  if p_rol is not null and p_rol not in ('lector', 'operador', 'admin') then raise exception 'PAMEX: Rol no válido: %.', p_rol; end if;
  select id into v_id from auth.users where lower(email) = lower(btrim(p_email));
  if v_id is null then raise exception 'PAMEX: No existe una cuenta con el correo %.', p_email; end if;
  if v_id = auth.uid() then raise exception 'PAMEX: No puede cambiar su propio acceso. Pídaselo a otro administrador.'; end if;
  if p_rol is null then
    delete from pamex.desp_usuario where user_id = v_id;
  else
    insert into pamex.desp_usuario (user_id, rol, asignado_por) values (v_id, p_rol, auth.jwt() ->> 'email')
    on conflict (user_id) do update set rol = excluded.rol, asignado_por = excluded.asignado_por, asignado_en = now() where desp_usuario.rol <> excluded.rol;
  end if;
end $$;
revoke all on function pamex.desp_usuarios()                   from public, anon;
revoke all on function pamex.desp_asignar_rol(text, text)      from public, anon;
grant execute on function pamex.desp_usuarios()                to authenticated;
grant execute on function pamex.desp_asignar_rol(text, text)   to authenticated;

commit;

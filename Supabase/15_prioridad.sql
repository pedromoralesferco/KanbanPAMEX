-- =====================================================================================================
-- PAMEX · 15 · Prioridad de cada camión por día y bitácora solo con cambios de personas
-- Ejecutar después de 14_facturas.sql. Se puede repetir.
--
-- Qué crea (esquema pamex):
--   desp_prioridad       orden de los camiones de un plan dentro de cada día y destino (1 = el primero). Un día sin filas
--                        usa el orden del motor (el número del cuadro). El número del cuadro no cambia al reordenar: el ID
--                        del lote, la unidad, el VOBO y las facturas siguen ligados a él.
--   desp_mover_camion    cambia la prioridad de un camión y, si se pide, lo pasa a otro día del mismo plan (en el día nuevo
--                        toma el siguiente número de cuadro libre). Si el día se pasa de su cupo, acomoda la semana: el último
--                        del mismo destino se va al día siguiente en primer lugar, hasta el último día del plan; lo que no cabe
--                        pasa a la semana siguiente. Con p_simular solo calcula y avisa. Deja todo en la bitácora con el usuario.
--   desp_evento.origen   'usuario' (lo hizo una persona en la pantalla) o 'sistema' (el Corredor, el lector del buzón o
--                        cualquier proceso sin persona). La pestaña Bitácora muestra solo lo de usuario.
-- =====================================================================================================

begin;

-- ---------------------------------------------------------------- origen de cada evento
do $$
begin
  if not exists (select 1 from information_schema.columns where table_schema = 'pamex' and table_name = 'desp_evento' and column_name = 'origen') then
    alter table pamex.desp_evento add column origen text not null default 'sistema' check (origen in ('usuario', 'sistema'));
    -- lo anterior: solo se sabe de persona lo que no puede venir de un archivo ni del buzón
    update pamex.desp_evento set origen = 'usuario'
     where tipo in ('imprevisto', 'ajuste_manual', 'confirmacion', 'descarte', 'config', 'tarifa', 'transportista', 'pedido', 'unidad', 'escenario');
  end if;
end $$;
-- Una sesión sin persona (llave de servicio en Supabase, «local-sistema» en la base local) es del sistema.
alter table pamex.desp_evento alter column origen set default
  (case when auth.uid() is null or coalesce(auth.jwt() ->> 'origen', '') = 'sistema' then 'sistema' else 'usuario' end);
-- La bitácora no se borra con el plan: si el motor reemplaza un borrador, sus eventos se quedan (sin plan)
alter table pamex.desp_evento drop constraint if exists desp_evento_plan_id_fkey;
alter table pamex.desp_evento add constraint desp_evento_plan_id_fkey foreign key (plan_id) references pamex.desp_plan(id) on delete set null;

create index if not exists desp_evento_usuario on pamex.desp_evento (id desc) where origen = 'usuario';

alter table pamex.desp_evento drop constraint if exists desp_evento_tipo_check;
alter table pamex.desp_evento add constraint desp_evento_tipo_check check (tipo in ('anulacion','corrida','imprevisto','ajuste_manual','confirmacion',
  'descarte','carga','cupo','config','tarifa','transportista','pedido','unidad','disponibilidad','pesos','escenario','escenarios','documentos',
  'salida','vobo','prioridad','rol'));

-- ---------------------------------------------------------------- prioridad
create table if not exists pamex.desp_prioridad (
  plan_id          bigint  not null references pamex.desp_plan(id) on delete cascade,
  fecha            date    not null,
  destino          text    not null,
  camion           integer not null,
  orden            integer not null check (orden > 0),
  actualizado_email text   default (auth.jwt() ->> 'email'),
  actualizado_en   timestamptz not null default now(),
  primary key (plan_id, fecha, destino, camion)
);
alter table pamex.desp_prioridad enable row level security;
drop policy if exists desp_prioridad_leer on pamex.desp_prioridad;
create policy desp_prioridad_leer on pamex.desp_prioridad for select to authenticated using (pamex.rol_actual() is not null);
revoke all on pamex.desp_prioridad from anon, authenticated;
grant select on pamex.desp_prioridad to authenticated;

-- Camiones de un día y destino en su orden: primero los que tienen prioridad guardada, luego el resto por número de cuadro.
create or replace function pamex._desp_orden(p_plan_id bigint, p_fecha date, p_destino text) returns integer[]
language sql stable security definer set search_path = pamex, public as $$
  select coalesce(array_agg(c.camion order by p.orden nulls last, c.camion), '{}')
    from (select distinct camion from pamex.desp_plan_tarima
           where plan_id = p_plan_id and fecha_plan = to_char(p_fecha, 'YYYY-MM-DD') and destino = p_destino and camion is not null) c
    left join pamex.desp_prioridad p on p.plan_id = p_plan_id and p.fecha = p_fecha and p.destino = p_destino and p.camion = c.camion
$$;

create or replace function pamex._desp_guardar_orden(p_plan_id bigint, p_fecha date, p_destino text, p_camiones integer[]) returns void
language plpgsql security definer set search_path = pamex, public as $$
begin
  delete from pamex.desp_prioridad where plan_id = p_plan_id and fecha = p_fecha and destino = p_destino;
  insert into pamex.desp_prioridad (plan_id, fecha, destino, camion, orden)
  select p_plan_id, p_fecha, p_destino, c, i from unnest(p_camiones) with ordinality as x(c, i);
end $$;
revoke all on function pamex._desp_orden(bigint, date, text) from public, anon, authenticated;
revoke all on function pamex._desp_guardar_orden(bigint, date, text, integer[]) from public, anon, authenticated;

-- Cupo de plataformas del día con el que corrió el plan (todas las rutas juntas). Vacío = el plan no trae cupo: no se acomoda.
create or replace function pamex._desp_cupo_plan(p_plan_id bigint, p_fecha date) returns integer
language sql stable security definer set search_path = pamex, public as $$
  select coalesce((p.kpis -> 'por_dia' -> to_char(p_fecha, 'YYYY-MM-DD') ->> 'cupo')::integer,
                  (p.cupos -> 'total' ->> to_char(p_fecha, 'YYYY-MM-DD'))::integer,
                  (select nullif(sum((v ->> to_char(p_fecha, 'YYYY-MM-DD'))::integer), 0)::integer
                     from jsonb_each(p.cupos) e(k, v) where k <> 'total' and jsonb_typeof(v) = 'object'))
    from pamex.desp_plan p where p.id = p_plan_id
$$;

-- Camiones (plataformas) del día en el plan, de todas las rutas.
create or replace function pamex._desp_camiones_dia(p_plan_id bigint, p_fecha date) returns integer
language sql stable security definer set search_path = pamex, public as $$
  select count(*)::integer from (select distinct destino, camion from pamex.desp_plan_tarima
                                   where plan_id = p_plan_id and fecha_plan = to_char(p_fecha, 'YYYY-MM-DD') and camion is not null) x
$$;

-- Pasa un camión a otro día (en el lugar p_orden de su destino) o, con p_fecha_nueva vacía, a la semana siguiente
-- (sus tarimas quedan «SIGUE EN FILA»). En el día nuevo toma el siguiente número de cuadro libre. Devuelve ese número.
create or replace function pamex._desp_pasar(p_plan_id bigint, p_fecha date, p_destino text, p_camion integer, p_fecha_nueva date, p_orden integer)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare v_n integer; v_mud boolean := p_camion > 100; v_lista integer[]; v_f text;
begin
  v_f := coalesce(to_char(p_fecha_nueva, 'YYYY-MM-DD'), 'SIGUE EN FILA');
  if p_fecha_nueva is not null then
    select coalesce(max(camion), case when v_mud then 100 else 0 end) + 1 into v_n from pamex.desp_plan_tarima
     where plan_id = p_plan_id and fecha_plan = v_f and destino = p_destino and (camion > 100) = v_mud;
  end if;
  update pamex.desp_plan_tarima
     set fecha_plan = v_f, camion = v_n, movido = 'MANUAL',
         datos = datos || jsonb_build_object('fecha_plan', v_f, 'camion_plan', v_n, 'movido', 'MANUAL')
   where plan_id = p_plan_id and fecha_plan = to_char(p_fecha, 'YYYY-MM-DD') and destino = p_destino and camion = p_camion;
  perform pamex._desp_guardar_orden(p_plan_id, p_fecha, p_destino, pamex._desp_orden(p_plan_id, p_fecha, p_destino));
  if p_fecha_nueva is not null then
    v_lista := pamex._desp_orden(p_plan_id, p_fecha_nueva, p_destino);
    v_lista := array_remove(v_lista, v_n);
    p_orden := greatest(1, least(p_orden, cardinality(v_lista) + 1));
    perform pamex._desp_guardar_orden(p_plan_id, p_fecha_nueva, p_destino, v_lista[1:p_orden - 1] || v_n || v_lista[p_orden:]);
  end if;
  return v_n;
end $$;

-- Cambia la prioridad de un camión y, si se pide, lo pasa a otro día (mismo destino). Si con eso el día se pasa de su cupo,
-- el último camión del mismo destino (que no sea el que entra ni tenga factura) se va al día siguiente en primer lugar, y así
-- hasta el último día del plan; lo que no cabe ahí pasa a la semana siguiente. p_simular: calcula y avisa sin guardar nada
-- (es lo que enseña la «Revisión de cambios»). Guardado, queda en la bitácora con el usuario y todo el acomodo.
drop function if exists pamex.desp_mover_camion(bigint, date, text, integer, date, integer, text);
create or replace function pamex.desp_mover_camion(p_plan_id bigint, p_fecha date, p_destino text, p_camion integer,
                                                   p_fecha_nueva date, p_orden integer, p_nota text default null, p_simular boolean default false)
returns jsonb language plpgsql security definer set search_path = pamex, public as $$
declare
  v_plan    record;
  v_nueva   date := coalesce(p_fecha_nueva, p_fecha);
  v_res     jsonb;
  v_pasos   jsonb := '[]';
  v_avisos  text[] := '{}';
  v_camion  integer;
  v_antes   integer;
  v_lugar   integer;
  v_tarimas integer;
  v_dia     date;
  v_entra   integer;
  v_sig     date;
  v_cupo    integer;
  v_total   integer;
  v_sale    integer;
  v_n       integer;
  v_t       integer;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  select id, semana, estado, (select array_agg(d order by d) from unnest(dias) d) as dias into v_plan from pamex.desp_plan where id = p_plan_id for update;
  if v_plan.id is null then raise exception 'PAMEX: El plan no existe.'; end if;
  if v_plan.estado = 'descartado' then raise exception 'PAMEX: El plan está descartado: no se le cambia nada.'; end if;
  if not (v_nueva = any(v_plan.dias)) then raise exception 'PAMEX: El % no es un día de este plan.', v_nueva; end if;
  select count(*) into v_tarimas from pamex.desp_plan_tarima
   where plan_id = p_plan_id and fecha_plan = to_char(p_fecha, 'YYYY-MM-DD') and destino = p_destino and camion = p_camion;
  if v_tarimas = 0 then raise exception 'PAMEX: El camión % de % del % ya no está en el plan. Vuelva a cargar la página.', p_camion, p_destino, p_fecha; end if;
  if v_nueva <> p_fecha and pamex._desp_con_factura(p_plan_id, p_fecha, p_destino, p_camion) then   -- 17_liga_facturas.sql
    raise exception 'PAMEX: El camión % de % del % ya tiene factura: no se cambia de día.', p_camion, p_destino, p_fecha;
  end if;
  v_antes := array_position(pamex._desp_orden(p_plan_id, p_fecha, p_destino), p_camion);

  begin                                                   -- al simular, todo lo de este bloque se deshace al final
    if v_nueva = p_fecha then
      v_camion := p_camion;
      v_lugar := greatest(1, least(coalesce(p_orden, 1), cardinality(pamex._desp_orden(p_plan_id, p_fecha, p_destino))));
      perform pamex._desp_guardar_orden(p_plan_id, p_fecha, p_destino,
        (select x[1:v_lugar - 1] || p_camion || x[v_lugar:] from (select array_remove(pamex._desp_orden(p_plan_id, p_fecha, p_destino), p_camion) x) y));
    else
      v_camion := pamex._desp_pasar(p_plan_id, p_fecha, p_destino, p_camion, v_nueva, coalesce(p_orden, 999));
      v_lugar := array_position(pamex._desp_orden(p_plan_id, v_nueva, p_destino), v_camion);
      -- acomodo: cada día que recibe un camión y se pasa de su cupo empuja uno al día siguiente
      v_dia := v_nueva; v_entra := v_camion;
      loop
        v_cupo := pamex._desp_cupo_plan(p_plan_id, v_dia);
        v_total := pamex._desp_camiones_dia(p_plan_id, v_dia);
        exit when v_cupo is null or v_total <= v_cupo;
        select c into v_sale from unnest(pamex._desp_orden(p_plan_id, v_dia, p_destino)) with ordinality o(c, i)
         where c <> v_entra
           and not pamex._desp_con_factura(p_plan_id, v_dia, p_destino, o.c)
         order by i desc limit 1;
        if v_sale is null then
          v_avisos := v_avisos || format('El %s queda con %s plataformas y el cupo es de %s: ningún otro camión de %s se puede pasar al día siguiente.',
                                         to_char(v_dia, 'DD/MM'), v_total, v_cupo, p_destino);
          exit;
        end if;
        select min(d) into v_sig from unnest(v_plan.dias) d where d > v_dia;
        select count(*) into v_t from pamex.desp_plan_tarima
         where plan_id = p_plan_id and fecha_plan = to_char(v_dia, 'YYYY-MM-DD') and destino = p_destino and camion = v_sale;
        v_n := pamex._desp_pasar(p_plan_id, v_dia, p_destino, v_sale, v_sig, 1);
        v_pasos := v_pasos || jsonb_build_object('camion', v_sale, 'de', v_dia, 'a', v_sig, 'camion_nuevo', v_n, 'tarimas', v_t);
        if v_sig is null then
          v_avisos := v_avisos || format('El cuadro #%s de %s (%s tarimas) ya no cabe en la semana: pasa a la semana siguiente.', v_sale, p_destino, v_t);
          exit;
        end if;
        v_dia := v_sig; v_entra := v_n; v_sale := null;
      end loop;
    end if;
    v_res := jsonb_build_object('camion', v_camion, 'orden', v_lugar, 'pasos', v_pasos, 'avisos', to_jsonb(v_avisos), 'simulado', p_simular);
    if not p_simular then
      insert into pamex.desp_evento (plan_id, tipo, detalle) values (p_plan_id, 'prioridad', jsonb_build_object(
        'semana', v_plan.semana, 'destino', p_destino, 'fecha', p_fecha, 'camion', p_camion, 'orden_antes', v_antes,
        'fecha_nueva', v_nueva, 'camion_nuevo', v_camion, 'orden', v_lugar, 'tarimas', v_tarimas, 'nota', nullif(trim(p_nota), ''),
        'acomodo', v_pasos, 'avisos', to_jsonb(v_avisos)));
    else
      raise sqlstate 'PX001';
    end if;
  exception when sqlstate 'PX001' then
    null;                                                 -- simulado: se deshace lo escrito y se devuelve el cálculo
  end;
  return v_res;
end $$;
revoke all on function pamex.desp_mover_camion(bigint, date, text, integer, date, integer, text, boolean) from public, anon;
grant execute on function pamex.desp_mover_camion(bigint, date, text, integer, date, integer, text, boolean) to authenticated;
revoke all on function pamex._desp_cupo_plan(bigint, date) from public, anon, authenticated;
revoke all on function pamex._desp_camiones_dia(bigint, date) from public, anon, authenticated;
revoke all on function pamex._desp_pasar(bigint, date, text, integer, date, integer) from public, anon, authenticated;

commit;

-- =====================================================================================================
-- PAMEX · 16 · Lo que necesita la vista Semana: asignar transportista a un camión y conservar los imprevistos
-- Ejecutar después de 15_prioridad.sql. Se puede repetir.
--
-- Qué crea (esquema pamex):
--   desp_asignar_transportista  una persona pone o cambia el transportista de un camión del plan. No se puede si ya tiene
--                               factura. Queda en la bitácora con el usuario y el motor ya no reemplaza ese borrador solo.
--   desp_ligar_imprevisto       después de guardar un imprevisto como versión nueva: hereda el orden de los camiones del plan
--                               de origen y suma las tarimas del imprevisto a la semana (fuente IMPREVISTO), para que la
--                               próxima corrida del motor también las tome.
--   desp_descartar_plan         igual que en 07; además quita de la semana las tarimas del imprevisto que solo estaban ahí.
-- =====================================================================================================

begin;

create or replace function pamex.desp_asignar_transportista(p_plan_id bigint, p_fecha date, p_destino text, p_camion integer,
                                                            p_transportista text, p_nota text default null)
returns void language plpgsql security definer set search_path = pamex, public as $$
declare v_plan record; v_f text := to_char(p_fecha, 'YYYY-MM-DD'); v_antes text; v_n integer; v_tr record;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  select id, semana, estado into v_plan from pamex.desp_plan where id = p_plan_id for update;
  if v_plan.id is null then raise exception 'PAMEX: El plan no existe.'; end if;
  if v_plan.estado = 'descartado' then raise exception 'PAMEX: El plan está descartado: no se le cambia nada.'; end if;
  select nombre, destinos, activo into v_tr from pamex.desp_transportista where upper(nombre) = upper(trim(p_transportista));
  if v_tr.nombre is null or not v_tr.activo then raise exception 'PAMEX: % no es un transportista activo.', coalesce(p_transportista, 'El transportista'); end if;
  if not (upper(p_destino) = any(v_tr.destinos) or (upper(p_destino) not in ('HUB', 'TOTO') and 'DIRECTA' = any(v_tr.destinos))) then
    raise exception 'PAMEX: % no va a %.', v_tr.nombre, p_destino;
  end if;
  select count(*), max(datos ->> 'transportista') into v_n, v_antes from pamex.desp_plan_tarima
   where plan_id = p_plan_id and fecha_plan = v_f and destino = p_destino and camion = p_camion;
  if v_n = 0 then raise exception 'PAMEX: El camión % de % del % ya no está en el plan. Vuelva a cargar la página.', p_camion, p_destino, p_fecha; end if;
  if pamex._desp_con_factura(p_plan_id, p_fecha, p_destino, p_camion) then       -- 17_liga_facturas.sql
    raise exception 'PAMEX: El camión % de % del % ya tiene factura: no se cambia de transportista.', p_camion, p_destino, p_fecha;
  end if;
  if v_antes is not distinct from v_tr.nombre then return; end if;
  update pamex.desp_plan_tarima set datos = datos || jsonb_build_object('transportista', v_tr.nombre)
   where plan_id = p_plan_id and fecha_plan = v_f and destino = p_destino and camion = p_camion;
  insert into pamex.desp_evento (plan_id, tipo, detalle) values (p_plan_id, 'ajuste_manual', jsonb_build_object('semana', v_plan.semana,
    'destino', p_destino, 'fecha', p_fecha, 'camion', p_camion, 'transportista_antes', v_antes, 'transportista', v_tr.nombre, 'nota', nullif(trim(p_nota), '')));
end $$;

create or replace function pamex.desp_ligar_imprevisto(p_origen_id bigint, p_plan_id bigint)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare v_semana text; n integer;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  select semana into v_semana from pamex.desp_plan where id = p_plan_id and origen_id = p_origen_id for update;
  if v_semana is null then raise exception 'PAMEX: Ese plan no sale del plan de origen.'; end if;
  -- el orden: vale para el camión que sigue siendo el mismo (mismo día, destino y cuadro, con alguna tarima en común)
  insert into pamex.desp_prioridad (plan_id, fecha, destino, camion, orden)
  select p_plan_id, o.fecha, o.destino, o.camion, row_number() over (partition by o.fecha, o.destino order by o.orden, o.camion)
    from pamex.desp_prioridad o
   where o.plan_id = p_origen_id and exists (
     select 1 from pamex.desp_plan_tarima a join pamex.desp_plan_tarima d on d.plan_id = p_plan_id and d.tarima_id = a.tarima_id
      where a.plan_id = p_origen_id and a.fecha_plan = to_char(o.fecha, 'YYYY-MM-DD') and a.destino = o.destino and a.camion = o.camion
        and d.fecha_plan = a.fecha_plan and d.destino = a.destino and d.camion = a.camion)
  on conflict do nothing;
  insert into pamex.desp_tarima (semana, tarima_id, codigo, descripcion, proveedor, ov, ofc, pais, cajas, m2, peso_bruto, destino,
                                 tipo, referencia, disponible, fecha_compromiso, familia, urgente, fuente)
  select v_semana, f.tarima_id, f.codigo, f.descripcion, upper(f.proveedor), nullif(f.ov, ''), nullif(f.ofc, ''), upper(nullif(f.pais, '')), f.cajas, f.m2, f.peso_bruto, upper(f.destino),
         coalesce(upper(f.tipo), 'REPEDIDO'), f.referencia, f.disponible, f.fecha_compromiso, f.familia, coalesce(f.urgente, 0)::smallint, 'IMPREVISTO'
    from pamex.desp_plan_tarima t
   cross join lateral jsonb_to_record(t.datos) as f(tarima_id text, codigo text, descripcion text, proveedor text, ov text, ofc text, pais text, cajas numeric,
         m2 numeric, peso_bruto numeric, destino text, tipo text, referencia text, disponible date, fecha_compromiso date, familia text, urgente numeric)
   where t.plan_id = p_plan_id and t.movido = 'IMPREVISTO'
  on conflict (semana, tarima_id) do nothing;
  get diagnostics n = row_count;
  return n;
end $$;

create or replace function pamex.desp_descartar_plan(p_plan_id bigint, p_nota text default null)
returns void language plpgsql security definer set search_path = pamex, public as $$
declare v_semana text;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  update pamex.desp_plan set estado = 'descartado', nota = coalesce(p_nota, nota) where id = p_plan_id and estado = 'borrador' returning semana into v_semana;
  if not found then raise exception 'PAMEX: Solo se descarta un plan en borrador.'; end if;
  delete from pamex.desp_tarima t
   where t.semana = v_semana and t.fuente = 'IMPREVISTO'
     and exists (select 1 from pamex.desp_plan_tarima x where x.plan_id = p_plan_id and x.tarima_id = t.tarima_id and x.movido = 'IMPREVISTO')
     and not exists (select 1 from pamex.desp_plan p join pamex.desp_plan_tarima x on x.plan_id = p.id and x.tarima_id = t.tarima_id
                      where p.semana = v_semana and p.id <> p_plan_id
                        and (p.estado = 'confirmado' or (p.estado = 'borrador' and p.escenario is null)));
  insert into pamex.desp_evento (plan_id, tipo, detalle) values (p_plan_id, 'descarte', jsonb_build_object('nota', p_nota));
end $$;

revoke all on function pamex.desp_asignar_transportista(bigint, date, text, integer, text, text) from public, anon;
revoke all on function pamex.desp_ligar_imprevisto(bigint, bigint) from public, anon;
revoke all on function pamex.desp_descartar_plan(bigint, text) from public, anon;
grant execute on function pamex.desp_asignar_transportista(bigint, date, text, integer, text, text) to authenticated;
grant execute on function pamex.desp_ligar_imprevisto(bigint, bigint) to authenticated;
grant execute on function pamex.desp_descartar_plan(bigint, text) to authenticated;

commit;

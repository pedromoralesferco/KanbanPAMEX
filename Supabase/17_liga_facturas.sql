-- =====================================================================================================
-- PAMEX · 17 · Qué factura es de qué camión del plan, por lo que lleva y no por su número
-- Ejecutar después de 16_semana.sql. Se puede repetir.
--
-- El camión No. 3 del armado no tiene por qué ser el tercero del plan: el armado se corrige, se cambia de orden o se hace por
-- fuera del plan. Por eso la factura se liga al camión del mismo día, destino y transportista que lleva lo mismo (códigos y
-- cajas). Si ninguno se le parece, la factura queda fuera del plan: no se le da avance a un camión que no es el suyo.
--
-- Qué crea (esquema pamex):
--   desp_liga_facturas     del plan que se le pide, cada factura vigente con su camión y qué tanto coincide (0 a 1)
--   v_desp_camion_factura  lo mismo como vista, para leerla con plan_id=eq.N
--   _desp_con_factura      si un camión del plan ya tiene factura (lo usan 15_prioridad.sql y 16_semana.sql)
-- =====================================================================================================

begin;

create or replace function pamex.desp_liga_facturas(p_plan_id bigint)
returns table (fecha date, destino text, camion integer, transportista text, factura text, armado integer, coincide numeric)
language plpgsql stable security invoker set search_path = pamex, public as $$
#variable_conflict use_column
declare
  x         record;
  v_usados  text[] := '{}';                               -- camiones del plan que ya tienen su carga
  v_listas  text[] := '{}';                               -- cargas facturadas que ya tienen su camión
begin
  for x in
    with dias as (select unnest(p.dias) as fecha from pamex.desp_plan p where p.id = p_plan_id),
    gb as (select g.* from pamex.desp_factura_gb g join dias using (fecha) where g.anulada_por is null),
    ar as (select a.* from pamex.desp_armado a join dias using (fecha)),
    una as (                                              -- cada factura con su camión del armado vigente; si el armado no la trae, el que dio su PDF
      select a.fecha, a.transportista, a.destino, min(a.camion) as armado, a.factura from ar a
       where a.factura is not null and not exists (select 1 from pamex.desp_factura_gb g where g.factura = a.factura and g.anulada_por is not null)
       group by a.fecha, a.transportista, a.destino, a.factura
      union all
      select g.fecha, g.transportista, g.destino,
             case when exists (select 1 from ar a where a.fecha = g.fecha and a.transportista = g.transportista and a.destino = g.destino
                                  and a.camion = g.camion and a.factura is not null) then null else g.camion end, g.factura
        from gb g where not exists (select 1 from ar a where a.factura = g.factura and a.fecha = g.fecha and a.transportista = g.transportista and a.destino = g.destino)
    ),
    carga as (                                            -- las facturas de un mismo camión del armado son una sola carga
      select u.fecha, u.transportista, u.destino, u.armado, array_agg(u.factura order by u.factura) as facturas,
             concat_ws('|', u.fecha, u.transportista, u.destino, coalesce('A' || u.armado, 'F' || u.factura)) as k
        from una u group by u.fecha, u.transportista, u.destino, u.armado, coalesce('A' || u.armado, 'F' || u.factura)
    ),
    lleva as (                                            -- lo que lleva cada carga: según sus facturas y según su armado
      select c.k, 'factura' as por, l ->> 'codigo' as codigo, sum((l ->> 'cajas')::numeric) as cajas
        from carga c join gb g on g.factura = any(c.facturas) cross join lateral jsonb_array_elements(g.lineas) l group by 1, 3
      union all
      select c.k, 'armado', a.codigo, sum(a.cajas)
        from carga c join ar a on a.fecha = c.fecha and a.transportista = c.transportista and a.destino = c.destino and a.camion = c.armado group by 1, 3
    ),
    plan as (
      select t.fecha_plan::date as fecha, t.destino, t.camion, upper(max(t.datos ->> 'transportista') over (partition by t.fecha_plan, t.destino, t.camion)) as transportista,
             t.datos ->> 'codigo' as codigo, coalesce((t.datos ->> 'cajas')::numeric, 0) as cajas
        from pamex.desp_plan_tarima t where t.plan_id = p_plan_id and t.camion is not null and t.fecha_plan ~ '^\d{4}-\d{2}-\d{2}$'
    ),
    cuadro as (select fecha, destino, camion, transportista, codigo, sum(cajas) as cajas from plan group by 1, 2, 3, 4, 5),
    tot_c as (select fecha, destino, camion, transportista, sum(cajas) as cajas from cuadro group by 1, 2, 3, 4),
    tot_l as (select k, por, sum(cajas) as cajas from lleva group by 1, 2),
    comun as (
      select l.k, l.por, q.fecha, q.destino, q.camion, sum(least(l.cajas, q.cajas)) as cajas
        from carga c join lleva l on l.k = c.k
        join cuadro q on q.fecha = c.fecha and q.destino = c.destino and q.transportista = c.transportista and q.codigo = l.codigo
       group by 1, 2, 3, 4, 5
    )
    select c.k, c.fecha, c.destino, c.transportista, c.armado, c.facturas, m.camion, max(m.cajas / greatest(tc.cajas, tl.cajas, 1)) as s
      from comun m join carga c on c.k = m.k join tot_l tl on tl.k = m.k and tl.por = m.por
      join tot_c tc on tc.fecha = m.fecha and tc.destino = m.destino and tc.camion = m.camion
     group by c.k, c.fecha, c.destino, c.transportista, c.armado, c.facturas, m.camion
    having max(m.cajas / greatest(tc.cajas, tl.cajas, 1)) >= 0.6
     order by s desc, c.fecha, c.destino, c.transportista, c.armado nulls last, c.k, m.camion      -- lo más parecido primero; empatados, en orden
  loop
    continue when x.k = any(v_listas) or concat_ws('|', x.fecha, x.destino, x.camion) = any(v_usados);
    v_listas := v_listas || x.k;
    v_usados := v_usados || concat_ws('|', x.fecha, x.destino, x.camion);
    return query select x.fecha, x.destino, x.camion, x.transportista, f, x.armado, round(x.s, 3) from unnest(x.facturas) f;
  end loop;
end $$;

create or replace view pamex.v_desp_camion_factura with (security_invoker = true) as
select p.id as plan_id, l.* from pamex.desp_plan p cross join lateral pamex.desp_liga_facturas(p.id) l;

create or replace function pamex._desp_con_factura(p_plan_id bigint, p_fecha date, p_destino text, p_camion integer)
returns boolean language sql stable security definer set search_path = pamex, public as $$
  select exists (select 1 from pamex.desp_liga_facturas(p_plan_id) l where l.fecha = p_fecha and l.destino = p_destino and l.camion = p_camion);
$$;

revoke all on function pamex.desp_liga_facturas(bigint) from public, anon;
grant execute on function pamex.desp_liga_facturas(bigint) to authenticated;
revoke all on function pamex._desp_con_factura(bigint, date, text, integer) from public, anon, authenticated;
revoke all on pamex.v_desp_camion_factura from anon, authenticated;
grant select on pamex.v_desp_camion_factura to authenticated;

commit;

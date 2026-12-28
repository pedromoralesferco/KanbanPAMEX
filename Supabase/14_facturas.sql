-- =====================================================================================================
-- PAMEX · 14 · Facturas de GB por camión, leídas del PDF que manda el agente en el hilo del VOBO
-- Ejecutar después de 13_vobo.sql. Se puede repetir.
--
-- Qué crea (esquema pamex):
--   desp_factura_gb        una fila por factura: hoja de ruta (día, transportista, destino), camión del armado al que
--                          corresponde por códigos y cajas, tarimas, cajas, peso, carta porte y manifiesto.
--   v_desp_factura         (se reemplaza la del 12) también cuenta las facturas leídas del PDF: así el estado del predio
--                          (en predio, despachada) llega a la hoja de ruta aunque el armado no traiga el número de factura.
--   desp_guardar_facturas  la usa el Corredor con lo que trae el lector del buzón. Si el armado de ese camión todavía no
--                          tiene el número de factura, se lo pone (así el estatus del predio la encuentra).
--   desp_anular_facturas   «Anular X / Correcta Y» en el correo que trae la factura nueva: X queda anotada como anulada
--                          (no se borra), deja de contar en su camión y las tarimas del armado que la tenían pasan a Y.
--                          Deja un evento «anulacion» en la bitácora. Ver docs/procesos_puntuales.md.
-- =====================================================================================================

begin;

create table if not exists pamex.desp_factura_gb (
  factura        text primary key check (factura ~ '^\d{1,12}$'),
  fecha          date not null,                       -- día de carga en México (el del asunto del VOBO)
  transportista  text not null,
  destino        text not null,
  camion         integer,                             -- camión del armado; vacío si no se encontró
  cuadra         text not null check (cuadra in ('exacto','parecido','sin camión','sin armado')),
  fecha_factura  date,
  tarimas        integer,
  cajas          numeric,
  m2             numeric,
  peso_bruto     numeric,
  peso_neto      numeric,
  cp             text,                                -- carta porte «1001-26» (por orden de número dentro del correo)
  mn             text,                                -- manifiesto
  lineas         jsonb not null check (jsonb_typeof(lineas) = 'array'),   -- [{codigo, m2, cajas}]
  asunto         text,
  recibido       timestamptz,
  cargado_en     timestamptz not null default now()
);
create index if not exists desp_factura_gb_hoja on pamex.desp_factura_gb (fecha, transportista, destino);

alter table pamex.desp_factura_gb add column if not exists anulada_por    text;          -- la factura correcta que la reemplazó
alter table pamex.desp_factura_gb add column if not exists anulada_en     timestamptz;   -- hora del correo que la anuló
alter table pamex.desp_factura_gb add column if not exists anulada_asunto text;
alter table pamex.desp_factura_gb add column if not exists anulada_de     text;          -- quién mandó ese correo

alter table pamex.desp_factura_gb enable row level security;
drop policy if exists desp_factura_gb_leer on pamex.desp_factura_gb;
create policy desp_factura_gb_leer on pamex.desp_factura_gb for select using (pamex.rol_actual() is not null);
revoke all on pamex.desp_factura_gb from anon, authenticated;
grant select on pamex.desp_factura_gb to authenticated;

-- p_filas: [{factura, camion, cuadra, fecha_factura, tarimas, cajas, m2, peso_bruto, peso_neto, cp, mn, lineas}]
create or replace function pamex.desp_guardar_facturas(p_fecha date, p_transportista text, p_destino text, p_filas jsonb,
                                                       p_asunto text default null, p_recibido timestamptz default null)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer; v_tr text := upper(trim(p_transportista)); v_de text := upper(trim(p_destino));
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if p_fecha is null or coalesce(v_tr, '') = '' or coalesce(v_de, '') = '' then
    raise exception 'PAMEX: A las facturas les falta el día, el transportista o el destino.';
  end if;
  if jsonb_typeof(p_filas) is distinct from 'array' or jsonb_array_length(p_filas) = 0 then raise exception 'PAMEX: No hay facturas.'; end if;
  if jsonb_array_length(p_filas) > 60 then raise exception 'PAMEX: Máximo 60 facturas por correo.'; end if;
  if exists (select 1 from jsonb_array_elements(p_filas) e where coalesce(e ->> 'factura', '') !~ '^\d{1,12}$') then
    raise exception 'PAMEX: La factura es un número.';
  end if;
  insert into pamex.desp_factura_gb (factura, fecha, transportista, destino, camion, cuadra, fecha_factura, tarimas, cajas, m2, peso_bruto,
                                     peso_neto, cp, mn, lineas, asunto, recibido)
  select e ->> 'factura', p_fecha, v_tr, v_de, (e ->> 'camion')::integer, coalesce(e ->> 'cuadra', 'sin armado'), (e ->> 'fecha_factura')::date,
         (e ->> 'tarimas')::integer, (e ->> 'cajas')::numeric, (e ->> 'm2')::numeric, (e ->> 'peso_bruto')::numeric, (e ->> 'peso_neto')::numeric,
         nullif(e ->> 'cp', ''), nullif(e ->> 'mn', ''), coalesce(e -> 'lineas', '[]'::jsonb), p_asunto, p_recibido
    from jsonb_array_elements(p_filas) e
  on conflict (factura) do update set fecha = excluded.fecha, transportista = excluded.transportista, destino = excluded.destino,
     camion = excluded.camion, cuadra = excluded.cuadra, fecha_factura = excluded.fecha_factura, tarimas = excluded.tarimas,
     cajas = excluded.cajas, m2 = excluded.m2, peso_bruto = excluded.peso_bruto, peso_neto = excluded.peso_neto,
     cp = coalesce(excluded.cp, desp_factura_gb.cp), mn = coalesce(excluded.mn, desp_factura_gb.mn), lineas = excluded.lineas,
     asunto = excluded.asunto, recibido = excluded.recibido, cargado_en = now();
  get diagnostics n = row_count;
  -- el armado sin número de factura lo recibe: todo el camión si lleva una sola; si lleva varias, cada tarima la de su código
  with f as (
    select e ->> 'factura' as factura, (e ->> 'camion')::integer as camion, e -> 'lineas' as lineas,
           count(*) over (partition by e ->> 'camion') as en_camion
      from jsonb_array_elements(p_filas) e where e ->> 'camion' is not null
  )
  update pamex.desp_armado a set factura = f.factura
    from f
   where a.fecha = p_fecha and a.transportista = v_tr and a.destino = v_de and a.factura is null and a.camion = f.camion
     and (f.en_camion = 1 or exists (select 1 from jsonb_array_elements(f.lineas) l where l ->> 'codigo' = a.codigo));
  insert into pamex.desp_evento (tipo, detalle) values ('salida', jsonb_build_object('facturas', n, 'fecha', p_fecha, 'transportista', v_tr,
    'destino', v_de, 'asunto', p_asunto));
  return n;
end $$;

-- p_filas: [{factura, correcta}]. Solo toca facturas de ese mismo día, transportista y destino.
drop function if exists pamex.desp_anular_facturas(date, text, text, jsonb, text, timestamptz);
create or replace function pamex.desp_anular_facturas(p_fecha date, p_transportista text, p_destino text, p_filas jsonb,
                                                      p_asunto text default null, p_recibido timestamptz default null, p_de text default null)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer := 0; k integer; x record; v_tr text := upper(trim(p_transportista)); v_de text := upper(trim(p_destino));
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if p_fecha is null or coalesce(v_tr, '') = '' or coalesce(v_de, '') = '' then
    raise exception 'PAMEX: A las facturas les falta el día, el transportista o el destino.';
  end if;
  if jsonb_typeof(p_filas) is distinct from 'array' then raise exception 'PAMEX: No hay facturas.'; end if;
  if jsonb_array_length(p_filas) > 60 then raise exception 'PAMEX: Máximo 60 facturas por correo.'; end if;
  for x in select e ->> 'factura' as factura, e ->> 'correcta' as correcta from jsonb_array_elements(p_filas) e loop
    if coalesce(x.factura, '') !~ '^\d{1,12}$' or coalesce(x.correcta, '') !~ '^\d{1,12}$' or x.factura = x.correcta then
      raise exception 'PAMEX: La factura anulada y la correcta son dos números distintos.';
    end if;
    update pamex.desp_factura_gb set anulada_de = p_de      -- ya estaba anotada, pero sin saber de quién era el correo
     where factura = x.factura and anulada_por = x.correcta and anulada_de is null and p_de is not null;
    if found then
      update pamex.desp_evento set detalle = detalle || jsonb_build_object('correo_de', p_de)
       where tipo = 'anulacion' and detalle ->> 'anulada' = x.factura and detalle ->> 'correo_de' is null;
    end if;
    insert into pamex.desp_factura_gb as g (factura, fecha, transportista, destino, cuadra, lineas, anulada_por, anulada_en, anulada_asunto, anulada_de)
    values (x.factura, p_fecha, v_tr, v_de, 'sin camión', '[]'::jsonb, x.correcta, coalesce(p_recibido, now()), p_asunto, p_de)
    on conflict (factura) do update set anulada_por = excluded.anulada_por, anulada_en = excluded.anulada_en, anulada_asunto = excluded.anulada_asunto,
           anulada_de = excluded.anulada_de
     where g.fecha = p_fecha and g.transportista = v_tr and g.destino = v_de and g.anulada_por is distinct from excluded.anulada_por;
    get diagnostics k = row_count;
    continue when k = 0;                                  -- ya estaba anotada, o es de otra hoja de ruta
    n := n + 1;
    update pamex.desp_armado set factura = x.correcta where fecha = p_fecha and transportista = v_tr and destino = v_de and factura = x.factura;
    insert into pamex.desp_evento (tipo, detalle) values ('anulacion', jsonb_build_object('anulada', x.factura, 'correcta', x.correcta, 'fecha', p_fecha,
      'transportista', v_tr, 'destino', v_de, 'asunto', p_asunto, 'correo_de', p_de, 'correo_en', p_recibido));
  end loop;
  return n;
end $$;

-- las primeras anulaciones se anotaron como «salida»: pasan a su propio tipo para verse en la bitácora
update pamex.desp_evento set tipo = 'anulacion' where tipo = 'salida' and detalle ? 'anulada';
update pamex.desp_evento e set detalle = e.detalle || jsonb_build_object('correo_en', g.anulada_en) from pamex.desp_factura_gb g
 where e.tipo = 'anulacion' and e.detalle ->> 'correo_en' is null and g.factura = e.detalle ->> 'anulada' and g.anulada_en is not null;

-- Igual que en 12_salidas.sql, más las facturas leídas del PDF (gb) y las anuladas.
create or replace view pamex.v_desp_factura with (security_invoker = true) as
with e as (                                            -- una fila por correo y factura (una fila del predio puede traer varias)
  select s.recibido, (s.recibido at time zone 'America/Guatemala')::date as dia, f.factura, r
    from pamex.desp_estatus s
    cross join lateral jsonb_array_elements(s.filas) r
    cross join lateral (select distinct m[1] as factura from regexp_matches(coalesce(r ->> 'factura', ''), '(\d{3,12})', 'g') m) f
), ult as (
  select distinct on (factura) factura, recibido, dia, r from e order by factura, recibido desc
), des as (
  select distinct on (factura) factura, recibido, r ->> 'despacho' as hora from e
   where upper(coalesce(r ->> 'ubicacion', '')) like '%DESPACHADO%' order by factura, recibido
), res as (
  select factura, min(recibido) as primera_vez, count(distinct recibido)::integer as correos from e group by factura
), arm as (
  select factura, min(fecha) as fecha_armado, string_agg(distinct transportista, ', ') as transportista, string_agg(distinct destino, ', ') as destino,
         min(camion) as camion, count(*)::integer as tarimas, bool_or(entrega) as entrega, string_agg(distinct ov, ', ') as ov,
         string_agg(distinct referencia, ', ') as referencia
    from pamex.desp_armado where factura is not null group by factura
), gb as (                                            -- la factura leída del PDF (14): sirve aunque el armado no traiga el número
  select factura, fecha, transportista, destino, camion, tarimas, anulada_por from pamex.desp_factura_gb
), todas as (
  select factura from arm union select factura from res union select factura from pamex.desp_factura_marca union select factura from gb
)
select t.factura, coalesce(a.fecha_armado, g.fecha) as fecha_armado, coalesce(a.transportista, g.transportista) as transportista,
       coalesce(a.destino, g.destino) as destino, coalesce(a.camion, g.camion) as camion, coalesce(a.tarimas, g.tarimas) as tarimas, a.entrega, a.ov, a.referencia,
       u.r ->> 'cabezal' as cabezal, u.r ->> 'plataforma' as plataforma, u.r ->> 'carta_porte' as carta_porte,
       u.r ->> 'transportista' as transportista_predio, u.r ->> 'estatus' as ultimo_estatus, u.r ->> 'ubicacion' as ultima_ubicacion,
       r.primera_vez, u.recibido as ultima_vez, r.correos, d.recibido as visto_despachado, d.hora as hora_despacho, sig.recibido as siguiente_estatus,
       m.despachado as despachado_manual, m.entregado, m.nota,
       case when g.anulada_por is not null then 'ANULADA'
            when m.entregado is not null then 'ENTREGADO'
            when m.despachado is not null or d.recibido is not null then 'DESPACHADO'
            when sig.recibido is not null then 'SALIO'
            when u.recibido is not null then 'EN PREDIO'
            else 'SIN ESTATUS' end as estado,
       case when g.anulada_por is not null then null
            when m.entregado is not null or m.despachado is not null then 'manual'
            when d.recibido is not null then 'correo'
            when sig.recibido is not null then 'deducido' end as como,
       case when g.anulada_por is null then
         coalesce(m.despachado, (d.recibido at time zone 'America/Guatemala')::date, case when sig.recibido is not null then u.dia end) end as salio_el
  from todas t
  left join arm a using (factura)
  left join gb g using (factura)
  left join ult u using (factura)
  left join des d using (factura)
  left join res r using (factura)
  left join pamex.desp_factura_marca m using (factura)
  left join lateral (select s.recibido from pamex.desp_estatus s
                      where (s.recibido at time zone 'America/Guatemala')::date > u.dia order by s.recibido limit 1) sig on true;

revoke all on pamex.v_desp_factura from anon, authenticated;
grant select on pamex.v_desp_factura to authenticated;

revoke all on function pamex.desp_guardar_facturas(date, text, text, jsonb, text, timestamptz) from public, anon;
grant execute on function pamex.desp_guardar_facturas(date, text, text, jsonb, text, timestamptz) to authenticated;
revoke all on function pamex.desp_anular_facturas(date, text, text, jsonb, text, timestamptz, text) from public, anon;
grant execute on function pamex.desp_anular_facturas(date, text, text, jsonb, text, timestamptz, text) to authenticated;

commit;

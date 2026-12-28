-- =====================================================================================================
-- PAMEX · 11 · El cuadro (camión) del plan como lote de Operación, y meta de 20 cuadros por día
-- Ejecutar después de 10_escenarios.sql. Se puede repetir. Si se vuelve a correr el 07, correr también este:
-- reemplaza desp_cargar_tarimas y desp_guardar_cupos.
--
-- Qué crea (esquema pamex):
--   desp_documento            OV de GB y OFC del país destino por repedido y marca (salen de los armados o las escribe una persona).
--                             Las tarimas que ya traen su OV (booking, directa) buscan su OFC por la OV: fila 'OV 4001234', '*'.
--                             La mudanza sin repedido ni OV los busca por semana y destino: 'MUDANZA 2026-S51 HUB'
--   desp_tarima.ofc / .pais   OFC y país propios de una tarima (booking, entrega directa, mudanza)
--   v_desp_lote               una fila por cuadro, OV, OFC y artículo, con las columnas de la plantilla de Cargas
--                             (OV_GB;ItemCode;Qty;OFC_Destino;Pais;ID_Lote;Tarimas;PesoBruto;PesoNeto;Incoterm;FechaLlegada)
--   desp_guardar_documentos   guarda las OV y OFC
-- Un cuadro = un lote: en Operación cada lote lleva una factura de GB, igual que cada camión del armado.
-- La vista no manda nada a Operación: solo deja listo lo que la carga necesita.
-- =====================================================================================================

begin;

create table if not exists pamex.desp_documento (
  referencia      text    not null,                        -- corte del repedido: 'GT 07-12', 'TOTO 27-11'; 'OV 4001234'; 'MUDANZA 2026-S51 HUB'
  proveedor       text    not null,                        -- marca; '*' = todas las del repedido
  ov              text    check (ov  ~ '^\d{1,12}$'),      -- OV de Grupo Barro
  ofc             text    check (ofc ~ '^\d{1,12}$'),      -- OFC del país destino (columna OFERTA del armado)
  pais            text    check (pais ~ '^[A-Z]{2}$'),     -- vacío: HUB y Toto son GT; a una entrega directa le falta
  fuente          text,
  actualizado_por uuid    default auth.uid(),
  actualizado_email text  default (auth.jwt() ->> 'email'),
  actualizado_en  timestamptz not null default now(),
  primary key (referencia, proveedor)
);
alter table pamex.desp_tarima add column if not exists ofc  text;
alter table pamex.desp_tarima add column if not exists pais text;

alter table pamex.desp_documento enable row level security;
drop policy if exists desp_documento_leer on pamex.desp_documento;
create policy desp_documento_leer on pamex.desp_documento for select to authenticated using (pamex.rol_actual() is not null);
revoke all on pamex.desp_documento from anon, authenticated;
grant select on pamex.desp_documento to authenticated;

-- Igual que en 07, más ofc y pais. La lista de mudanza (p_fuente = 'MUDANZA') es un anexo: se carga y se quita sin tocar
-- las demás tarimas, y cargar las demás no la borra. Si una tarima está en las dos, vale la de la operación normal.
create or replace function pamex.desp_cargar_tarimas(p_semana text, p_filas jsonb, p_fuente text default null)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if p_semana !~ '^\d{4}-S\d{2}$' then raise exception 'PAMEX: Semana inválida (use AAAA-Snn).'; end if;
  if jsonb_typeof(p_filas) <> 'array' or (jsonb_array_length(p_filas) = 0 and coalesce(p_fuente, '') not in ('MUDANZA', 'BI HUB')) then raise exception 'PAMEX: No hay tarimas.'; end if;
  if jsonb_array_length(p_filas) > 10000 then raise exception 'PAMEX: Máximo 10,000 tarimas por carga.'; end if;

  if p_fuente = 'MUDANZA' and exists (select 1 from jsonb_array_elements(p_filas) e where upper(e ->> 'tipo') is distinct from 'MUDANZA') then
    raise exception 'PAMEX: La lista de mudanza solo lleva tarimas de mudanza.';
  end if;

  delete from pamex.desp_tarima where semana = p_semana and (fuente = p_fuente or (p_fuente is null and fuente is distinct from 'MUDANZA'));
  if p_fuente like 'repedido %' then                   -- el Excel de un repedido manda sobre lo que el BI traía de ese mismo
    delete from pamex.desp_tarima where semana = p_semana and fuente = 'BI HUB' and referencia in (select e ->> 'referencia' from jsonb_array_elements(p_filas) e);
  end if;
  if p_fuente is distinct from 'MUDANZA' then
    delete from pamex.desp_tarima where semana = p_semana and fuente = 'MUDANZA' and tarima_id in (select e ->> 'tarima_id' from jsonb_array_elements(p_filas) e);
  end if;
  insert into pamex.desp_tarima (semana, tarima_id, codigo, descripcion, proveedor, ov, ofc, pais, cajas, m2, peso_bruto, destino,
                                 tipo, referencia, disponible, fecha_compromiso, familia, adu, meses, disp, crit, urgente, fuente)
  select p_semana, f.tarima_id, f.codigo, f.descripcion, upper(f.proveedor), f.ov, f.ofc, upper(f.pais), f.cajas, f.m2, f.peso_bruto, upper(f.destino),
         coalesce(upper(f.tipo), 'REPEDIDO'), f.referencia, f.disponible, f.fecha_compromiso, f.familia, f.adu, f.meses,
         f.disp, f.crit, f.urgente, p_fuente
  from jsonb_to_recordset(p_filas) as f(tarima_id text, codigo text, descripcion text, proveedor text, ov text, ofc text, pais text, cajas numeric,
       m2 numeric, peso_bruto numeric, destino text, tipo text, referencia text, disponible date, fecha_compromiso date,
       familia text, adu numeric, meses numeric, disp numeric, crit numeric, urgente smallint)
  where p_fuente is distinct from 'MUDANZA' or not exists (select 1 from pamex.desp_tarima y where y.semana = p_semana and y.tarima_id = f.tarima_id);
  get diagnostics n = row_count;
  insert into pamex.desp_evento (tipo, detalle) values ('carga', jsonb_build_object('semana', p_semana, 'fuente', p_fuente, 'tarimas', n));
  return n;
end $$;

-- p_filas: [{"referencia","proveedor","ov","ofc","pais"?}]; ov y ofc vacías = se borra la fila.
-- p_solo_vacios: lo que viene de un armado completa lo que falta, pero no pisa lo que ya había.
create or replace function pamex.desp_guardar_documentos(p_filas jsonb, p_fuente text default null, p_solo_vacios boolean default false)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer := 0; f record; a pamex.desp_documento;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if jsonb_typeof(p_filas) is distinct from 'array' then raise exception 'PAMEX: Documentos inválidos.'; end if;
  for f in select upper(trim(referencia)) as ref, upper(trim(proveedor)) as prov, nullif(trim(ov), '') as ov, nullif(trim(ofc), '') as ofc,
                  upper(nullif(trim(pais), '')) as pais
             from jsonb_to_recordset(p_filas) as x(referencia text, proveedor text, ov text, ofc text, pais text) loop
    if coalesce(f.ref, '') = '' or coalesce(f.prov, '') = '' then raise exception 'PAMEX: Falta el repedido o la marca.'; end if;
    if f.ov !~ '^\d{1,12}$' or f.ofc !~ '^\d{1,12}$' then raise exception 'PAMEX: % %: la OV y la OFC son números.', f.ref, f.prov; end if;
    if f.pais !~ '^[A-Z]{2}$' then raise exception 'PAMEX: % %: el país son dos letras (GT, SV, HN).', f.ref, f.prov; end if;
    if f.ref ~ '^OV ' and f.ov is not null and f.ref <> 'OV ' || f.ov then raise exception 'PAMEX: %: la OV no coincide.', f.ref; end if;
    a := null;
    select * into a from pamex.desp_documento where referencia = f.ref and proveedor = f.prov;
    if p_solo_vacios and a.referencia is not null then
      -- la OV y la OFC van en pareja: solo se completa si lo que ya está coincide
      if (a.ov is not null and a.ov is distinct from f.ov) or (a.ofc is not null and a.ofc is distinct from f.ofc) then continue; end if;
      f.pais := coalesce(a.pais, f.pais);
    end if;
    if f.ofc is null and (f.ov is null or f.ref ~ '^OV ') then
      delete from pamex.desp_documento where referencia = f.ref and proveedor = f.prov;
      if found then n := n + 1; end if;
      continue;
    end if;
    if a.referencia is not null and (a.ov, a.ofc, a.pais) is not distinct from (f.ov, f.ofc, f.pais) then continue; end if;
    insert into pamex.desp_documento (referencia, proveedor, ov, ofc, pais, fuente) values (f.ref, f.prov, f.ov, f.ofc, f.pais, p_fuente)
    on conflict (referencia, proveedor) do update set ov = excluded.ov, ofc = excluded.ofc, pais = excluded.pais, fuente = excluded.fuente,
       actualizado_por = auth.uid(), actualizado_email = auth.jwt() ->> 'email', actualizado_en = now();
    n := n + 1;
  end loop;
  if n > 0 then
    insert into pamex.desp_evento (tipo, detalle) values ('documentos', jsonb_build_object('filas', n, 'fuente', p_fuente));
  end if;
  return n;
end $$;

-- El cuadro como lote. Los documentos se buscan al consultar: al escribir una OV, los planes ya hechos quedan completos.
--   ov, ofc, pais   los de la tarima. Si trae OV sin OFC, la OFC de esa OV; si no trae OV, las de su repedido y marca
--   qty             cajas (la unidad de la OV y la OFC en SAP)
--   peso_neto       95% del bruto, como en los armados de Importaciones
--   fecha_llegada   GT: el día siguiente a la salida (sábado → lunes). Otros países: vacía, la columna es opcional
--   incoterm        vacío: la columna es opcional
--   id_lote         AAAAMMDD-DESTINO-nn (mudanza: Mnn). El mismo cuadro conserva su ID si el plan se vuelve a confirmar
--   falta           qué le falta a la línea para poder cargarse
create or replace view pamex.v_desp_lote with (security_invoker = true) as
with t as (
  select x.plan_id, x.fecha_plan::date as fecha, x.destino, x.camion, x.clase = 'MUDANZA' as mudanza, x.datos ->> 'transportista' as transportista,
         x.datos ->> 'codigo' as codigo, x.datos ->> 'descripcion' as descripcion,
         coalesce(o.ov, d.ov) as ov, coalesce(nullif(trim(x.datos ->> 'ofc'), ''), d.ofc) as ofc,
         coalesce(nullif(x.datos ->> 'pais', ''), d.pais, case when x.destino in ('HUB', 'TOTO') then 'GT' end) as pais,
         (x.datos ->> 'cajas')::numeric as cajas, (x.datos ->> 'peso_bruto')::numeric as kg
    from pamex.desp_plan_tarima x
    join pamex.desp_plan pl on pl.id = x.plan_id
    cross join lateral (select nullif(trim(x.datos ->> 'ov'), '') as ov, coalesce(upper(nullif(trim(x.datos ->> 'referencia'), '')),
      case when x.clase = 'MUDANZA' then 'MUDANZA ' || pl.semana || ' ' || upper(x.destino) end) as ref) o
    left join lateral (
      select c.ov, c.ofc, c.pais
        from pamex.desp_documento c
       where case when o.ov is not null then c.ov = o.ov
                  else c.referencia = o.ref and c.proveedor in (upper(x.datos ->> 'proveedor'), '*') end
       order by c.ofc is null, c.referencia = o.ref desc nulls last, c.proveedor = '*', c.actualizado_en desc limit 1) d on true
   where x.camion is not null and x.fecha_plan ~ '^\d{4}-\d{2}-\d{2}$'
), l as (
  select plan_id, fecha, destino, camion, bool_or(mudanza) as mudanza, max(transportista) as transportista, ov, ofc, pais, codigo,
         max(descripcion) as descripcion, count(*)::integer as tarimas, case when count(cajas) = count(*) then round(sum(cajas), 2) end as qty,
         round(sum(kg), 2) as peso_bruto
    from t group by plan_id, fecha, destino, camion, ov, ofc, pais, codigo
)
select l.plan_id, p.semana, p.estado as plan_estado, l.fecha, l.destino, l.camion, l.transportista, l.mudanza,
       to_char(l.fecha, 'YYYYMMDD') || '-' || left(trim(both '-' from upper(regexp_replace(l.destino, '[^A-Za-z0-9]+', '-', 'g'))), 30) || '-' ||
         case when l.camion > 100 then 'M' || lpad((l.camion - 100)::text, 2, '0') else lpad(l.camion::text, 2, '0') end as id_lote,
       row_number() over (partition by l.plan_id, l.fecha, l.destino, l.camion order by l.ov, l.ofc, l.codigo)::integer as num_fila,
       l.ov as ov_gb, l.codigo as itemcode, l.descripcion, l.qty, l.ofc as ofc_destino, l.pais, l.tarimas, l.peso_bruto,
       round(l.peso_bruto * 0.95, 2) as peso_neto, null::text as incoterm,
       case when l.pais = 'GT' then l.fecha + case when extract(isodow from l.fecha) = 6 then 2 else 1 end end as fecha_llegada,
       array_remove(array[case when l.ov is null or l.ov !~ '^\d+$' then 'OV' end, case when l.ofc is null or l.ofc !~ '^\d+$' then 'OFC' end,
         case when l.pais is null then 'país' end, case when l.qty is null or l.qty <= 0 or l.qty <> trunc(l.qty) then 'cantidad' end], null) as falta
  from l join pamex.desp_plan p on p.id = l.plan_id;
revoke all on pamex.v_desp_lote from anon, authenticated;
grant select on pamex.v_desp_lote to authenticated;

revoke all on function pamex.desp_cargar_tarimas(text, jsonb, text)          from public, anon;
revoke all on function pamex.desp_guardar_documentos(jsonb, text, boolean)   from public, anon;
grant execute on function pamex.desp_cargar_tarimas(text, jsonb, text)        to authenticated;
grant execute on function pamex.desp_guardar_documentos(jsonb, text, boolean) to authenticated;

-- Igual que en 07, con la meta del día según la mudanza: apagada, la meta es el máximo de prioridades.
create or replace function pamex.desp_guardar_cupos(p_filas jsonb)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer := 0; f record; v_meta integer; v_antes integer;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  select case when (parametros ->> 'mudanza_activa')::boolean is true then (parametros ->> 'plataformas_default')::integer
              else least((parametros ->> 'plataformas_default')::integer, (parametros ->> 'prioridades_max')::integer) end into v_meta
    from pamex.desp_config order by id desc limit 1;
  v_meta := coalesce(v_meta, 15);
  for f in select * from jsonb_to_recordset(p_filas) as x(fecha date, plataformas integer, causa text) loop
    if f.fecha is null then raise exception 'PAMEX: Falta la fecha del cupo.'; end if;
    v_antes := null;
    select plataformas into v_antes from pamex.desp_cupo where fecha = f.fecha;
    if f.plataformas is null or (f.plataformas = v_meta and nullif(trim(f.causa), '') is null) then
      delete from pamex.desp_cupo where fecha = f.fecha;
    else
      if f.plataformas <> v_meta and nullif(trim(f.causa), '') is null then
        raise exception 'PAMEX: El cupo del % (% plataformas) no es la meta de %: indique la causa.', f.fecha, f.plataformas, v_meta;
      end if;
      insert into pamex.desp_cupo (fecha, plataformas, causa) values (f.fecha, f.plataformas, trim(f.causa))
      on conflict (fecha) do update set plataformas = excluded.plataformas, causa = excluded.causa,
         actualizado_por = auth.uid(), actualizado_email = auth.jwt() ->> 'email', actualizado_en = now();
    end if;
    if coalesce(v_antes, v_meta) is distinct from coalesce(f.plataformas, v_meta) then
      insert into pamex.desp_evento (tipo, detalle) values ('cupo', jsonb_build_object('semana', to_char(f.fecha, 'IYYY-"S"IW'),
        'fecha', f.fecha, 'antes', coalesce(v_antes, v_meta), 'despues', coalesce(f.plataformas, v_meta), 'nota', f.causa));
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;
revoke all on function pamex.desp_guardar_cupos(jsonb) from public, anon;
grant execute on function pamex.desp_guardar_cupos(jsonb) to authenticated;

-- Meta del 17/12/2026: 20 cuadros por día, 12 a 15 de prioridades y el resto de mudanza. Es una versión nueva de la
-- configuración (la anterior queda en el historial); si alguien ya puso otra meta o tope, se respetan. La mudanza queda
-- apagada hasta que un administrador la encienda (mudanza_activa).
insert into pamex.desp_config (parametros, nota, creado_por)
select c.parametros || jsonb_build_object('prioridades_min', 12, 'prioridades_max', 15)
       || case when c.parametros ->> 'plataformas_default' = '15' then '{"plataformas_default": 20}'::jsonb else '{}'::jsonb end
       || case when c.parametros ->> 'tope_semanal' = '90' then '{"tope_semanal": 120}'::jsonb else '{}'::jsonb end,
       'Meta de 20 cuadros por día: 12 a 15 de prioridades y el resto de mudanza (17/12/2026)', null
  from (select parametros from pamex.desp_config order by id desc limit 1) c
 where not (c.parametros ? 'prioridades_max');

commit;

-- =====================================================================================================
-- PAMEX · 12 · Qué camiones ya salieron: factura del armado + correos «Estatus de unidades» del predio
-- Ejecutar después de 11_lotes.sql. Se puede repetir.
--
-- Qué crea (esquema pamex):
--   desp_armado           una fila por tarima de los armados de Importaciones, con su camión y su factura de GB.
--                         Un armado nuevo del mismo día, transportista y destino (la versión con factura) reemplaza al anterior.
--   desp_estatus          cada correo «Estatus de unidades» del predio: la tabla tal como vino, por hora de recepción
--   desp_factura_marca    lo que marca una persona: despachado o entregado (para lo que no sale en los correos)
--   v_desp_factura        una fila por factura con su estado:
--                           ENTREGADO    marcado a mano
--                           DESPACHADO   el correo dice «DESPACHADO DE MX», o se marcó a mano
--                           SALIO        estaba en el predio y ya no aparece en los estatus de un día posterior (deducido)
--                           EN PREDIO    aparece en el último estatus que la menciona y no hay estatus de días posteriores
--                           SIN ESTATUS  está en un armado, pero ningún estatus la menciona
--   v_desp_tarima_salida  las tarimas de cada semana que ya salieron: misma tarima_id que en el armado, o el mismo corte
--                         (o la misma OV) y código, contadas una a una. El booking va
--                         por OV: el armado lo rotula con otra fecha («BOOK 09-12» el del 08/12). El motor no las vuelve a planificar.
--   desp_guardar_armado, desp_guardar_estatus, desp_marcar_factura
-- =====================================================================================================

begin;

alter table pamex.desp_evento drop constraint if exists desp_evento_tipo_check;
alter table pamex.desp_evento add constraint desp_evento_tipo_check check (tipo in ('anulacion','corrida','imprevisto','ajuste_manual','confirmacion',
  'descarte','carga','cupo','config','tarifa','transportista','pedido','unidad','disponibilidad','pesos','escenario','escenarios','documentos',
  'salida','vobo','prioridad','rol'));

create table if not exists pamex.desp_armado (
  fecha         date    not null,                      -- día de salida de México que dice el nombre del archivo
  transportista text    not null,
  destino       text    not null,                      -- HUB, TOTO o el cliente de una entrega directa
  fila          integer not null,                      -- orden de la tarima en el archivo
  entrega       boolean not null default false,
  camion        integer not null,
  factura       text    check (factura ~ '^\d{1,12}$'),  -- vacía en el armado que se manda antes de facturar
  tarima_id     text    not null,
  referencia    text,                                  -- corte del repedido: 'GT 27-11'
  proveedor     text,
  codigo        text,
  ov            text,
  ofc           text,
  cajas         numeric,
  peso_bruto    numeric,
  archivo       text,
  cargado_en    timestamptz not null default now(),
  primary key (fecha, transportista, destino, fila)
);
create index if not exists desp_armado_factura on pamex.desp_armado (factura);
create index if not exists desp_armado_tarima on pamex.desp_armado (tarima_id);

create table if not exists pamex.desp_estatus (
  recibido   timestamptz primary key,                  -- hora en que llegó el correo
  asunto     text,
  filas      jsonb not null check (jsonb_typeof(filas) = 'array'),   -- cabezal, plataforma, factura, estatus, ubicacion, despacho...
  fuente     text,
  cargado_en timestamptz not null default now()
);

create table if not exists pamex.desp_factura_marca (
  factura           text primary key check (factura ~ '^\d{1,12}$'),
  despachado        date,
  entregado         date,
  nota              text,
  actualizado_por   uuid default auth.uid(),
  actualizado_email text default (auth.jwt() ->> 'email'),
  actualizado_en    timestamptz not null default now(),
  check (entregado is null or despachado is null or entregado >= despachado)
);

do $$
declare t text;
begin
  foreach t in array array['desp_armado','desp_estatus','desp_factura_marca'] loop
    execute format('alter table pamex.%I enable row level security', t);
    execute format('drop policy if exists %I on pamex.%I', t || '_leer', t);
    execute format('create policy %I on pamex.%I for select to authenticated using (pamex.rol_actual() is not null)', t || '_leer', t);
    execute format('revoke all on pamex.%I from anon, authenticated', t);
    execute format('grant select on pamex.%I to authenticated', t);
  end loop;
end $$;

-- p_filas: [{camion, factura, tarima_id, referencia, proveedor, codigo, ov, ofc, cajas, peso_bruto}] en el orden del archivo.
create or replace function pamex.desp_guardar_armado(p_fecha date, p_transportista text, p_destino text, p_entrega boolean, p_filas jsonb,
                                                     p_archivo text default null)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if p_fecha is null or coalesce(trim(p_transportista), '') = '' or coalesce(trim(p_destino), '') = '' then
    raise exception 'PAMEX: Al armado le falta el día, el transportista o el destino.';
  end if;
  if jsonb_typeof(p_filas) is distinct from 'array' or jsonb_array_length(p_filas) = 0 then raise exception 'PAMEX: El armado no tiene tarimas.'; end if;
  if jsonb_array_length(p_filas) > 5000 then raise exception 'PAMEX: Máximo 5,000 tarimas por armado.'; end if;
  if exists (select 1 from jsonb_array_elements(p_filas) e where coalesce(e ->> 'factura', '') !~ '^(\d{1,12})?$') then
    raise exception 'PAMEX: La factura es un número.';
  end if;
  delete from pamex.desp_armado where fecha = p_fecha and transportista = upper(trim(p_transportista)) and destino = upper(trim(p_destino));
  insert into pamex.desp_armado (fecha, transportista, destino, fila, entrega, camion, factura, tarima_id, referencia, proveedor, codigo, ov, ofc,
                                 cajas, peso_bruto, archivo)
  select p_fecha, upper(trim(p_transportista)), upper(trim(p_destino)), x.n::integer, coalesce(p_entrega, false), (x.e ->> 'camion')::integer,
         nullif(x.e ->> 'factura', ''), x.e ->> 'tarima_id', upper(nullif(trim(x.e ->> 'referencia'), '')), upper(x.e ->> 'proveedor'),
         x.e ->> 'codigo', nullif(x.e ->> 'ov', ''), nullif(x.e ->> 'ofc', ''), (x.e ->> 'cajas')::numeric, (x.e ->> 'peso_bruto')::numeric, p_archivo
    from jsonb_array_elements(p_filas) with ordinality as x(e, n);
  get diagnostics n = row_count;
  insert into pamex.desp_evento (tipo, detalle) values ('salida', jsonb_build_object('armado', p_archivo, 'tarimas', n,
    'facturas', (select count(distinct factura) from pamex.desp_armado where fecha = p_fecha and transportista = upper(trim(p_transportista))
                                                                         and destino = upper(trim(p_destino)))));
  return n;
end $$;

-- Un correo de estatus. Si se vuelve a cargar el mismo correo (misma hora), se reemplaza. Devuelve cuántas facturas trae.
create or replace function pamex.desp_guardar_estatus(p_recibido timestamptz, p_asunto text, p_filas jsonb, p_fuente text default null)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer; v_antes jsonb;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if p_recibido is null or p_recibido > now() + interval '1 day' then raise exception 'PAMEX: Falta la hora del correo de estatus.'; end if;
  if jsonb_typeof(p_filas) is distinct from 'array' or jsonb_array_length(p_filas) = 0 then raise exception 'PAMEX: El estatus no trae camiones.'; end if;
  if jsonb_array_length(p_filas) > 500 then raise exception 'PAMEX: Máximo 500 camiones por estatus.'; end if;
  select filas into v_antes from pamex.desp_estatus where recibido = p_recibido;
  insert into pamex.desp_estatus (recibido, asunto, filas, fuente) values (p_recibido, p_asunto, p_filas, p_fuente)
  on conflict (recibido) do update set asunto = excluded.asunto, filas = excluded.filas, fuente = excluded.fuente, cargado_en = now();
  select count(distinct m[1]) into n from jsonb_array_elements(p_filas) r, regexp_matches(coalesce(r ->> 'factura', ''), '(\d{3,12})', 'g') m;
  if v_antes is distinct from p_filas then
    insert into pamex.desp_evento (tipo, detalle) values ('salida', jsonb_build_object('estatus', p_recibido, 'camiones', jsonb_array_length(p_filas),
      'facturas', n));
  end if;
  return n;
end $$;

-- Marca a mano. Las dos fechas y la nota vacías = se quita la marca.
create or replace function pamex.desp_marcar_factura(p_factura text, p_despachado date default null, p_entregado date default null, p_nota text default null)
returns void language plpgsql security definer set search_path = pamex, public as $$
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if coalesce(p_factura, '') !~ '^\d{1,12}$' then raise exception 'PAMEX: La factura es un número.'; end if;
  if p_entregado < p_despachado then raise exception 'PAMEX: La entrega no puede ser antes del despacho.'; end if;
  if p_despachado is null and p_entregado is null and nullif(trim(p_nota), '') is null then
    delete from pamex.desp_factura_marca where factura = p_factura;
  else
    insert into pamex.desp_factura_marca (factura, despachado, entregado, nota) values (p_factura, p_despachado, p_entregado, nullif(trim(p_nota), ''))
    on conflict (factura) do update set despachado = excluded.despachado, entregado = excluded.entregado, nota = excluded.nota,
       actualizado_por = auth.uid(), actualizado_email = auth.jwt() ->> 'email', actualizado_en = now();
  end if;
  insert into pamex.desp_evento (tipo, detalle) values ('salida', jsonb_build_object('factura', p_factura, 'despachado', p_despachado,
    'entregado', p_entregado, 'nota', p_nota));
end $$;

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
), todas as (
  select factura from arm union select factura from res union select factura from pamex.desp_factura_marca
)
select t.factura, a.fecha_armado, a.transportista, a.destino, a.camion, a.tarimas, a.entrega, a.ov, a.referencia,
       u.r ->> 'cabezal' as cabezal, u.r ->> 'plataforma' as plataforma, u.r ->> 'carta_porte' as carta_porte,
       u.r ->> 'transportista' as transportista_predio, u.r ->> 'estatus' as ultimo_estatus, u.r ->> 'ubicacion' as ultima_ubicacion,
       r.primera_vez, u.recibido as ultima_vez, r.correos, d.recibido as visto_despachado, d.hora as hora_despacho, sig.recibido as siguiente_estatus,
       m.despachado as despachado_manual, m.entregado, m.nota,
       case when m.entregado is not null then 'ENTREGADO'
            when m.despachado is not null or d.recibido is not null then 'DESPACHADO'
            when sig.recibido is not null then 'SALIO'
            when u.recibido is not null then 'EN PREDIO'
            else 'SIN ESTATUS' end as estado,
       case when m.entregado is not null or m.despachado is not null then 'manual'
            when d.recibido is not null then 'correo'
            when sig.recibido is not null then 'deducido' end as como,
       coalesce(m.despachado, (d.recibido at time zone 'America/Guatemala')::date, case when sig.recibido is not null then u.dia end) as salio_el
  from todas t
  left join arm a using (factura)
  left join ult u using (factura)
  left join des d using (factura)
  left join res r using (factura)
  left join pamex.desp_factura_marca m using (factura)
  left join lateral (select s.recibido from pamex.desp_estatus s
                      where (s.recibido at time zone 'America/Guatemala')::date > u.dia order by s.recibido limit 1) sig on true;

create or replace view pamex.v_desp_tarima_salida with (security_invoker = true) as
with a as (                                            -- tarimas de los camiones que ya salieron
  select x.fecha, x.transportista, x.destino, x.fila, x.camion, x.tarima_id, x.codigo, x.factura, f.estado, f.como, f.salio_el,
         case when upper(x.referencia) like 'BOOK%' and x.ov is not null then 'OV ' || x.ov else coalesce(x.referencia, 'OV ' || x.ov) end as llave
    from pamex.desp_armado x join pamex.v_desp_factura f on f.factura = x.factura
   where f.estado in ('DESPACHADO', 'SALIO', 'ENTREGADO')
), t as (
  select semana, tarima_id, codigo, case when upper(trim(referencia)) like 'BOOK%' and ov is not null then 'OV ' || ov
         else coalesce(upper(nullif(trim(referencia), '')), 'OV ' || ov) end as llave, fuente from pamex.desp_tarima
), exacta as (                                         -- misma tarima_id (los planes armados desde los armados). Si el armado repite
  select distinct on (t.semana, t.tarima_id)            -- un ID, la otra fila queda para el conteo por corte y código
         t.semana, t.tarima_id, a.fecha, a.transportista, a.destino, a.fila, a.camion, a.factura, a.estado, a.como, a.salio_el, 'tarima' as por
    from t join a on a.tarima_id = t.tarima_id
   order by t.semana, t.tarima_id, a.salio_el, a.fecha, a.camion, a.fila
), rt as (                                             -- las demás: mismo corte (u OV) y código, una a una
  select t.*, row_number() over (partition by t.semana, t.llave, t.codigo order by t.tarima_id) as n
    from t where t.llave is not null and t.fuente is distinct from 'BI HUB'    -- lo del BI es el saldo: lo despachado ya viene restado
     and not exists (select 1 from exacta e where e.semana = t.semana and e.tarima_id = t.tarima_id)
), ra as (
  select s.semana, a.*, row_number() over (partition by s.semana, a.llave, a.codigo order by a.salio_el, a.fecha, a.camion, a.fila) as n
    from a join (select distinct semana, llave, codigo from rt) s on s.llave = a.llave and s.codigo = a.codigo
   where not exists (select 1 from exacta e where e.semana = s.semana and (e.fecha, e.transportista, e.destino, e.fila) = (a.fecha, a.transportista, a.destino, a.fila))
)
select semana, tarima_id, factura, estado, como, salio_el, fecha as fecha_armado, transportista, destino, camion, por from exacta
union all
select rt.semana, rt.tarima_id, ra.factura, ra.estado, ra.como, ra.salio_el, ra.fecha, ra.transportista, ra.destino, ra.camion, 'corte y código'
  from rt join ra on ra.semana = rt.semana and ra.llave = rt.llave and ra.codigo = rt.codigo and ra.n = rt.n;

revoke all on pamex.v_desp_factura, pamex.v_desp_tarima_salida from anon, authenticated;
grant select on pamex.v_desp_factura, pamex.v_desp_tarima_salida to authenticated;

revoke all on function pamex.desp_guardar_armado(date, text, text, boolean, jsonb, text) from public, anon;
revoke all on function pamex.desp_guardar_estatus(timestamptz, text, jsonb, text)        from public, anon;
revoke all on function pamex.desp_marcar_factura(text, date, date, text)                 from public, anon;
grant execute on function pamex.desp_guardar_armado(date, text, text, boolean, jsonb, text) to authenticated;
grant execute on function pamex.desp_guardar_estatus(timestamptz, text, jsonb, text)        to authenticated;
grant execute on function pamex.desp_marcar_factura(text, date, date, text)                 to authenticated;

commit;

-- =====================================================================================================
-- PAMEX · 07 · Planificación de despachos (motor Ciudad Hidalgo → Guatemala)
-- Ejecutar una vez en el SQL Editor de Supabase, después de los scripts 01–06.
--
-- Qué crea (todo en el esquema pamex, con prefijo desp_):
--   desp_tarima         tarimas disponibles para planificar, por semana (las fuentes se definen después)
--   desp_cupo           plataformas por día para TODA la operación (regla 7: meta 15; cada ajuste lleva causa)
--   desp_config         parámetros del motor (una fila por versión)
--   desp_tarifa         catálogo de tarifas con vigencia e interruptor activo (flete, custodio, despacho, declaración, TC)
--   desp_transportista  transportistas: destinos que sirven y tope de unidades por día
--   desp_plan           cada corrida del motor, versionada: borrador → confirmado / descartado
--   desp_plan_tarima    qué tarima va en qué camión y qué día, por plan
--   desp_disponibilidad unidades que el transportista ofrece para un día (manda sobre su tope de ese día)
--   desp_peso           kg reales por caja de cada SKU, aprendidos de los armados (corrigen el peso del repedido)
--   desp_pedido         pedido de flota: camiones por día, destino y transportista, con su estado
--   desp_unidad         unidades que confirma el transportista (piloto, cabezal, TC...) ligadas a un camión del plan
--   desp_evento         bitácora: corridas, imprevistos, ajustes, confirmaciones, cambios de cupo, tarifas y flota
--
-- Seguridad: igual que el resto del módulo.
--   * Leer: cualquier usuario con rol en el módulo (pamex.rol_actual() no nulo).
--   * Escribir: solo con las funciones de abajo (SECURITY DEFINER), que validan el rol:
--       aprobador o admin cargan tarimas, cupos, guardan planes, confirman y llevan el pedido de flota.
--       Solo admin cambia la configuración del motor, las tarifas y los transportistas.
-- Los montos de tarifas NO van en este script (el repositorio es público): se cargan en Planificación → Configuración.
--   * La función de Vercel /api/planificar no escribe la base: la página guarda el resultado con estas funciones.
-- =====================================================================================================

begin;

-- ----------------------------------------------------------------------------------------------- tablas
create table if not exists pamex.desp_tarima (
  semana            text        not null,                       -- '2026-S50'
  tarima_id         text        not null,
  codigo            text        not null,
  descripcion       text,
  proveedor         text        not null,                       -- marca
  ov                text,
  cajas             numeric,
  m2                numeric,
  peso_bruto        numeric     not null check (peso_bruto > 0),
  destino           text        not null,                       -- HUB, TOTO o cliente (DIRECTA)
  tipo              text        not null default 'REPEDIDO' check (tipo in ('REPEDIDO','BOOKING','DIRECTA','MUDANZA')),
  referencia        text,                                       -- corte: 'GT 23-11', 'BOOK 02-12'
  disponible        date        not null,                       -- día en que entra a la cola
  fecha_compromiso  date,                                       -- entregas directas
  familia           text,
  adu               numeric,
  meses             numeric,
  disp              numeric,
  crit              numeric,
  urgente           smallint    check (urgente in (0,1)),
  fuente            text,                                       -- archivo / correo / backlog
  cargado_por       uuid        default auth.uid(),
  cargado_en        timestamptz not null default now(),
  primary key (semana, tarima_id),
  check (tipo <> 'DIRECTA' or fecha_compromiso is not null)
);

-- Un día sin fila usa la meta (parametros.plataformas_default, 15). Cuenta HUB, Toto, entregas directas y mudanza.
create table if not exists pamex.desp_cupo (
  fecha           date    primary key,
  plataformas     integer not null check (plataformas between 0 and 60),
  causa           text,                                       -- obligatoria si no es la meta
  actualizado_por uuid    default auth.uid(),
  actualizado_email text  default (auth.jwt() ->> 'email'),
  actualizado_en  timestamptz not null default now()
);

create table if not exists pamex.desp_config (
  id            bigint generated always as identity primary key,
  parametros    jsonb   not null,   -- campos de motor.Parametros: peso_max_kg, tarimas_max, plataformas_default, tope_semanal...
  nota          text,
  creado_por    uuid    default auth.uid(),
  creado_en     timestamptz not null default now()
);

-- Catálogo de tarifas. Una tarifa nueva es una fila nueva con su vigencia: no se borra la anterior,
-- así cada plan viejo se puede recostear. Para una fecha vale la fila activa y vigente más reciente.
create table if not exists pamex.desp_tarifa (
  id             bigint generated always as identity primary key,
  concepto       text    not null check (concepto in ('flete','custodio','declaracion','despacho_primera','despacho_adicional','tipo_cambio')),
  destino        text,                                      -- flete: HUB, TOTO o cliente
  transportista  text,                                      -- flete
  proveedor      text,                                      -- quién cobra (custodio, agente, agencia)
  monto          numeric not null check (monto >= 0),
  moneda         text    not null default 'GTQ' check (moneda in ('GTQ','USD')),
  activo         boolean not null default true,             -- interruptor (p. ej. dos custodios)
  vigente_desde  date    not null,
  vigente_hasta  date,
  fuente         text,                                      -- factura, tarifario, correo
  creado_por     uuid    default auth.uid(),
  creado_email   text    default (auth.jwt() ->> 'email'),
  creado_en      timestamptz not null default now(),
  check (vigente_hasta is null or vigente_hasta >= vigente_desde),
  check (concepto <> 'flete' or destino is not null)
);

create table if not exists pamex.desp_transportista (
  nombre          text    primary key,                      -- LOPEZ, EZTIA...
  destinos        text[]  not null default '{}',            -- HUB, TOTO; DIRECTA = entregas directas
  tope_dia        integer check (tope_dia is null or tope_dia between 0 and 60),   -- unidades por día; null = sin tope
  activo          boolean not null default true,
  nota            text,
  actualizado_por uuid    default auth.uid(),
  actualizado_en  timestamptz not null default now()
);

-- Lo que el transportista dijo que tiene para un día. Sin fila = se usa su tope_dia. 0 = ese día no carga.
create table if not exists pamex.desp_disponibilidad (
  fecha             date    not null,
  transportista     text    not null references pamex.desp_transportista(nombre),
  unidades          integer not null check (unidades between 0 and 60),
  nota              text,
  actualizado_por   uuid    default auth.uid(),
  actualizado_email text    default (auth.jwt() ->> 'email'),
  actualizado_en    timestamptz not null default now(),
  primary key (fecha, transportista)
);

-- Kg por caja según los armados de Importaciones. El peso del repedido falla en algunos SKU.
create table if not exists pamex.desp_peso (
  codigo          text    primary key,
  kg_caja         numeric not null check (kg_caja > 0 and kg_caja < 1000),
  fuente          text,
  actualizado_por uuid    default auth.uid(),
  actualizado_en  timestamptz not null default now()
);

create table if not exists pamex.desp_plan (
  id              bigint generated always as identity primary key,
  semana          text    not null,
  version         integer not null,
  dias            date[]  not null,
  config_id       bigint  references pamex.desp_config(id),
  parametros      jsonb   not null,           -- copia exacta de lo que corrió (para reconstruir el plan)
  cupos           jsonb   not null,           -- {"total": {fecha: plataformas}} o, modo anterior, {destino: {fecha: n}}
  tarifas         jsonb,                      -- catálogo vigente con el que se costeó
  pedido          jsonb,                      -- pedido sugerido por el motor: fecha, destino, transportista, camiones
  kpis            jsonb,
  estado          text    not null default 'borrador' check (estado in ('borrador','confirmado','descartado')),
  origen_id       bigint  references pamex.desp_plan(id),   -- plan del que sale (imprevisto o ajuste)
  nota            text,
  creado_por      uuid    default auth.uid(),
  creado_email    text    default (auth.jwt() ->> 'email'),
  creado_en       timestamptz not null default now(),
  confirmado_por  uuid,
  confirmado_email text,
  confirmado_en   timestamptz,
  unique (semana, version)
);

create table if not exists pamex.desp_plan_tarima (
  plan_id       bigint  not null references pamex.desp_plan(id) on delete cascade,
  tarima_id     text    not null,
  fecha_plan    text    not null,             -- AAAA-MM-DD, 'SIN CUPO' o 'SIGUE EN FILA'
  destino       text    not null,
  camion        integer,
  clase         text    not null,             -- BOOKING, URGENTE, REPEDIDO, MUDANZA, DIRECTA
  movido        text    check (movido in ('IMPREVISTO','DESPLAZADO','MANUAL')),
  datos         jsonb   not null,             -- la tarima completa tal como la usó el motor
  primary key (plan_id, tarima_id)
);
create index if not exists desp_plan_tarima_camion on pamex.desp_plan_tarima (plan_id, fecha_plan, destino, camion);

-- Pedido de flota por semana (no por versión del plan: si el plan cambia, la pantalla muestra la diferencia).
-- Estados: tentativo (viernes, semana siguiente) → firme (1-2 días antes de la carga) → enviado (correo del armado)
--          → confirmado (el transportista mandó sus unidades). cancelado: ya no se necesita.
create table if not exists pamex.desp_pedido (
  id               bigint  generated always as identity primary key,
  semana           text    not null,
  fecha            date    not null,
  destino          text    not null,
  transportista    text    not null references pamex.desp_transportista(nombre),
  camiones         integer not null check (camiones between 0 and 60),
  estado           text    not null default 'tentativo' check (estado in ('tentativo','firme','enviado','confirmado','cancelado')),
  plan_id          bigint  references pamex.desp_plan(id) on delete set null,   -- plan del que salió
  nota             text,
  actualizado_por  uuid    default auth.uid(),
  actualizado_email text   default (auth.jwt() ->> 'email'),
  actualizado_en   timestamptz not null default now(),
  unique (fecha, destino, transportista)
);

-- Unidad confirmada por el transportista (correo de respuesta al armado), ligada a un camión del plan.
create table if not exists pamex.desp_unidad (
  id           bigint  generated always as identity primary key,
  pedido_id    bigint  not null references pamex.desp_pedido(id) on delete cascade,
  camion       integer,                                    -- número de camión del plan ese día y destino
  piloto       text,
  licencia     text,
  cabezal      text,                                       -- placa del cabezal
  plataforma   text,                                       -- TC
  pies         text,
  caat         text,
  economico    text,                                       -- número económico
  nota         text,
  creado_por   uuid    default auth.uid(),
  creado_email text    default (auth.jwt() ->> 'email'),
  creado_en    timestamptz not null default now()
);
create unique index if not exists desp_unidad_camion on pamex.desp_unidad (pedido_id, camion) where camion is not null;

create table if not exists pamex.desp_evento (
  id          bigint generated always as identity primary key,
  plan_id     bigint references pamex.desp_plan(id) on delete cascade,
  tipo        text   not null check (tipo in ('corrida','imprevisto','ajuste_manual','confirmacion','descarte','carga',
                                              'cupo','config','tarifa','transportista','pedido','unidad','disponibilidad','pesos')),
  detalle     jsonb,
  log         text[],
  usuario     uuid   default auth.uid(),
  email       text   default (auth.jwt() ->> 'email'),
  creado_en   timestamptz not null default now()
);

-- ----------------------------------------------------------------------------------------------- RLS
alter table pamex.desp_tarima      enable row level security;
alter table pamex.desp_cupo        enable row level security;
alter table pamex.desp_config      enable row level security;
alter table pamex.desp_tarifa      enable row level security;
alter table pamex.desp_transportista enable row level security;
alter table pamex.desp_disponibilidad enable row level security;
alter table pamex.desp_peso        enable row level security;
alter table pamex.desp_pedido      enable row level security;
alter table pamex.desp_unidad      enable row level security;
alter table pamex.desp_plan        enable row level security;
alter table pamex.desp_plan_tarima enable row level security;
alter table pamex.desp_evento      enable row level security;

do $$
declare t text;
begin
  foreach t in array array['desp_tarima','desp_cupo','desp_config','desp_tarifa','desp_transportista','desp_plan','desp_plan_tarima',
                               'desp_pedido','desp_unidad','desp_evento','desp_disponibilidad','desp_peso'] loop
    execute format('drop policy if exists %I on pamex.%I', t || '_leer', t);
    execute format('create policy %I on pamex.%I for select to authenticated using (pamex.rol_actual() is not null)', t || '_leer', t);
    execute format('revoke all on pamex.%I from anon, authenticated', t);
    execute format('grant select on pamex.%I to authenticated', t);
  end loop;
end $$;

-- ----------------------------------------------------------------------------------------------- funciones
create or replace function pamex._desp_exigir(roles text[]) returns text
language plpgsql stable security definer set search_path = pamex, public as $$
declare r text := pamex.rol_actual();
begin
  if r is null or not (r = any(roles)) then
    raise exception 'PAMEX: No tiene permiso para esta acción.' using errcode = '42501';
  end if;
  return r;
end $$;
revoke all on function pamex._desp_exigir(text[]) from public, anon, authenticated;

-- Reemplaza las tarimas de una semana (o solo las de una fuente). filas: arreglo JSON con el contrato del motor.
create or replace function pamex.desp_cargar_tarimas(p_semana text, p_filas jsonb, p_fuente text default null)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if p_semana !~ '^\d{4}-S\d{2}$' then raise exception 'PAMEX: Semana inválida (use AAAA-Snn).'; end if;
  if jsonb_typeof(p_filas) <> 'array' or jsonb_array_length(p_filas) = 0 then raise exception 'PAMEX: No hay tarimas.'; end if;
  if jsonb_array_length(p_filas) > 10000 then raise exception 'PAMEX: Máximo 10,000 tarimas por carga.'; end if;

  delete from pamex.desp_tarima where semana = p_semana and (p_fuente is null or fuente = p_fuente);
  insert into pamex.desp_tarima (semana, tarima_id, codigo, descripcion, proveedor, ov, cajas, m2, peso_bruto, destino,
                                 tipo, referencia, disponible, fecha_compromiso, familia, adu, meses, disp, crit, urgente, fuente)
  select p_semana, f.tarima_id, f.codigo, f.descripcion, upper(f.proveedor), f.ov, f.cajas, f.m2, f.peso_bruto, upper(f.destino),
         coalesce(upper(f.tipo), 'REPEDIDO'), f.referencia, f.disponible, f.fecha_compromiso, f.familia, f.adu, f.meses,
         f.disp, f.crit, f.urgente, p_fuente
  from jsonb_to_recordset(p_filas) as f(tarima_id text, codigo text, descripcion text, proveedor text, ov text, cajas numeric,
       m2 numeric, peso_bruto numeric, destino text, tipo text, referencia text, disponible date, fecha_compromiso date,
       familia text, adu numeric, meses numeric, disp numeric, crit numeric, urgente smallint);
  get diagnostics n = row_count;
  insert into pamex.desp_evento (tipo, detalle) values ('carga', jsonb_build_object('semana', p_semana, 'fuente', p_fuente, 'tarimas', n));
  return n;
end $$;

-- Guarda el cupo de plataformas por día (toda la operación).
-- filas: [{"fecha": "2026-12-14", "plataformas": 14, "causa": "..."}]; plataformas null = vuelve a la meta.
-- Regla 7: si no es la meta (parametros.plataformas_default de la configuración vigente), la causa es obligatoria.
create or replace function pamex.desp_guardar_cupos(p_filas jsonb)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer := 0; f record; v_meta integer; v_antes integer;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  select coalesce((parametros ->> 'plataformas_default')::integer, 15) into v_meta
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

-- Nueva versión de los parámetros del motor (solo admin).
create or replace function pamex.desp_guardar_config(p_parametros jsonb, p_nota text default null)
returns bigint language plpgsql security definer set search_path = pamex, public as $$
declare v_id bigint;
begin
  perform pamex._desp_exigir(array['admin']);
  if jsonb_typeof(p_parametros) <> 'object' then raise exception 'PAMEX: Parámetros inválidos.'; end if;
  insert into pamex.desp_config (parametros, nota) values (p_parametros, p_nota) returning id into v_id;
  insert into pamex.desp_evento (tipo, detalle) values ('config', jsonb_build_object('config_id', v_id, 'nota', p_nota));
  return v_id;
end $$;

-- Agrega una tarifa al catálogo (solo admin). No se edita ni se borra: una tarifa nueva es una fila nueva.
-- p: {"concepto","destino","transportista","proveedor","monto","moneda","vigente_desde","vigente_hasta","fuente"}
create or replace function pamex.desp_guardar_tarifa(p jsonb)
returns bigint language plpgsql security definer set search_path = pamex, public as $$
declare v_id bigint;
begin
  perform pamex._desp_exigir(array['admin']);
  insert into pamex.desp_tarifa (concepto, destino, transportista, proveedor, monto, moneda, vigente_desde, vigente_hasta, fuente)
  values (p ->> 'concepto', upper(nullif(trim(p ->> 'destino'), '')), upper(nullif(trim(p ->> 'transportista'), '')),
          nullif(trim(p ->> 'proveedor'), ''), (p ->> 'monto')::numeric, coalesce(upper(p ->> 'moneda'), 'GTQ'),
          (p ->> 'vigente_desde')::date, nullif(p ->> 'vigente_hasta', '')::date, nullif(trim(p ->> 'fuente'), ''))
  returning id into v_id;
  insert into pamex.desp_evento (tipo, detalle) values ('tarifa', jsonb_build_object('tarifa_id', v_id, 'accion', 'alta') || p);
  return v_id;
end $$;

-- Interruptor activo / inactivo y cierre de vigencia (solo admin).
create or replace function pamex.desp_cambiar_tarifa(p_id bigint, p_activo boolean, p_vigente_hasta date default null)
returns void language plpgsql security definer set search_path = pamex, public as $$
begin
  perform pamex._desp_exigir(array['admin']);
  update pamex.desp_tarifa set activo = p_activo, vigente_hasta = coalesce(p_vigente_hasta, vigente_hasta) where id = p_id;
  if not found then raise exception 'PAMEX: La tarifa no existe.'; end if;
  insert into pamex.desp_evento (tipo, detalle) values ('tarifa', jsonb_build_object('tarifa_id', p_id, 'accion', 'cambio',
    'activo', p_activo, 'vigente_hasta', p_vigente_hasta));
end $$;

-- Alta o cambio de un transportista (solo admin).
create or replace function pamex.desp_guardar_transportista(p_nombre text, p_destinos text[], p_tope_dia integer,
                                                            p_activo boolean default true, p_nota text default null)
returns void language plpgsql security definer set search_path = pamex, public as $$
declare v_nombre text := upper(trim(p_nombre));
begin
  perform pamex._desp_exigir(array['admin']);
  if coalesce(v_nombre, '') = '' then raise exception 'PAMEX: Falta el nombre del transportista.'; end if;
  insert into pamex.desp_transportista (nombre, destinos, tope_dia, activo, nota)
  values (v_nombre, (select coalesce(array_agg(upper(trim(d))), '{}') from unnest(p_destinos) d where trim(d) <> ''),
          p_tope_dia, coalesce(p_activo, true), p_nota)
  on conflict (nombre) do update set destinos = excluded.destinos, tope_dia = excluded.tope_dia, activo = excluded.activo,
     nota = excluded.nota, actualizado_por = auth.uid(), actualizado_en = now();
  insert into pamex.desp_evento (tipo, detalle) values ('transportista', jsonb_build_object('nombre', v_nombre,
    'destinos', p_destinos, 'tope_dia', p_tope_dia, 'activo', p_activo));
end $$;

-- Disponibilidad de flota. p_filas: [{"fecha","transportista","unidades","nota"?}]; unidades null = vuelve al tope del catálogo.
create or replace function pamex.desp_guardar_disponibilidad(p_filas jsonb)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer := 0; f record;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  for f in select fecha, upper(trim(transportista)) as tr, unidades, nullif(trim(nota), '') as nota
             from jsonb_to_recordset(p_filas) as x(fecha date, transportista text, unidades integer, nota text) loop
    if f.fecha is null or coalesce(f.tr, '') = '' then raise exception 'PAMEX: Falta la fecha o el transportista.'; end if;
    if not exists (select 1 from pamex.desp_transportista where nombre = f.tr) then
      raise exception 'PAMEX: El transportista % no está en el catálogo.', f.tr;
    end if;
    if f.unidades is null then
      delete from pamex.desp_disponibilidad where fecha = f.fecha and transportista = f.tr;
    else
      insert into pamex.desp_disponibilidad (fecha, transportista, unidades, nota) values (f.fecha, f.tr, f.unidades, f.nota)
      on conflict (fecha, transportista) do update set unidades = excluded.unidades, nota = excluded.nota,
         actualizado_por = auth.uid(), actualizado_email = auth.jwt() ->> 'email', actualizado_en = now();
    end if;
    insert into pamex.desp_evento (tipo, detalle) values ('disponibilidad', jsonb_build_object('semana', to_char(f.fecha, 'IYYY-"S"IW'),
      'fecha', f.fecha, 'transportista', f.tr, 'unidades', f.unidades, 'nota', f.nota));
    n := n + 1;
  end loop;
  return n;
end $$;

-- Pesos reales por caja. p_filas: [{"codigo","kg_caja"}]
create or replace function pamex.desp_guardar_pesos(p_filas jsonb, p_fuente text default null)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  insert into pamex.desp_peso (codigo, kg_caja, fuente)
  select distinct on (x.codigo) x.codigo, x.kg_caja, p_fuente
    from jsonb_to_recordset(p_filas) as x(codigo text, kg_caja numeric) where coalesce(x.codigo, '') <> ''
  on conflict (codigo) do update set kg_caja = excluded.kg_caja, fuente = excluded.fuente, actualizado_por = auth.uid(), actualizado_en = now();
  get diagnostics n = row_count;
  insert into pamex.desp_evento (tipo, detalle) values ('pesos', jsonb_build_object('skus', n, 'nota', p_fuente));
  return n;
end $$;

-- Guarda una corrida del motor como nueva versión (borrador) de la semana.
-- p_filas: el "plan" que devuelve /api/planificar (una fila por tarima).
create or replace function pamex.desp_guardar_plan(p_semana text, p_dias date[], p_config_id bigint, p_parametros jsonb,
                                                   p_cupos jsonb, p_kpis jsonb, p_filas jsonb, p_tipo text default 'corrida',
                                                   p_origen_id bigint default null, p_log text[] default null, p_nota text default null,
                                                   p_tarifas jsonb default null, p_pedido jsonb default null)
returns bigint language plpgsql security definer set search_path = pamex, public as $$
declare v_id bigint; v_ver integer;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if p_tipo not in ('corrida','imprevisto','ajuste_manual') then raise exception 'PAMEX: Tipo de evento inválido.'; end if;
  if jsonb_typeof(p_filas) <> 'array' or jsonb_array_length(p_filas) = 0 then raise exception 'PAMEX: El plan está vacío.'; end if;
  perform pg_advisory_xact_lock(hashtext('desp_plan:' || p_semana));
  select coalesce(max(version), 0) + 1 into v_ver from pamex.desp_plan where semana = p_semana;
  insert into pamex.desp_plan (semana, version, dias, config_id, parametros, cupos, kpis, origen_id, nota, tarifas, pedido)
  values (p_semana, v_ver, p_dias, p_config_id, p_parametros, p_cupos, p_kpis, p_origen_id, p_nota, p_tarifas, p_pedido)
  returning id into v_id;
  insert into pamex.desp_plan_tarima (plan_id, tarima_id, fecha_plan, destino, camion, clase, movido, datos)
  select v_id, f ->> 'tarima_id', coalesce(f ->> 'fecha_plan', 'SIN CUPO'), f ->> 'destino',
         nullif(f ->> 'camion_plan', '')::numeric::integer, coalesce(f ->> 'clase', 'REPEDIDO'),
         nullif(f ->> 'movido', ''), f
  from jsonb_array_elements(p_filas) f;
  insert into pamex.desp_evento (plan_id, tipo, detalle, log)
  values (v_id, p_tipo, jsonb_build_object('semana', p_semana, 'version', v_ver, 'origen_id', p_origen_id, 'kpis', p_kpis), p_log);
  return v_id;
end $$;

-- Confirma un plan (una persona siempre confirma). Los demás confirmados de la semana pasan a descartado.
create or replace function pamex.desp_confirmar_plan(p_plan_id bigint, p_nota text default null)
returns void language plpgsql security definer set search_path = pamex, public as $$
declare v_semana text; v_estado text;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  select semana, estado into v_semana, v_estado from pamex.desp_plan where id = p_plan_id for update;
  if v_semana is null then raise exception 'PAMEX: El plan no existe.'; end if;
  if v_estado <> 'borrador' then raise exception 'PAMEX: Solo se confirma un plan en borrador.'; end if;
  update pamex.desp_plan set estado = 'descartado' where semana = v_semana and estado = 'confirmado';
  update pamex.desp_plan set estado = 'confirmado', confirmado_por = auth.uid(),
         confirmado_email = auth.jwt() ->> 'email', confirmado_en = now(), nota = coalesce(p_nota, nota)
   where id = p_plan_id;
  insert into pamex.desp_evento (plan_id, tipo, detalle) values (p_plan_id, 'confirmacion', jsonb_build_object('nota', p_nota));
end $$;

-- Descarta un borrador.
create or replace function pamex.desp_descartar_plan(p_plan_id bigint, p_nota text default null)
returns void language plpgsql security definer set search_path = pamex, public as $$
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  update pamex.desp_plan set estado = 'descartado', nota = coalesce(p_nota, nota) where id = p_plan_id and estado = 'borrador';
  if not found then raise exception 'PAMEX: Solo se descarta un plan en borrador.'; end if;
  insert into pamex.desp_evento (plan_id, tipo, detalle) values (p_plan_id, 'descarte', jsonb_build_object('nota', p_nota));
end $$;

-- Pedido de flota: guarda (alta o cambio) filas del pedido de la semana. Una fila en 0 camiones sin unidades se borra.
-- p_filas: [{"fecha","destino","transportista","camiones","estado"?,"nota"?}]
create or replace function pamex.desp_guardar_pedido(p_semana text, p_plan_id bigint, p_filas jsonb)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer := 0; f record; v_id bigint; v_unid integer;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if p_semana !~ '^\d{4}-S\d{2}$' then raise exception 'PAMEX: Semana inválida (use AAAA-Snn).'; end if;
  for f in select * from jsonb_to_recordset(p_filas) as x(fecha date, destino text, transportista text, camiones integer,
                                                          estado text, nota text) loop
    if f.fecha is null or coalesce(f.destino, '') = '' or coalesce(f.transportista, '') = '' or f.camiones is null then
      raise exception 'PAMEX: Cada fila del pedido necesita fecha, destino, transportista y camiones.';
    end if;
    v_id := null;
    select id into v_id from pamex.desp_pedido
     where fecha = f.fecha and destino = upper(f.destino) and transportista = upper(f.transportista);
    select count(*) into v_unid from pamex.desp_unidad where pedido_id = v_id;
    if f.camiones = 0 and v_unid = 0 then
      delete from pamex.desp_pedido where id = v_id;
    else
      if f.camiones < v_unid then
        raise exception 'PAMEX: % % % ya tiene % unidades confirmadas; no puede bajar a % camiones.',
          f.fecha, upper(f.destino), upper(f.transportista), v_unid, f.camiones;
      end if;
      insert into pamex.desp_pedido (semana, fecha, destino, transportista, camiones, estado, plan_id, nota)
      values (p_semana, f.fecha, upper(f.destino), upper(f.transportista), f.camiones, coalesce(f.estado, 'tentativo'), p_plan_id, f.nota)
      on conflict (fecha, destino, transportista) do update set camiones = excluded.camiones,
         estado = coalesce(f.estado, pamex.desp_pedido.estado), plan_id = coalesce(excluded.plan_id, pamex.desp_pedido.plan_id),
         nota = coalesce(excluded.nota, pamex.desp_pedido.nota),
         actualizado_por = auth.uid(), actualizado_email = auth.jwt() ->> 'email', actualizado_en = now();
    end if;
    n := n + 1;
  end loop;
  insert into pamex.desp_evento (plan_id, tipo, detalle) values (p_plan_id, 'pedido',
    jsonb_build_object('semana', p_semana, 'filas', p_filas));
  return n;
end $$;

-- Cambia el estado de filas del pedido. tentativo → firme → enviado → confirmado; cancelado desde cualquiera.
create or replace function pamex.desp_estado_pedido(p_ids bigint[], p_estado text, p_nota text default null)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if p_estado not in ('tentativo','firme','enviado','confirmado','cancelado') then raise exception 'PAMEX: Estado inválido.'; end if;
  update pamex.desp_pedido set estado = p_estado, nota = coalesce(p_nota, nota), actualizado_por = auth.uid(),
         actualizado_email = auth.jwt() ->> 'email', actualizado_en = now()
   where id = any(p_ids);
  get diagnostics n = row_count;
  insert into pamex.desp_evento (tipo, detalle) values ('pedido', jsonb_build_object('semana',
    (select min(semana) from pamex.desp_pedido where id = any(p_ids)), 'ids', p_ids, 'estado', p_estado, 'nota', p_nota));
  return n;
end $$;

-- Alta o cambio de una unidad confirmada. p: {"id"?, "pedido_id", "camion", "piloto", "licencia", "cabezal",
-- "plataforma", "pies", "caat", "economico", "nota"}. No se capturan más unidades que camiones pedidos.
create or replace function pamex.desp_guardar_unidad(p jsonb)
returns bigint language plpgsql security definer set search_path = pamex, public as $$
declare v_id bigint := nullif(p ->> 'id', '')::bigint; v_ped bigint := (p ->> 'pedido_id')::bigint; v_max integer; v_n integer;
        v_semana text;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  select camiones, semana into v_max, v_semana from pamex.desp_pedido where id = v_ped;
  if v_max is null then raise exception 'PAMEX: El pedido no existe.'; end if;
  if v_id is null then
    select count(*) into v_n from pamex.desp_unidad where pedido_id = v_ped;
    if v_n >= v_max then raise exception 'PAMEX: Ya están las % unidades del pedido.', v_max; end if;
    insert into pamex.desp_unidad (pedido_id, camion, piloto, licencia, cabezal, plataforma, pies, caat, economico, nota)
    values (v_ped, nullif(p ->> 'camion', '')::integer, p ->> 'piloto', p ->> 'licencia', upper(p ->> 'cabezal'),
            upper(p ->> 'plataforma'), p ->> 'pies', p ->> 'caat', p ->> 'economico', p ->> 'nota')
    returning id into v_id;
  else
    update pamex.desp_unidad set camion = nullif(p ->> 'camion', '')::integer, piloto = p ->> 'piloto', licencia = p ->> 'licencia',
           cabezal = upper(p ->> 'cabezal'), plataforma = upper(p ->> 'plataforma'), pies = p ->> 'pies', caat = p ->> 'caat',
           economico = p ->> 'economico', nota = p ->> 'nota'
     where id = v_id and pedido_id = v_ped;
    if not found then raise exception 'PAMEX: La unidad no existe.'; end if;
  end if;
  insert into pamex.desp_evento (tipo, detalle) values ('unidad', jsonb_build_object('semana', v_semana, 'pedido_id', v_ped,
    'unidad_id', v_id, 'camion', p ->> 'camion', 'cabezal', p ->> 'cabezal'));
  return v_id;
end $$;

create or replace function pamex.desp_borrar_unidad(p_id bigint)
returns void language plpgsql security definer set search_path = pamex, public as $$
declare v_semana text;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  select pe.semana into v_semana from pamex.desp_unidad u join pamex.desp_pedido pe on pe.id = u.pedido_id where u.id = p_id;
  delete from pamex.desp_unidad where id = p_id;
  if not found then raise exception 'PAMEX: La unidad no existe.'; end if;
  insert into pamex.desp_evento (tipo, detalle) values ('unidad', jsonb_build_object('semana', v_semana, 'unidad_id', p_id, 'accion', 'baja'));
end $$;

revoke all on function pamex.desp_cargar_tarimas(text, jsonb, text)            from public, anon;
revoke all on function pamex.desp_guardar_cupos(jsonb)                         from public, anon;
revoke all on function pamex.desp_guardar_config(jsonb, text)                  from public, anon;
revoke all on function pamex.desp_guardar_tarifa(jsonb)                        from public, anon;
revoke all on function pamex.desp_cambiar_tarifa(bigint, boolean, date)        from public, anon;
revoke all on function pamex.desp_guardar_transportista(text, text[], integer, boolean, text) from public, anon;
revoke all on function pamex.desp_guardar_disponibilidad(jsonb)               from public, anon;
revoke all on function pamex.desp_guardar_pesos(jsonb, text)                   from public, anon;
revoke all on function pamex.desp_guardar_plan(text, date[], bigint, jsonb, jsonb, jsonb, jsonb, text, bigint, text[], text, jsonb, jsonb) from public, anon;
revoke all on function pamex.desp_guardar_pedido(text, bigint, jsonb)          from public, anon;
revoke all on function pamex.desp_estado_pedido(bigint[], text, text)          from public, anon;
revoke all on function pamex.desp_guardar_unidad(jsonb)                        from public, anon;
revoke all on function pamex.desp_borrar_unidad(bigint)                        from public, anon;
revoke all on function pamex.desp_confirmar_plan(bigint, text)                 from public, anon;
revoke all on function pamex.desp_descartar_plan(bigint, text)                 from public, anon;
grant execute on function pamex.desp_cargar_tarimas(text, jsonb, text)          to authenticated;
grant execute on function pamex.desp_guardar_cupos(jsonb)                       to authenticated;
grant execute on function pamex.desp_guardar_config(jsonb, text)                to authenticated;
grant execute on function pamex.desp_guardar_tarifa(jsonb)                      to authenticated;
grant execute on function pamex.desp_cambiar_tarifa(bigint, boolean, date)      to authenticated;
grant execute on function pamex.desp_guardar_transportista(text, text[], integer, boolean, text) to authenticated;
grant execute on function pamex.desp_guardar_disponibilidad(jsonb)              to authenticated;
grant execute on function pamex.desp_guardar_pesos(jsonb, text)                 to authenticated;
grant execute on function pamex.desp_guardar_plan(text, date[], bigint, jsonb, jsonb, jsonb, jsonb, text, bigint, text[], text, jsonb, jsonb) to authenticated;
grant execute on function pamex.desp_guardar_pedido(text, bigint, jsonb)        to authenticated;
grant execute on function pamex.desp_estado_pedido(bigint[], text, text)        to authenticated;
grant execute on function pamex.desp_guardar_unidad(jsonb)                      to authenticated;
grant execute on function pamex.desp_borrar_unidad(bigint)                      to authenticated;
grant execute on function pamex.desp_confirmar_plan(bigint, text)               to authenticated;
grant execute on function pamex.desp_descartar_plan(bigint, text)               to authenticated;

-- ----------------------------------------------------------------------------------------------- configuración inicial
-- Reglas acordadas el 14/12/2026. Las tarifas y los transportistas NO van aquí (el repositorio es público):
-- el admin los carga en Planificación → Configuración.
insert into pamex.desp_config (parametros, nota, creado_por)
select '{"peso_max_kg": 23500, "tolerancia_kg": 0, "tarimas_max": 21, "tarimas_blando": true,
         "plataformas_default": 15, "tope_semanal": 90, "excluir_descontinuado_de_urgente": false,
         "atraso_dias": 7, "permitir_mezcla": true, "max_marcas": null}'::jsonb,
       'Inicial: reglas del 14/12/2026', null
where not exists (select 1 from pamex.desp_config);

commit;

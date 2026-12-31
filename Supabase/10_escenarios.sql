-- =====================================================================================================
-- PAMEX · 10 · Corrida automática del motor
-- Ejecutar después de 07_planificacion_despachos.sql. Se puede repetir.
--
-- Qué crea (esquema pamex):
--   desp_escenario           queda solo «base»: el motor entrega un único plan, el mejor con los datos vigentes. No hay escenarios
--                            para comparar; los ajustes los hace una persona en la grilla y quedan en la bitácora.
--   desp_plan.escenario      'base' = el borrador que armó el motor solo (null = corrida hecha por una persona)
--   desp_plan.huella         resumen de los datos con los que corrió; si los datos cambian, se vuelve a correr
--   desp_guardar_escenarios  reemplaza, en una sola operación, el borrador automático de la semana
--
-- Nunca se toca un plan confirmado ni uno que haya corrido una persona.
-- =====================================================================================================

begin;

create table if not exists pamex.desp_escenario (
  clave           text    primary key check (clave ~ '^[a-z0-9_]{2,40}$'),
  nombre          text    not null,
  -- {} = base. Claves posibles (se pueden combinar):
  --   {"plataformas": 12}                plataformas por día en los días que nadie ajustó a mano
  --   {"sin_dias": [6]}                  días de la semana en que no se despacha (1 = lunes ... 6 = sábado)
  --   {"sin_transportista": "NOMBRE"}    ese transportista no carga; "PRINCIPAL" = el que más camiones lleva en la base
  --   {"parametros": {"max_marcas": 1}}  parámetros del motor
  cambios         jsonb   not null default '{}' check (jsonb_typeof(cambios) = 'object'),
  orden           integer not null default 100,
  activo          boolean not null default true,
  actualizado_por uuid    default auth.uid(),
  actualizado_en  timestamptz not null default now()
);

alter table pamex.desp_plan add column if not exists escenario text;
alter table pamex.desp_plan add column if not exists huella    text;
create unique index if not exists desp_plan_escenario on pamex.desp_plan (semana, escenario)
  where escenario is not null and estado = 'borrador';

alter table pamex.desp_evento drop constraint if exists desp_evento_tipo_check;
alter table pamex.desp_evento add constraint desp_evento_tipo_check check (tipo in ('anulacion','corrida','imprevisto','ajuste_manual','confirmacion',
  'descarte','carga','cupo','config','tarifa','transportista','pedido','unidad','disponibilidad','pesos','escenario','escenarios','documentos',
  'salida','vobo','prioridad','rol'));                                  -- 'salida', 'vobo' y 'prioridad' los usan 12, 13 y 15; 'rol', 21: así este script se puede repetir después

alter table pamex.desp_escenario enable row level security;
drop policy if exists desp_escenario_leer on pamex.desp_escenario;
create policy desp_escenario_leer on pamex.desp_escenario for select to authenticated using (pamex.rol_actual() is not null);
revoke all on pamex.desp_escenario from anon, authenticated;
grant select on pamex.desp_escenario to authenticated;

-- Ya no hay catálogo de escenarios que editar
drop function if exists pamex.desp_definir_escenario(text, text, jsonb, boolean, integer);

-- Reemplaza los borradores automáticos de la semana. Todo o nada: la pantalla nunca ve una corrida a medias.
-- p_planes: [{"escenario","parametros","cupos","kpis","filas","log","tarifas","pedido","nota"}]
-- El plan anterior se borra y el nuevo tiene otro id: quien esté viendo el viejo no puede confirmar algo que ya cambió.
create or replace function pamex.desp_guardar_escenarios(p_semana text, p_dias date[], p_config_id bigint, p_huella text,
                                                         p_planes jsonb, p_motivo text default null)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer := 0; e jsonb; v_id bigint;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  if p_semana !~ '^\d{4}-S\d{2}$' then raise exception 'PAMEX: Semana inválida (use AAAA-Snn).'; end if;
  if jsonb_typeof(p_planes) is distinct from 'array' or jsonb_array_length(p_planes) = 0 then raise exception 'PAMEX: No hay escenarios.'; end if;
  perform pg_advisory_xact_lock(hashtext('desp_plan:' || p_semana));

  -- Si una persona ya ajustó el borrador del motor (prioridad, día de un camión), no se reemplaza: sus ajustes mandan.
  -- Devuelve 0 y la pantalla avisa que llegaron datos nuevos; para tomarlos, una persona corre el motor.
  if exists (select 1 from pamex.desp_plan v join pamex.desp_evento e on e.plan_id = v.id
              where v.semana = p_semana and v.escenario is not null and v.estado = 'borrador' and e.tipo in ('prioridad', 'ajuste_manual')) then
    return 0;
  end if;

  -- el borrador del que salió un imprevisto o un pedido se conserva como descartado; los demás se borran
  update pamex.desp_plan v set estado = 'descartado', nota = 'Reemplazado por una corrida automática más nueva'
   where semana = p_semana and escenario is not null and estado = 'borrador'
     and (exists (select 1 from pamex.desp_plan h where h.origen_id = v.id) or exists (select 1 from pamex.desp_pedido d where d.plan_id = v.id));
  delete from pamex.desp_plan where semana = p_semana and escenario is not null and estado = 'borrador';

  for e in select * from jsonb_array_elements(p_planes) loop
    if nullif(e ->> 'escenario', '') is null then raise exception 'PAMEX: Falta el nombre del escenario.'; end if;
    v_id := pamex.desp_guardar_plan(p_semana, p_dias, p_config_id, e -> 'parametros', e -> 'cupos', e -> 'kpis', e -> 'filas', 'corrida', null,
      (select array_agg(x) from jsonb_array_elements_text(coalesce(e -> 'log', '[]'::jsonb)) x), e ->> 'nota', e -> 'tarifas', e -> 'pedido');
    update pamex.desp_plan set escenario = e ->> 'escenario', huella = p_huella where id = v_id;
    n := n + 1;
  end loop;
  insert into pamex.desp_evento (tipo, detalle) values ('escenarios', jsonb_build_object('semana', p_semana, 'escenarios', n, 'nota', p_motivo));
  return n;
end $$;

revoke all on function pamex.desp_guardar_escenarios(text, date[], bigint, text, jsonb, text)            from public, anon;
grant execute on function pamex.desp_guardar_escenarios(text, date[], bigint, text, jsonb, text)         to authenticated;

insert into pamex.desp_escenario (clave, nombre, cambios, orden, actualizado_por) values
  ('base', 'Plan del motor', '{}', 1, null)
on conflict (clave) do update set nombre = excluded.nombre, cambios = '{}', activo = true;

-- Los escenarios para comparar se quitaron: sus borradores se van (si de uno salió un imprevisto o un pedido, queda como
-- descartado) y del catálogo solo queda la base. Los planes confirmados no se tocan.
update pamex.desp_plan v set estado = 'descartado', nota = 'Escenario retirado: el motor entrega un solo plan'
 where escenario is not null and escenario <> 'base' and estado = 'borrador'
   and (exists (select 1 from pamex.desp_plan h where h.origen_id = v.id) or exists (select 1 from pamex.desp_pedido d where d.plan_id = v.id));
delete from pamex.desp_plan where escenario is not null and escenario <> 'base' and estado = 'borrador';
delete from pamex.desp_escenario where clave <> 'base';

commit;

-- =====================================================================================================
-- PAMEX · 20 · Que ningún cambio quede sin registro
-- Ejecutar una vez en el SQL Editor de Supabase, después de 19_buzon_nube.sql. Se puede repetir.
--
-- Cada función que guarda ya dejaba un evento. Aquí se completa lo que el evento no decía:
--   desp_evento.semana          columna calculada: la semana que toca el cambio, para leer la bitácora de cualquier semana, por vieja que sea
--   desp_guardar_cupos          también registra cuando solo cambia la causa del día
--   desp_guardar_documentos     qué repedido y marca, con la OV y la OFC de antes y de ahora
--   desp_guardar_disponibilidad cuántas unidades había antes
--   desp_guardar_unidad         si es alta o cambio y qué datos cambiaron (los nombres de los campos, no los datos de la persona)
--   desp_borrar_unidad          qué unidad se quitó
-- =====================================================================================================

begin;

alter table pamex.desp_evento add column if not exists semana text generated always as (detalle ->> 'semana') stored;
create index if not exists desp_evento_semana on pamex.desp_evento (semana, id desc) where origen = 'usuario';

create or replace function pamex.desp_guardar_cupos(p_filas jsonb)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer := 0; f record; v_meta integer; a pamex.desp_cupo; d pamex.desp_cupo;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  select case when (parametros ->> 'mudanza_activa')::boolean is true then (parametros ->> 'plataformas_default')::integer
              else least((parametros ->> 'plataformas_default')::integer, (parametros ->> 'prioridades_max')::integer) end into v_meta
    from pamex.desp_config order by id desc limit 1;
  v_meta := coalesce(v_meta, 15);
  for f in select * from jsonb_to_recordset(p_filas) as x(fecha date, plataformas integer, causa text) loop
    if f.fecha is null then raise exception 'PAMEX: Falta la fecha del cupo.'; end if;
    a := null; d := null;
    select * into a from pamex.desp_cupo where fecha = f.fecha;
    if f.plataformas is null or (f.plataformas = v_meta and nullif(trim(f.causa), '') is null) then
      delete from pamex.desp_cupo where fecha = f.fecha;
    else
      if f.plataformas <> v_meta and nullif(trim(f.causa), '') is null then
        raise exception 'PAMEX: El cupo del % (% plataformas) no es la meta de %: indique la causa.', f.fecha, f.plataformas, v_meta;
      end if;
      insert into pamex.desp_cupo (fecha, plataformas, causa) values (f.fecha, f.plataformas, trim(f.causa))
      on conflict (fecha) do update set plataformas = excluded.plataformas, causa = excluded.causa,
         actualizado_por = auth.uid(), actualizado_email = auth.jwt() ->> 'email', actualizado_en = now()
      returning * into d;
    end if;
    if coalesce(a.plataformas, v_meta) is distinct from coalesce(d.plataformas, v_meta) or nullif(a.causa, '') is distinct from nullif(d.causa, '') then
      insert into pamex.desp_evento (tipo, detalle) values ('cupo', jsonb_build_object('semana', to_char(f.fecha, 'IYYY-"S"IW'),
        'fecha', f.fecha, 'antes', coalesce(a.plataformas, v_meta), 'despues', coalesce(d.plataformas, v_meta), 'nota', d.causa, 'causa_antes', a.causa));
      n := n + 1;
    end if;
  end loop;
  return n;
end $$;

create or replace function pamex.desp_guardar_documentos(p_filas jsonb, p_fuente text default null, p_solo_vacios boolean default false)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer := 0; f record; a pamex.desp_documento; v_cambios jsonb := '[]';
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
      if not found then continue; end if;
      f.ov := null; f.pais := null;
    else
      if a.referencia is not null and (a.ov, a.ofc, a.pais) is not distinct from (f.ov, f.ofc, f.pais) then continue; end if;
      insert into pamex.desp_documento (referencia, proveedor, ov, ofc, pais, fuente) values (f.ref, f.prov, f.ov, f.ofc, f.pais, p_fuente)
      on conflict (referencia, proveedor) do update set ov = excluded.ov, ofc = excluded.ofc, pais = excluded.pais, fuente = excluded.fuente,
         actualizado_por = auth.uid(), actualizado_email = auth.jwt() ->> 'email', actualizado_en = now();
    end if;
    n := n + 1;
    v_cambios := v_cambios || jsonb_build_object('referencia', f.ref, 'proveedor', f.prov, 'ov', f.ov, 'ofc', f.ofc, 'pais', f.pais,
      'ov_antes', a.ov, 'ofc_antes', a.ofc, 'pais_antes', a.pais);
  end loop;
  if n > 0 then
    insert into pamex.desp_evento (tipo, detalle) values ('documentos', jsonb_build_object('filas', n, 'fuente', p_fuente, 'cambios', v_cambios));
  end if;
  return n;
end $$;

create or replace function pamex.desp_guardar_disponibilidad(p_filas jsonb)
returns integer language plpgsql security definer set search_path = pamex, public as $$
declare n integer := 0; f record; v_antes integer;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  for f in select fecha, upper(trim(transportista)) as tr, unidades, nullif(trim(nota), '') as nota
             from jsonb_to_recordset(p_filas) as x(fecha date, transportista text, unidades integer, nota text) loop
    if f.fecha is null or coalesce(f.tr, '') = '' then raise exception 'PAMEX: Falta la fecha o el transportista.'; end if;
    if not exists (select 1 from pamex.desp_transportista where nombre = f.tr) then
      raise exception 'PAMEX: El transportista % no está en el catálogo.', f.tr;
    end if;
    v_antes := null;
    select unidades into v_antes from pamex.desp_disponibilidad where fecha = f.fecha and transportista = f.tr;
    if f.unidades is null then
      delete from pamex.desp_disponibilidad where fecha = f.fecha and transportista = f.tr;
    else
      insert into pamex.desp_disponibilidad (fecha, transportista, unidades, nota) values (f.fecha, f.tr, f.unidades, f.nota)
      on conflict (fecha, transportista) do update set unidades = excluded.unidades, nota = excluded.nota,
         actualizado_por = auth.uid(), actualizado_email = auth.jwt() ->> 'email', actualizado_en = now();
    end if;
    insert into pamex.desp_evento (tipo, detalle) values ('disponibilidad', jsonb_build_object('semana', to_char(f.fecha, 'IYYY-"S"IW'),
      'fecha', f.fecha, 'transportista', f.tr, 'unidades', f.unidades, 'antes', v_antes, 'nota', f.nota));
    n := n + 1;
  end loop;
  return n;
end $$;

create or replace function pamex.desp_guardar_unidad(p jsonb)
returns bigint language plpgsql security definer set search_path = pamex, public as $$
declare v_id bigint := nullif(p ->> 'id', '')::bigint; v_ped bigint := (p ->> 'pedido_id')::bigint; v_max integer; v_n integer;
        v_semana text; a pamex.desp_unidad; d pamex.desp_unidad; v_campos jsonb;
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
    returning * into d;
  else
    select * into a from pamex.desp_unidad where id = v_id and pedido_id = v_ped;
    if not found then raise exception 'PAMEX: La unidad no existe.'; end if;
    update pamex.desp_unidad set camion = nullif(p ->> 'camion', '')::integer, piloto = p ->> 'piloto', licencia = p ->> 'licencia',
           cabezal = upper(p ->> 'cabezal'), plataforma = upper(p ->> 'plataforma'), pies = p ->> 'pies', caat = p ->> 'caat',
           economico = p ->> 'economico', nota = p ->> 'nota'
     where id = v_id returning * into d;
    select coalesce(jsonb_agg(x.key order by x.key), '[]') into v_campos
      from jsonb_each_text(to_jsonb(d)) x join jsonb_each_text(to_jsonb(a)) y using (key) where coalesce(x.value, '') <> coalesce(y.value, '');
  end if;
  insert into pamex.desp_evento (tipo, detalle) values ('unidad', jsonb_build_object('semana', v_semana, 'pedido_id', v_ped,
    'unidad_id', d.id, 'camion', d.camion, 'cabezal', d.cabezal, 'accion', case when v_id is null then 'alta' else 'cambio' end,
    'cabezal_antes', a.cabezal, 'campos', v_campos));
  return d.id;
end $$;

create or replace function pamex.desp_borrar_unidad(p_id bigint)
returns void language plpgsql security definer set search_path = pamex, public as $$
declare v_semana text; a pamex.desp_unidad;
begin
  perform pamex._desp_exigir(array['aprobador','admin']);
  delete from pamex.desp_unidad where id = p_id returning * into a;
  if not found then raise exception 'PAMEX: La unidad no existe.'; end if;
  select semana into v_semana from pamex.desp_pedido where id = a.pedido_id;
  insert into pamex.desp_evento (tipo, detalle) values ('unidad', jsonb_build_object('semana', v_semana, 'pedido_id', a.pedido_id, 'unidad_id', p_id,
    'camion', a.camion, 'cabezal', a.cabezal, 'accion', 'baja'));
end $$;

commit;

// PAMEX Kanban · Cargas: subir la plantilla CSV y ver lo que hizo el robot con cada archivo.
//
// El navegador SOLO separa el CSV en filas (igual que el robot: separador ';', encabezado sin
// distinguir mayúsculas, filas vacías se saltan) y las envía con pamex.registrar_carga. No aplica
// reglas de negocio: PAMEX_Cargar las valida contra SAP y deja cada fila CARGADA o RECHAZADA con
// su motivo. La base vuelve a revisar el rol y los límites.
'use strict';

const Cargas = (() => {
  const OBLIGATORIAS = ['OV_GB', 'ItemCode', 'Qty', 'OFC_Destino', 'Pais', 'ID_Lote', 'Tarimas', 'PesoBruto'];
  const OPCIONALES = ['PesoNeto', 'Incoterm', 'FechaLlegada'];
  const COLUMNAS = OBLIGATORIAS.concat(OPCIONALES);
  const MAX_FILAS = 2000;
  const MAX_BYTES = 1024 * 1024;
  const ESTADOS = {
    RECIBIDA: ['Recibida', 's0', 'En espera del robot (revisa cada 5 minutos).'],
    PROCESANDO: ['Procesando', 's2', 'El robot la está validando contra SAP.'],
    CARGADA: ['Cargada', 's1', 'Todos los lotes pasaron al tablero.'],
    PARCIAL: ['Parcial', 's2', 'Algunos lotes pasaron al tablero y otros se rechazaron.'],
    RECHAZADA: ['Rechazada', 's3', 'Ningún lote pasó al tablero. Revise los motivos, corrija el CSV y vuelva a subirlo.']
  };
  let cargas = [];
  let preparado = null;   // { archivo, sha256, filas, lotes }

  function chipEstado(e) {
    const s = ESTADOS[e] || [e, 's0'];
    return '<span class="semaforo ' + s[1] + '">' + Pamex.esc(s[0]) + '</span>';
  }

  // ---------------------------------------------------------------- Leer el archivo
  // Excel en español puede guardar el CSV en ANSI (Windows-1252): si no es UTF-8 válido, se lee así.
  function decodificar(buf) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
    catch (e) { return new TextDecoder('windows-1252').decode(buf); }
  }

  async function huella(buf) {
    const h = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, '0')).join('');
  }

  // Parte una línea por el separador respetando comillas, como las escribe Excel ("a;b" y "" = comilla).
  function partir(linea, sep) {
    const out = [];
    let cur = '', comillas = false;
    for (let i = 0; i < linea.length; i++) {
      const ch = linea[i];
      if (comillas) {
        if (ch === '"' && linea[i + 1] === '"') { cur += '"'; i++; }
        else if (ch === '"') comillas = false;
        else cur += ch;
      } else if (ch === '"' && cur.trim() === '') { comillas = true; cur = ''; }
      else if (ch === sep) { out.push(cur); cur = ''; }
      else cur += ch;
    }
    out.push(cur);
    return out;
  }

  // Devuelve { errores: [], avisos: [], filas: [{OV_GB:..}], lotes: [{id_lote, pais, filas, qty}] }
  function separar(texto) {
    const r = { errores: [], avisos: [], filas: [], lotes: [] };
    const lineas = texto.replace(/^﻿/, '').split(/\r\n|\n|\r/).filter(l => l.trim().length > 0);
    if (lineas.length === 0) { r.errores.push('El archivo está vacío.'); return r; }

    // Separador: punto y coma (plantilla) o coma (Excel en español de Guatemala guarda así).
    // Como aquí se separan las columnas, el robot recibe los valores ya separados y no depende del separador.
    const sep = lineas[0].indexOf(';') >= 0 ? ';' : (lineas[0].indexOf(',') >= 0 ? ',' : ';');
    if (sep === ',') r.avisos.push('El archivo usa coma (,) como separador (así lo guarda Excel); se leyó igual.');
    const enc = partir(lineas[0], sep).map(c => c.trim());
    const idx = {};
    enc.forEach((c, i) => {
      const canon = COLUMNAS.find(x => x.toLowerCase() === c.toLowerCase());
      if (canon && idx[canon] === undefined) idx[canon] = i;
    });
    const faltan = OBLIGATORIAS.filter(c => idx[c] === undefined);
    if (faltan.length) {
      r.errores.push('Faltan columnas en el encabezado: ' + faltan.join(', ') + '. Se esperan: ' + OBLIGATORIAS.join(';') + ' y, opcionales, ' + OPCIONALES.join(';') + '.');
      return r;
    }
    const sobran = enc.filter(c => c && !COLUMNAS.some(x => x.toLowerCase() === c.toLowerCase()));
    if (sobran.length) r.avisos.push('Columnas que no se usan (se ignoran): ' + sobran.join(', ') + '.');

    if (lineas.length === 1) { r.errores.push('El archivo solo tiene el encabezado.'); return r; }
    if (lineas.length - 1 > MAX_FILAS) { r.errores.push('El archivo tiene ' + (lineas.length - 1) + ' filas; el máximo por carga es ' + MAX_FILAS + '.'); return r; }

    const porLote = new Map();
    lineas.slice(1).forEach(l => {
      const c = partir(l, sep);
      const f = {};
      COLUMNAS.forEach(col => { f[col] = idx[col] !== undefined && idx[col] < c.length ? c[idx[col]].trim() : ''; });
      r.filas.push(f);
      const k = (f.ID_Lote || '(sin ID de Lote)') + ' / ' + (f.Pais || '(sin país)');
      const g = porLote.get(k) || { lote: k, filas: 0, qty: 0, qtyOk: true };
      g.filas++;
      const q = Number(f.Qty);
      if (f.Qty === '' || isNaN(q)) g.qtyOk = false; else g.qty += q;
      porLote.set(k, g);
    });
    r.lotes = Array.from(porLote.values());
    if (r.filas.some(f => COLUMNAS.some(c => f[c].length > 100))) r.errores.push('Hay valores de más de 100 caracteres; revise que el separador sea punto y coma.');
    return r;
  }

  // ---------------------------------------------------------------- Vista previa
  async function elegirArchivo(ev) {
    const input = ev.target;
    const archivo = input.files && input.files[0];
    limpiarPrevia();
    if (!archivo) return;
    if (!/\.csv$/i.test(archivo.name)) { mostrarPrevia({ errores: ['El archivo debe ser .csv (la plantilla de PAMEX).'], avisos: [], filas: [], lotes: [] }, archivo.name); return; }
    if (archivo.size > MAX_BYTES) { mostrarPrevia({ errores: ['El archivo pesa más de 1 MB.'], avisos: [], filas: [], lotes: [] }, archivo.name); return; }
    const buf = await archivo.arrayBuffer();
    const r = separar(decodificar(buf));
    if (!r.errores.length) preparado = { archivo: archivo.name, sha256: await huella(buf), filas: r.filas };
    mostrarPrevia(r, archivo.name);
  }

  function limpiarPrevia() {
    preparado = null;
    document.getElementById('carga-previa').hidden = true;
    document.getElementById('carga-previa').innerHTML = '';
  }

  function mostrarPrevia(r, nombre) {
    const el = document.getElementById('carga-previa');
    const partes = ['<h3>' + Pamex.esc(nombre) + '</h3>'];
    if (r.errores.length) {
      partes.push('<div class="msg-error">' + r.errores.map(Pamex.esc).join('<br>') + '</div><p class="nota">No se envió nada. Corrija el archivo y vuelva a elegirlo.</p>');
    } else {
      partes.push('<p>' + r.filas.length + ' fila(s) en ' + r.lotes.length + ' lote(s):</p><ul class="lista-lotes">' +
        r.lotes.map(g => '<li><b>' + Pamex.esc(g.lote) + '</b> · ' + g.filas + ' fila(s)' + (g.qtyOk ? ' · ' + Pamex.num(g.qty) + ' unid.' : '') + '</li>').join('') + '</ul>');
    }
    if (r.avisos.length) partes.push('<div class="nota">' + r.avisos.map(Pamex.esc).join('<br>') + '</div>');
    if (r.filas.length) {
      const muestra = r.filas.slice(0, 20);
      partes.push('<div class="tabla-envoltura"><table class="tabla"><thead><tr><th>Fila</th>' + COLUMNAS.map(c => '<th>' + c + '</th>').join('') + '</tr></thead><tbody>' +
        muestra.map((f, i) => '<tr><td>' + (i + 1) + '</td>' + COLUMNAS.map(c => '<td>' + Pamex.esc(f[c]) + '</td>').join('') + '</tr>').join('') +
        '</tbody></table></div>' + (r.filas.length > muestra.length ? '<p class="nota">Se muestran las primeras ' + muestra.length + ' filas.</p>' : ''));
    }
    if (!r.errores.length) {
      partes.push('<p class="nota">Al enviar, las filas quedan en Supabase tal como vienen. El robot las valida contra SAP (cada 5 minutos) y los lotes correctos aparecen en el tablero en <b>Pendiente</b>.</p>' +
        '<div class="det-acciones sin-margen"><button class="btn btn-primario" id="btn-enviar-carga">Enviar ' + r.filas.length + ' fila(s)</button>' +
        '<button class="btn btn-sutil" id="btn-cancelar-carga">Cancelar</button></div>');
    }
    el.innerHTML = partes.join('');
    el.hidden = false;
    const be = document.getElementById('btn-enviar-carga');
    if (be) be.onclick = enviar;
    const bc = document.getElementById('btn-cancelar-carga');
    if (bc) bc.onclick = () => { document.getElementById('archivo-csv').value = ''; limpiarPrevia(); };
  }

  async function enviar() {
    if (!preparado) return;
    // 1.10.0: el ambiente se elige siempre a mano (sin valor por defecto) para no mandar a producción una prueba ni al revés
    const amb = document.getElementById('ambiente-carga').value;
    if (amb !== 'TEST' && amb !== 'PRODUCCION') { Pamex.aviso('Elija el ambiente (TEST o PRODUCCIÓN) antes de enviar.', 'error'); return; }
    if (amb === 'PRODUCCION' && !confirm('La carga va a PRODUCCIÓN: el robot validará contra SBO_GrupoBarro y SBOINTERGRES y, al aprobarla, creará la OC real en SV. ¿Continuar?')) return;
    const b = document.getElementById('btn-enviar-carga');
    b.disabled = true; b.textContent = 'Enviando…';
    const { data, error } = await sb.rpc('registrar_carga', { p_archivo: preparado.archivo, p_sha256: preparado.sha256, p_filas: preparado.filas, p_ambiente: amb });
    if (error) { b.disabled = false; b.textContent = 'Enviar'; Pamex.aviso(Pamex.error(error), 'error'); return; }
    Pamex.aviso('Carga ' + data + ' recibida en ' + amb + ' (' + preparado.filas.length + ' fila(s)). El robot de ' + amb + ' la validará.', 'ok');
    document.getElementById('archivo-csv').value = '';
    limpiarPrevia();
    cargar();
  }

  // ---------------------------------------------------------------- Lista de cargas
  async function cargar() {
    const { data, error } = await sb.from('cargas').select('*').order('subido_en', { ascending: false }).limit(50);
    if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
    cargas = data || [];
    pintar();
  }

  function pintar() {
    const tb = document.querySelector('#tabla-cargas tbody');
    tb.innerHTML = cargas.length ? cargas.map(c =>
      '<tr class="clic" data-id="' + Pamex.esc(c.id) + '" tabindex="0"><td>' + Pamex.esc(c.id) + '</td><td>' + Pamex.chipAmbiente(c.ambiente) + ' ' + Pamex.esc(c.archivo) + '</td><td class="n">' + Pamex.esc(c.filas) +
      '</td><td>' + chipEstado(c.estado) + '</td><td>' + Pamex.esc(c.subido_por_email || '') + '</td><td>' + Pamex.esc(Pamex.fecha(c.subido_en)) +
      '</td><td>' + Pamex.esc(Pamex.fecha(c.procesado_en)) + '</td><td class="msgs"><div class="msg recorte">' + Pamex.esc(c.resultado || (ESTADOS[c.estado] || [])[2] || '') + '</div></td></tr>'
    ).join('') : '<tr><td colspan="8" class="vacio">Todavía no se ha subido ninguna plantilla.</td></tr>';
    tb.querySelectorAll('tr.clic').forEach(tr => {
      const abrir = () => abrirCarga(Number(tr.dataset.id));
      tr.addEventListener('click', abrir);
      tr.addEventListener('keydown', ev => { if (ev.key === 'Enter') abrir(); });
    });
  }

  async function abrirCarga(id) {
    const c = cargas.find(x => x.id === id);
    if (!c) return;
    const { data, error } = await sb.from('carga_filas').select('*').eq('carga_id', id).order('num_fila');
    if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
    const filas = data || [];
    document.getElementById('dc-titulo').textContent = 'Carga ' + c.id + ' · ' + c.archivo;
    document.getElementById('dc-sub').innerHTML = chipEstado(c.estado) + ' · ' + Pamex.esc((ESTADOS[c.estado] || [])[2] || '') +
      '<br>Subida por ' + Pamex.esc(c.subido_por_email || '—') + ' el ' + Pamex.esc(Pamex.fecha(c.subido_en)) +
      (c.procesado_en ? ' · procesada el ' + Pamex.esc(Pamex.fecha(c.procesado_en)) : '');
    document.getElementById('dc-resultado').innerHTML = c.resultado ? '<pre class="resultado">' + Pamex.esc(c.resultado) + '</pre>' : '';

    const acc = [];
    if (Pamex.puedeAprobar() && (c.estado === 'RECIBIDA' || c.estado === 'RECHAZADA'))
      acc.push('<button class="btn btn-peligro" id="btn-borrar-carga">Borrar carga</button>');
    if (Pamex.rol === 'admin' && c.estado === 'PROCESANDO' && c.tomado_en && (Date.now() - new Date(c.tomado_en).getTime()) > 15 * 60 * 1000)
      acc.push('<button class="btn" id="btn-reabrir-carga">Reabrir (robot detenido)</button>');
    if (c.estado === 'CARGADA' || c.estado === 'PARCIAL')
      acc.push('<span class="nota">Los lotes cargados están en el tablero. Para corregir uno, elimínelo allí y suba el CSV corregido.</span>');
    document.getElementById('dc-acciones').innerHTML = acc.join(' ');
    const bb = document.getElementById('btn-borrar-carga');
    if (bb) bb.onclick = () => borrar(c);
    const br = document.getElementById('btn-reabrir-carga');
    if (br) br.onclick = () => reabrir(c);

    document.getElementById('dc-filas').innerHTML = filas.map(f => {
      const est = f.estado === 'CARGADA' ? '<span class="semaforo s1">Cargada</span>' : f.estado === 'RECHAZADA' ? '<span class="semaforo s3">Rechazada</span>' : '<span class="semaforo s0">Recibida</span>';
      return '<tr><td>' + Pamex.esc(f.num_fila) + '</td><td>' + Pamex.esc(f.id_lote) + '</td><td>' + Pamex.esc(f.pais) + '</td><td>' + Pamex.esc(f.ov_gb) + '</td><td>' + Pamex.esc(f.itemcode) +
        '</td><td class="n">' + Pamex.esc(f.qty) + '</td><td>' + Pamex.esc(f.ofc_destino) + '</td><td class="n">' + Pamex.esc(f.tarimas) + '</td><td class="n">' + Pamex.esc(f.peso_bruto) +
        '</td><td class="n">' + Pamex.esc(f.peso_neto) + '</td><td>' + Pamex.esc(f.incoterm) + '</td><td>' + Pamex.esc(f.fecha_llegada) + '</td><td>' + est +
        '</td><td class="msgs">' + (f.mensaje ? '<div class="' + (f.estado === 'RECHAZADA' ? 'msg-error' : 'msg') + '">' + Pamex.esc(f.mensaje).replace(/ \| /g, '<br>') + '</div>' : '') + '</td></tr>';
    }).join('');
    document.getElementById('detalle-carga').showModal();
  }

  async function borrar(c) {
    if (!confirm('¿Borrar la carga ' + c.id + ' (' + c.archivo + ', ' + c.filas + ' fila(s))?\n\nSolo se borran las filas subidas; no toca SAP ni el tablero.')) return;
    const { error } = await sb.rpc('eliminar_carga', { p_id: c.id });
    if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
    document.getElementById('detalle-carga').close();
    Pamex.aviso('Carga ' + c.id + ' borrada. Ya puede subir el CSV corregido.', 'ok');
    cargar();
  }

  async function reabrir(c) {
    if (!confirm('¿Devolver la carga ' + c.id + ' a Recibida para que el robot la vuelva a tomar?\n\nÚselo solo si el robot se detuvo (lleva más de 15 minutos en Procesando).')) return;
    const { error } = await sb.rpc('reabrir_carga', { p_id: c.id });
    if (error) { Pamex.aviso(Pamex.error(error), 'error'); return; }
    document.getElementById('detalle-carga').close();
    Pamex.aviso('Carga ' + c.id + ' reabierta.', 'ok');
    cargar();
  }

  function iniciar() {
    document.getElementById('subir-plantilla').hidden = !Pamex.puedeAprobar();
    document.getElementById('subir-solo-lectura').hidden = Pamex.puedeAprobar();
    document.getElementById('archivo-csv').addEventListener('change', elegirArchivo);
    document.getElementById('btn-actualizar-cargas').addEventListener('click', cargar);
  }

  return { iniciar, cargar, separar, abierto: () => document.getElementById('detalle-carga').open };
})();

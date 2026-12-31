// Base de datos local de Planificación: Postgres real (PGlite) en una carpeta de esta computadora, creado con los mismos
// scripts de Supabase/ y con la misma forma de consultarlo (la parte de PostgREST que usa la página). Solo 127.0.0.1.
//
//   node base.mjs --datos CARPETA --puerto 3002 [--inicial a.sql --inicial b.sql] [--respaldos CARPETA] [--restaurar archivo]
//
// Lo arranca tools/dev_server.py --local; no hace falta correrlo aparte.
import { PGlite } from '@electric-sql/pglite';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(AQUI, '..', '..');
const SCRIPTS = ['07_planificacion_despachos.sql', '09_lectura_automatica.sql', '10_escenarios.sql', '11_lotes.sql', '12_salidas.sql', '13_vobo.sql', '14_facturas.sql', '15_prioridad.sql', '16_semana.sql', '17_liga_facturas.sql', '18_motor_automatico.sql', '19_buzon_nube.sql', '20_bitacora.sql', '21_permisos.sql'];   // en el orden de Supabase
const MAX_FILAS = 1000;                      // como PostgREST: la página pide de mil en mil
const RESPALDOS = 7;
const ID = n => '00000000-0000-0000-0000-' + String(n).padStart(12, '0');
const SESIONES = {                           // token → sesión. Con "local-lector" se prueba la pantalla sin permisos
  'local-admin': { rol: 'admin' }, 'local-operador': { sub: ID(11), email: 'operador@pamex' }, 'local-lector': { sub: ID(12), email: 'lector@pamex' },
  'local-sistema': { rol: 'admin', origen: 'sistema', email: 'sistema@pamex' }   // el Corredor: no es una persona
};                                           // «rol» es el de Operación; el de Planificación sale de pamex.desp_usuario, como en Supabase
const CUENTAS = [[ID(1), 'local@pamex', 'admin'], [ID(11), 'operador@pamex', 'operador'], [ID(12), 'lector@pamex', 'lector'], [ID(13), 'nuevo@pamex', null]];
const IDENT = /^[a-z_][a-z0-9_]*$/;
const OPS = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' };

function argumentos(v) {
  const o = { puerto: 3002, inicial: [] };
  for (let i = 0; i < v.length; i += 2) {
    const k = v[i].replace(/^--/, '');
    if (k === 'inicial') o.inicial.push(v[i + 1]); else o[k] = v[i + 1];
  }
  if (!o.datos) throw new Error('Falta --datos CARPETA');
  return o;
}

class ErrorHttp extends Error {
  constructor(estado, codigo, mensaje) { super(mensaje); this.estado = estado; this.codigo = codigo; }
}
const ident = n => { if (!IDENT.test(n)) throw new ErrorHttp(400, 'PGRST100', 'Nombre no válido: ' + n); return '"' + n + '"'; };

// ---------------------------------------------------------------- preparar la base
async function preparar(a) {
  const nueva = !fs.existsSync(path.join(a.datos, 'PG_VERSION'));
  if (!nueva && a.restaurar) throw new Error('Para restaurar, primero mueva o renombre la carpeta ' + a.datos);
  fs.mkdirSync(a.datos, { recursive: true });
  const db = await PGlite.create(a.datos, a.restaurar ? { loadDataDir: new Blob([fs.readFileSync(a.restaurar)]) } : {});
  const hay = async t => (await db.query('select to_regclass($1) is not null as si', [t])).rows[0].si;
  if (!(await hay('vault.secrets'))) await db.exec(fs.readFileSync(path.join(AQUI, 'supabase_minimo.sql'), 'utf8'));
  await db.exec('create table if not exists auth.users (id uuid primary key, email text)');
  for (const [id, email] of CUENTAS) await db.query('insert into auth.users values ($1, $2) on conflict do nothing', [id, email]);
  for (const s of SCRIPTS) {                 // todos se pueden repetir: así la base local toma los cambios de los scripts
    const sql = fs.readFileSync(path.join(REPO, 'Supabase', s), 'utf8').replace(/create extension[^;]+;/g, '');
    try { await db.exec(sql); } catch (e) { throw new Error(s + ': ' + e.message); }
  }
  if (!(await db.query('select 1 from pamex.desp_usuario limit 1')).rows.length) {      // la primera vez, sin dejarlo en la bitácora
    await db.exec('set session_replication_role = replica');
    for (const [id, , rol] of CUENTAS) if (rol) await db.query('insert into pamex.desp_usuario (user_id, rol) values ($1, $2)', [id, rol]);
    await db.exec('set session_replication_role = default');
  }
  const vacia = !(await db.query('select 1 from pamex.desp_tarifa limit 1')).rows.length;
  if (vacia) for (const f of a.inicial) if (fs.existsSync(f)) await db.exec(fs.readFileSync(f, 'utf8'));
  await db.exec('set timezone to \'America/Guatemala\'');
  return db;
}

async function respaldar(db, carpeta, reemplazar) {      // uno por día (al abrir y, con lo del día, al cerrar); guarda los últimos 7
  if (!carpeta) return;
  fs.mkdirSync(carpeta, { recursive: true });
  const hoy = new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);
  const f = path.join(carpeta, 'base_' + hoy + '.tar.gz');
  if (fs.existsSync(f) && !reemplazar) return;
  const blob = await db.dumpDataDir('gzip');
  fs.writeFileSync(f + '.tmp', Buffer.from(await blob.arrayBuffer()));
  fs.renameSync(f + '.tmp', f);
  fs.readdirSync(carpeta).filter(n => /^base_[\d-]+\.tar\.gz$/.test(n)).sort().slice(0, -RESPALDOS).forEach(n => fs.unlinkSync(path.join(carpeta, n)));
}

// ---------------------------------------------------------------- PostgREST, solo lo que se usa
function condicion(col, expr, params) {
  const m = /^(eq|neq|gt|gte|lt|lte|in|is)\.(.*)$/s.exec(expr);
  if (!m) throw new ErrorHttp(400, 'PGRST100', 'Filtro no soportado en la base local: ' + col + '=' + expr);
  const c = ident(col);
  if (m[1] === 'is') return c + ' is ' + (m[2] === 'null' ? 'null' : m[2] === 'true' ? 'true' : 'false');
  if (m[1] === 'in') {
    const vs = [...m[2].replace(/^\(|\)$/g, '').matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/g)].map(x => x[1] !== undefined ? x[1].replace(/\\(.)/g, '$1') : x[2]);
    if (!vs.length) return 'false';
    return c + '::text in (' + vs.map(v => { params.push(v); return '$' + params.length; }).join(',') + ')';
  }
  params.push(m[2]);
  return c + ' ' + OPS[m[1]] + ' $' + params.length;
}

async function leer(tx, esquema, tabla, q) {
  const params = [], donde = [];
  let cols = '*', orden = '', limite = MAX_FILAS, desde = 0;
  for (const [k, v] of q) {
    if (k === 'select') cols = v === '*' ? '*' : v.split(',').map(c => ident(c.trim())).join(',');
    else if (k === 'order') orden = ' order by ' + v.split(',').map(o => {
      const [c, dir, nulos] = o.split('.');
      return ident(c) + (dir === 'desc' ? ' desc' : ' asc') + (nulos === 'nullsfirst' ? ' nulls first' : nulos === 'nullslast' ? ' nulls last' : '');
    }).join(',');
    else if (k === 'limit') limite = Math.min(MAX_FILAS, Number(v));
    else if (k === 'offset') desde = Number(v);
    else donde.push(condicion(k, v, params));
  }
  if (!Number.isInteger(limite) || !Number.isInteger(desde)) throw new ErrorHttp(400, 'PGRST100', 'limit u offset no válido');
  const sql = 'select ' + cols + ' from ' + ident(esquema) + '.' + ident(tabla) + (donde.length ? ' where ' + donde.join(' and ') : '') + orden +
    ' limit ' + limite + ' offset ' + desde;
  return (await tx.query('select coalesce(json_agg(t), \'[]\')::text as j from (' + sql + ') t', params)).rows[0].j;
}

async function llamar(tx, firmas, esquema, fn, cuerpo) {
  const args = cuerpo ? JSON.parse(cuerpo) : {};
  const f = firmas.find(x => x.esquema === esquema && x.nombre === fn);
  const dados = Object.keys(args);
  if (!f || dados.some(a => !(a in f.args)) || Object.keys(f.args).some(a => !(a in args) && !f.opcionales.includes(a)))
    throw new ErrorHttp(404, 'PGRST202', 'No existe la función ' + esquema + '.' + fn + '(' + dados.join(', ') + ')');
  const llamada = ident(esquema) + '.' + ident(fn) + '(' + dados.map(a => ident(a) + ' => r.' + ident(a)).join(', ') + ')';
  const de = dados.length ? ' from json_to_record($1::json) as r(' + dados.map(a => ident(a) + ' ' + f.args[a]).join(', ') + ')' : '';
  const p = dados.length ? [JSON.stringify(args)] : [];
  if (f.vacia) { await tx.query('select ' + llamada + de, p); return null; }
  return (await tx.query('select coalesce(to_json(' + llamada + '), \'null\')::text as j' + de, p)).rows[0].j;
}

async function leerFirmas(db) {
  const r = await db.query(`select n.nspname esquema, p.proname nombre, p.proargnames nombres, p.pronargdefaults ndef, p.prorettype = 'void'::regtype vacia,
      (select array_agg(format_type(t, null) order by o) from unnest(p.proargtypes::oid[]) with ordinality x(t, o)) tipos
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('pamex', 'public')`);
  return r.rows.map(f => {
    const tipos = f.tipos || [], nombres = (f.nombres || []).slice(0, tipos.length);
    return { esquema: f.esquema, nombre: f.nombre, vacia: f.vacia, args: Object.fromEntries(nombres.map((n, i) => [n, tipos[i]])),
      opcionales: f.ndef ? nombres.slice(-f.ndef) : [] };
  });
}

function servir(db, firmas, a) {
  return http.createServer(async (req, res) => {
    const fin = (estado, texto) => { res.writeHead(estado, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(texto ?? ''); };
    try {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/salud') return fin(200, '{"ok":true}');
      const m = /^\/rest\/v1\/(rpc\/)?([a-z0-9_]+)$/.exec(u.pathname);
      if (!m) throw new ErrorHttp(404, 'PGRST125', 'Ruta no válida');
      const trozos = []; for await (const c of req) trozos.push(c);
      const cuerpo = Buffer.concat(trozos).toString('utf8');
      const token = (/^Bearer (.+)$/.exec(req.headers.authorization || '') || [])[1];
      const s = SESIONES[token];
      const esquema = (m[1] || req.method !== 'GET' ? req.headers['content-profile'] : req.headers['accept-profile']) || 'public';
      if (esquema !== 'pamex' && esquema !== 'public') throw new ErrorHttp(406, 'PGRST106', 'Invalid schema: ' + esquema);
      if (!m[1] && req.method !== 'GET') throw new ErrorHttp(405, 'PGRST000', 'Las tablas solo se escriben con las funciones pamex.desp_*');
      const r = await db.transaction(async tx => {
        const claims = s ? { sub: s.sub || ID(1), email: s.email || 'local@pamex', rol: s.rol, ...(s.origen ? { origen: s.origen } : {}) } : {};
        await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
        await tx.exec('set local role ' + (s ? 'authenticated' : 'anon'));
        return m[1] ? llamar(tx, firmas, esquema, m[2], cuerpo) : leer(tx, esquema, m[2], u.searchParams);
      });
      fin(r === null ? 204 : 200, r);
    } catch (e) {
      const c = e.codigo || e.code || 'XX000';
      const estado = e.estado || (c === '42501' ? (req.headers.authorization ? 403 : 401) : c === '42P01' ? 404 : c === '23505' || c === '23503' ? 409 : /^(P0|2[23])/.test(c) || e instanceof SyntaxError ? 400 : 500);
      fin(estado, JSON.stringify({ code: c, message: e.message, details: e.detail || null, hint: e.hint || null }));
    }
  }).listen(Number(a.puerto), '127.0.0.1');
}

const a = argumentos(process.argv.slice(2));
try {
  const db = await preparar(a);
  await respaldar(db, a.respaldos);
  const s = servir(db, await leerFirmas(db), a);
  s.on('listening', () => console.log('LISTA'));
  s.on('error', e => { console.error('ERROR ' + e.message); process.exit(1); });
  let cerrando = false;
  const cerrar = async () => {
    if (cerrando) return; cerrando = true; s.close();
    try { await respaldar(db, a.respaldos, true); } catch (e) { console.error('ERROR respaldo: ' + e.message); }
    await db.close(); process.exit(0);
  };
  process.on('SIGINT', cerrar); process.on('SIGTERM', cerrar);
  process.stdin.on('end', cerrar).resume();  // si se cierra el servidor que la arrancó, la base también se cierra bien
} catch (e) { console.error('ERROR ' + e.message); process.exit(1); }

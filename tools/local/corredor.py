"""Lo que corre solo en esta computadora: carga lo que cae en la carpeta de entradas y vuelve a correr el motor.

Lee y escribe por la misma puerta que la página (tablas pamex.desp_* y sus funciones), así que no sabe si del otro lado está
la base local o Supabase. Lo arranca tools/dev_server.py --local.
"""
from __future__ import annotations

import json
import os
import re
import shutil
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta

from motor import backlog, booking, entradas, escenarios, facturas, servicio

CADA_SEG = 3
ORDEN = {"facturas": 5, "armado": 0, "documentos": 1, "flota": 1, "estatus": 1, "cupos": 2, "repedido": 3, "backlog": 4, "tarimas": 4}      # los pesos antes que el repedido que los usa
PLANTILLAS = {
    "flota.csv": "transportista;2026-12-21;2026-12-22;2026-12-23\r\nEJEMPLO;3;0;5\r\n",
    "cupos.csv": "fecha;plataformas;causa\r\n2026-12-24;8;Medio día por Nochebuena\r\n",
    "documentos.csv": "referencia;proveedor;ov;ofc;pais\r\nGT 14-12;*;1234567;7654321;GT\r\nMUDANZA 2026-S52 HUB;*;1234568;7654322;GT\r\n",
    "tarimas.csv": ";".join(entradas.COLS) + "\r\n",
    "LEEME.txt": """Carpeta de entradas de Planificación

Los estatus del predio, los armados y los repedidos llegan solos del buzón de Importaciones (Outlook clásico abierto en
esta computadora). Lo demás, cópielo aquí y se carga solo en unos segundos:
  - Repedido de Resurtido (.xlsx, con su nombre original: dice HUB o Totonicapan y termina en -AAAAMMDD)
  - Órdenes abiertas del BI (.csv o .xlsx, con los encabezados del BI): lo que falta por armar para el HUB, con su OV, su OFC
    y su urgencia. No repite lo que ya va en un armado. Cada archivo reemplaza al anterior; si además llega el Excel de un
    repedido, manda el Excel. Totonicapán sigue con su Excel
  - Armados de Importaciones (.xlsx, con su nombre original): de ahí salen el peso real por caja, las OV y OFC y la factura
    de cada camión. Cargue también la versión con factura: reemplaza a la anterior del mismo día, transportista y destino
  - Correos «Estatus de unidades» del predio (llegan solos; a mano también sirven .msg, .htm o .eml).
    Dicen qué camiones salieron; lo que ya salió no se vuelve a planificar
  - documentos.csv  OV de GB y OFC de cada repedido y marca (* = todas las marcas), para armar los lotes.
                    La mudanza va por semana y destino: MUDANZA 2026-S52 HUB
  - flota.csv    unidades que ofrece cada transportista por día (0 = ese día no carga)
  - cupos.csv    plataformas por día, con su causa
  - tarimas.csv  booking o entregas directas (con su ov y su ofc, si ya las tienen)
  - Facturas de GB: los facturas_….json que deja el lector del buzón (no se hacen a mano).
  - Lista de mudanza: las columnas de tarimas.csv, todas con tipo MUDANZA. Reemplaza la lista anterior de esa semana.
    Solo entra al plan si la mudanza está encendida (Ajustes, Reglas del motor)
Las tablas también sirven en Excel (.xlsx) con los mismos encabezados.

Un repedido entra a la semana en que queda disponible. Para mandarlo a otra semana, cree aquí una carpeta con el
nombre de la semana (por ejemplo 2026-S52) y póngalo adentro.

Cuando termina, el archivo pasa a la carpeta «procesados». Si algo no se pudo leer, pasa a «con_error» junto a un .txt
que dice por qué. Volver a cargar el mismo corte, o un archivo con el mismo nombre, reemplaza lo anterior.
""",
}


class ErrorBase(RuntimeError):
    pass


class Base:
    """Cliente mínimo de la API de datos (la de Supabase o la base local)."""

    def __init__(self, url: str, token: str, llave: str = "local"):
        self.url, self.cab = url.rstrip("/") + "/rest/v1/", {"apikey": llave, "Authorization": f"Bearer {token}",
                                                            "Accept-Profile": "pamex", "Content-Profile": "pamex", "Content-Type": "application/json"}

    def _pedir(self, ruta: str, cuerpo=None):
        req = urllib.request.Request(self.url + ruta, headers=self.cab, data=None if cuerpo is None else json.dumps(cuerpo, ensure_ascii=False, default=str).encode("utf-8"))
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                t = r.read()
                return json.loads(t) if t else None
        except urllib.error.HTTPError as e:
            try:
                m = json.loads(e.read())["message"]
            except (ValueError, KeyError, TypeError):
                m = f"error {e.code}"
            raise ErrorBase(re.sub(r"^PAMEX:\s*", "", m)) from None
        except (urllib.error.URLError, TimeoutError, ConnectionError):
            raise ErrorBase("La base no responde.") from None

    def leer(self, tabla: str, **q) -> list[dict]:
        out: list[dict] = []
        while True:
            p = urllib.parse.urlencode({"select": "*", **{k: v for k, v in q.items() if k != "filtros"}} | {"offset": len(out)})
            p += "".join("&" + urllib.parse.urlencode({c: v}) for c, v in q.get("filtros", []))
            r = self._pedir(f"{tabla}?{p}")
            out += r
            if len(r) < 1000 or "limit" in q:
                return out

    def rpc(self, nombre: str, **args):
        return self._pedir("rpc/" + nombre, args)


def datos_semana(b: Base, semana: str) -> dict:
    dias = escenarios.dias_de(semana)
    rango = [("fecha", f"gte.{dias[0]}"), ("fecha", f"lte.{dias[-1]}")]
    return {"tarimas": b.leer("desp_tarima", semana=f"eq.{semana}", order="disponible.asc,tarima_id.asc"),
            "cupos": b.leer("desp_cupo", filtros=rango, order="fecha.asc"),
            "config": (b.leer("desp_config", order="id.desc", limit=1) or [None])[0],
            "tarifas": b.leer("desp_tarifa", order="concepto.asc,vigente_desde.desc,id.asc"),
            "transportistas": b.leer("desp_transportista", order="nombre.asc"),
            "disponibilidad": b.leer("desp_disponibilidad", filtros=rango, order="fecha.asc,transportista.asc"),
            "salidas": b.leer("v_desp_tarima_salida", semana=f"eq.{semana}", order="tarima_id.asc"),
            "planes": b.leer("desp_plan", select="creado_en,kpis", semana=f"eq.{semana}", order="id.asc"),
            "ahora": datetime.now().isoformat(timespec="minutes")}


class Corredor:
    def __init__(self, base: Base, carpeta: str):
        self.b, self.carpeta = base, carpeta
        self.vistos: dict[str, tuple] = {}           # archivo → (tamaño, fecha): se lee cuando deja de cambiar
        self.evento = None                           # último evento de la bitácora ya atendido
        self.pendientes: set[str] = set()            # semanas por revisar
        self.fallidas: dict[str, str] = {}           # semana → huella que no se pudo correr (no insistir con lo mismo)
        self.estado = {"carpeta": carpeta, "archivos": [], "corriendo": None, "semanas": {}, "error": None}
        os.makedirs(os.path.join(carpeta, "_plantillas"), exist_ok=True)
        for n, t in PLANTILLAS.items():
            with open(os.path.join(carpeta, "_plantillas", n), "w", encoding="utf-8-sig", newline="") as f:
                f.write(t if n != "LEEME.txt" else t.replace("\n", "\r\n"))

    # ------------------------------------------------------------ carpeta
    def _listos(self) -> list[tuple[str, str | None]]:
        """(ruta, semana de su carpeta) de los archivos que ya terminaron de copiarse."""
        ahora, listos = {}, []
        carpetas = [(self.carpeta, None)] + [(os.path.join(self.carpeta, d), d) for d in os.listdir(self.carpeta)
                                             if re.fullmatch(r"\d{4}-S\d{2}", d) and os.path.isdir(os.path.join(self.carpeta, d))]
        for c, semana in carpetas:
            for n in sorted(os.listdir(c)):
                f = os.path.join(c, n)
                if n.startswith(("~$", ".")) or n.lower() in ("desktop.ini", "thumbs.db") or n.lower().endswith((".tmp", ".crdownload", ".partial")) or not os.path.isfile(f):
                    continue
                s = os.stat(f)
                ahora[f] = (s.st_size, s.st_mtime)
                if self.vistos.get(f) == ahora[f]:
                    listos.append((f, semana))
        self.vistos = ahora
        return listos

    def _guardar(self, r: dict, semana: str | None) -> str:
        if r["tipo"] == "armado":
            self.b.rpc("desp_guardar_pesos", p_filas=r["pesos"], p_fuente=r["nombre"])
            if r["documentos"]:
                self.b.rpc("desp_guardar_documentos", p_filas=r["documentos"], p_fuente=r["nombre"], p_solo_vacios=True)
            a = r["armado"]
            self.b.rpc("desp_guardar_armado", p_fecha=a["fecha"], p_transportista=a["transportista"], p_destino=a["destino"],
                       p_entrega=a["entrega"], p_filas=a["filas"], p_archivo=r["nombre"])
            if not a["entrega"]:                     # facturas que llegaron antes que este armado: ahora sí tienen camión
                antes = self.b.leer("desp_factura_gb", fecha=f"eq.{a['fecha']}", transportista=f"eq.{a['transportista'].upper()}",
                                    destino=f"eq.{a['destino'].upper()}", cuadra="eq.sin armado", anulada_por="is.null")
                if antes:
                    self._facturas({"fecha": a["fecha"], "transportista": a["transportista"].upper(), "destino": a["destino"].upper(),
                                    "facturas": antes, "asunto": antes[0].get("asunto"), "recibido": antes[0].get("recibido"),
                                    "resumen": "", "avisos": r.setdefault("avisos", [])})
        elif r["tipo"] == "facturas":
            return self._facturas(r)
        elif r["tipo"] == "estatus":
            self.b.rpc("desp_guardar_estatus", p_recibido=r["recibido"], p_asunto=r["asunto"], p_filas=r["filas"], p_fuente=r["nombre"])
        elif r["tipo"] == "backlog":
            if r["documentos"]:
                self.b.rpc("desp_guardar_documentos", p_filas=r["documentos"], p_fuente=r["nombre"], p_solo_vacios=True)
            s = semana or r["semana"]
            hay = self.b.leer("desp_tarima", select="referencia,fuente", semana=f"eq.{s}", order="tarima_id.asc")
            excel = {t["referencia"] for t in hay if t["fuente"] != backlog.FUENTE}                 # lo que ya entró con el Excel se queda con el Excel
            ts = [t for c in r["cargas"] if c["referencia"] not in excel for t in c["tarimas"]]
            arm = self.b.leer("desp_armado", select="fecha,ov,referencia,codigo,cajas,factura,tarima_id", destino="in.(HUB,TOTO)", order="fecha.asc,archivo.asc,fila.asc")
            llego = {f["factura"]: f["recibido"] for f in self.b.leer("desp_factura_gb", select="factura,recibido", order="factura.asc")}
            faltan = backlog.numerar(backlog.por_armar(ts, arm, llego, r["momento"]), {a["tarima_id"] for a in arm})
            if faltan or any(t["fuente"] == backlog.FUENTE for t in hay):
                self.b.rpc("desp_cargar_tarimas", p_semana=s, p_filas=faltan, p_fuente=backlog.FUENTE)
            urg = sum(t["urgente"] for t in faltan)
            return (f"órdenes abiertas del BI, corte {r['corte'][8:]}/{r['corte'][5:7]}: {len(faltan)} tarimas por armar"
                    + (f" ({urg} urgentes)" if urg else "") + (f"; otras {len(ts) - len(faltan)} ya van en un armado" if len(ts) > len(faltan) else "") + f" → {s}")
        elif r["tipo"] == "documentos":
            self.b.rpc("desp_guardar_documentos", p_filas=r["filas"], p_fuente=r["nombre"])
        elif r["tipo"] == "flota":
            self.b.rpc("desp_guardar_disponibilidad", p_filas=r["filas"])
        elif r["tipo"] == "cupos":
            self.b.rpc("desp_guardar_cupos", p_filas=r["filas"])
        else:
            s = semana or r["semana"]
            mud = all(t.get("tipo") == "MUDANZA" for t in r["tarimas"])    # la lista de mudanza va aparte: no toca lo demás
            self.b.rpc("desp_cargar_tarimas", p_semana=s, p_filas=r["tarimas"], p_fuente="MUDANZA" if mud else r["fuente"])
            return f"{r['resumen']} → {s}"
        return r["resumen"]

    def _facturas(self, r: dict) -> str:
        """Cada factura a su camión del armado de ese día (por códigos y cajas) y a la base."""
        arm = self.b.leer("desp_armado", select="camion,codigo,cajas", fecha=f"eq.{r['fecha']}", transportista=f"eq.{r['transportista']}",
                          destino=f"eq.{r['destino']}")
        camiones = {}
        for a in arm:
            c = camiones.setdefault(int(a["camion"]), {})
            c[a["codigo"]] = c.get(a["codigo"], 0) + float(a["cajas"] or 0)
        facturas.asignar(r["facturas"], camiones)
        self.b.rpc("desp_guardar_facturas", p_fecha=r["fecha"], p_transportista=r["transportista"], p_destino=r["destino"],
                   p_filas=r["facturas"], p_asunto=r["asunto"], p_recibido=r["recibido"])
        if r.get("anuladas"):
            self.b.rpc("desp_anular_facturas", p_fecha=r["fecha"], p_transportista=r["transportista"], p_destino=r["destino"],
                       p_filas=r["anuladas"], p_asunto=r["asunto"], p_recibido=r["recibido"], p_de=r.get("remitente"))
        sin = [f["factura"] for f in r["facturas"] if not f["camion"]]
        if sin and camiones:
            r["avisos"].append(f"Factura(s) {', '.join(sin)} sin camión que cuadre en el armado: revise el armado de ese día.")
        return r["resumen"] + ("" if camiones else " (todavía sin armado: se ligan a su camión cuando llegue)")

    def _mover(self, f: str, destino: str) -> str:
        d = os.path.join(self.carpeta, destino, datetime.now().strftime("%Y-%m-%d") if destino == "procesados" else "")
        os.makedirs(d, exist_ok=True)
        raiz, ext = os.path.splitext(os.path.basename(f))
        fin, i = os.path.join(d, raiz + ext), 2
        while os.path.exists(fin):
            fin, i = os.path.join(d, f"{raiz} ({i}){ext}"), i + 1
        shutil.move(f, fin)
        for sufijo in ("_archivos", "_files"):           # Outlook guarda las imágenes de un .htm en una carpeta al lado
            c = os.path.join(os.path.dirname(f), raiz + sufijo)
            if ext.lower() in (".htm", ".html") and os.path.isdir(c):
                shutil.move(c, os.path.splitext(fin)[0] + sufijo)
        return fin

    def revisar_carpeta(self):
        listos = self._listos()
        if not listos:
            return
        pesos = {p["codigo"]: float(p["kg_caja"]) for p in self.b.leer("desp_peso", order="codigo.asc")}
        leidos = []
        for f, semana in listos:
            n = os.path.basename(f)
            try:
                with open(f, "rb") as h:
                    datos = h.read()
            except OSError:
                continue                             # abierto en Excel o bajando de OneDrive: se intenta otra vez
            leidos.append((f, n, semana, datos))
        def interpretar(x):
            try:
                return entradas.interpretar(x[1], x[3], pesos)
            except ValueError as e:
                return {"error": str(e)}
            except Exception as e:  # noqa: BLE001 — un archivo raro no detiene a los demás
                return {"error": f"No se pudo leer el archivo ({type(e).__name__})."}
        res = [(x, interpretar(x)) for x in leidos]
        if any(r.get("tipo") == "armado" for _, r in res):      # el repedido que llegó junto usa los pesos nuevos
            for _, r in res:
                pesos.update({p["codigo"]: p["kg_caja"] for p in r.get("pesos", [])})
            res = [(x, interpretar(x) if r.get("tipo") == "repedido" or x[1].startswith(booking.PREFIJO) else r) for x, r in res]
        for (f, n, semana, _), r in sorted(res, key=lambda z: ORDEN.get(z[1].get("tipo"), 9)):
            try:
                if "error" in r:
                    raise ValueError(r["error"])
                txt, ok = self._guardar({**r, "nombre": n}, semana), True
            except ErrorBase as e:
                if str(e) == "La base no responde.":
                    raise                            # el archivo se queda donde está
                txt, ok = ("ya hay una tarima con el mismo tarima_id cargada desde otro archivo en esa semana." if "duplicate key" in str(e) else str(e)), False
            except ValueError as e:
                txt, ok = str(e), False
            fin = self._mover(f, "procesados" if ok else "con_error")
            if not ok:
                with open(fin + ".txt", "w", encoding="utf-8-sig") as h:
                    h.write(txt + "\n")
            self.estado["archivos"].insert(0, {"nombre": n, "ok": ok, "detalle": txt, "avisos": r.get("avisos") or [], "en": datetime.now().isoformat(timespec="seconds")})
            del self.estado["archivos"][30:]
            print(f"[entradas] {'cargado' if ok else 'ERROR'}: {n}: {txt}", flush=True)

    # ------------------------------------------------------------ el plan del motor
    def _semanas_abiertas(self) -> set[str]:
        hoy = datetime.now()
        abiertas = {escenarios.semana_de(hoy + timedelta(weeks=i)) for i in range(escenarios.SEMANAS_ADELANTE + 1)}
        con_plan = [p["semana"] for p in self.b.leer("desp_plan", select="semana", escenario="eq.base", estado="eq.borrador", order="semana.desc", limit=4)]
        return abiertas | set(con_plan)

    def revisar_escenarios(self):
        u = self.b.leer("desp_evento", select="id", order="id.desc", limit=1)
        ultimo = u[0]["id"] if u else 0
        if self.evento is None:
            self.pendientes |= self._semanas_abiertas()
        elif ultimo != self.evento:
            nuevos = [e for e in self.b.leer("desp_evento", select="id,tipo,detalle", filtros=[("id", f"gt.{self.evento}")], order="id.asc") if e["tipo"] in escenarios.MUEVEN_EL_PLAN]
            if nuevos:
                self.pendientes |= self._semanas_abiertas() | {e["detalle"]["semana"] for e in nuevos if (e["detalle"] or {}).get("semana")}
        self.evento = ultimo
        for s in sorted(self.pendientes):
            self.correr(s)
            self.pendientes.discard(s)

    def correr(self, semana: str, forzar: bool = False) -> bool:
        d = datos_semana(self.b, semana)
        if not escenarios.entrada_base(semana, d)["tarimas"]:      # sin tarimas, o solo mudanza y está apagada
            return False
        h = escenarios.huella(semana, d)
        if not forzar:
            ya = self.b.leer("desp_plan", select="huella", semana=f"eq.{semana}", escenario="eq.base", order="id.desc", limit=1)
            if (ya and ya[0]["huella"] == h) or self.fallidas.get(semana) == h:
                return False
        self.estado["corriendo"] = semana
        t = time.time()
        try:
            planes, avisos = escenarios.correr(semana, d)
            n = self.b.rpc("desp_guardar_escenarios", p_semana=semana, p_dias=escenarios.dias_de(semana), p_config_id=(d["config"] or {}).get("id"),
                           p_huella=h, p_planes=planes, p_motivo="; ".join(avisos) or None)
            retenido = n == 0                                      # el borrador tiene ajustes de una persona: no se reemplaza
            if retenido:
                self.fallidas[semana] = h                          # no se vuelve a intentar hasta que cambien otra vez los datos
                print(f"[motor] {semana}: hay datos nuevos, pero el borrador tiene ajustes a mano y no se reemplaza", flush=True)
                self.estado["semanas"][semana] = {"en": datetime.now().isoformat(timespec="seconds"), "avisos": avisos, "error": None, "retenido": True}
                return False
            self.fallidas.pop(semana, None)
            self.estado["semanas"][semana] = {"en": datetime.now().isoformat(timespec="seconds"), "avisos": avisos, "error": None, "retenido": False}
            print(f"[motor] {semana}: plan nuevo en {time.time() - t:.1f} s" + "".join(f" · {a}" for a in avisos), flush=True)
            return True
        except (servicio.ErrorEntrada, ErrorBase) as e:
            if str(e) == "La base no responde.":
                raise
            self.fallidas[semana] = h
            self.estado["semanas"][semana] = {"en": datetime.now().isoformat(timespec="seconds"), "avisos": [], "error": str(e), "retenido": False}
            print(f"[motor] {semana}: ERROR {e}", flush=True)
            return False
        finally:
            self.estado["corriendo"] = None

    # ------------------------------------------------------------ ciclo
    def vuelta(self):
        self.revisar_carpeta()
        self.revisar_escenarios()

    def arrancar(self) -> threading.Thread:
        def ciclo():
            while True:
                try:
                    self.vuelta()
                    self.estado["error"] = None
                except Exception as e:  # noqa: BLE001 — se muestra en la pantalla y se intenta de nuevo
                    m = str(e) if isinstance(e, ErrorBase) else f"{type(e).__name__}: {e}"
                    if m != self.estado["error"]:
                        print(f"[local] {m}", flush=True)
                    self.estado["error"] = m
                time.sleep(CADA_SEG)
        h = threading.Thread(target=ciclo, daemon=True)
        h.start()
        return h

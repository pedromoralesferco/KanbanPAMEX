"""Del correo a propuestas: decide qué correos interesan y los convierte en datos. No guarda nada.

Qué se busca (el buzón tiene mucho más: facturas, códigos de acceso, otros temas; eso no se abre):
  repedido  Resurtido, lun y jue: "Re-Pedido GB-GT S51-2026 / HUB Escuintla GT - 14/12/2026" + Excel   → tarimas
  unidades  respuesta del transportista al armado, o correo nuevo con sus unidades (texto o Excel)     → unidades
  estatus   predio: "ESTATUS DE UNIDADES 11/12/2026", tabla HTML                                      → estatus por cabezal

Quién escribe cada cosa va en CORREO_REMITENTES (variable de entorno; el repositorio es público), JSON:
  {"repedido": ["persona@empresa"], "estatus": ["persona@empresa"], "unidades": {"TRANSPORTISTA": ["correo@..."]}}
Un correo se abre solo si coinciden remitente Y asunto.
"""
from __future__ import annotations

import io
import json
import os
import re
from html.parser import HTMLParser

import pandas as pd

from . import armados, repedido, unidades
from .graph import Buzon
from .unidades import placa, plano

HORA_LOCAL = pd.Timedelta(hours=-6)          # Guatemala y Chiapas, sin horario de verano
MAX_DIAS = 14
MAX_ABRIR = 60                               # correos que se abren por búsqueda
DIAS = {"LUNES": 0, "MARTES": 1, "MIERCOLES": 2, "JUEVES": 3, "VIERNES": 4, "SABADO": 5}
_FECHA = re.compile(r"\b(\d{1,2})[/\-](\d{1,2})(?:[/\-](\d{4}|\d{2}))?\b")


# ---------------------------------------------------------------- asunto
def remitentes() -> dict:
    """{correo: (tipo, transportista)}"""
    try:
        d = json.loads(os.environ.get("CORREO_REMITENTES") or "{}")
    except ValueError:
        raise ValueError("CORREO_REMITENTES no es JSON válido.") from None
    out = {c.lower().strip(): (t, None) for t in ("repedido", "estatus") for c in d.get(t, [])}
    for tr, cs in (d.get("unidades") or {}).items():
        out.update({c.lower().strip(): ("unidades", tr.upper()) for c in cs})
    return out


def destino_de(texto: str) -> str | None:
    """HUB o TOTO. El destino manda sobre el prefijo del asunto (hubo un Nejapa rotulado GB-GT)."""
    p = plano(texto)
    if re.search(r"NEJAPA|SALVADOR|\bTGU\b|TEGUCIGALPA|HONDURAS|\bSPS\b", p):
        return None
    if re.search(r"\bTOTO(NICAPAN)?\b", p):
        return "TOTO"
    return "HUB" if re.search(r"\bHUB\b|ESCUINTLA", p) else None


def fecha_de(texto: str, cerca: pd.Timestamp) -> str | None:
    """Fecha dd/mm(/aaaa) del texto; sin año, la más cercana al correo."""
    m = _FECHA.search(texto or "")
    if not m:
        return None
    d, mes, a = int(m.group(1)), int(m.group(2)), m.group(3)
    anios = [int(a) + (2000 if len(a) == 2 else 0)] if a else [cerca.year - 1, cerca.year, cerca.year + 1]
    cand = []
    for y in anios:
        try:
            cand.append(pd.Timestamp(y, mes, d))
        except ValueError:
            pass
    return min(cand, key=lambda f: abs(f - cerca)).strftime("%Y-%m-%d") if cand else None


def carga_de(asunto: str, llego: pd.Timestamp) -> dict:
    """Cantidad, destino y día de carga del asunto: "Re: 8 EZTIA HUB MIERCOLES 16-12" o "Datos de 4 unidades para Hub
    escuintla, cargan día martes" (sin fecha: el próximo martes)."""
    p = plano(asunto)
    n = re.search(r"^(?:(?:RE|RV|FW|FWD)\s*:\s*)*(\d{1,2})\s+[A-Z]|\b(\d{1,2}) UNIDAD", p)
    fecha = fecha_de(p, llego)
    if not fecha:
        dia = next((i for x, i in DIAS.items() if re.search(rf"\b{x}\b", p)), None)
        if dia is not None:
            fecha = (llego.normalize() + pd.Timedelta(days=(dia - llego.weekday()) % 7)).strftime("%Y-%m-%d")
    return {"camiones": int(n.group(1) or n.group(2)) if n else None, "destino": destino_de(p), "fecha": fecha}


def clasificar(m: dict, quien: dict) -> str | None:
    """Tipo del correo o None si no interesa. m: {asunto, remitente, adjuntos}."""
    tipo = quien.get(m["remitente"], (None, None))[0]
    p = plano(m["asunto"])
    if tipo == "repedido":
        # solo el original: los RE:/RV: traen copias del mismo archivo
        return "repedido" if re.match(r"^RE-?\s?PEDIDO\b", p) and m["adjuntos"] and destino_de(p) else None
    if tipo == "estatus":
        return "estatus" if "ESTATUS" in p and "UNIDADES" in p else None
    if tipo == "unidades":
        if re.search(r"FACTURA|ESTADIA|\bCP ?\d|ESTADO DE CUENTA|PAGO", p) or not destino_de(p):
            return None
        return "unidades" if re.search(r"UNIDAD|\b(" + "|".join(DIAS) + r")\b", p) else None
    return None


def disponible_desde(llego: pd.Timestamp, hora_costeo: int = 16) -> str:
    """Primer día de despacho (lun-sáb) que todavía se puede mover cuando llega el repedido: un día se cierra a las
    4 pm del día anterior (misma regla que motor.primer_dia_abierto)."""
    d = llego.normalize() + pd.Timedelta(days=1)
    while d.weekday() == 6 or llego >= d - pd.Timedelta(hours=24 - hora_costeo):
        d += pd.Timedelta(days=1)
    return d.strftime("%Y-%m-%d")


# ---------------------------------------------------------------- html
class _Html(HTMLParser):
    BLOQUE = {"p", "div", "br", "tr", "li", "h1", "h2", "h3", "table"}

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.texto, self.tablas, self._pila, self._mudo = [], [], [], 0

    def handle_starttag(self, tag, attrs):
        oculto = "display:none" in (dict(attrs).get("style") or "").replace(" ", "").lower()
        if tag in ("style", "script", "head") or (self._mudo and tag not in ("br", "img", "meta", "hr", "input", "link", "col")) or (oculto and tag == "div"):
            self._mudo += 1
        if self._mudo:
            return
        if tag in self.BLOQUE:
            self.texto.append("\n")
        if tag == "table":
            self._pila.append([]); self.tablas.append(self._pila[-1])
        elif tag == "tr" and self._pila:
            self._pila[-1].append([])
        elif tag in ("td", "th") and self._pila and self._pila[-1]:
            self._pila[-1][-1].append("")

    def handle_endtag(self, tag):
        if self._mudo:
            if tag not in ("br", "img", "meta", "hr", "input", "link", "col"):
                self._mudo -= 1
            return
        if tag == "table" and self._pila:
            self._pila.pop()
        if tag in self.BLOQUE:
            self.texto.append("\n")
        elif tag in ("td", "th"):
            self.texto.append(" ")

    def handle_data(self, d):
        if self._mudo:
            return
        self.texto.append(re.sub(r"\s+", " ", d))
        if self._pila and self._pila[-1] and self._pila[-1][-1]:
            self._pila[-1][-1][-1] += d


def _leer_html(html: str) -> _Html:
    h = _Html()
    h.feed(html or "")
    h.close()
    return h


def html_a_texto(html: str) -> str:
    return re.sub(r"\n[ \t]*\n[\s]*", "\n\n", "".join(_leer_html(html).texto)).strip()


ESTATUS = {"HORA DE INGRESO": "ingreso", "INICIO DE MANIOBRA": "maniobra", "HORA DE SALIDA": "salida", "HORA DE DESPACHO": "despacho",
           "CABEZAL": "cabezal", "TC": "plataforma", "CARTA PORTE": "carta_porte", "FACTURA GB": "factura", "FECHA DE INGRESO": "fecha_ingreso",
           "STATUS DE OPERACION": "estatus", "UBICACION": "ubicacion", "TRANSPORTE": "transportista", "DESTINO": "destino"}


def leer_estatus(html: str) -> list[dict]:
    """Filas de la tabla del predio. Se busca por encabezado y por celda: las vacías no corren a las demás."""
    for tabla in _leer_html(html).tablas:
        filas = [[" ".join(c.replace("\xa0", " ").split()) for c in f] for f in tabla]
        i = next((i for i, f in enumerate(filas) if "CABEZAL" in [plano(c) for c in f]), None)
        if i is None:
            continue
        enc = [ESTATUS.get(plano(c)) for c in filas[i]]
        out = []
        for f in filas[i + 1:]:
            r = {k: v or None for k, v in zip(enc, f) if k}
            if placa(r.get("cabezal")):
                r["cabezal"] = placa(r["cabezal"])
                r["plataforma"] = placa(r.get("plataforma"), "TC") or r.get("plataforma")
                r["estatus"] = plano(r.get("estatus")).strip(" !.") or None
                out.append(r)
        return out
    return []


# ---------------------------------------------------------------- interpretar (archivo o texto que sube una persona)
def de_repedido(nombre: str, datos: bytes, pesos: dict | None, llego: pd.Timestamp | None = None, asunto: str = "") -> dict:
    """Repedido → tarimas. Destino y corte salen del nombre del archivo ("... HUB Escuintla-20261214.xlsx") o del asunto."""
    destino = destino_de(nombre) or destino_de(asunto)
    if destino is None:
        raise ValueError(f"«{nombre}» no dice si es HUB o Totonicapán (los de otros países no se cargan).")
    m = re.search(r"(20\d{2})(\d{2})(\d{2})", nombre)
    corte = "-".join(m.groups()) if m else fecha_de(asunto, llego or pd.Timestamp.now())
    if corte is None:
        raise ValueError(f"«{nombre}» no trae la fecha del corte (…-AAAAMMDD.xlsx).")
    llego = llego if llego is not None else pd.Timestamp(corte) + pd.Timedelta(hours=15)
    ref = f"{'TOTO' if destino == 'TOTO' else 'GT'} {corte[8:10]}-{corte[5:7]}"
    r = repedido.leer_tarimas(io.BytesIO(datos), ref, destino, disponible_desde(llego), pesos)
    return {"archivo": nombre, "destino": destino, "corte": corte, "referencia": ref, "fuente": f"repedido {destino} {corte}",
            "disponible": r["tarimas"][0]["disponible"], **r}


def de_armado(nombre: str, datos: bytes) -> dict:
    """Armado de Importaciones → kg reales por caja de cada SKU y, por repedido y marca, la OV de GB y la OFC (columna OFERTA)."""
    buf = io.BytesIO(datos)
    base = re.sub(r"\.xlsx$", "", nombre, flags=re.I)
    df = armados.leer_armado(buf, pd.Timestamp.now().year, nombre=base)
    if not len(df):
        raise ValueError(f"«{nombre}» no tiene tarimas con el formato de los armados.")
    d = df[(df.cajas > 0) & (df.peso_bruto > 0) & df.codigo.notna()]
    k = (d.peso_bruto / d.cajas).groupby(d.codigo).median().round(4)
    fecha = pd.Timestamp(df.fecha.iloc[0])
    if fecha > pd.Timestamp.now() + pd.Timedelta(days=60):    # en enero, un armado de diciembre es del año anterior
        fecha -= pd.DateOffset(years=1)
    from .salidas import filas_armado
    camiones = df[["camion", "factura"]].drop_duplicates("camion")
    return {"archivo": nombre, "tarimas": len(df), "pesos": [{"codigo": c, "kg_caja": float(v)} for c, v in k.items()],
            "documentos": _documentos(df),
            "armado": {"fecha": fecha.strftime("%Y-%m-%d"), "transportista": df.transportista.iloc[0], "destino": df.destino.iloc[0],
                       "entrega": bool(df.entrega.iloc[0]), "filas": filas_armado(df), "camiones": len(camiones),
                       "con_factura": int(camiones.factura.notna().sum())}}


def _documentos(df) -> list[dict]:
    """En un repedido, cada marca va en una sola OV y una sola OFC. Donde hay varias OV (bookings, entregas directas), la OFC
    se guarda por OV («OV 4001234»). Si un dato no es número o la pareja se contradice, no se propone nada: lo escribe una
    persona. El país de una entrega directa no viene en el armado."""
    d = df[df.ov.fillna("").str.fullmatch(r"\d+") & df.oferta.fillna("").str.fullmatch(r"\d+")].copy()
    d["pais"] = d.destino.map({"HUB": "GT", "TOTO": "GT"})
    out, sueltas = [], d[d.referencia.isna()]
    for (ref, prov), g in d[d.referencia.notna()].groupby(["referencia", "proveedor"]):
        if len(g[["ov", "oferta"]].drop_duplicates()) == 1 and g.pais.notna().all():
            out.append({"referencia": ref, "proveedor": prov, "ov": g.ov.iloc[0], "ofc": g.oferta.iloc[0], "pais": "GT"})
        else:
            sueltas = pd.concat([sueltas, g])
    for ov, g in sueltas.groupby("ov"):
        if g.oferta.nunique() == 1:
            pais = g.pais.iloc[0] if g.pais.notna().all() else None
            out.append({"referencia": f"OV {ov}", "proveedor": "*", "ov": ov, "ofc": g.oferta.iloc[0], "pais": pais})
    return out


# ---------------------------------------------------------------- buscar en el buzón
def buscar(desde: str, pesos: dict | None = None, buzon: Buzon | None = None, hoy: pd.Timestamp | None = None) -> dict:
    """Propuestas de los correos recibidos desde `desde` (AAAA-MM-DD, hora local). Un correo que no se puede leer no
    frena a los demás: queda en `avisos`."""
    hoy = hoy if hoy is not None else pd.Timestamp.now("UTC").tz_localize(None) + HORA_LOCAL
    try:
        ini = pd.Timestamp(str(desde or "x")).normalize()
    except (ValueError, TypeError):
        raise ValueError("Indique desde qué día buscar (AAAA-MM-DD).") from None
    if pd.isna(ini) or ini > hoy or (hoy.normalize() - ini).days > MAX_DIAS:
        raise ValueError(f"Busque como máximo {MAX_DIAS} días hacia atrás.")
    quien = remitentes()
    if not quien:
        raise ValueError("Falta la variable CORREO_REMITENTES (quién manda repedidos, unidades y estatus).")
    buzon = buzon or Buzon()
    todos = buzon.encabezados((ini - HORA_LOCAL).strftime("%Y-%m-%dT%H:%M:%SZ"))
    elegidos = [(t, m) for m in todos if (t := clasificar(m, quien))]
    out = {"repedidos": [], "unidades": [], "estatus": None, "avisos": [], "revisados": len(todos), "abiertos": 0}
    if len(elegidos) > MAX_ABRIR:
        out["avisos"].append(f"Hay {len(elegidos)} correos que leer; se abren los {MAX_ABRIR} más recientes. Busque menos días.")
        elegidos = elegidos[:MAX_ABRIR]
    vistos = set()
    for tipo, m in elegidos:                            # vienen del más reciente al más viejo
        llego = pd.Timestamp(m["recibido"]).tz_localize(None) + HORA_LOCAL
        base = {"asunto": m["asunto"], "recibido": llego.strftime("%Y-%m-%dT%H:%M")}
        if tipo == "estatus" and out["estatus"]:
            continue                                    # solo el último estatus
        out["abiertos"] += 1
        try:
            if tipo == "repedido":
                for nombre, datos in buzon.excels(m["id"]):
                    if not re.match(r"^RE-?\s?PEDIDO", plano(nombre)):
                        continue                        # p. ej. el listado de insuficientes
                    r = de_repedido(nombre, datos, pesos, llego, m["asunto"])
                    if r["fuente"] not in vistos:       # si lo mandó dos veces, vale el último
                        vistos.add(r["fuente"])
                        out["repedidos"].append({**base, **r})
            elif tipo == "unidades":
                us = unidades.leer_texto(html_a_texto(buzon.cuerpo(m["id"])))
                if m["adjuntos"]:
                    for _, datos in buzon.excels(m["id"]):
                        us += unidades.leer_excel(datos)
                c = carga_de(m["asunto"], llego)
                if us:
                    out["unidades"].append({**base, "transportista": quien[m["remitente"]][1], **c, "unidades": us})
                elif m["adjuntos"] or c["fecha"]:
                    out["avisos"].append(f"{m['asunto']}: no se encontraron datos de unidades (¿vienen como imagen?).")
            else:
                filas = leer_estatus(buzon.cuerpo(m["id"]))
                if filas:
                    out["estatus"] = {**base, "filas": filas}
        except Exception as e:  # noqa: BLE001 — se informa y se sigue con el siguiente correo
            from .graph import ErrorGraph
            if isinstance(e, ErrorGraph):
                raise
            out["avisos"].append(f"{m['asunto']}: " + (str(e) if isinstance(e, ValueError) else "no se pudo leer el archivo."))
    out["unidades"] = aplicar_bajas(out["unidades"])
    return out


def aplicar_bajas(correos: list[dict]) -> list[dict]:
    """Junta las respuestas de un mismo transportista, destino y día: una unidad repetida queda una vez, con lo último que se
    dijo de ella (un correo posterior que la cancela la marca como baja). Los correos vienen del más reciente al más viejo."""
    grupos: dict = {}
    for c in correos:
        g = grupos.setdefault((c["transportista"], c["destino"], c["fecha"]), {**c, "unidades": [], "correos": 0, "_ya": set()})
        g["correos"] += 1
        g["camiones"] = g["camiones"] or c["camiones"]
        for u in c["unidades"]:
            k = u.get("cabezal") or u.get("piloto")
            if k in g["_ya"]:
                continue
            g["_ya"].add(k)
            g["unidades"].append(u)
    for g in grupos.values():
        g.pop("_ya")
    return list(grupos.values())

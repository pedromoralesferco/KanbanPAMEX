"""Facturas de GB (PDF, una por camión) y su camión del armado.

El agente de Hidalgo responde el hilo del VOBO («RE: 8 EZTIA HUB VIERNES 04-12») con un PDF por camión: la factura
(«10001 HUB.pdf»), la carta porte («CP 3123-26.pdf») y el manifiesto («MN 3123-26.pdf» o «MF3123-26.pdf»). La factura trae,
por código, metros y cajas, y al pie las tarimas y el peso: con eso se sabe de qué camión del armado es, sin que nadie lo
escriba. La carta porte y el manifiesto vienen escaneados: solo se toma su número del nombre del archivo.
"""
from __future__ import annotations

import html
import json
import re
from datetime import date, datetime

from . import vobo
from .pdftexto import texto as texto_pdf
from .unidades import plano

NOMBRE_FACTURA = re.compile(r"^\s*(\d{4,8})\s+(HUB|TOTO\w*)\b[^/\\]*\.pdf$", re.I)
NOMBRE_DOC = re.compile(r"^\s*(CP|MN|MF)\s*-?\s*0*(\d{2,6})-(\d{2})\b[^/\\]*\.pdf$", re.I)
_LINEA = re.compile(r"(?m)^\s*(\d{5,8})\s+([\d,]+\.\d+)\s+([\d,]+)\s+(\S.*?)\s+USD")
_ANULAR = re.compile(r"\bANULAR\s+(?:LA\s+)?(?:FACTURA\s+)?(?:GB\s+)?(\d{4,8})\b\D{0,60}?\bCORRECTA\b\D{0,20}?(\d{4,8})\b")
PREFIJO = "facturas_"                               # nombre del .json que deja el lector del buzón en la carpeta de entradas


def _num(s: str) -> float:
    return float(s.replace(",", ""))


def de_texto(nombre: str, txt: str) -> dict:
    """{factura, destino, fecha_factura, lineas: [{codigo, m2, cajas}], cajas, m2, tarimas, peso_bruto, peso_neto}."""
    m = NOMBRE_FACTURA.match(nombre)
    if not m:
        raise ValueError(f"«{nombre}» no tiene el nombre de una factura («10001 HUB.pdf»).")
    factura = m.group(1)
    if not txt.strip():
        raise ValueError(f"El PDF de la factura {factura} no tiene texto (¿escaneado?).")
    if not re.search(r"\b" + factura + r"\b", txt):
        raise ValueError(f"El PDF «{nombre}» no dice la factura {factura}.")
    lineas = [{"codigo": c, "m2": _num(m2), "cajas": _num(cj)} for c, m2, cj, _ in _LINEA.findall(txt)]
    if not lineas:
        raise ValueError(f"No encontré artículos en la factura {factura}.")
    p = plano(txt)
    f = re.search(r"\b" + factura + r"\s+\S+\s+(\d{2})/(\d{2})/(\d{4})", txt)
    tar = re.search(r"TARIMAS\s*:\s*(\d+)", p)
    pb = re.search(r"PESO BRUTO\s*:\s*([\d,]+\.?\d*)", p)
    pn = re.search(r"PESO NETO\s*:\s*([\d,]+\.?\d*)", p)
    return {"factura": factura, "destino": "TOTO" if m.group(2).upper().startswith("TOTO") else "HUB",
            "fecha_factura": f"{f.group(3)}-{f.group(2)}-{f.group(1)}" if f else None, "lineas": lineas,
            "cajas": sum(x["cajas"] for x in lineas), "m2": round(sum(x["m2"] for x in lineas), 3),
            "tarimas": int(tar.group(1)) if tar else None,
            "peso_bruto": _num(pb.group(1)) if pb else None, "peso_neto": _num(pn.group(1)) if pn else None}


def leer(nombre: str, datos: bytes) -> dict:
    return de_texto(nombre, texto_pdf(datos))


def documentos(nombres: list[str]) -> dict[str, list[str]]:
    """{"CP": ["1001-26", ...], "MN": [...]} de los nombres de los adjuntos, de menor a mayor. MF es lo mismo que MN."""
    out = {"CP": set(), "MN": set()}
    for n in nombres:
        m = NOMBRE_DOC.match(n)
        if m:
            out["CP" if m.group(1).upper() == "CP" else "MN"].add((int(m.group(3)), int(m.group(2))))
    return {k: [f"{n}-{a:02d}" for a, n in sorted(v)] for k, v in out.items()}


def emparejar(facturas: list[dict], docs: dict) -> None:
    """Carta porte y manifiesto por orden (la factura menor con la carta porte menor), solo si hay uno por factura."""
    fs = sorted(facturas, key=lambda x: int(x["factura"]))
    for k in ("CP", "MN"):
        if len(docs.get(k) or []) == len(fs):
            for f, d in zip(fs, docs[k]):
                f[k.lower()] = d


def anuladas(cuerpo: str) -> list[dict]:
    """[{factura, correcta}] de «Anular factura 10001 / Correcta 10002», como lo escribe Importaciones en el correo donde adjunta
    la factura nueva. Sin las dos partes no se toma: una factura no se da por anulada por deducción."""
    t = re.sub(r"(?is)<(style|script)\b.*?</\1>|<!--.*?-->", " ", cuerpo or "")
    t = plano(html.unescape(re.sub(r"<[^>]+>", " ", t)))
    return [{"factura": a, "correcta": c} for a, c in dict(_ANULAR.findall(t)).items() if a != c]


def fecha_de(dia: str, recibido: str, asunto: str = "") -> str:
    """'17-12' y la hora del correo → '2026-12-17' (el año que deja la fecha más cerca del correo). Si el asunto dice el día
    de la semana y no cuadra («JUEVES 10-11» en un correo de diciembre), manda el día de la semana: se busca el mismo
    número de día, en otro mes, que sí caiga ese día y esté a menos de 3 semanas del correo."""
    d, m = (int(x) for x in dia.split("-"))
    r = datetime.fromisoformat(recibido.replace("Z", "+00:00")).date()
    opciones = []
    for a in (r.year - 1, r.year, r.year + 1):
        for mes in range(1, 13):
            try:
                opciones.append(date(a, mes, d))
            except ValueError:
                pass
    cerca = lambda x: abs((x - r).days)  # noqa: E731
    dicho = min((x for x in opciones if x.month == m), key=cerca)
    sem = next((i for i, n in enumerate(vobo.DIAS) if re.search(r"\b" + n + r"\b", plano(asunto))), None)
    if sem is None or dicho.weekday() == sem:
        return dicho.isoformat()
    otro = min((x for x in opciones if x.weekday() == sem), key=cerca)
    return (otro if cerca(otro) <= 21 else dicho).isoformat()


def de_correo(asunto: str, recibido: str, pdfs: dict[str, bytes], nombres: list[str], cuerpo: str = "") -> dict:
    """Lo que el lector del buzón deja en la carpeta de entradas por cada respuesta con facturas. pdfs: nombre → contenido
    de las facturas; nombres: todos los adjuntos del correo (para las cartas porte y manifiestos); cuerpo: el texto del correo."""
    k = vobo.de_asunto(asunto, respuestas=True) or vobo.de_asunto(asunto)
    if not k:
        raise ValueError(f"«{asunto}» no es un hilo de VOBO.")
    fs, errores = [], []
    for n, datos in sorted(pdfs.items()):
        try:
            fs.append(leer(n, datos))
        except ValueError as e:
            errores.append(str(e))
    emparejar(fs, documentos(nombres))
    return {"tipo": "facturas", "asunto": asunto.strip(), "recibido": recibido, "transportista": k[0], "destino": k[1],
            "fecha": fecha_de(k[2], recibido, asunto), "facturas": fs, "errores": errores, **({"anuladas": an} if (an := anuladas(cuerpo)) else {})}


def _cajas(f: dict) -> dict[str, float]:
    out = {}
    for x in f["lineas"]:
        out[x["codigo"]] = out.get(x["codigo"], 0) + float(x["cajas"])
    return out


def asignar(facturas: list[dict], camiones: dict[int, dict[str, float]]) -> None:
    """Pone a cada factura su camión del armado (camiones: {camion: {codigo: cajas}}) y qué tan bien cuadra:
      exacto     mismos códigos y cajas; o el camión lleva varias facturas (una por proveedor) que juntas son el camión
      parecido   coincide en lo principal (≥ 90 % de las cajas; o, si sobra, ≥ 60 %): el armado cambió después
      sin camión / sin armado
    """
    def parecido(fc, c):
        comun = sum(min(v, c.get(k, 0)) for k, v in fc.items())
        return comun / max(sum(fc.values()), sum(c.values()), 1)

    fcs = [_cajas(f) for f in facturas]
    res: dict[int, tuple] = {}
    # 1) una factura por camión
    pares = sorted(((parecido(fc, c), -n, i) for i, fc in enumerate(fcs) for n, c in camiones.items()), reverse=True)
    libres = set(camiones)
    for s, n, i in pares:
        if i not in res and -n in libres and s >= 0.9:
            res[i] = (-n, "exacto" if s > 0.9999 else "parecido")
            libres.discard(-n)
    # 2) varias facturas en un camión: cada una cabe entera en lo que le queda al camión
    queda = {n: dict(camiones[n]) for n in libres}
    partes: dict[int, list[int]] = {}
    for i in sorted((i for i in range(len(facturas)) if i not in res), key=lambda i: -sum(fcs[i].values())):
        caben = [n for n, q in queda.items() if all(q.get(k, 0) >= v - 1e-6 for k, v in fcs[i].items())]
        if caben:
            n = max(caben, key=lambda n: (parecido(fcs[i], queda[n]), -n))
            for k, v in fcs[i].items():
                queda[n][k] -= v
            partes.setdefault(n, []).append(i)
    for n, idx in partes.items():
        completo = all(abs(v) < 1e-6 for v in queda[n].values())
        for i in idx:
            res[i] = (n, "exacto" if completo and len(idx) > 1 else "parecido")
        libres.discard(n)
    # 3) lo que sobra: el camión libre más parecido, si se parece bastante
    for i in range(len(facturas)):
        if i in res:
            continue
        mejor = max(((parecido(fcs[i], camiones[n]), -n) for n in libres), default=(0, 0))
        if mejor[0] >= 0.6:
            res[i] = (-mejor[1], "parecido")
            libres.discard(-mejor[1])
    for i, f in enumerate(facturas):
        f["camion"], f["cuadra"] = res.get(i, (None, "sin camión" if camiones else "sin armado"))


def interpretar(nombre: str, datos: bytes) -> dict:
    """El .json del lector del buzón (carpeta de entradas)."""
    try:
        r = json.loads(datos.decode("utf-8-sig"))
    except ValueError:
        raise ValueError("El archivo de facturas no se pudo leer.") from None
    if r.get("tipo") != "facturas" or not r.get("facturas"):
        raise ValueError("El correo no trae facturas que se puedan leer." + (" " + " ".join(r.get("errores") or []) if r.get("errores") else ""))
    k = vobo.de_asunto(r.get("asunto") or "", respuestas=True) or vobo.de_asunto(r.get("asunto") or "")
    if k and r.get("recibido"):                  # la fecha se vuelve a sacar del asunto (con la regla vigente)
        r["fecha"] = fecha_de(k[2], r["recibido"], r["asunto"])
    n = len(r["facturas"])
    r["resumen"] = f"{n} factura(s) de {r['transportista']} {r['destino']} del {r['fecha']}"
    if r.get("anuladas"):
        r["resumen"] += "; anulada(s): " + ", ".join(f"{a['factura']} (correcta {a['correcta']})" for a in r["anuladas"])
    r["avisos"] = list(r.get("errores") or [])
    return r

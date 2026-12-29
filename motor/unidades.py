"""Unidades que confirma el transportista (piloto, cabezal, TC...), desde texto libre o Excel.

Un solo lector para todo: el Excel se aplana a renglones y se lee igual que el texto. Formatos observados (dic-2026):
  * texto sin etiquetas, bloques separados por renglón en blanco: nombre / "Lic. ..." / "C-123ABC" / "TC-12ABC" /
    "Económico TC012ABC" o "Sin Económico" / "45 pies" / "CAAT 999X"
  * texto con etiquetas: "Unidad 1" / nombre / "Licencia ..." / "Cabezal C.123ABC" / "Plataforma TC.12ABC" / "Pies 40"
  * Excel etiqueta | valor: "Operador:" / "Placas Cabezal:" / "Placas Rastra / Marca / Modelo" / "Medida de Unidad:"
  * bajas: "hacer caso omiso de estos datos... esta unidad no carga" seguido de la unidad que se cancela
Nada se guarda solo: devuelve propuestas con sus avisos y una persona confirma.
"""
from __future__ import annotations

import io
import re
import unicodedata

CAMPOS = ["piloto", "licencia", "cabezal", "plataforma", "pies", "caat", "economico", "nota"]
NOMBRE_CAMPO = {"piloto": "piloto", "licencia": "licencia", "cabezal": "cabezal", "plataforma": "plataforma (TC)"}

_TC = re.compile(r"\bT\.?C[\s.\-]*0?(\d{2,3})\s*([A-Z]{3})\b")
_CAB = re.compile(r"(?<![A-Z])C[\s.\-]*(\d{3})\s*([A-Z]{3})\b")
_PLACA = re.compile(r"\b(\d{2,3})\s*-?\s*([A-Z]{3})\b")
_UNIDAD = re.compile(r"^(UNIDAD|CARRO|CAMION|PLATAFORMA|EQUIPO)\s*(NO\.?|#)?\s*\d{1,2}\b[\s:.\-]*")
_SEPARADOR = re.compile(r"^(DESCRIPCION DE )?DATOS DE(L)? (PILOTO|OPERADOR|UNIDAD)")
_CITA = re.compile(r"^(DE|FROM|EL .{5,80} ESCRIBIO|ON .{5,80} WROTE)\s*:|^-{2,}\s*(MENSAJE ORIGINAL|ORIGINAL MESSAGE)|^_{10,}")
_BAJA = re.compile(r"CASO OMISO|CANCEL|\bNO (CARGA|VA A CARGAR|CARGARA|SE PRESENTA|LLEGA|LOGRA|LOGRO|LOGRARA)\b|\bDAR DE BAJA\b")
_ALTA = re.compile(r"EN SU LUGAR|SUSTITU|REEMPLAZ|LA CAMBIO POR|EN CAMBIO")
_NO_NOMBRE = re.compile(r"\b(UNIDAD|UNIDADES|ESTA|ESTE|ESTOS|DATOS|SALUDOS|BUEN|BUENA|BUENOS|BUENAS|DIA|DIAS|TARDE|TARDES|NOCHE|NOCHES|"
                        r"FAVOR|FABOR|GRACIAS|ADJUNTO|ENVIO|TRANSPORTE|TRANSPORTES|SERVICIOS|LOGISTICA|LOGISTICOS|CARGA|CARGAN|"
                        r"HUB|TOTO|TOTONICAPAN|ESCUINTLA|GUATEMALA|MANANA|HOY|CORREO|ATENTAMENTE|CORDIALMENTE|PARA|QUE|ENTREGA|SIN|CON|"
                        r"ESTIMADO|ESTIMADOS|CONFIRMO|CONFIRMADO|INGENIERO|LIC|LICENCIADO|IPHONE|OUTLOOK|YAHOO)\b")


def plano(s) -> str:
    s = unicodedata.normalize("NFKD", str(s or "")).encode("ascii", "ignore").decode().upper()
    return " ".join(s.split())


def placa(s, tipo: str = "C") -> str | None:
    """Placa en forma única: "C.111AAA", "C222BBB", "333ccc" → "C-333CCC"; para tipo TC, "TC044DDD" → "TC-44DDD"."""
    t = plano(s)
    m = (_TC if tipo == "TC" else _CAB).search(t) or _PLACA.search(t)
    if not m:
        return None
    n = m.group(1)
    return f"{tipo}-{n.lstrip('0').zfill(2) if tipo == 'TC' else n.zfill(3)}{m.group(2)}"


def _valor(s: str) -> str:
    return s.strip(" :.-\t")


def _licencia(s: str) -> str:
    d = re.sub(r"\D", "", s)
    return f"{d[:4]} {d[4:9]} {d[9:]}" if len(d) == 13 else _valor(s)


def _es_nombre(linea: str) -> bool:
    p = plano(linea)
    pal = p.split()
    return (2 <= len(pal) <= 8 and len(p) >= 8 and not re.search(r"[^A-Z .']", p) and not _NO_NOMBRE.search(p))


def _leer_linea(original: str) -> list[tuple[str, str]] | None:
    """Campos que trae un renglón. [] = renglón reconocido que no se guarda; None = no se reconoce."""
    p = plano(original)
    if re.match(r"^(CEL|TEL|MOVIL|NUMERO MOVIL|WHATSAPP|EJES|CODIGO)\b", p):
        return []                                       # teléfonos no se guardan
    m = re.match(r"^(PILOTO|OPERADOR|CONDUCTOR|CHOFER|NOMBRE( DEL PILOTO)?)\b[\s:.\-]*(.*)$", p)
    if m:
        v = original.strip()
        v = v[v.find(":") + 1:] if ":" in v else " ".join(v.split()[1:])
        return [("piloto", " ".join(v.split()).title())] if v.strip() else []
    m = re.match(r"^LIC(ENCIA)?\b\.?\s*(DE CONDUCIR)?[\s:.\-]*([\d][\d \-]{6,})$", p)
    if m:
        return [("licencia", _licencia(m.group(3)))]
    if re.match(r"^(SIN|S/)\s*(NUMERO )?ECONOMICO", p):
        return [("economico", "")]
    m = re.match(r"^(NUMERO |NO\.? |# ?)?ECONOMICO\b[\s:.\-]*(.*)$", p)
    if m:
        return [("economico", placa(m.group(2), "TC") or _valor(m.group(2)))]
    m = re.match(r"^CAAT\b[\s:.\-]*([A-Z0-9]{2,8})?$", p)
    if m:
        return [("caat", m.group(1))] if m.group(1) else []
    m = re.match(r"^(PIES|MEDIDA( DE (LA )?UNIDAD)?)\b[\s:.\-]*(\d{2})\b", p) or re.match(r"^()()()(\d{2})\s*(PIES|FT|')", p)
    if m:
        return [("pies", m.group(4))]
    out = []
    tc = _TC.search(p)
    if tc is None and re.match(r"^(PLACAS? )?(DE )?(LA )?(PLATAFORMA|RASTRA|FURGON|TC)\b", p):
        tc = _PLACA.search(p)
    cab = _CAB.search(p)
    if cab is None and tc is None and re.match(r"^(PLACAS? )?(DEL? )?(CABEZAL|TRACTO)\b", p):
        cab = _PLACA.search(p)
    if cab:
        out.append(("cabezal", f"C-{cab.group(1).zfill(3)}{cab.group(2)}"))
    if tc:
        out.append(("plataforma", f"TC-{tc.group(1).lstrip('0').zfill(2)}{tc.group(2)}"))
    return out or None


def leer_texto(texto: str) -> list[dict]:
    """Unidades de un texto. Cada una: los CAMPOS, `baja` (la cancelan) y `avisos`."""
    out: list[dict] = []
    u: dict | None = None
    baja = False

    def cerrar():
        nonlocal u
        if u and (u.get("cabezal") or u.get("plataforma") or (u.get("piloto") and u.get("licencia"))):
            out.append(u)
        u = None

    def nueva():
        nonlocal u
        cerrar()
        u = {"baja": baja}

    for linea in (texto or "").replace("\r", "\n").replace("\xa0", " ").split("\n"):
        p = plano(linea)
        if not p:
            continue
        if _CITA.match(p) and not re.match(r"^DE\s*:\s*$", p):
            break                                       # de aquí para abajo es el hilo citado
        if _BAJA.search(p) and not _es_nombre(linea):
            cerrar()
            baja = not _ALTA.search(p)
            continue
        if baja and _ALTA.search(p):
            cerrar()
            baja = False
            continue
        if _SEPARADOR.match(p):
            nueva()
            continue
        m = _UNIDAD.match(p)
        if m and not (p.startswith("PLATAFORMA") and _TC.search(p)):
            nueva()
            resto = re.sub(r"^\s*\S+\s*(no\.?|#)?\s*\d{1,2}[\s:.\-]*", "", linea, flags=re.I)
            if not plano(resto):
                continue
            linea, p = resto, plano(resto)
        campos = _leer_linea(linea)
        if campos is None and _es_nombre(linea):
            campos = [("piloto", " ".join(linea.split()).title())]
        if campos is None:
            if u and any(u.get(c) for c in ("cabezal", "plataforma")) and len(p) <= 140 and not re.match(r"^(SALUDOS|GRACIAS|ATENTAMENTE|OBTENER OUTLOOK|ENVIADO DESDE|GET OUTLOOK|SENT FROM)", p):
                u["nota"] = "; ".join(x for x in (u.get("nota"), " ".join(linea.split())) if x)
            continue
        for campo, v in campos:
            if u is None or campo in u:                 # campo repetido = empieza otra unidad
                nueva()
            u[campo] = v
    cerrar()
    for x in out:
        for c in CAMPOS:
            x[c] = x.get(c) or None
        x["avisos"] = _avisos(x, out)
    return out


def _avisos(u: dict, todas: list[dict]) -> list[str]:
    av = [f"falta {NOMBRE_CAMPO[c]}" for c in ("piloto", "licencia", "cabezal", "plataforma") if not u.get(c)]
    if u.get("licencia") and len(re.sub(r"\D", "", u["licencia"])) != 13:
        av.append("la licencia no tiene 13 dígitos")
    if u.get("economico") and u.get("plataforma") and placa(u["economico"], "TC") not in (None, u["plataforma"]):
        av.append("el económico no coincide con la plataforma")
    if u.get("cabezal") and sum(1 for x in todas if x.get("cabezal") == u["cabezal"] and x["baja"] == u["baja"]) > 1:
        av.append("cabezal repetido en la misma lista")
    return av


def leer_excel(datos: bytes) -> list[dict]:
    """Aplana todas las hojas a texto (un renglón por fila) y las lee como texto."""
    import openpyxl
    wb = openpyxl.load_workbook(io.BytesIO(datos), read_only=True, data_only=True)
    lineas = []
    for ws in wb.worksheets:
        for fila in ws.iter_rows(max_row=2000, max_col=40, values_only=True):
            v = [str(int(x)) if isinstance(x, float) and x.is_integer() else str(x).strip() for x in fila if x is not None and str(x).strip()]
            lineas.append(" ".join(v))
    return leer_texto("\n".join(lineas))

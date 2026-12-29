"""Lector de los "armados" de Importaciones (Excel, un archivo por transportista, destino y día).

Formato observado en la S49 (hoja "REPEDIDO"):
- Fila 0: "<n> <TRANSPORTISTA>" en la columna 7.
- Fila 1: destino (HUB / TOTONICAPAN / nombre del cliente) en la columna 7 y día de salida MX en la columna 9.
- Por cada camión: una fila "CAMION No. <n>" (el número puede venir en la misma celda o en la siguiente),
  una fila de encabezados ("Facts.", "Tarimas", "Cajas", ..., "CODIGO", <referencia>, comentarios)
  y las filas de tarimas. Las filas de totales no traen "Facts.".
- Si una fila trae varias tarimas (Daltile, Cesantoni), se explota en una fila por tarima con sufijo /i
  y se reparten cajas, m2 y peso.

El nombre del archivo manda para transportista, destino, día y si es entrega directa:
"5 LOPEZ HUB LUNES 30-11.xlsx", "1 EZTIA CLIENTE MIERCOLES 02-12 ENTREGA.xlsx".
"""
from __future__ import annotations

import os
import re

import pandas as pd

from .repedido import proveedor

DIAS_SEMANA = {"LUNES", "MARTES", "MIERCOLES", "MIÉRCOLES", "JUEVES", "VIERNES", "SABADO", "SÁBADO", "DOMINGO"}
NECESARIAS = ("FACTS.", "TARIMAS", "CAJAS", "MT2", "PESO BRUTO", "DESCRIPCCION", "PROVEEDOR", "CODIGO")
DESTINOS = {"HUB": "HUB", "TOTO": "TOTO", "TOTONICAPAN": "TOTO"}
_NOMBRE = re.compile(r"^\s*(\d+)\s+(.+?)\s+(" + "|".join(DIAS_SEMANA) + r")\s+(\d{1,2})-(\d{1,2})(.*)$", re.I)


def _cod(x) -> str | None:
    if x is None or (isinstance(x, float) and pd.isna(x)):
        return None
    s = str(x).strip()
    if s.endswith(".0"):
        s = s[:-2]
    return f"{int(s):06d}" if s.isdigit() else s


def _doc(x) -> str | None:
    """Número de documento de SAP tal como se escribe (sin ceros a la izquierda)."""
    s = "" if x is None or (isinstance(x, float) and pd.isna(x)) else str(x).strip()
    return (s[:-2] if s.endswith(".0") else s) or None


def _num(x) -> float | None:
    try:
        v = float(x)
        return None if pd.isna(v) else v
    except (TypeError, ValueError):
        return None


def leer_nombre(archivo: str, anio: int) -> dict:
    """Transportista, destino, fecha y entrega a partir del nombre del archivo."""
    base = os.path.splitext(os.path.basename(archivo))[0]
    m = _NOMBRE.match(base)
    if not m:
        raise ValueError(f"Nombre de armado no reconocido: {base}")
    n, medio, dia, dd, mm, resto = m.groups()
    partes = medio.split()
    transportista, destino = partes[0].upper(), " ".join(partes[1:]).upper()
    entrega = "ENTREGA" in resto.upper()
    return {
        "archivo": base,
        "transportista": transportista,
        "destino": DESTINOS.get(destino, destino),
        "dia": dia.upper(),
        "fecha": f"{anio:04d}-{int(mm):02d}-{int(dd):02d}",
        "entrega": entrega,
        "camiones_archivo": int(n),
    }


def leer_armado(archivo, anio: int, nombre: str | None = None) -> pd.DataFrame:
    """Una fila por tarima. archivo: ruta, o BytesIO con su `nombre`."""
    info = leer_nombre(nombre or archivo, anio)
    filas = []
    for hoja, df in pd.read_excel(archivo, sheet_name=None, header=None, dtype=object).items():
        camion, factura, cols = None, None, None
        for _, r in df.iterrows():
            v = [x for x in r.tolist()]
            txt = [str(x).strip() if x is not None and not (isinstance(x, float) and pd.isna(x)) else "" for x in v]
            linea = " ".join(txt).upper()
            if "CAMION" in linea:
                m = re.search(r"CAMION\s*NO\.?\s*(\d+)", linea)
                camion = int(m.group(1)) if m else (camion or 0) + 1
                m = re.search(r"FACTURA\s*NO\.?\s*(\d+)", linea)
                factura = m.group(1) if m else None
                continue
            if any(t.upper().startswith("FACTS") for t in txt):
                cols = {t.upper().strip(): i for i, t in enumerate(txt) if t}
                i_cod = cols.get("CODIGO")
                cols["_REF"] = i_cod + 1 if i_cod is not None and i_cod + 1 < len(txt) \
                    and not txt[i_cod + 1].upper().startswith("COMENT") else None
                if "PROVEEDOR" not in cols and "PESO NETO" in cols:      # a veces llega sin su título (S52): es la columna que sigue al peso neto
                    i = cols["PESO NETO"] + 1
                    if i < len(txt) and not txt[i]:
                        cols["PROVEEDOR"] = i
                falta = [c for c in NECESARIAS if c not in cols]
                if falta:
                    raise ValueError(f"Al encabezado del camión {camion or 1} le falta la columna {', '.join(falta)}.")
                continue
            if cols is None or camion is None:
                continue
            i_f = cols.get("FACTS.")
            if i_f is None or not txt[i_f] or not txt[cols["DESCRIPCCION"]]:
                continue                                   # totales o filas vacías
            n = int(_num(v[cols["TARIMAS"]]) or 1)
            ref = txt[cols["_REF"]] if cols.get("_REF") is not None else ""
            base = {
                **{k: info[k] for k in ("archivo", "transportista", "destino", "dia", "fecha", "entrega")},
                "hoja": hoja.strip(),
                "camion": camion,
                "factura": factura,
                "oferta": _doc(v[cols["OFERTA"]]) if "OFERTA" in cols else None,
                "ov": _doc(v[cols["OV"]]) if "OV" in cols else None,
                "tarima_id": txt[i_f],
                "tarimas": n,
                "cajas": _num(v[cols["CAJAS"]]) or 0.0,
                "m2": _num(v[cols["MT2"]]) or 0.0,
                "peso_bruto": _num(v[cols["PESO BRUTO"]]) or 0.0,
                "descripcion": txt[cols["DESCRIPCCION"]],
                "codigo": _cod(v[cols["CODIGO"]]),
                "proveedor": proveedor(txt[cols["PROVEEDOR"]]),
                "referencia": ref.upper() if ref else None,
                "comentario": txt[cols["COMENTARIOS POR CAMBIOS"]] if "COMENTARIOS POR CAMBIOS" in cols else "",
            }
            if n <= 1:
                filas.append({**base, "tarimas": 1})
            else:
                for i in range(n):
                    filas.append({**base, "tarima_id": f"{base['tarima_id']}/{i + 1}", "tarimas": 1,
                                  "cajas": base["cajas"] / n, "m2": base["m2"] / n, "peso_bruto": base["peso_bruto"] / n})
    return pd.DataFrame(filas)


def leer_armados(archivos: list[str], anio: int) -> pd.DataFrame:
    """Todos los armados. Un mismo id de tarima puede venir repetido en los Excel (S49: 7 casos);
    el id original queda en `tarima_ref` y los repetidos se vuelven únicos con sufijo ~2, ~3..."""
    partes = [leer_armado(a, anio) for a in sorted(archivos)]
    if not partes:
        return pd.DataFrame()
    df = pd.concat(partes, ignore_index=True)
    df["tarima_ref"] = df.tarima_id
    n = df.groupby("tarima_id").cumcount()
    df.loc[n > 0, "tarima_id"] = df.tarima_id[n > 0] + "~" + (n[n > 0] + 1).astype(str)
    return df

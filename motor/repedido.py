"""Lector del Excel de repedido de Resurtido: una fila por SKU con ADU, cobertura,
inventario disponible, criticidad y marca de urgente.

Formato observado (S47, "Re-Pedido GB-GT S47-2026 / HUB Escuintla GT"): una hoja con encabezados en la
primera fila: Codigo Articulo, Familia, Marca, ADU, Meses Inventario, Inventario Disponible,
Inventario Disponible + Transito, Criticidad, Priodidad, Comentario ("URGENTE").
Los encabezados se buscan por nombre, no por posición.
"""
from __future__ import annotations

import unicodedata

import pandas as pd


def _norm(s) -> str:
    s = unicodedata.normalize("NFKD", str(s)).encode("ascii", "ignore").decode().upper()
    return " ".join(s.replace("�", "").split())


# nombre normalizado del encabezado -> columna del contrato
COLUMNAS = {
    "CODIGO ARTICULO": "codigo",
    "FAMILIA": "familia",
    "MARCA": "marca",
    "ADU": "adu",
    "MESES INVENTARIO": "meses",
    "INVENTARIO DISPONIBLE": "disp",
    "INVENTARIO DISPONIBLE + TRANSITO": "disp_transito",
    "CRITICIDAD": "crit",
    "PRIODIDAD": "prioridad",
    "PRIORIDAD": "prioridad",
    "COMENTARIO": "comentario",
}
# además, para convertir el repedido en tarimas
COLUMNAS_CARGA = {"DESCRIPCION PRODUCTO": "descripcion", "DESCRIPCION": "descripcion", "STOCK HIDALGO": "stock", "PALLETS": "pallets",
                  "CAJAS": "cajas", "METROS": "m2", "PESO": "peso"}
# marca del repedido -> proveedor como lo nombra Importaciones en los armados (una carta porte por proveedor). Los armados
# también traen «DAL TILE»: con dos nombres, la OV y la OFC de la marca no llegan a sus tarimas
PROVEEDOR = {"DAL TILE + DAL MONTE": "DALTILE", "DAL TILE": "DALTILE", "KLIPEN": "FIRENZE"}


def proveedor(marca) -> str:
    """El nombre con el que se guarda una marca, venga de donde venga."""
    m = " ".join(str(marca or "").upper().split())
    return PROVEEDOR.get(m, m)
MAX_PALLETS = 5_000


def _cod(x):
    if pd.isna(x):
        return None
    s = str(x).strip()
    if s.endswith(".0"):
        s = s[:-2]
    return f"{int(s):06d}" if s.isdigit() else s


def _leer(archivo, hoja=0) -> pd.DataFrame:
    """Hoja del repedido con las columnas renombradas (archivo: ruta o BytesIO)."""
    crudo = pd.read_excel(archivo, sheet_name=hoja, header=None, dtype=object)
    fila_h = next((i for i, r in crudo.iterrows() if any(_norm(v) == "CODIGO ARTICULO" for v in r.tolist())), None)
    if fila_h is None:
        raise ValueError("El archivo no parece un repedido: no tiene la columna «Codigo Articulo».")
    enc = [_norm(v) for v in crudo.iloc[fila_h].tolist()]
    datos = crudo.iloc[fila_h + 1:].copy()
    datos.columns = range(datos.shape[1])
    nombres = {**COLUMNAS, **COLUMNAS_CARGA}
    out = {}
    for i, h in enumerate(enc):
        h = next((k for k in nombres if h == k or (k == "DESCRIPCION PRODUCTO" and h.startswith("DESCRIPCI"))), None)
        if h and nombres[h] not in out:
            out[nombres[h]] = datos[i]
    df = pd.DataFrame(out)
    df = df[df.codigo.notna()].copy()
    df["codigo"] = df.codigo.map(_cod)
    for c in ("adu", "meses", "disp", "disp_transito", "crit", "stock", "pallets", "cajas", "m2", "peso"):
        if c in df:
            df[c] = pd.to_numeric(df[c], errors="coerce")
    df["familia"] = df.get("familia", pd.Series(index=df.index, dtype=object)).astype("string").str.strip().str.upper()
    com = df.get("comentario", pd.Series("", index=df.index)).astype("string").fillna("").str.upper()
    df["urgente"] = com.str.contains("URGENTE").astype(int)
    return df.reset_index(drop=True)


def leer_repedido(archivo, referencia: str, hoja: str | int | None = 0) -> pd.DataFrame:
    """Devuelve: referencia, codigo, familia, adu, meses, disp, disp_transito, crit, urgente."""
    df = _leer(archivo, hoja)
    df["referencia"] = referencia.upper().strip()
    cols = ["referencia", "codigo", "familia", "adu", "meses", "disp", "disp_transito", "crit", "urgente"]
    return df[[c for c in cols if c in df]]


def _repartir(cajas: float, n: int) -> list[float]:
    """Cajas enteras por tarima: 100 en 3 tarimas = 34, 33, 33. SAP factura cajas, no fracciones."""
    if cajas != int(cajas) or cajas < n:
        return [round(cajas / n, 2)] * n
    base, sobra = divmod(int(cajas), n)
    return [base + (i < sobra) for i in range(n)]


def leer_tarimas(archivo, referencia: str, destino: str, disponible: str, pesos: dict | None = None) -> dict:
    """Convierte el repedido en tarimas del contrato del motor: una por pallet, con cajas, m2 y peso repartidos.

    En la S49 las 1,220 tarimas despachadas salieron de algún repedido, con las mismas cajas por pallet. El PESO del
    repedido, en cambio, falla en algunos SKU (hasta 5 veces menos que el real), así que manda `pesos`
    ({codigo: kg por caja}, aprendido de los armados) y los SKU sin ese dato se reportan en `sin_peso_real`."""
    df = _leer(archivo)
    faltan = [c for c in ("marca", "pallets", "cajas", "peso") if c not in df]
    if faltan:
        raise ValueError(f"Al repedido le faltan columnas: {', '.join(faltan)}.")
    pesos = pesos or {}
    n_ok = df.pallets.notna() & (df.pallets > 0) & df.cajas.notna() & (df.cajas > 0)
    avisos = [f"{r.codigo}: sin pallets o cajas, no se carga" for r in df[~n_ok].itertuples()]
    df = df[n_ok]
    if df.pallets.sum() > MAX_PALLETS:
        raise ValueError(f"El repedido suma {df.pallets.sum():,.0f} pallets; revise el archivo.")
    ref = referencia.upper().strip()
    filas, sin_peso, corregidos = [], [], []
    vistos: dict[str, int] = {}
    limpio = lambda v: None if v is None or pd.isna(v) else (v.item() if hasattr(v, "item") else v)
    for r in df.to_dict("records"):
        n = int(-(-r["pallets"] // 1))                  # medio pallet también ocupa una tarima
        kg_archivo = limpio(r["peso"])
        kg_caja = pesos.get(r["codigo"])
        kg = float(kg_caja) * r["cajas"] if kg_caja else kg_archivo
        if not kg or kg <= 0:
            avisos.append(f"{r['codigo']}: sin peso en el repedido ni en los armados, no se carga")
            continue
        if not kg_caja:
            sin_peso.append(r["codigo"])
        elif kg_archivo and abs(kg / kg_archivo - 1) > 0.05:
            corregidos.append({"codigo": r["codigo"], "kg_repedido": round(kg_archivo / n, 1), "kg_real": round(kg / n, 1)})
        cajas = _repartir(r["cajas"], n)
        for c in cajas:
            parte = c / r["cajas"]
            vistos[r["codigo"]] = vistos.get(r["codigo"], 0) + 1
            filas.append({"tarima_id": f"{destino} {ref} {r['codigo']}-{vistos[r['codigo']]}", "codigo": r["codigo"],
                          "descripcion": " ".join(str(limpio(r.get("descripcion")) or r["codigo"]).split()),
                          "proveedor": proveedor(r["marca"]) or "SIN MARCA", "cajas": c,
                          "m2": round(r["m2"] * parte, 2) if limpio(r.get("m2")) else None, "peso_bruto": round(kg * parte, 2),
                          "destino": destino, "tipo": "REPEDIDO", "referencia": ref, "disponible": disponible,
                          "familia": limpio(r["familia"]), **{c: limpio(r.get(c)) for c in ("adu", "meses", "disp", "crit")},
                          "urgente": int(r["urgente"])})
    if not filas:
        raise ValueError("El repedido no tiene pallets para cargar.")
    return {"tarimas": filas, "skus": int(df.codigo.nunique()), "kg": round(sum(t["peso_bruto"] for t in filas)),
            "urgentes": sum(t["urgente"] for t in filas), "sin_peso_real": sorted(set(sin_peso)),
            "tarimas_sin_peso_real": sum(1 for t in filas if t["codigo"] in set(sin_peso)),
            "pesos_corregidos": corregidos, "avisos": avisos}

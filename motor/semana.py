"""Arma la entrada del motor para una semana a partir de los armados y los repedidos (formato del prototipo S49).

Sirve para la regresión S49 y para la beta en sombra mientras se definen las fuentes de datos.
"""
from __future__ import annotations

import glob
import os
import re

import pandas as pd

from . import motor as M
from .armados import leer_armados
from .repedido import leer_repedido

COLS_PRIORIDAD = ["familia", "adu", "meses", "disp", "crit", "urgente"]


def armados_de_carpeta(carpeta: str, anio: int) -> pd.DataFrame:
    fs = [f for f in glob.glob(os.path.join(carpeta, "**", "*.xlsx"), recursive=True)
          if re.match(r"\d+ ", os.path.basename(f))]
    return leer_armados(fs, anio)


def prioridades(repedidos: dict[str, str]) -> pd.DataFrame:
    """repedidos: {referencia: ruta del Excel}. Devuelve una fila por (referencia, codigo)."""
    partes = [leer_repedido(ruta, ref) for ref, ruta in repedidos.items()]
    if not partes:
        return pd.DataFrame(columns=["referencia", "codigo"] + COLS_PRIORIDAD)
    return pd.concat(partes, ignore_index=True).drop_duplicates(["referencia", "codigo"])


def entrada(armados: pd.DataFrame, prio: pd.DataFrame, dias: list[str], bookings: dict[str, str] | None = None) -> pd.DataFrame:
    """Tarimas listas para el motor: tipo, disponible, fecha_compromiso y prioridades unidas por (referencia, codigo).
    bookings: {referencia BOOK...: fecha y hora del correo} para calcular su primer día abierto."""
    a = armados.copy()
    a["referencia"] = a.referencia.fillna("").astype(str).str.strip().str.upper()
    a = a.drop(columns=[c for c in COLS_PRIORIDAD if c in a]).merge(
        prio[["referencia", "codigo"] + [c for c in COLS_PRIORIDAD if c in prio]], on=["referencia", "codigo"], how="left")
    a["tipo"] = "REPEDIDO"
    a.loc[a.referencia.str.startswith("BOOK"), "tipo"] = "BOOKING"
    a.loc[a.entrega.astype(bool), "tipo"] = "DIRECTA"
    primer = a[a.tipo == "REPEDIDO"].groupby("referencia").fecha.min()   # el corte se libera el primer día que salió algo
    a["disponible"] = a.referencia.map(primer)
    for ref, llegada in (bookings or {}).items():
        a.loc[(a.tipo == "BOOKING") & (a.referencia == ref.upper()), "disponible"] = M.primer_dia_abierto(pd.Timestamp(llegada), dias)
    a.loc[(a.tipo == "BOOKING") & a.disponible.isna(), "disponible"] = a.fecha
    a.loc[a.tipo == "DIRECTA", "disponible"] = a.fecha
    a["fecha_compromiso"] = a.fecha.where(a.tipo == "DIRECTA")
    return a


def cupos_reales(armados: pd.DataFrame, dias: list[str], destinos=("HUB", "TOTO")) -> dict:
    """Camiones que usó Importaciones por destino y día (cupo de la validación)."""
    a = armados[~armados.entrega.astype(bool)]
    return {d: {x: int(a[(a.destino == d) & (a.fecha == x)][["archivo", "camion"]].drop_duplicates().shape[0]) for x in dias}
            for d in destinos}

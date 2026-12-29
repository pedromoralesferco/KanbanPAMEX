"""Regresión S49 (lun 30/11 a vie 04/12/2026) con los armados reales de Importaciones.

Los datos son de operación y NO están en el repositorio (es público). Para correrla, copie a
datos_privados/s49/ los armados (Excel "5 LOPEZ HUB LUNES 30-11.xlsx", ...) y a datos_privados/s49/repedidos/
los repedidos con el nombre de su corte: "GT 19-11.xlsx", "GT 23-11.xlsx", "GT 27-11.xlsx", "GT 30-11.xlsx",
"TOTO 19-11.xlsx", "TOTO 23-11.xlsx", "TOTO 27-11.xlsx".

Resultado esperado del escenario A (sin tope de marcas), según la validación del 08/12/2026:
77 camiones, 20 marcas extra, 1,960 cajas sin inventario, 0 camiones sobre 23,500 kg y 97% de urgentes el mismo día.
Si un cambio mueve estos números, tiene que ser a propósito.

La validación se hizo con las reglas del 08/12 (descontinuado no es urgente, 21 tarimas como tope duro, sin regla de
atraso y con el cupo por destino que usó Importaciones); la prueba las fija explícitamente para que siga comparando lo mismo.
El prototipo contaba como urgente la tarima sin línea de repedido (bool(NaN) es True): en la S49 son 3 tarimas DUNE.
La prueba reproduce eso para comparar lo mismo; con la regla corregida (sin dato = no urgente) salen 78 camiones y 18 marcas.
"""
import glob
import os

import pytest

from motor import kpis as K
from motor import motor as M
from motor import semana

RAIZ = os.path.join(os.path.dirname(__file__), "..", "datos_privados", "s49")
DIAS = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"]
CORTE_FECHA = {"GT 19-11": "2026-11-19", "GT 23-11": "2026-11-23", "GT 27-11": "2026-11-26", "GT 30-11": "2026-11-30",
               "TOTO 19-11": "2026-11-19", "TOTO 23-11": "2026-11-23", "TOTO 27-11": "2026-11-26"}
BOOKINGS = {"BOOK 02-12": "2026-12-02 10:57"}
HASTA = "2026-12-07"

hay_armados = os.path.isdir(RAIZ) and bool(glob.glob(os.path.join(RAIZ, "**", "* HUB *.xlsx"), recursive=True))
repedidos = {os.path.splitext(os.path.basename(f))[0].upper(): f for f in glob.glob(os.path.join(RAIZ, "repedidos", "*.xlsx"))}
hay_repedidos = set(CORTE_FECHA) <= set(repedidos)


@pytest.fixture(scope="module")
def armados():
    return semana.armados_de_carpeta(RAIZ, 2026)


@pytest.mark.skipif(not hay_armados, reason="sin armados S49 en datos_privados/")
def test_armados_s49(armados):
    red = armados[~armados.entrega.astype(bool)]
    assert len(red[red.proveedor != "DUNE"]) == 1239          # tarimas HUB + Toto de la validación
    assert armados.tarima_id.is_unique
    cupos = semana.cupos_reales(armados, DIAS)
    assert cupos["HUB"] == dict(zip(DIAS, [13, 14, 11, 12, 17]))
    assert cupos["TOTO"] == dict(zip(DIAS, [5, 3, 0, 2, 2]))
    real = K.camiones(red, "fecha", ["destino", "archivo", "camion"])
    assert len(real) == 79
    assert round(real.kg.max()) == 24295


@pytest.mark.skipif(not (hay_armados and hay_repedidos), reason="faltan los repedidos S49 en datos_privados/s49/repedidos/")
def test_regresion_escenario_a(armados):
    prio = semana.prioridades({r: repedidos[r] for r in CORTE_FECHA})
    a = semana.entrada(armados, prio, DIAS, BOOKINGS)
    pool = a[a.destino.isin(["HUB", "TOTO"])].copy()
    pool.loc[pool.urgente.isna() & (pool.tipo == "REPEDIDO"), "urgente"] = 1     # como el prototipo (ver arriba)
    p = M.Parametros(excluir_descontinuado_de_urgente=True, tarimas_blando=False, atraso_dias=None)
    red = M.planificar_red(pool, DIAS, semana.cupos_reales(armados, DIAS), p)
    r = K.resumen(red, DIAS, p, corte_fecha=CORTE_FECHA, hasta=HASTA)
    assert r["camiones"] == 77
    assert r["marcas_extra"] == 20
    assert r["sobre_peso"] == 0
    assert round(r["cajas_sin_inventario"]) == 1960
    assert round(r["mismo_dia"], 2) == 0.97

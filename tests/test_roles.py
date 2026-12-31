"""Permisos propios de Planificación (21_permisos.sql), aparte de los de Operación. Datos inventados."""
import os
import re

import pytest

from api import correo, vobo
from motor import escenarios, web
from tests.test_escenarios import URL_BASE, local  # noqa: F401 — fixture de la base local
from tools.local.corredor import Base, ErrorBase

RAIZ = os.path.join(os.path.dirname(__file__), "..")
SEM, LUN = "2027-S22", "2027-05-31"
lee = lambda *p: open(os.path.join(RAIZ, *p), encoding="utf-8").read()  # noqa: E731


def test_el_operador_trabaja_el_plan(local):  # noqa: F811
    b, _ = local
    o = Base(URL_BASE, "local-operador")
    assert o.rpc("desp_guardar_cupos", p_filas=[{"fecha": LUN, "plataformas": 0, "causa": "Feriado"}]) == 1
    filas = [{"tarima_id": "R1", "fecha_plan": "2027-06-01", "destino": "HUB", "camion_plan": 1, "clase": "REPEDIDO", "codigo": "000101", "cajas": 5, "proveedor": "MARCA", "peso_bruto": 900}]
    pid = o.rpc("desp_guardar_plan", p_semana=SEM, p_dias=escenarios.dias_de(SEM), p_config_id=None, p_parametros={}, p_cupos={}, p_kpis={}, p_filas=filas)
    o.rpc("desp_asignar_transportista", p_plan_id=pid, p_fecha="2027-06-01", p_destino="HUB", p_camion=1, p_transportista="ALFA")
    o.rpc("desp_confirmar_plan", p_plan_id=pid)
    ev = b.leer("desp_evento", semana=f"eq.{SEM}", order="id.asc") + b.leer("desp_evento", plan_id=f"eq.{pid}", tipo="eq.confirmacion")
    assert {e["tipo"] for e in ev} == {"cupo", "corrida", "ajuste_manual", "confirmacion"} and all(e["origen"] == "usuario" for e in ev)
    assert o.leer("desp_lectura") == [] and o.leer("desp_buzon", select="id,leido_en") == []       # lo puede leer; todavía no hay nada


def test_el_operador_no_cambia_ajustes(local):  # noqa: F811
    b, _ = local
    o = Base(URL_BASE, "local-operador")
    antes = [b.leer(t) for t in ("desp_config", "desp_tarifa", "desp_transportista")]
    for f, a in {"desp_guardar_config": {"p_parametros": {"plataformas_default": 99}}, "desp_guardar_tarifa": {"p": {"concepto": "tipo_cambio", "monto": 1, "vigente_desde": LUN}},
                 "desp_cambiar_tarifa": {"p_id": 1, "p_activo": False}, "desp_guardar_transportista": {"p_nombre": "ALFA", "p_destinos": ["HUB"], "p_tope_dia": 99}}.items():
        with pytest.raises(ErrorBase, match="permiso"):
            o.rpc(f, **a)
    assert antes == [b.leer(t) for t in ("desp_config", "desp_tarifa", "desp_transportista")]
    with pytest.raises(ErrorBase, match="permiso"):
        Base(URL_BASE, "local-lector").rpc("desp_guardar_cupos", p_filas=[])


def test_dar_cambiar_y_quitar_acceso(local):  # noqa: F811
    b, _ = local
    quien = lambda: {u["correo"]: u["rol"] for u in b.rpc("desp_usuarios")}  # noqa: E731
    a = Base(URL_BASE, "local-admin")
    assert quien() == {"local@pamex": "admin", "operador@pamex": "operador", "lector@pamex": "lector", "nuevo@pamex": None}
    n = max([e["id"] for e in b.leer("desp_evento")] or [0])
    for rol in ("lector", "lector", "operador", None):                            # repetir el mismo rol no deja evento
        a.rpc("desp_asignar_rol", p_email=" Nuevo@pamex", p_rol=rol)
        assert quien()["nuevo@pamex"] == rol
    ev = b.leer("desp_evento", id=f"gt.{n}", order="id.asc")
    assert [(e["tipo"], e["detalle"]["antes"], e["detalle"]["despues"]) for e in ev] == [("rol", None, "lector"), ("rol", "lector", "operador"), ("rol", "operador", None)]
    assert all(e["email"] == "local@pamex" and e["detalle"]["correo"] == "nuevo@pamex" for e in ev)
    for args, dice in (({"p_email": "local@pamex", "p_rol": None}, "propio acceso"), ({"p_email": "nadie@pamex", "p_rol": "lector"}, "No existe"), ({"p_email": "nuevo@pamex", "p_rol": "aprobador"}, "no válido")):
        with pytest.raises(ErrorBase, match=dice):
            a.rpc("desp_asignar_rol", **args)
    for quien_mas in ("local-operador", "local-lector"):
        with pytest.raises(ErrorBase, match="permiso"):
            Base(URL_BASE, quien_mas).rpc("desp_usuarios")
        with pytest.raises(ErrorBase, match="permiso"):
            Base(URL_BASE, quien_mas).rpc("desp_asignar_rol", p_email="nuevo@pamex", p_rol="admin")


def test_cada_modulo_pregunta_por_lo_suyo():
    assert web.ROLES == {"lector", "operador", "admin"} and correo.PLANIFICAN == vobo.PLANIFICAN == ("operador", "admin")
    assert "/rpc/desp_rol_actual" in lee("motor", "web.py") and "exigirAcceso(null, 'planificacion')" in lee("public", "planificacion.js")
    sql = re.sub(r"--.*", "", lee("Supabase", "21_permisos.sql"))
    assert not re.search(r"(alter table|update|delete from|on|function) pamex\.(usuarios_modulo|lotes|cargas|rol_actual|asignar_rol)", sql)      # de Operación solo lee, una vez
    assert "pamex.rol_actual()" not in sql

"""Ningún cambio queda sin registro (20_bitacora.sql). Datos inventados."""
import glob
import os
import re

from tests.test_escenarios import local  # noqa: F401 — fixture de la base local

SEM = "2027-S20"
LUN, MAR = "2027-05-17", "2027-05-18"
SQL = os.path.join(os.path.dirname(__file__), "..", "Supabase")


def ultimos(b, tipo, desde):
    return [e["detalle"] for e in b.leer("desp_evento", tipo=f"eq.{tipo}", id=f"gt.{desde}", order="id.asc")]


def marca(b):
    u = b.leer("desp_evento", select="id", order="id.desc", limit=1)
    return u[0]["id"] if u else 0


def test_toda_funcion_que_guarda_deja_registro():
    """Si alguien agrega una función que escribe en las tablas de Planificación sin dejar evento, esta prueba lo dice."""
    fn = {}
    for f in sorted(glob.glob(os.path.join(SQL, "*.sql"))):
        s = open(f, encoding="utf-8").read()
        for m in re.finditer(r"create or replace function pamex\.(\w+)\s*\(.*?\bas (\$\w*\$)(.*?)\2", s, re.S | re.I):
            fn[m[1]] = m[3]                                   # manda la última definición
    escriben = {n for n, c in fn.items() if n.startswith("desp_") and "_desp_exigir(array" in c
                and re.search(r"(insert into|update|delete from)\s+pamex\.desp_(?!evento)", c, re.I)}
    assert len(escriben) > 20
    sin = {n for n in escriben if not re.search(r"insert into pamex\.desp_evento", fn[n], re.I)}
    # ligar_imprevisto termina uno que ya quedó registrado al guardar su plan; el rol lo registra el disparador de su tabla, venga de donde venga
    assert sin == {"desp_ligar_imprevisto", "desp_asignar_rol"}
    todo = "\n".join(open(f, encoding="utf-8").read() for f in glob.glob(os.path.join(SQL, "*.sql")))
    assert re.search(r"insert into pamex\.desp_evento", fn["tg_desp_usuario"]) and "after insert or update or delete on pamex.desp_usuario for each row execute function pamex.tg_desp_usuario()" in todo
    assert not re.search(r"(delete from|truncate)\s+(table\s+)?pamex\.desp_evento", todo, re.I)          # el registro no se borra
    toca = {os.path.basename(f) for f in glob.glob(os.path.join(SQL, "*.sql")) if re.search(r"update\s+pamex\.desp_evento", open(f, encoding="utf-8").read(), re.I)}
    assert toca <= {"14_facturas.sql", "15_prioridad.sql"}    # solo completan un dato que faltaba (de quién fue el correo, el origen)
    assert not re.search(r"grant [^;]*(insert|update|delete)[^;]*desp_evento", todo, re.I)


def test_cupo_y_su_causa(local):  # noqa: F811
    b, _ = local
    m = marca(b)
    guarda = lambda n, c: b.rpc("desp_guardar_cupos", p_filas=[{"fecha": LUN, "plataformas": n, "causa": c}])  # noqa: E731
    assert guarda(0, "Feriado") == 1 and guarda(0, "Feriado oficial") == 1       # solo cambió la causa: también queda
    assert guarda(0, "Feriado oficial") == 0                                     # nada cambió: nada que registrar
    assert guarda(None, None) == 1
    ev = ultimos(b, "cupo", m)
    assert [(e["antes"], e["despues"], e["causa_antes"], e["nota"]) for e in ev] == [
        (15, 0, None, "Feriado"), (0, 0, "Feriado", "Feriado oficial"), (0, 15, "Feriado oficial", None)]
    assert len(b.leer("desp_evento", semana=f"eq.{SEM}", tipo="eq.cupo", id=f"gt.{m}")) == 3        # se encuentra por la semana que toca


def test_documentos_dicen_que_habia_antes(local):  # noqa: F811
    b, _ = local
    m = marca(b)
    guarda = lambda ov, ofc, **k: b.rpc("desp_guardar_documentos", p_filas=[{"referencia": "GT 17-05", "proveedor": "MARCA", "ov": ov, "ofc": ofc}], **k)  # noqa: E731
    assert guarda("2001", "7001") == 1 and guarda("2001", "7001") == 0 and guarda("2009", "7001") == 1
    assert guarda("2010", "7010", p_solo_vacios=True) == 0                       # un armado no pisa lo escrito
    assert guarda("", "") == 1 and guarda("", "") == 0
    c = [e["cambios"][0] for e in ultimos(b, "documentos", m)]
    assert [(x["ov_antes"], x["ov"], x["ofc_antes"], x["ofc"]) for x in c] == [(None, "2001", None, "7001"), ("2001", "2009", "7001", "7001"), ("2009", None, "7001", None)]


def test_unidades_y_disponibilidad(local):  # noqa: F811
    b, _ = local
    m = marca(b)
    b.rpc("desp_guardar_transportista", p_nombre="BITA", p_destinos=["HUB"], p_tope_dia=5)
    for n in (3, None):
        b.rpc("desp_guardar_disponibilidad", p_filas=[{"fecha": MAR, "transportista": "BITA", "unidades": n}])
    assert [(e["antes"], e["unidades"]) for e in ultimos(b, "disponibilidad", m)] == [(None, 3), (3, None)]

    b.rpc("desp_guardar_pedido", p_semana=SEM, p_plan_id=None, p_filas=[{"fecha": MAR, "destino": "HUB", "transportista": "BITA", "camiones": 1}])
    ped = b.leer("desp_pedido", semana=f"eq.{SEM}", transportista="eq.BITA")[0]["id"]
    u = b.rpc("desp_guardar_unidad", p={"pedido_id": ped, "camion": "1", "cabezal": "aa11", "piloto": "Piloto Uno"})
    b.rpc("desp_guardar_unidad", p={"id": u, "pedido_id": ped, "camion": "1", "cabezal": "bb22", "piloto": "Piloto Dos"})
    b.rpc("desp_borrar_unidad", p_id=u)
    alta, cambio, baja = ultimos(b, "unidad", m)
    assert (alta["accion"], alta["cabezal"]) == ("alta", "AA11")
    assert (cambio["accion"], cambio["cabezal_antes"], cambio["cabezal"], cambio["campos"]) == ("cambio", "AA11", "BB22", ["cabezal", "piloto"])
    assert (baja["accion"], baja["cabezal"], baja["semana"]) == ("baja", "BB22", SEM)
    assert "Piloto" not in str([alta, cambio, baja])                             # el registro no guarda datos de las personas

"""Órdenes abiertas del BI como fuente del motor (datos inventados)."""
import pytest

from motor import backlog, entradas, escenarios
from tests.test_escenarios import local  # noqa: F401
from tools.local.corredor import Corredor

ENC = ["fecha_corte", "ov", "codigo_producto", "producto", "marca", "open_qty", "st_x_tarima", "metros", "peso_kg", "familia", "adu_180",
       "inventario_disponible", "meses_inventario", "bodega_destino", "ofc_destino", "comentarios"]


def linea(ov, cod, cajas, por=36, disp=900, meses=2, fam="LINEA", marca="ALFA", bodega="138", dest="HUB ESCUINTLA", com=None, **k):
    d = dict(zip(ENC, ["2026-12-28T13:00:26.000Z", ov, cod, f"PISO {cod}", marca, cajas, por, cajas, cajas * 20, fam, 10, disp, meses, bodega, "70001",
                       com if com is not None else f"REPEDIDO S52 - {dest} - {marca} - 21/12/2026 - OV GB {ov}"]))
    return {c: str(v) for c, v in {**d, **k}.items()}


def test_criticidad():
    assert [backlog.criticidad(*x) for x in ((0.1, 900), (2, 50), (0.3, 100), (0.6, 300), (0.9, 450), (0.9, 600), (2, 900), (None, 180), (None, 0))] == [1, 1, 2, 3, 4, 5, 5, 5, 1]


def test_lo_abierto_se_vuelve_tarimas_con_su_ov():
    r = backlog.leer([linea(11, "100001", 90), linea(11, "100002", 36, disp=10, meses=0.05), linea(11, "100003", 36, fam="DISTRIBUCION")], {"100001": 21.5})
    (c,) = r["cargas"]
    assert (c["destino"], c["referencia"], r["semana"]) == ("HUB", "GT 21-12", "2026-S53")
    a = [t for t in c["tarimas"] if t["codigo"] == "100001"]
    assert [t["cajas"] for t in a] == [36, 36, 18] and a[0]["peso_bruto"] == 774 and a[0]["ov"] == "11" and a[0]["ofc"] == "70001"      # tarimas completas y el resto aparte
    assert {t["codigo"]: t["urgente"] for t in c["tarimas"]} == {"100001": 0, "100002": 1, "100003": 1}
    assert r["documentos"] == [{"referencia": "GT 21-12", "proveedor": "ALFA", "ov": "11", "ofc": "70001", "pais": "GT"}]
    assert len({t["tarima_id"] for t in c["tarimas"]}) == 5


def test_que_no_entra():
    r = backlog.leer([linea(11, "100001", 36), linea(11, "100002", 12), linea(400, "100003", 72, com="PEDIDO DE CLIENTE"), linea(12, "100004", 36, bodega="67"),
                      linea(13, "100005", 36, dest="CEDI TOTO", bodega="67"), linea(14, "100006", 36, dest="CD SAN SALVADOR", bodega="9"), linea(11, "100007", 36, por="")])
    assert [t["codigo"] for c in r["cargas"] for t in c["tarimas"]] == ["100001"]
    assert {d["referencia"] for d in r["documentos"]} == {"GT 21-12", "TOTO 21-12"}                     # de Toto, solo la OV y la OFC
    todo = " · ".join(r["avisos"])
    for x in ("Totonicapán: 1 producto", "100002 (12 de 36 cajas)", "1 órdenes de cliente", "100004", "100007"):
        assert x in todo, x


def test_toto_entra_cuando_el_bi_separa_su_consumo():
    r = backlog.leer([linea(13, "100005", 72, dest="CEDI TOTO", bodega="67", adu_bodega="10", disponible_bodega="60")])
    assert r["cargas"][0]["referencia"] == "TOTO 21-12" and r["cargas"][0]["tarimas"][0]["meses"] == pytest.approx(0.2) and r["cargas"][0]["tarimas"][0]["urgente"] == 1


def test_lo_ya_armado_no_se_propone_otra_vez():
    r = backlog.leer([linea(11, "100001", 108), linea(11, "100002", 90)])
    ts = r["cargas"][0]["tarimas"]
    arm = lambda cod, cajas, fac=None, fecha="2026-12-29", ov="11", ref="GT 21-12": {"fecha": fecha, "ov": ov, "referencia": ref, "codigo": cod, "cajas": cajas, "factura": fac}
    quedan = lambda a, f=None: [(t["codigo"], t["cajas"]) for t in backlog.por_armar(ts, a, f or {}, r["momento"])]
    todo = quedan([])
    assert len(todo) == 6
    assert quedan([arm("100001", 72)]) == [("100001", 36)] + todo[3:]                                     # armado sin factura
    assert quedan([arm("100001", 72, ov="XX")]) == [("100001", 36)] + todo[3:]                            # sin OV: por su repedido
    assert quedan([arm("100001", 72, fecha="2026-12-11")]) == todo                                        # historia sin factura
    assert quedan([arm("100001", 36, "901")], {"901": "2026-12-28T06:30:00-06:00"}) == todo               # el corte fue a las 7: el BI ya la restó
    assert len(quedan([arm("100001", 36, "901")], {"901": "2026-12-28T08:00:00-06:00"})) == 5             # llegó después
    assert [q for c, q in quedan([arm("100002", 60)]) if c == "100002"] == [30]                           # 90 - 60: sobra una casi completa
    assert not [q for c, q in quedan([arm("100002", 80)]) if c == "100002"]                               # 10 cajas sueltas no son tarima


def test_un_id_ya_armado_no_se_repite():
    ts = backlog.leer([linea(11, "100001", 72)])["cargas"][0]["tarimas"]
    assert [t["tarima_id"][-2:] for t in backlog.numerar(ts, {ts[0]["tarima_id"]})] == ["-2", "-3"]


def test_semana():
    s = lambda f: backlog.leer([linea(11, "100001", 36, fecha_corte=f)])["semana"]
    assert [s(x) for x in ("2026-12-28T13:00:26.000Z", "2026-12-26", "2026-12-27", "2026-12-24")] == ["2026-S53", "2026-S53", "2026-S53", "2026-S52"]


def test_el_archivo_se_reconoce_y_el_motor_lo_arma():
    filas = [linea(11, f"1000{i:02d}", 360) for i in range(6)]
    txt = "\n".join("|".join(f[c] for c in ENC).replace("|", ";") for f in [dict(zip(ENC, ENC))] + filas)
    r = entradas.interpretar("backlog_2026-12-28.csv", txt.encode("utf-8-sig"))
    assert r["tipo"] == "backlog" and "60 tarimas" in r["resumen"]
    d = {"tarimas": [t for c in r["cargas"] for t in c["tarimas"]], "cupos": [], "config": {"parametros": {"plataformas_default": 15}}, "tarifas": [], "disponibilidad": [], "escenarios": [],
         "transportistas": [{"nombre": "BETA", "destinos": ["HUB"], "tope_dia": 9, "activo": True}]}
    plan = escenarios.correr(r["semana"], d)[0][0]
    assert plan["kpis"]["tarimas_plan"] == 60 and plan["kpis"]["plataformas"] == 2      # 43.2 t en camiones de 23.5


def test_de_la_carpeta_al_plan(local):  # noqa: F811
    b, t = local
    carpeta, sem = t / "entradas_bi", "2026-S53"
    c = Corredor(b, str(carpeta))
    csv = lambda *fs: "\n".join(";".join(f[k] for k in ENC) for f in [dict(zip(ENC, ENC)), *fs])
    hay = lambda: b.leer("desp_tarima", semana=f"eq.{sem}", order="tarima_id.asc")

    def entra(nombre, *fs):
        (carpeta / nombre).write_text(csv(*fs), encoding="utf-8")
        c.vuelta()
        c.vuelta()
        assert c.estado["archivos"][0]["ok"], c.estado["archivos"][0]
        return c.estado["archivos"][0]["detalle"]

    b.rpc("desp_guardar_armado", p_fecha="2026-12-28", p_transportista="ALFA", p_destino="HUB", p_entrega=False, p_archivo="x.xlsx", p_filas=[
        {"fila": i, "camion": 1, "tarima_id": f"HUB GT 21-12 100001-{i}", "codigo": "100001", "cajas": 36, "ov": "11", "referencia": "GT 21-12", "proveedor": "ALFA", "peso_bruto": 720}
        for i in (1, 2)])
    txt = entra("backlog.csv", linea(11, "100001", 180), linea(11, "100002", 360))
    assert "13 tarimas por armar" in txt and "otras 2 ya van en un armado" in txt
    assert [x["tarima_id"][-1] for x in hay() if x["codigo"] == "100001"] == ["3", "4", "5"]              # la 1 y la 2 ya van en un camión
    plan = b.leer("desp_plan", semana=f"eq.{sem}", estado="eq.borrador")
    assert len(plan) == 1
    assert {x["datos"]["ov"] for x in b.leer("desp_plan_tarima", plan_id=f"eq.{plan[0]['id']}")} == {"11"}

    # el camión sale: no se descuenta otra vez del saldo, que ya venía sin esas tarimas
    b.rpc("desp_guardar_facturas", p_fecha="2026-12-28", p_transportista="ALFA", p_destino="HUB", p_asunto="x", p_recibido="2026-12-28T08:00:00-06:00",
          p_filas=[{"factura": "70001", "camion": 1, "cuadra": "exacto"}])
    b.rpc("desp_guardar_estatus", p_recibido="2026-12-28T18:00:00-06:00", p_asunto="x", p_fuente="x", p_filas=[
        {"fila": 1, "furgon": "F1", "facturas": ["70001"], "estatus": "CARGADO", "ubicacion": "DESPACHADO DE MX", "hora_despacho": "17:00", "despachado": True}])
    assert not b.leer("v_desp_tarima_salida", semana=f"eq.{sem}")

    # llega el Excel de ese repedido: manda sobre lo del BI, y el siguiente archivo del BI ya no lo toca
    excel = [{**{k: v for k, v in hay()[0].items() if k in ("codigo", "proveedor", "cajas", "peso_bruto", "destino", "referencia", "disponible")}, "tarima_id": "E1"}]
    b.rpc("desp_cargar_tarimas", p_semana=sem, p_filas=excel, p_fuente="repedido HUB 2026-12-21")
    assert [x["tarima_id"] for x in hay()] == ["E1"]
    otro = linea(12, "100003", 36, com="REPEDIDO S53 - HUB ESCUINTLA - ALFA - 28/12/2026 - OV GB 12")
    entra("backlog.csv", linea(11, "100002", 360), otro)
    assert {x["codigo"] for x in hay() if x["fuente"] == "BI HUB"} == {"100003"}
    entra("backlog.csv", linea(11, "100002", 360))                                                          # ya se facturó todo lo nuevo
    assert [x["tarima_id"] for x in hay()] == ["E1"]

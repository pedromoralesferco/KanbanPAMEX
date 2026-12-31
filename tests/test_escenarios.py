"""Corrida automática del motor, lectura de archivos sueltos y, si está instalada, la base local completa (todo con datos inventados)."""
import io
import os
import re
import shutil
import sys

import pandas as pd
import pytest

from motor import entradas, escenarios, servicio
from tools.local.corredor import Base, Corredor

RAIZ = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
SEM = "2026-S51"


PUERTO = int(os.environ.get("PAMEX_PUERTO_PRUEBAS", 3097))                      # otro puerto para correr grupos de pruebas a la vez
URL_BASE = f"http://127.0.0.1:{PUERTO}"


def tarimas(n=60, **k):
    return [{"tarima_id": f"T{i}", "codigo": f"{i % 7:06d}", "proveedor": "AB"[i % 2], "peso_bruto": 2000, "destino": "HUB", "tipo": "REPEDIDO",
             "referencia": "GT 11-12", "disponible": "2026-12-14", "urgente": int(i % 3 == 0), "semana": SEM, "fuente": "x", **k} for i in range(n)]


def datos(**k):
    return {"tarimas": tarimas(), "cupos": [], "config": {"parametros": {"plataformas_default": 3, "tope_semanal": 18}}, "tarifas": [],
            "transportistas": [{"nombre": "ALFA", "destinos": ["HUB"], "tope_dia": 2, "activo": True}, {"nombre": "BETA", "destinos": ["HUB"], "tope_dia": 1, "activo": True}],
            "disponibilidad": [], "escenarios": [], **k}


def test_semana_y_dias():
    assert escenarios.dias_de(SEM) == ["2026-12-14", "2026-12-15", "2026-12-16", "2026-12-17", "2026-12-18", "2026-12-19"]
    assert escenarios.semana_de("2026-12-16") == SEM and escenarios.semana_de("2027-01-02") == "2026-S53"
    assert escenarios.entrada_base(SEM, datos())["cortes"] == {"GT 11-12": "2026-12-11"}


def test_el_motor_entrega_un_solo_plan():
    viejo = [{"clave": "pocas", "nombre": "pocas", "cambios": {"plataformas": 1}, "activo": True, "orden": 5}]       # un catálogo viejo no cuenta
    planes, avisos = escenarios.correr(SEM, datos(cupos=[{"fecha": "2026-12-15", "plataformas": 0, "causa": "feriado"}], escenarios=viejo))
    assert [p["escenario"] for p in planes] == ["base"] and avisos == []
    assert planes[0]["cupos"]["total"] == {"2026-12-14": 3, "2026-12-15": 0, "2026-12-16": 3, "2026-12-17": 3, "2026-12-18": 3, "2026-12-19": 3}


def test_es_lo_mismo_que_correr_el_motor():
    d = datos()
    assert escenarios.correr(SEM, d)[0][0]["kpis"] == servicio.planificar(escenarios.entrada_base(SEM, d))["kpis"]


def test_huella():
    h = escenarios.huella(SEM, datos())
    assert h == escenarios.huella(SEM, datos())
    assert h != escenarios.huella(SEM, datos(tarimas=tarimas(61)))
    assert h == escenarios.huella(SEM, datos(escenarios=[{"clave": "pocas", "cambios": {"plataformas": 1}, "activo": True}]))


# ---------------------------------------------------------------- archivos
def lee(nombre, texto):
    return entradas.interpretar(nombre, texto.encode("utf-8-sig"))


def excel(filas):
    b = io.BytesIO()
    pd.DataFrame(filas).to_excel(b, header=False, index=False)
    return b.getvalue()


def test_flota_en_lista_y_en_cuadro():
    a = lee("flota.csv", "Fecha;Transportista;Unidades\n15/12/2026;alfa;3\n2026-12-16;alfa;0\n")
    b = entradas.interpretar("flota.xlsx", excel([["Transportista", pd.Timestamp("2026-12-15"), pd.Timestamp("2026-12-16")], ["alfa", 3, 0], ["beta", None, 2]]))
    assert a["tipo"] == b["tipo"] == "flota"
    assert a["filas"] == [x for x in b["filas"] if x["transportista"] == "ALFA"] and len(b["filas"]) == 3      # la celda vacía no toca nada
    with pytest.raises(ValueError, match="entero de 0 a 60"):
        lee("flota.csv", "fecha;transportista;unidades\n2026-12-15;ALFA;tres\n")


def test_cupos():
    assert lee("c.csv", "fecha,plataformas,causa\n2026-12-15,8,Feria\n")["filas"] == [{"fecha": "2026-12-15", "plataformas": 8, "causa": "Feria"}]


def test_tarimas_csv():
    enc = "tarima_id;codigo;proveedor;peso_bruto;destino;disponible;tipo;fecha_compromiso\n"
    r = lee("booking lunes.csv", enc + "A1;123;marca;2,017;hub;14/12/2026;booking;\n")
    assert r["fuente"] == "archivo booking lunes" and r["semana"] == SEM
    assert r["tarimas"][0]["codigo"] == "000123" and r["tarimas"][0]["peso_bruto"] == 2017 and r["tarimas"][0]["destino"] == "HUB"
    with pytest.raises(ValueError, match="Fila 2: peso_bruto.*Fila 3: la entrega directa.*Fila 3: tarima_id repetido"):
        lee("x.csv", enc + "A1;1;M;0;HUB;2026-12-14;;\nA1;1;M;5;CLIENTE;2026-12-14;DIRECTA;\n")


@pytest.mark.parametrize("nombre,datos,dice", [("nota.pdf", b"x", "xlsx o .csv"), ("viejo.xls", b"x", "guárdelo como .xlsx"), ("roto.xlsx", b"x", "no es un Excel"),
                                               ("otro.csv", b"a;b\n1;2\n", "No se reconoce"), ("vacio.csv", b"fecha;plataformas\n", "no tiene filas")])
def test_archivos_que_no_sirven(nombre, datos, dice):
    with pytest.raises(ValueError, match=dice):
        entradas.interpretar(nombre, datos)


# ---------------------------------------------------------------- base local de verdad
@pytest.fixture(scope="module")
def local(tmp_path_factory):
    if not shutil.which("node") or not os.path.isdir(os.path.join(RAIZ, "tools", "local", "node_modules")):
        pytest.skip("la base local no está instalada (npm ci --prefix tools/local)")
    sys.path.insert(0, RAIZ)
    from tools import dev_server
    t = tmp_path_factory.mktemp("local")
    original, dev_server.PUERTO_BASE = dev_server.PUERTO_BASE, PUERTO
    p = dev_server.arrancar_base(str(t / "base"), str(t / "respaldos"))
    dev_server.PUERTO_BASE = original
    b = Base(URL_BASE, "local-admin")
    for x in b.leer("desp_transportista", activo="eq.true"):                  # por si esta computadora tiene el catálogo privado
        b.rpc("desp_guardar_transportista", p_nombre=x["nombre"], p_destinos=x["destinos"], p_tope_dia=x["tope_dia"], p_activo=False)
    b.rpc("desp_guardar_transportista", p_nombre="ALFA", p_destinos=["HUB"], p_tope_dia=2)
    yield b, t
    p.stdin.close()
    p.wait(timeout=60)
    assert list((t / "respaldos").glob("base_*.tar.gz"))


def test_carpeta_a_escenarios(local):
    b, t = local
    c = Corredor(b, str(t / "entradas"))
    os.makedirs(t / "entradas" / SEM)
    enc = "tarima_id;codigo;proveedor;peso_bruto;destino;disponible\n"
    (t / "entradas" / SEM / "lote.csv").write_text(enc + "".join(f"T{i};{i};M;2000;HUB;2026-12-01\n" for i in range(40)), encoding="utf-8")
    (t / "entradas" / "malo.csv").write_text("a;b\n1;2\n", encoding="utf-8")
    c.vuelta()
    assert not b.leer("desp_tarima", semana=f"eq.{SEM}")                       # primero se asegura de que terminó de copiarse
    c.vuelta()
    assert len(b.leer("desp_tarima", semana=f"eq.{SEM}")) == 40                # la carpeta con la semana manda sobre la fecha
    assert "No se reconoce" in (t / "entradas" / "con_error" / "malo.csv.txt").read_text(encoding="utf-8-sig")
    planes = lambda: {p["escenario"]: p for p in b.leer("desp_plan", semana=f"eq.{SEM}", estado="eq.borrador")}
    antes = planes()
    assert set(antes) == {"base"}                                                # un solo plan: el del motor
    assert [x["clave"] for x in b.leer("desp_escenario", select="clave")] == ["base"]
    c.vuelta()
    assert planes()["base"]["id"] == antes["base"]["id"]                       # sin cambios no se vuelve a correr

    b.rpc("desp_guardar_cupos", p_filas=[{"fecha": "2026-12-14", "plataformas": 1, "causa": "prueba"}])
    c.vuelta()
    ahora = planes()
    assert ahora["base"]["id"] > antes["base"]["id"] and ahora["base"]["cupos"]["total"]["2026-12-14"] == 1

    # una persona ajusta el borrador: con datos nuevos, el motor ya no lo reemplaza y su ajuste sigue en la bitácora
    pid = ahora["base"]["id"]
    cam = sorted({(f["fecha_plan"], f["camion_plan"]) for f in (x["datos"] for x in b.leer("desp_plan_tarima", plan_id=f"eq.{pid}")) if f.get("camion_plan")})
    dia = next(f for f, _ in cam if sum(1 for g, _ in cam if g == f) > 1)
    ultimo = max(n for f, n in cam if f == dia)
    b.rpc("desp_mover_camion", p_plan_id=pid, p_fecha=dia, p_destino="HUB", p_camion=ultimo, p_fecha_nueva=None, p_orden=1, p_nota="prueba")
    b.rpc("desp_guardar_cupos", p_filas=[{"fecha": "2026-12-14", "plataformas": 2, "causa": "prueba 2"}])
    c.vuelta()
    assert planes()["base"]["id"] == pid and c.estado["semanas"][SEM]["retenido"] is True
    assert b.leer("desp_evento", tipo="eq.prioridad", plan_id=f"eq.{pid}")


def test_la_bitacora_no_se_borra_con_el_plan():
    """Estático: en ningún script el evento se borra en cascada con su plan."""
    import re
    ultimo = None
    for f in sorted(os.listdir(os.path.join(RAIZ, "Supabase"))):
        if f.endswith(".sql"):
            for m in re.finditer(r"desp_evento_plan_id_fkey foreign key \(plan_id\) references pamex\.desp_plan\(id\) on delete (\w+ ?\w*)", open(os.path.join(RAIZ, "Supabase", f), encoding="utf-8").read()):
                ultimo = m[1]
    assert ultimo == "set null"


def test_permisos(local):
    b, _ = local
    lector = Base(URL_BASE, "local-lector")
    assert lector.leer("desp_escenario")
    with pytest.raises(Exception, match="No tiene permiso"):
        lector.rpc("desp_guardar_escenarios", p_semana=SEM, p_dias=[], p_config_id=None, p_huella="x", p_planes=[{}])
    with pytest.raises(Exception, match="permission denied"):
        Base(URL_BASE, "cualquiera").leer("desp_tarima")
    with pytest.raises(Exception):                                             # el catálogo de escenarios ya no se edita
        b.rpc("desp_definir_escenario", p_clave="raro", p_nombre="Raro", p_cambios={"plataformas": 3})


def test_el_cuadro_como_lote(local):
    b, _ = local
    sem = "2026-S52"                            # el sábado 26 llega el lunes 28
    t = lambda i, **k: {"tarima_id": f"L{i}", "codigo": "000123", "descripcion": "PISO", "proveedor": "M", "peso_bruto": 1000, "cajas": 40, "destino": "HUB",
                        "referencia": "GT 21-12", "disponible": "2026-12-21", "fecha_plan": "2026-12-21", "camion_plan": 1, "clase": "REPEDIDO", **k}
    filas = [t(1), t(2), t(3, codigo="000124"), t(4, ov="4001", ofc="701"), t(5, ov="4002"),
             t(6, destino="OBRA UNO, S.A.", camion_plan=1, ov="4003", ofc="702", pais="SV", referencia=None, clase="DIRECTA"),
             t(7, camion_plan=101, clase="MUDANZA", referencia=None), t(8, fecha_plan="2026-12-26", cajas=33.3), t(9, fecha_plan="SIN CUPO", camion_plan=None)]
    pid = b.rpc("desp_guardar_plan", p_semana=sem, p_dias=escenarios.dias_de(sem), p_config_id=None, p_parametros={}, p_cupos={}, p_kpis={}, p_filas=filas)
    ver = lambda: b.leer("v_desp_lote", plan_id=f"eq.{pid}", order="fecha.asc,destino.asc,camion.asc,num_fila.asc")
    assert sum(l["tarimas"] for l in ver()) == 8 and all("OV" in l["falta"] for l in ver() if l["itemcode"] == "000124")

    doc = {"referencia": "gt 21-12", "proveedor": "m", "ov": "2001", "ofc": "7001"}
    assert b.rpc("desp_guardar_documentos", p_filas=[doc], p_fuente="armado", p_solo_vacios=True) == 1        # sin volver a correr el motor
    hub = [l for l in ver() if l["id_lote"] == "20261221-HUB-01"]
    assert [(l["ov_gb"], l["itemcode"], l["qty"], l["ofc_destino"], l["tarimas"], l["falta"]) for l in hub] == [
        ("2001", "000123", 80, "7001", 2, []), ("2001", "000124", 40, "7001", 1, []), ("4001", "000123", 40, "701", 1, []),
        ("4002", "000123", 40, None, 1, ["OFC"])]                                  # otra OV no toma prestada la OFC del repedido
    assert hub[0]["peso_bruto"] == 2000 and hub[0]["peso_neto"] == 1900 and hub[0]["pais"] == "GT" and hub[0]["fecha_llegada"] == "2026-12-22"
    ov = {"referencia": "OV 4002", "proveedor": "*", "ov": "4002", "ofc": "702"}
    assert b.rpc("desp_guardar_documentos", p_filas=[ov]) == 1                     # la OFC de una tarima que ya trae su OV
    assert [l["ofc_destino"] for l in ver() if l["ov_gb"] == "4002"] == ["702"]
    assert b.rpc("desp_guardar_documentos", p_filas=[{**ov, "ofc": None}]) == 1
    assert [l["ofc_destino"] for l in ver() if l["ov_gb"] == "4002"] == [None]
    por = {l["id_lote"]: l for l in ver()}
    assert por["20261221-OBRA-UNO-S-A-01"]["falta"] == [] and por["20261221-OBRA-UNO-S-A-01"]["fecha_llegada"] is None
    mud = por["20261221-HUB-M01"]
    assert mud["mudanza"] and mud["falta"] == ["OV", "OFC"]                        # la mudanza también lleva factura
    b.rpc("desp_guardar_documentos", p_filas=[{"referencia": f"MUDANZA {sem} HUB", "proveedor": "M", "ov": "3001", "ofc": "8001"}])
    mud = next(l for l in ver() if l["id_lote"] == "20261221-HUB-M01")
    assert (mud["ov_gb"], mud["ofc_destino"], mud["pais"], mud["falta"]) == ("3001", "8001", "GT", [])
    assert por["20261226-HUB-01"]["fecha_llegada"] == "2026-12-28" and por["20261226-HUB-01"]["falta"] == ["cantidad"]

    assert b.rpc("desp_guardar_documentos", p_filas=[{**doc, "ov": "9"}], p_fuente="otro armado", p_solo_vacios=True) == 0     # no pisa lo que ya había
    with pytest.raises(Exception, match="son n"):
        b.rpc("desp_guardar_documentos", p_filas=[{**doc, "ov": "XX"}])
    with pytest.raises(Exception, match="No tiene permiso"):
        Base(URL_BASE, "local-lector").rpc("desp_guardar_documentos", p_filas=[doc])
    with pytest.raises(Exception, match="permission denied"):
        Base(URL_BASE, "cualquiera").leer("v_desp_lote")
    assert b.leer("desp_config", order="id.desc", limit=1)[0]["parametros"]["plataformas_default"] == 20


def test_la_lista_de_mudanza_va_aparte(local):
    b, _ = local
    sem = "2027-S02"
    t = lambda i, tipo="REPEDIDO": {"tarima_id": i, "codigo": "1", "proveedor": "M", "peso_bruto": 1000, "destino": "HUB", "tipo": tipo, "disponible": "2027-01-11"}
    ids = lambda: {x["tarima_id"]: x["tipo"] for x in b.leer("desp_tarima", semana=f"eq.{sem}")}
    cargar = lambda filas, fuente=None: b.rpc("desp_cargar_tarimas", p_semana=sem, p_filas=filas, p_fuente=fuente)
    cargar([t("A"), t("B")])
    assert cargar([t("B", "MUDANZA"), t("X", "MUDANZA"), t("Y", "MUDANZA")], "MUDANZA") == 2        # B ya está en el repedido: se queda allá
    assert ids() == {"A": "REPEDIDO", "B": "REPEDIDO", "X": "MUDANZA", "Y": "MUDANZA"}
    cargar([t("A"), t("X")])                                                       # «reemplaza todas» no borra la mudanza, y lo normal manda
    assert ids() == {"A": "REPEDIDO", "X": "REPEDIDO", "Y": "MUDANZA"}
    assert cargar([], "MUDANZA") == 0 and ids() == {"A": "REPEDIDO", "X": "REPEDIDO"}
    for filas, fuente in (([], None), ([t("Z")], "MUDANZA")):
        with pytest.raises(Exception):
            cargar(filas, fuente)


def test_apagada_la_mudanza_no_vuelve_a_correr_nada():
    mud = tarimas(5, tipo="MUDANZA")
    for x in mud:
        x["tarima_id"] = "M" + x["tarima_id"]
    assert escenarios.huella(SEM, datos()) == escenarios.huella(SEM, datos(tarimas=tarimas() + mud))
    on = {"parametros": {"plataformas_default": 3, "mudanza_activa": True}}
    assert escenarios.huella(SEM, datos(config=on)) != escenarios.huella(SEM, datos(config=on, tarimas=tarimas() + mud))


def test_enlace_muestra_en_que_va_cada_camion(local):
    import http.client
    import json
    from tools.local.compartir import COLUMNAS, Compartir
    b, t = local
    b.rpc("desp_guardar_armado", p_fecha="2026-12-15", p_transportista="ALFA", p_destino="HUB", p_entrega=False, p_archivo="a",
          p_filas=[{"camion": 1, "tarima_id": "Z1", "codigo": "100009", "cajas": 10, "factura": "70001"}])
    b.rpc("desp_vobo_enviado", p_transportista="ALFA", p_destino="HUB", p_dia="15-12", p_enviado="2026-12-14T10:00:00-06:00", p_asunto="1 ALFA HUB asunto-privado")
    b.rpc("desp_guardar_facturas", p_fecha="2026-12-15", p_transportista="ALFA", p_destino="HUB", p_filas=[
        {"factura": "70001", "camion": 1, "cuadra": "exacto", "tarimas": 1, "cajas": 10, "cp": "CP-PRIVADA", "mn": "MN-PRIVADO", "recibido": "2026-12-14T12:00:00-06:00"}])
    b.rpc("desp_guardar_estatus", p_recibido="2026-12-16T09:00:00-06:00", p_asunto="asunto-privado", p_filas=[
        {"factura": "70001", "estatus": "CARGADO", "ubicacion": "PREDIO", "cabezal": "PLACA-1", "plataforma": "PLACA-2", "carta_porte": "CP-PRIVADA", "transportista": "ALFA"}])
    b.rpc("desp_marcar_factura", p_factura="70001", p_entregado="2026-12-17", p_nota="nota-privada")
    b.rpc("desp_anular_facturas", p_fecha="2026-12-15", p_transportista="ALFA", p_destino="HUB", p_filas=[{"factura": "70000", "correcta": "70001"}],
          p_asunto="asunto-privado", p_recibido="2026-12-15T10:00:00-06:00", p_de="correo-privado@ejemplo.com")
    c = Compartir(str(t / "compartir_etapas.json"), 3092, PUERTO, "127.0.0.1")
    c.prender()

    def pedir(ruta):
        h = http.client.HTTPConnection("127.0.0.1", 3092, timeout=20)
        h.request("GET", "/rest/v1/" + ruta, headers={"Cookie": f"pamex_ver={c.clave}"})
        r = h.getresponse()
        return r.status, r.read().decode("utf-8")
    try:
        tablas = ("desp_vobo", "desp_factura_gb", "v_desp_factura", "v_desp_tarima_salida", "desp_prioridad", "desp_estatus")
        todo = ""
        for x in tablas:
            codigo, txt = pedir(x + "?select=*")
            assert codigo == 200 and all(set(f) <= COLUMNAS[x] for f in json.loads(txt)), x
            todo += txt
        assert not [x for x in ("PLACA", "PRIVAD", "privad", "@") if x in todo]
        vobo = json.loads(pedir("desp_vobo?select=*&fecha=eq.2026-12-15")[1])
        assert len(vobo) == 1 and vobo[0]["enviado_en"]
        pide = "".join(re.search(r"from\('desp_factura_gb'\)\.select\('([\w,]+)' \+ \(window\.PAMEX_INVITADO \? '([\w,]+)'", open(os.path.join(RAIZ, "public", "planificacion_lotes.js"), encoding="utf-8").read()).groups())
        assert "cp" in pide.split(",") and "anulada_por" in pide.split(",")               # lo que pide la pantalla: cp y mn no salen
        gb = json.loads(pedir(f"desp_factura_gb?select={pide}&fecha=eq.2026-12-15&transportista=eq.ALFA&order=factura.asc")[1])
        assert [(x["factura"], x["camion"], x["anulada_por"]) for x in gb] == [("70000", None, "70001"), ("70001", 1, None)] and "cp" not in gb[0]
        f = json.loads(pedir("v_desp_factura?select=*&factura=eq.70001")[1])[0]
        assert f["estado"] == "ENTREGADO" and f["ultimo_estatus"] == "CARGADO"
        assert json.loads(pedir("desp_estatus?select=recibido&order=recibido.desc&limit=1")[1])[0]["recibido"]
        assert pedir("desp_evento?select=*&origen=eq.usuario&order=creado_en.desc&limit=5")[0] == 200
        anul = pedir("desp_evento?select=*&tipo=eq.anulacion&order=creado_en.desc&limit=300")
        assert anul[0] == 200 and json.loads(anul[1]) and "detalle" not in anul[1]
        assert pedir("desp_factura_gb?anulada_de=like.c*")[0] == 400
        # tampoco se adivinan por filtro u orden
        for q in ("v_desp_factura?cabezal=like.PLACA*", "v_desp_factura?order=plataforma.desc", "v_desp_factura?nota=like.n*", "desp_factura_gb?cp=eq.CP-PRIVADA",
                  "desp_vobo?enviado_asunto=like.1*", "desp_vobo?select=*,desp_unidad(*)", "desp_estatus?asunto=like.a*", "desp_estatus?select=filas->0"):
            assert pedir(q)[0] == 400, q
        assert pedir("desp_unidad?select=*") == (200, "[]")
    finally:
        c.apagar()


def test_enlace_de_solo_lectura(local):
    import http.client
    import json
    from tools.local.compartir import Compartir
    b, t = local
    pid = b.rpc("desp_guardar_plan", p_semana="2027-S03", p_dias=escenarios.dias_de("2027-S03"), p_config_id=None, p_parametros={}, p_cupos={}, p_kpis={"plataformas": 3, "costo_total_q": 999, "flete_q": 5},
                p_filas=[{"tarima_id": "Q1", "codigo": "1", "proveedor": "M", "peso_bruto": 1000, "destino": "HUB", "fecha_plan": "2027-01-18", "camion_plan": 1, "clase": "REPEDIDO", "costo_q": 7}],
                p_tarifas=[{"concepto": "flete", "monto": 5}])
    c = Compartir(str(t / "compartir.json"), 3095, PUERTO, "127.0.0.1")
    assert not c.estado()["activo"]                                                # apagado mientras nadie lo prenda
    c.prender()

    def pedir(ruta, clave=None, metodo="GET", cuerpo=None, **cab):
        h = http.client.HTTPConnection("127.0.0.1", 3095, timeout=20)
        h.request(metodo, ruta, cuerpo, {**cab, **({"Cookie": f"pamex_ver={clave}"} if clave else {})})
        r = h.getresponse()
        return r.status, r.read().decode("utf-8"), r
    try:
        k = c.clave
        assert pedir("/planificacion.html")[0] == 403 and pedir("/rest/v1/desp_plan", "otra")[0] == 403 and pedir("/?clave=mala")[0] == 403
        e = pedir(f"/?clave={k}")
        assert e[0] == 303 and "HttpOnly" in e[2].getheader("Set-Cookie") and "clave" not in e[2].getheader("Location")
        assert pedir("/planificacion.html", k)[0] == 200 and "PAMEX_INVITADO" in pedir("/config.js", k)[1]
        assert pedir(f"/rest/v1/desp_plan?select=*&id=eq.{pid}", k)[1] == pedir(f"/rest/v1/desp_plan_tarima?plan_id=eq.{pid}", k)[1] == "[]"          # un borrador no sale
        b.rpc("desp_confirmar_plan", p_plan_id=pid, p_nota="nota-privada")
        assert "Q1" in pedir(f"/rest/v1/desp_plan_tarima?select=datos&plan_id=eq.{pid}", k)[1]
        for mala in ("/dev/local", "/../README.md", "/cargas.js", "/dev/compartir", "/rest/v1/../salud"):
            assert pedir(mala, k)[0] == 404, mala
        plan = json.loads(pedir(f"/rest/v1/desp_plan?select=*&id=eq.{pid}", k)[1])[0]
        assert plan["kpis"] == {"plataformas": 3} and "tarifas" not in plan and "creado_email" not in plan and "nota" not in plan
        assert "costo" not in pedir(f"/rest/v1/desp_plan_tarima?plan_id=eq.{pid}", k)[1]
        assert [pedir("/rest/v1/" + x, k)[1] for x in ("desp_tarifa", "desp_unidad", "desp_lectura", "desp_peso", "desp_tarima", "desp_transportista")] == ["[]"] * 6
        assert set(json.loads(pedir("/rest/v1/desp_evento?select=*&limit=1", k)[1])[0]) == {"id", "tipo", "plan_id", "creado_en"}
        for q in ("select=id,tarifas", "select=x:kpis", "select=kpis->costo_total_q", "order=creado_email.desc", "creado_email=like.a*", "or=(creado_email.eq.x)"):
            assert pedir("/rest/v1/desp_plan?" + q, k)[0] == 400, q
        antes = len(b.leer("desp_plan"))
        for r in ("/rest/v1/rpc/desp_descartar_plan", "/rest/v1/rpc/desp_guardar_config", "/api/planificar"):      # aunque mande la sesión de administrador
            assert pedir(r, k, "POST", json.dumps({"p_plan_id": pid, "p_nota": None}), Authorization="Bearer local-admin")[0] == 403
        assert len(b.leer("desp_plan")) == antes and b.leer("desp_plan", id=f"eq.{pid}")[0]["estado"] == "confirmado"
        assert pedir("/rest/v1/rpc/desp_rol_actual", k, "POST", "{}")[1] == '"lector"'
        c.prender()                                                                # enlace nuevo: el anterior muere
        assert c.clave != k and pedir("/planificacion.html", k)[0] == 403
        otra = Compartir(str(t / "compartir.json"), 3094, PUERTO, "127.0.0.1")       # al reabrir sigue compartido con el mismo enlace
        assert otra.clave == c.clave
        otra.srv.shutdown(); otra.srv.server_close()
    finally:
        c.apagar()
    assert not Compartir(str(t / "compartir.json"), 3095, PUERTO, "127.0.0.1").srv

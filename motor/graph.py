"""Cliente mínimo de Microsoft Graph para LEER un buzón (nunca escribe, mueve, marca ni envía).

Se conecta como aplicación (client credentials). Credenciales en variables de entorno de Vercel:
  GRAPH_TENANT_ID, GRAPH_CLIENT_ID, GRAPH_CLIENT_SECRET, GRAPH_BUZON (dirección del buzón)
El alcance a ese único buzón lo impone Exchange (RBAC for Applications), no este código: ver docs/conexion_graph.md.
"""
from __future__ import annotations

import base64
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request

RAIZ = "https://graph.microsoft.com/v1.0"
VARIABLES = ("GRAPH_TENANT_ID", "GRAPH_CLIENT_ID", "GRAPH_CLIENT_SECRET", "GRAPH_BUZON")
POR_PAGINA = 500                # al buzón de Importaciones llegan unos 250 correos al día
MAX_PAGINAS = 20
MAX_ADJUNTO = 5 * 1024 * 1024


class ErrorGraph(RuntimeError):
    """Error de conexión con Graph; el mensaje es apto para el usuario (sin secretos)."""


def configurado() -> bool:
    return all(os.environ.get(v) for v in VARIABLES)


def _http(req: urllib.request.Request) -> bytes:
    with urllib.request.urlopen(req, timeout=20) as r:
        return r.read()


class Buzon:
    """http: función (Request) -> bytes; se reemplaza en las pruebas."""

    def __init__(self, tenant=None, cliente=None, secreto=None, buzon=None, http=_http):
        e = os.environ
        self.tenant = tenant or e.get("GRAPH_TENANT_ID", "")
        self.cliente = cliente or e.get("GRAPH_CLIENT_ID", "")
        self._secreto = secreto or e.get("GRAPH_CLIENT_SECRET", "")
        self.buzon = buzon or e.get("GRAPH_BUZON", "")
        self._http = http
        self._token = None

    def _pedir(self, req: urllib.request.Request, que: str) -> bytes:
        try:
            return self._http(req)
        except urllib.error.HTTPError as e:
            motivo = {400: "solicitud o credenciales no válidas", 401: "credenciales vencidas o no válidas",
                      403: "la aplicación no tiene permiso sobre el buzón", 404: "no existe el buzón o el correo",
                      429: "Microsoft pidió esperar; intente en unos minutos"}.get(e.code, f"error {e.code}")
            raise ErrorGraph(f"No se pudo {que}: {motivo}.") from None
        except (urllib.error.URLError, TimeoutError):
            raise ErrorGraph(f"No se pudo {que}: Microsoft no respondió.") from None

    def token(self) -> str:
        if self._token is None:
            datos = urllib.parse.urlencode({"client_id": self.cliente, "client_secret": self._secreto,
                                            "scope": "https://graph.microsoft.com/.default",
                                            "grant_type": "client_credentials"}).encode()
            url = f"https://login.microsoftonline.com/{urllib.parse.quote(self.tenant, safe='')}/oauth2/v2.0/token"
            r = json.loads(self._pedir(urllib.request.Request(url, data=datos, method="POST"), "iniciar sesión en Microsoft"))
            self._token = r["access_token"]
        return self._token

    def _get(self, url: str, que: str) -> bytes:
        if not url.startswith(RAIZ + "/"):       # el token nunca sale de Graph (p. ej. por un nextLink alterado)
            raise ErrorGraph("Dirección de Graph no válida.")
        return self._pedir(urllib.request.Request(url, headers={
            "Authorization": f"Bearer {self.token()}", "Accept": "application/json"}), que)

    def _ruta(self, *partes) -> str:
        return f"{RAIZ}/users/" + "/".join(urllib.parse.quote(p, safe="") for p in (self.buzon, *partes))

    def encabezados(self, desde_utc: str, hasta_utc: str | None = None) -> list[dict]:
        """Solo asunto, remitente y fecha de cada correo (sin cuerpo): con eso se decide cuáles abrir."""
        filtro = f"receivedDateTime ge {desde_utc}" + (f" and receivedDateTime lt {hasta_utc}" if hasta_utc else "")
        q = urllib.parse.urlencode({"$filter": filtro, "$orderby": "receivedDateTime desc", "$top": str(POR_PAGINA),
                                    "$select": "id,subject,from,receivedDateTime,hasAttachments,isDraft"})
        url, out = self._ruta("messages") + "?" + q, []
        for _ in range(MAX_PAGINAS):
            r = json.loads(self._get(url, "leer el buzón"))
            out += [{"id": m["id"], "asunto": m.get("subject") or "", "recibido": m["receivedDateTime"],
                     "remitente": (((m.get("from") or {}).get("emailAddress") or {}).get("address") or "").lower(),
                     "adjuntos": bool(m.get("hasAttachments"))}
                    for m in r.get("value", []) if not m.get("isDraft")]
            url = r.get("@odata.nextLink")
            if not url:
                return out
        raise ErrorGraph("Hay demasiados correos en ese rango; busque menos días.")

    def por_asunto(self, palabras: str) -> list[dict]:
        """Los últimos correos con esas palabras en el asunto, con sus destinatarios (sin el cuerpo). Del más nuevo al más viejo."""
        limpio = " AND ".join("subject:" + p for p in re.findall(r"\w+", palabras))
        q = urllib.parse.urlencode({"$search": f'"{limpio}"', "$top": "50", "$select": "id,subject,from,receivedDateTime,toRecipients,ccRecipients,isDraft"})
        dirs = lambda xs: [((x.get("emailAddress") or {}).get("address") or "").strip() for x in xs or []]  # noqa: E731
        return [{"id": m["id"], "asunto": m.get("subject") or "", "recibido": m["receivedDateTime"], "remitente": dirs([m.get("from") or {}])[0].lower(),
                 "para": [d for d in dirs(m.get("toRecipients")) if d], "cc": [d for d in dirs(m.get("ccRecipients")) if d]}
                for m in json.loads(self._get(self._ruta("messages") + "?" + q, "buscar el VOBO anterior")).get("value", []) if not m.get("isDraft")]

    def cuerpo(self, id_: str) -> str:
        """HTML de lo que escribió el remitente en ESTE correo, sin el hilo citado (uniqueBody)."""
        r = json.loads(self._get(self._ruta("messages", id_) + "?$select=uniqueBody", "abrir un correo"))
        return (r.get("uniqueBody") or {}).get("content") or ""

    def completo(self, id_: str) -> dict:
        """El correo con su hilo citado: {receivedDateTime, subject, body}. Lo sabe leer motor/salidas.py."""
        r = json.loads(self._get(self._ruta("messages", id_) + "?$select=receivedDateTime,subject,body", "abrir un correo"))
        return {k: r.get(k) for k in ("receivedDateTime", "subject", "body")}

    def adjuntos(self, id_: str) -> list[dict]:
        """Nombre y tamaño de los archivos adjuntos, sin bajarlos."""
        r = json.loads(self._get(self._ruta("messages", id_, "attachments") + "?$select=id,name,size", "ver los adjuntos"))
        return [{"id": a["id"], "nombre": a.get("name") or "", "tam": a.get("size") or 0} for a in r.get("value", [])
                if (a.get("size") or 0) <= MAX_ADJUNTO and a.get("@odata.type", "#microsoft.graph.fileAttachment").endswith("fileAttachment")]

    def adjunto(self, id_: str, adjunto: str) -> bytes:
        d = json.loads(self._get(self._ruta("messages", id_, "attachments", adjunto), "bajar un adjunto"))
        return base64.b64decode(d.get("contentBytes") or "")

    def excels(self, id_: str) -> list[tuple[str, bytes]]:
        """Adjuntos .xlsx del correo: (nombre, contenido). Ignora imágenes y lo demás."""
        base = self._ruta("messages", id_, "attachments")
        r = json.loads(self._get(base + "?$select=id,name,size,isInline", "ver los adjuntos"))
        out = []
        for a in r.get("value", []):
            if not (a.get("name") or "").lower().endswith(".xlsx") or (a.get("size") or 0) > MAX_ADJUNTO:
                continue
            d = json.loads(self._get(self._ruta("messages", id_, "attachments", a["id"]), "bajar un adjunto"))
            if d.get("contentBytes"):
                out.append((a["name"], base64.b64decode(d["contentBytes"])))
        return out

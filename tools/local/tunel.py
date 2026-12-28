"""Enlace de «Compartir» para quien está fuera de la red: un túnel de Microsoft (Dev Tunnels) hacia el servidor de solo lectura.

Entra únicamente quien inicia sesión con una cuenta de la misma organización que quien comparte. Antes de abrirlo se revisa que el túnel
no tenga acceso anónimo; si no se puede confirmar, no se abre. La sesión la inicia la persona en su navegador: aquí no pasa ninguna clave.
"""
from __future__ import annotations

import ctypes
import glob
import json
import os
import re
import secrets
import shutil
import subprocess
import threading

PERSONAL = "9188040d-6c67-4c5b-b112-36a304b66dad"      # organización que Microsoft les pone a las cuentas personales
SIN_VENTANA = getattr(subprocess, "CREATE_NO_WINDOW", 0)


def buscar_programa() -> list[str] | None:
    f = shutil.which("devtunnel") or next(iter(glob.glob(os.path.join(os.environ.get("LOCALAPPDATA", ""), "Microsoft", "WinGet", "Packages",
                                                                     "Microsoft.devtunnel_*", "devtunnel.exe"))), None)
    return [f] if f else None


def _morir_juntos(p: subprocess.Popen):
    """Windows: si esta ventana se cierra de golpe, el túnel se cierra con ella."""
    if os.name != "nt":
        return None
    from ctypes import wintypes as w
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.CreateJobObjectW.restype = w.HANDLE
    k.CreateJobObjectW.argtypes = [ctypes.c_void_p, w.LPCWSTR]
    k.SetInformationJobObject.argtypes = [w.HANDLE, ctypes.c_int, ctypes.c_void_p, w.DWORD]
    k.AssignProcessToJobObject.argtypes = [w.HANDLE, w.HANDLE]

    class Basico(ctypes.Structure):
        _fields_ = [("a", ctypes.c_int64), ("b", ctypes.c_int64), ("banderas", w.DWORD), ("c", ctypes.c_size_t), ("d", ctypes.c_size_t),
                    ("e", w.DWORD), ("f", ctypes.c_size_t), ("g", w.DWORD), ("h", w.DWORD)]

    class Extendido(ctypes.Structure):
        _fields_ = [("basico", Basico), ("io", ctypes.c_uint64 * 6), ("m", ctypes.c_size_t * 4)]
    i = Extendido()
    i.basico.banderas = 0x2000               # JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    j = k.CreateJobObjectW(None, None)
    if j and k.SetInformationJobObject(j, 9, ctypes.byref(i), ctypes.sizeof(i)):
        k.AssignProcessToJobObject(j, w.HANDLE(int(p._handle)))
    return j                                 # se cierra solo cuando termina este programa


class Tunel:
    def __init__(self, puerto: int, id_: str | None = None, programa: list[str] | None = None):
        self.puerto, self.id = puerto, id_
        self.programa = programa or buscar_programa()
        self.organizacion = None
        self.cuenta, self.error, self.url, self.proc, self.trabajo = None, None, None, None, None
        self.fase = "apagado"                # apagado | sesion | conectando | listo
        self.turno, self.candado = 0, threading.Lock()

    def estado(self) -> dict:
        return {"instalado": bool(self.programa), "cuenta": self.cuenta, "fase": self.fase, "error": self.error}

    def _correr(self, *a, espera=60) -> str:
        r = subprocess.run([*self.programa, *a], capture_output=True, encoding="utf-8", errors="replace", timeout=espera, creationflags=SIN_VENTANA, stdin=subprocess.DEVNULL)
        if r.returncode:
            raise RuntimeError((r.stderr or r.stdout or "").strip()[-300:] or "El túnel no respondió.")
        return r.stdout

    def _json(self, *a) -> dict:
        s = self._correr(*a, "--json")
        return json.loads(s[s.index("{"):])          # la primera vez saluda antes de contestar

    def _limitado(self, *puerto) -> bool:
        """El único permiso debe ser entrar con una cuenta de la organización de quien comparte."""
        r = self._json("access", "list", self.id, *puerto).get("accessControlEntries") or []
        return bool(self.organizacion) and bool(r) and all(
            str(x.get("type")).lower() == "organizations" and x.get("provider") == "microsoft" and x.get("subjects") == [self.organizacion]
            and x.get("scopes") == ["connect"] and not x.get("isDeny") for x in r)

    def ver_cuenta(self) -> str | None:
        self.cuenta = self.organizacion = None
        if self.programa:
            try:
                d = self._json("user", "show")
                if d.get("provider") == "microsoft" and d.get("tenantId"):
                    self.cuenta, self.organizacion = d.get("username") or "su cuenta", d["tenantId"]
            except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired):
                pass
        return self.cuenta

    def _fondo(self, tarea):
        """Una tarea a la vez; si mientras tanto se apagó o se pidió otra cosa, el resultado se descarta."""
        with self.candado:
            self.turno += 1
            t = self.turno

        def correr():
            try:
                tarea(lambda: t == self.turno)
            except (RuntimeError, OSError, ValueError, subprocess.TimeoutExpired) as e:
                if t == self.turno:
                    self._cerrar()
                    self.fase, self.error = "apagado", str(e) or "El túnel no respondió."
        threading.Thread(target=correr, daemon=True).start()

    def iniciar_sesion(self):
        """Abre el inicio de sesión de Microsoft. Windows solo lo muestra si el programa tiene una ventana de verdad (por eso conhost)."""
        self.error, self.fase = None, "sesion"

        def tarea(vigente):
            orden = [*(["conhost.exe"] if os.name == "nt" else []), *self.programa, "user", "login", "--entra"]
            p = subprocess.Popen(orden, creationflags=getattr(subprocess, "CREATE_NEW_CONSOLE", 0))
            try:
                p.wait(timeout=300)
            except subprocess.TimeoutExpired:
                p.kill()
            if not self.ver_cuenta() and vigente():
                raise RuntimeError("No se completó el inicio de sesión. Inténtelo de nuevo.")
            if vigente():
                self.fase = "apagado"
        self._fondo(tarea)

    def prender(self):
        self.apagar()
        self.fase = "conectando"
        self._fondo(self._abrir)

    def _abrir(self, vigente):
        if not self.programa:
            raise RuntimeError("Falta instalar Dev Tunnels de Microsoft.")
        if not self.ver_cuenta():
            raise RuntimeError("Primero inicie sesión con su cuenta de la empresa.")
        if self.organizacion == PERSONAL:
            raise RuntimeError("Use su cuenta de la empresa, no una personal: con una personal no se puede limitar quién entra.")
        if self.id:
            try:
                self._correr("show", self.id, "--json")
            except RuntimeError:             # venció (30 días sin uso) o es de otra cuenta
                self.id = None
        if not self.id:
            nuevo = "plan-" + secrets.token_hex(5)
            self._correr("create", nuevo, "--expiration", "30d")
            self._correr("port", "create", nuevo, "-p", str(self.puerto), "--protocol", "http")
            self._correr("access", "create", nuevo, "--tenant")
            self.id = nuevo
        if not (self._limitado() and self._limitado("-p", str(self.puerto))):
            raise RuntimeError("No se pudo confirmar que el enlace esté limitado a su empresa, así que no se abrió.")
        if not vigente():
            return
        p = subprocess.Popen([*self.programa, "host", self.id], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
                             encoding="utf-8", errors="replace", creationflags=SIN_VENTANA)
        self.proc, self.trabajo = p, _morir_juntos(p)
        if not vigente():                    # lo apagaron mientras arrancaba
            p.terminate()
        ultimas = []
        for linea in p.stdout:
            ultimas = (ultimas + [linea.strip()])[-4:]
            m = re.search(rf"https://[\w-]+-{self.puerto}\.[\w.-]+", linea)
            if m and vigente():
                self.url, self.fase, self.error = m[0].rstrip("."), "listo", None
        p.wait()
        if vigente() and self.proc is p:     # se cayó solo: no lo apagó nadie
            self.proc = self.url = None
            self.fase, self.error = "apagado", "El túnel se cerró: " + (" ".join(x for x in ultimas if x)[-250:] or "sin detalle")

    def _cerrar(self):
        p, self.proc, self.url = self.proc, None, None
        if p and p.poll() is None:
            p.terminate()
            try:
                p.wait(timeout=10)
            except subprocess.TimeoutExpired:
                p.kill()

    def apagar(self):
        with self.candado:
            self.turno += 1
        self._cerrar()
        self.fase, self.error = "apagado", None

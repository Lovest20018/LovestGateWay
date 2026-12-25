"""Local HTTP client shared by gateway management scripts."""
from __future__ import annotations

import ipaddress
import json
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import Request, HTTPRedirectHandler, ProxyHandler, build_opener

MAX_CORE_BYTES = 4 * 1024 * 1024


class ApiError(Exception):
    def __init__(self, status: int, code: str):
        self.status, self.code = status, code


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def core_base_url(env_file=Path('/etc/lovestgw/service.env')):
    from manage_common import ManagementError
    from manage_model import parse_assignments, endpoint
    try:
        raw = env_file.read_bytes() if env_file.exists() else b''
        listen = parse_assignments(raw).get('PPGW_WEB_LISTEN', '0.0.0.0:80')
        endpoint(listen)
        parsed = urlsplit('http://' + listen)
        host = parsed.hostname
        # The core binds a companion loopback listener for specific LAN IPs.
        if not ipaddress.ip_address(host).is_loopback:
            host = '::1' if ':' in host else '127.0.0.1'
        return 'http://' + ('[' + host + ']' if ':' in host else host) + ':' + str(parsed.port)
    except (OSError, ValueError): raise ManagementError('INVALID_CORE_LISTENER') from None


class CoreClient:
    """Only code-owned loopback paths are passed to this client."""
    def __init__(self, token_file: Path, base_url: str | None = None):
        self.token_file, self._base_url = token_file, base_url
        # A host HTTP_PROXY must never receive the core credential.
        self.opener = build_opener(ProxyHandler({}), NoRedirect())

    @property
    def base_url(self):
        return self._base_url or core_base_url()

    def request(self, path: str, body: dict | None = None, timeout: float = 3) -> dict:
        try:
            token = self.token_file.read_text(encoding="ascii").strip()
            if len(token) != 64 or any(c not in "0123456789abcdef" for c in token):
                raise ValueError("invalid core credential")
            req = Request(self.base_url + path,
                          data=None if body is None else json.dumps(body).encode(),
                          headers={"Authorization": "Bearer " + token,
                                   "Content-Type": "application/json"})
            with self.opener.open(req, timeout=timeout) as res:
                raw = res.read(MAX_CORE_BYTES + 1)
                if len(raw) > MAX_CORE_BYTES:
                    raise ApiError(502, "CORE_RESPONSE_TOO_LARGE")
                result = json.loads(raw)
                if not isinstance(result, dict):
                    raise ValueError("core object expected")
                return result
        except ApiError:
            raise
        except (OSError, ValueError, HTTPError, URLError):
            # Never expose a URL, upstream body, exception text or credential.
            raise ApiError(503, "CORE_UNAVAILABLE") from None

"""Minimal async Pterodactyl *client API* wrapper (aiohttp).

Works with Pterodactyl 1.x, 2.x and ptero-js, which all expose /api/client with ptlc_ keys.
"""
from __future__ import annotations

import asyncio
import time
from typing import Any

import aiohttp

POWER_SIGNALS = ("start", "stop", "restart", "kill")


class PteroError(Exception):
    def __init__(self, message: str, status: int = 0, code: str | None = None):
        super().__init__(message)
        self.status = status
        self.code = code


class PteroClient:
    def __init__(self, base_url: str, api_key: str, *, timeout: float = 15, cache_ttl: float = 30):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = aiohttp.ClientTimeout(total=timeout)
        self.cache_ttl = cache_ttl
        self._session: aiohttp.ClientSession | None = None
        self._cache: tuple[float, list[dict]] = (0.0, [])

    async def start(self) -> None:
        self._session = aiohttp.ClientSession(
            timeout=self.timeout,
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Accept": "Application/vnd.pterodactyl.v1+json",
            },
        )

    async def close(self) -> None:
        if self._session:
            await self._session.close()

    async def request(self, method: str, path: str, json: Any = None) -> Any:
        assert self._session, "call start() first"
        try:
            async with self._session.request(method, f"{self.base_url}/api/client{path}", json=json) as res:
                if res.status == 204:
                    return None
                try:
                    data = await res.json(content_type=None)
                except Exception:
                    data = None
                if res.status >= 400:
                    first = ((data or {}).get("errors") or [{}])[0]
                    raise PteroError(first.get("detail") or f"Panel returned HTTP {res.status}.", res.status, first.get("code"))
                return data
        except asyncio.TimeoutError:
            raise PteroError("Could not reach the panel (timed out).", 0, "unreachable") from None
        except aiohttp.ClientError as exc:
            raise PteroError(f"Could not reach the panel ({exc.__class__.__name__}).", 0, "unreachable") from None

    async def list_servers(self, *, force: bool = False) -> list[dict]:
        at, cached = self._cache
        if not force and time.monotonic() - at < self.cache_ttl:
            return cached
        servers: list[dict] = []
        page, total_pages = 1, 1
        while page <= total_pages:
            data = await self.request("GET", f"?page={page}&per_page=50")
            servers.extend(item["attributes"] for item in (data or {}).get("data", []))
            total_pages = ((data or {}).get("meta") or {}).get("pagination", {}).get("total_pages", 1)
            page += 1
        self._cache = (time.monotonic(), servers)
        return servers

    async def resolve_server(self, query: str) -> dict:
        q = query.strip().lower()
        servers = await self.list_servers()
        for key in ("identifier", "uuid", "name"):
            for s in servers:
                if str(s.get(key, "")).lower() == q:
                    return s
        raise PteroError(f'No server matches "{query}".', 404, "not_found")

    async def get_resources(self, server_id: str) -> dict:
        data = await self.request("GET", f"/servers/{server_id}/resources")
        attrs = data["attributes"]
        return {"state": attrs["current_state"], "suspended": attrs.get("is_suspended", False), **attrs["resources"]}

    async def power(self, server_id: str, signal: str) -> None:
        if signal not in POWER_SIGNALS:
            raise PteroError(f'Invalid power signal "{signal}".', 400, "bad_signal")
        await self.request("POST", f"/servers/{server_id}/power", {"signal": signal})

    async def send_command(self, server_id: str, command: str) -> None:
        await self.request("POST", f"/servers/{server_id}/command", {"command": command})

    async def list_backups(self, server_id: str) -> list[dict]:
        data = await self.request("GET", f"/servers/{server_id}/backups")
        return [b["attributes"] for b in (data or {}).get("data", [])]

    async def create_backup(self, server_id: str, name: str | None = None) -> dict:
        data = await self.request("POST", f"/servers/{server_id}/backups", {"name": name} if name else {})
        return data["attributes"]

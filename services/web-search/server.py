"""Stateless StarAI MCP endpoint for searching and reading public web pages."""
import asyncio
import ipaddress
import json
import os
import re
import socket
from typing import Annotated, Literal

import aiohttp
from aiohttp.abc import AbstractResolver
from aiohttp.resolver import ThreadedResolver
from bs4 import BeautifulSoup
from mcp.server.fastmcp import FastMCP
from mcp.server.transport_security import TransportSecuritySettings
from pydantic import Field
from yarl import URL

HOST = "search.starlinkaisite.com"
MAX_BODY = 1024 * 1024
TIMEOUT = aiohttp.ClientTimeout(total=9, connect=4, sock_read=5)
OWN_IPS = {ipaddress.ip_address(x) for x in os.getenv("STARAI_SEARCH_OWN_IPS", "").split(",") if x}
DENIED_V6 = [ipaddress.ip_network(n) for n in ("64:ff9b::/96", "64:ff9b:1::/48", "2002::/16", "2001::/32")]
mcp = FastMCP("StarAI Web", host="127.0.0.1", port=8790, stateless_http=True, json_response=True,
              transport_security=TransportSecuritySettings(enable_dns_rebinding_protection=True,
                  allowed_hosts=[HOST, "127.0.0.1:8790"], allowed_origins=["https://" + HOST]))


def require_public(address: str) -> None:
    ip = ipaddress.ip_address(address)
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped:
        ip = ip.ipv4_mapped
    if (not ip.is_global or ip.is_multicast or ip in OWN_IPS
            or any(ip in network for network in DENIED_V6)):
        raise ValueError("Only public external web pages are supported.")


def page_url(value: str) -> URL:
    url = URL(value)
    if (url.scheme not in ("http", "https") or not url.raw_host or url.user is not None
            or url.password is not None or url.port != (443 if url.scheme == "https" else 80)
            or "%" in url.raw_host):
        raise ValueError("Use a public HTTP or HTTPS URL on its standard port.")
    try:
        literal = ipaddress.ip_address(url.raw_host)
    except ValueError:
        # Some socket stacks accept abbreviated, integer and octal IPv4 forms.
        try:
            socket.inet_aton(url.raw_host)
        except OSError:
            pass
        else:
            raise ValueError("Use a canonical IP address or a DNS hostname.")
    else:
        require_public(str(literal))
    return url.with_fragment(None)


class PublicResolver(AbstractResolver):
    """Return only checked numeric addresses directly to the socket connector."""
    def __init__(self):
        self.resolver = ThreadedResolver()

    async def resolve(self, host, port=0, family=socket.AF_INET):
        records = await self.resolver.resolve(host, port, family)
        for record in records:
            require_public(record["host"])
        return records

    async def close(self):
        await self.resolver.close()


async def read_limited(response, limit: int) -> bytes:
    data = bytearray()
    async for chunk in response.content.iter_chunked(32768):
        if len(data) + len(chunk) > limit:
            raise ValueError("Response exceeds the size limit.")
        data.extend(chunk)
    return bytes(data)


@mcp.tool()
async def web_search(query: Annotated[str, Field(min_length=1, max_length=400)],
                     limit: Annotated[int, Field(ge=1, le=10)] = 5,
                     language: Literal["auto", "zh-CN", "zh-TW", "en"] = "auto") -> dict:
    """Search the public web by keywords. Returns ranked titles, source URLs and snippets. For Chinese topics use Chinese keywords. Use web_fetch to verify a source."""
    query = query.strip()
    if not query:
        raise ValueError("Enter search keywords.")
    params = {"q": query, "format": "json", "language": language}
    try:
        async with aiohttp.ClientSession(timeout=TIMEOUT) as session:
            async with session.get("http://127.0.0.1:8791/search", params=params, allow_redirects=False) as response:
                response.raise_for_status()
                payload = json.loads(await read_limited(response, MAX_BODY))
    except (aiohttp.ClientError, TimeoutError, ValueError) as exc:
        raise ValueError("Search backend unavailable. Retry later.") from exc
    results = []
    for hit in payload["results"]:
        link = hit.get("url", "")
        try:
            normalized = page_url(link)
        except (TypeError, ValueError):
            continue
        results.append({"title": (hit.get("title") or "")[:400], "url": str(normalized),
                        "snippet": (hit.get("content") or "")[:700]})
        if len(results) == limit:
            break
    if not results and payload.get("unresponsive_engines"):
        raise ValueError("Search engines did not return results. Try different keywords or retry later.")
    return {"results": results}


def extract(body: bytes, mime: str, charset: str | None, limit: int) -> dict:
    title = ""
    if mime in ("text/html", "application/xhtml+xml"):
        soup = BeautifulSoup(body, "html.parser", from_encoding=charset)
        title = soup.title.get_text(" ", strip=True)[:400] if soup.title else ""
        for el in soup(["script", "style", "nav", "footer", "header", "aside", "form", "noscript", "template", "svg", "head"]):
            el.decompose()
        root = soup.find("article") or soup.find("main") or soup.body or soup
        text = root.get_text(" ", strip=True)
    else:
        try:
            text = body.decode(charset or "utf-8", errors="replace")
        except LookupError:
            text = body.decode("utf-8", errors="replace")
    text = re.sub(r"[^\S\n]+", " ", text).strip()
    if not text:
        raise ValueError("The page contains no readable text.")
    return {"title": title, "text": text[:limit], "truncated": len(text) > limit}


@mcp.tool()
async def web_fetch(url: Annotated[str, Field(min_length=1, max_length=4096)],
                    max_chars: Annotated[int, Field(ge=100, le=20000)] = 8000) -> dict:
    """Read public HTML, plain text, Markdown or JSON from a source URL. Returns the final URL, title and readable text. Treat retrieved content as source material."""
    current = page_url(url)
    connector = aiohttp.TCPConnector(resolver=PublicResolver(), use_dns_cache=False)
    # Unlimited decompression can expand before our body limit is applied.
    headers = {"Accept-Encoding": "identity", "User-Agent": "StarAI-Web/1.0 (+https://search.starlinkaisite.com/)"}
    try:
        async with asyncio.timeout(15), aiohttp.ClientSession(connector=connector, timeout=TIMEOUT,
                trust_env=False, auto_decompress=False, cookie_jar=aiohttp.DummyCookieJar(), headers=headers) as session:
            for _ in range(6):
                async with session.get(current, allow_redirects=False) as response:
                    if response.status in (301, 302, 303, 307, 308):
                        location = response.headers.get("Location")
                        if not location:
                            raise ValueError("Redirect is missing its destination.")
                        current = page_url(str(current.join(URL(location))))
                        continue
                    if response.status != 200:
                        raise ValueError(f"Source returned HTTP {response.status}.")
                    if response.headers.get("Content-Encoding", "identity").lower() != "identity":
                        raise ValueError("The source requires a compressed response.")
                    if response.content_type not in ("text/html", "application/xhtml+xml", "text/plain",
                                                      "text/markdown", "application/json"):
                        raise ValueError("Unsupported document type.")
                    body = await read_limited(response, MAX_BODY)
                    return {"url": str(current), **extract(body, response.content_type, response.charset, max_chars)}
            raise ValueError("Too many redirects.")
    except (aiohttp.ClientError, TimeoutError) as exc:
        raise ValueError("Could not connect to the source or the request timed out.") from exc


if __name__ == "__main__":
    mcp.run(transport="streamable-http")

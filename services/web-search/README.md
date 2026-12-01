# StarAI Web Search

The bundled desktop plugin connects to the stateless Streamable HTTP MCP endpoint at `https://search.starlinkaisite.com/mcp`. It exposes `web_search(query, limit, language)` for ranked source links and `web_fetch(url, max_chars)` for readable public HTML, plain text, Markdown and JSON. The service is public and rate limited by client IP.

## Deployment

The personal-project host runs the MCP service on loopback port 8790 and SearXNG on loopback port 8791. Place the files in `/opt/starai-search`. Provide a root-readable Compose `.env` with a random `SEARXNG_SECRET`. Install dependencies with `uv sync --frozen --python /usr/bin/python3 --no-dev` using Python 3.12 and start the search backend with `docker compose up -d`. Recreate the container after replacing the bind-mounted settings file.

Install `starai-search.service` in `/etc/systemd/system`, reload systemd and enable the unit. Set `STARAI_SEARCH_OWN_IPS` to all public addresses of the host. Provision the TLS certificate for the hostname using the ACME webroot `/var/www/starai-search-acme` before enabling `nginx.conf`. Run `nginx -t` before reloading Nginx. The desktop sends only tool arguments to this endpoint. A search snippet can be verified by fetching the cited URL.

Run `.venv/bin/python -m unittest test_server` from this directory in a development checkout. The root-owned Compose environment on the server is kept separate from the MCP process.

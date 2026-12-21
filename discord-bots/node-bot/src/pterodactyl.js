/**
 * Minimal Pterodactyl *client API* wrapper (no dependencies, uses Node's built-in fetch).
 * Works with Pterodactyl 1.x, 2.x and ptero-js, which all expose /api/client with ptlc_ keys.
 */

export class PteroError extends Error {
  constructor(message, status, code) {
    super(message);
    this.name = 'PteroError';
    this.status = status;
    this.code = code;
  }
}

export class PteroClient {
  constructor(baseUrl, apiKey, { timeoutMs = 15_000, cacheTtlMs = 30_000 } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.apiKey = apiKey;
    this.timeoutMs = timeoutMs;
    this.cacheTtlMs = cacheTtlMs;
    this._serverCache = { at: 0, data: [] };
  }

  async request(method, path, body) {
    let res;
    try {
      res = await fetch(`${this.baseUrl}/api/client${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          Accept: 'Application/vnd.pterodactyl.v1+json',
          'Content-Type': 'application/json',
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (err) {
      const reason = err.name === 'TimeoutError' ? 'timed out' : err.cause?.code || err.message;
      throw new PteroError(`Could not reach the panel (${reason}).`, 0, 'unreachable');
    }

    if (res.status === 204) return null;

    const text = await res.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      /* non-JSON body */
    }

    if (!res.ok) {
      const first = json?.errors?.[0];
      throw new PteroError(
        first?.detail || `Panel returned HTTP ${res.status}.`,
        res.status,
        first?.code,
      );
    }
    return json;
  }

  /** All servers visible to the API key's account (follows pagination). */
  async listServers({ force = false } = {}) {
    if (!force && Date.now() - this._serverCache.at < this.cacheTtlMs) {
      return this._serverCache.data;
    }
    const servers = [];
    let page = 1;
    let totalPages = 1;
    do {
      const json = await this.request('GET', `?page=${page}&per_page=50`);
      for (const item of json?.data ?? []) servers.push(item.attributes);
      totalPages = json?.meta?.pagination?.total_pages ?? 1;
      page += 1;
    } while (page <= totalPages);

    this._serverCache = { at: Date.now(), data: servers };
    return servers;
  }

  /** Find a server by identifier, uuid, or (case-insensitive) exact name. */
  async resolveServer(query) {
    const q = String(query).trim().toLowerCase();
    const servers = await this.listServers();
    const found =
      servers.find((s) => s.identifier?.toLowerCase() === q) ||
      servers.find((s) => s.uuid?.toLowerCase() === q) ||
      servers.find((s) => s.name?.toLowerCase() === q);
    if (!found) throw new PteroError(`No server matches "${query}".`, 404, 'not_found');
    return found;
  }

  async getResources(id) {
    const json = await this.request('GET', `/servers/${id}/resources`);
    return { state: json.attributes.current_state, suspended: json.attributes.is_suspended, ...json.attributes.resources };
  }

  power(id, signal) {
    if (!['start', 'stop', 'restart', 'kill'].includes(signal)) {
      throw new PteroError(`Invalid power signal "${signal}".`, 400, 'bad_signal');
    }
    return this.request('POST', `/servers/${id}/power`, { signal });
  }

  sendCommand(id, command) {
    return this.request('POST', `/servers/${id}/command`, { command });
  }

  async listBackups(id) {
    const json = await this.request('GET', `/servers/${id}/backups`);
    return (json?.data ?? []).map((b) => b.attributes);
  }

  async createBackup(id, name) {
    const json = await this.request('POST', `/servers/${id}/backups`, name ? { name } : {});
    return json.attributes;
  }
}

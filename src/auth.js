import { createHash, randomBytes } from 'node:crypto';
import { GatewayError } from './errors.js';

/**
 * OAuth token handling for one integration with several Fortnox tenants.
 *
 * - authorization_code mode: access token 3600 s, rotating refresh token.
 *   The refresh token is rotated on every use, so concurrent refreshes would
 *   invalidate each other. A single-flight promise per company guarantees
 *   exactly one refresh in flight.
 * - client_credentials mode: recommended by the Fortnox docs for bots. The
 *   tenant is selected with a TenantId header and there is no refresh token.
 */
export class TokenManager {
  constructor({
    config,
    credentials,
    fetchImpl = globalThis.fetch,
    now = () => Date.now(),
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  }) {
    this.config = config;
    this.credentials = credentials;
    this.fetchImpl = fetchImpl;
    this.now = now;
    this.sleep = sleep;
    this.cache = new Map();
    this.inflight = new Map();
  }

  cachedToken(companyId) {
    return this.cache.get(companyId) ?? null;
  }

  seedToken(companyId, { accessToken, expiresInSeconds = 3600 }) {
    this.cache.set(companyId, {
      accessToken,
      expiresAt: this.now() + expiresInSeconds * 1000,
    });
  }

  async getAccessToken(company) {
    const cached = this.cache.get(company.id);
    if (cached && cached.expiresAt - this.config.tokenSkewMs > this.now()) {
      return cached.accessToken;
    }
    return this.refresh(company);
  }

  refresh(company) {
    const running = this.inflight.get(company.id);
    if (running) return running;

    const promise = this.#doRefresh(company).finally(() => {
      this.inflight.delete(company.id);
    });
    this.inflight.set(company.id, promise);
    return promise;
  }

  async #doRefresh(company) {
    if (company.mode === 'client_credentials') {
      return this.#clientCredentials(company);
    }
    const refreshToken = await this.credentials.getRefreshToken(company.id);
    if (!refreshToken) {
      throw new GatewayError(
        401,
        'TOKEN_EXPIRED',
        `No refresh token for ${company.name}. A Fortnox system administrator must authorize it: ` +
          `open /oauth/authorize/${company.id} in a browser.`,
      );
    }
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    });
    return this.#tokenRequest(company, body);
  }

  async #clientCredentials(company) {
    if (!company.tenantId) {
      throw new GatewayError(
        500,
        'TENANT_ID_MISSING',
        `Company ${company.name} has no tenantId in the config. Read it from /3/companyinformation with an authorized token.`,
      );
    }
    const body = new URLSearchParams({ grant_type: 'client_credentials' });
    return this.#tokenRequest(company, body);
  }

  async exchangeAuthorizationCode(company, code, codeVerifier) {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirectUri,
    });
    if (codeVerifier) body.set('code_verifier', codeVerifier);
    return this.#tokenRequest(company, body);
  }

  get redirectUri() {
    return this.config.fortnox.redirectUri ?? `http://${this.config.host}:${this.config.port}/oauth/callback`;
  }

  buildAuthorizeUrl(company, state) {
    const clientId = this.credentials.getClientId();
    if (!clientId) {
      throw new GatewayError(500, 'CLIENT_ID_MISSING', 'Set FORTNOX_CLIENT_ID or store client_id in the Keychain.');
    }
    const verifier = randomBytes(32).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    const url = new URL(this.config.fortnox.authorizeUrl);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('redirect_uri', this.redirectUri);
    url.searchParams.set('scope', company.scopes ?? this.config.fortnox.scopes);
    url.searchParams.set('state', state);
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('code_challenge', challenge);
    url.searchParams.set('code_challenge_method', 'S256');
    return { url: url.toString(), verifier };
  }

  /**
   * The only request in the whole codebase that is not a GET. OAuth token
   * exchange and refresh are POST by protocol; Fortnox has no other way.
   * test/no-write-methods.test.js enforces that this stays the only one.
   */
  async #tokenRequest(company, body) {
    const clientId = this.credentials.getClientId();
    const clientSecret = this.credentials.getClientSecret();
    if (!clientId || !clientSecret) {
      throw new GatewayError(
        500,
        'CLIENT_CREDENTIALS_MISSING',
        'Set FORTNOX_CLIENT_ID and FORTNOX_CLIENT_SECRET, or store client_id and client_secret in the Keychain.',
      );
    }

    const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
    const headers = {
      Authorization: `Basic ${basic}`,
      'Content-Type': 'application/x-www-form-urlencoded',
      Accept: 'application/json',
    };
    if (company.mode === 'client_credentials') {
      headers.TenantId = String(company.tenantId);
    }

    let response;
    try {
      response = await this.fetchImpl(this.config.fortnox.tokenUrl, {
        method: 'POST',
        headers,
        body: body.toString(),
      });
    } catch (err) {
      throw new GatewayError(502, 'TOKEN_ENDPOINT_UNREACHABLE', `Could not reach the Fortnox token endpoint: ${err.message}`);
    }

    const text = await response.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = {};
    }

    if (!response.ok || !data.access_token) {
      const reason = data.error_description ?? data.error ?? `HTTP ${response.status}`;
      if (data.error === 'invalid_grant' || response.status === 400 || response.status === 401) {
        throw new GatewayError(
          401,
          'TOKEN_EXPIRED',
          `Fortnox rejected the stored grant for ${company.name} (${reason}). ` +
            `A Fortnox system administrator must authorize it again: open /oauth/authorize/${company.id}.`,
        );
      }
      throw new GatewayError(502, 'TOKEN_REQUEST_FAILED', `Fortnox token request failed for ${company.name}: ${reason}`);
    }

    const expiresIn = Number(data.expires_in ?? 3600);
    this.cache.set(company.id, {
      accessToken: data.access_token,
      expiresAt: this.now() + expiresIn * 1000,
    });

    if (data.refresh_token) {
      await this.credentials.setRefreshToken(company.id, data.refresh_token);
    }

    return data.access_token;
  }
}

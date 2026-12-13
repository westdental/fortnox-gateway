import { createHash, timingSafeEqual, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { createAuditLog, countRows } from './audit.js';
import { TokenManager } from './auth.js';
import { resolveEndpoint, filterQuery } from './allowlist.js';
import { findCompany } from './config.js';
import { GatewayError } from './errors.js';
import { apiGet, readBody } from './fortnox.js';
import { SlidingWindowLimiter } from './limiter.js';
import { createCredentialStore } from './secrets.js';

const AUTH_STATE_TTL_MS = 10 * 60 * 1000;

export function createGateway(options) {
  const config = options.config;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const audit = options.audit ?? createAuditLog(options.auditPath ?? config.auditPath);
  const credentials =
    options.credentials ?? createCredentialStore({ secretsDir: config.secretsDir });
  const auth =
    options.tokenManager ?? new TokenManager({ config, credentials, fetchImpl, now, sleep });
  const limiter = new SlidingWindowLimiter({
    limit: config.rateLimit.perMinute,
    windowMs: config.rateLimit.windowMs,
    now,
  });
  const pendingAuthorizations = new Map();

  const server = createServer((req, res) => {
    handleRequest({ req, res, config, auth, limiter, audit, fetchImpl, now, sleep, pendingAuthorizations }).catch(
      (err) => sendError(res, err),
    );
  });

  return { server, config, auth, limiter, audit };
}

async function handleRequest(ctx) {
  const { req, res } = ctx;
  const url = new URL(req.url, `http://${ctx.config.host}:${ctx.config.port}`);
  const pathname = url.pathname;

  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    throw new GatewayError(405, 'METHOD_NOT_ALLOWED', 'This gateway only serves GET requests.');
  }

  if (pathname === '/health') {
    return sendJson(res, 200, {
      ok: true,
      companies: ctx.config.companies.map((company) => ({ id: company.id, name: company.name })),
      bots: ctx.config.bots.length,
    });
  }

  const authorize = /^\/oauth\/authorize\/([^/]+)$/.exec(pathname);
  if (authorize) {
    const company = requireCompany(ctx.config, authorize[1]);
    const state = randomBytes(16).toString('base64url');
    const { url: authorizeUrl, verifier } = ctx.auth.buildAuthorizeUrl(company, state);
    ctx.pendingAuthorizations.set(state, { companyId: company.id, verifier, expiresAt: ctx.now() + AUTH_STATE_TTL_MS });
    res.writeHead(302, { Location: authorizeUrl });
    return res.end();
  }

  if (pathname === '/oauth/callback') {
    return handleOAuthCallback(ctx, url);
  }

  const proxied = /^\/fortnox\/([^/]+)\/(.+)$/.exec(pathname);
  if (proxied) {
    const resource = proxied[2].startsWith('3/') ? `/${proxied[2]}` : `/3/${proxied[2]}`;
    return handleProxy(ctx, url, proxied[1], resource);
  }

  throw new GatewayError(404, 'NOT_FOUND', 'No such route. Try /health or /fortnox/<company>/<resource>.');
}

async function handleProxy(ctx, url, companyId, resourcePath) {
  const { req, res, config, auth, limiter, audit } = ctx;
  const bot = authenticateBot(config, presentedKey(req), companyId);
  const company = requireCompany(config, companyId);

  const endpoint = resolveEndpoint(resourcePath);
  if (!endpoint) {
    throw new GatewayError(
      403,
      'ENDPOINT_NOT_ALLOWED',
      `${resourcePath} is not on the read-only allowlist. This gateway has no write endpoints.`,
    );
  }

  const gate = limiter.tryAcquire(company.id);
  if (!gate.ok) {
    res.setHeader('Retry-After', String(Math.ceil(gate.retryAfterMs / 1000)));
    throw new GatewayError(429, 'LOCAL_RATE_LIMIT', 'Local rate limit reached for this company. Retry shortly.');
  }

  const query = filterQuery(url.searchParams, endpoint.params);
  const target = `${config.fortnox.apiBase}${resourcePath}${query.toString() ? `?${query}` : ''}`;
  const startedAt = ctx.now();

  const response = await apiGet({
    url: target,
    accessToken: await auth.getAccessToken(company),
    tenantId: company.tenantId,
    fetchImpl: ctx.fetchImpl,
    sleep: ctx.sleep,
  });

  const { buffer, contentType, json } = await readBody(response);
  const rows = json ? countRows(json) : null;

  audit.write({
    ts: new Date(startedAt).toISOString(),
    bot: bot.id,
    company: company.id,
    endpoint: endpoint.name,
    path: resourcePath,
    status: response.status,
    rows,
    ms: ctx.now() - startedAt,
  });

  res.statusCode = response.status;
  res.setHeader('Content-Type', contentType);
  res.setHeader('Content-Length', buffer.length);
  const disposition = response.headers.get('content-disposition');
  if (disposition) res.setHeader('Content-Disposition', disposition);
  const retryAfter = response.headers.get('retry-after');
  if (retryAfter) res.setHeader('Retry-After', retryAfter);
  return res.end(buffer);
}

async function handleOAuthCallback(ctx, url) {
  const { res, config, auth, now, pendingAuthorizations } = ctx;
  const state = url.searchParams.get('state') ?? '';
  const code = url.searchParams.get('code') ?? '';
  const error = url.searchParams.get('error');

  const pending = pendingAuthorizations.get(state);
  pendingAuthorizations.delete(state);

  if (error) {
    throw new GatewayError(400, 'AUTHORIZATION_DENIED', `Fortnox returned ${error}. Nothing was stored.`);
  }
  if (!pending || pending.expiresAt < now()) {
    throw new GatewayError(400, 'AUTHORIZATION_STATE_INVALID', 'Unknown or expired authorization state. Start again from /oauth/authorize/<company>.');
  }
  if (!code) {
    throw new GatewayError(400, 'AUTHORIZATION_CODE_MISSING', 'No authorization code in the callback.');
  }

  const company = requireCompany(config, pending.companyId);
  await auth.exchangeAuthorizationCode(company, code, pending.verifier);

  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(
    `<!doctype html><meta charset="utf-8"><title>Fortnox gateway</title>` +
      `<h1>Authorization stored</h1><p>${escapeHtml(company.name)} is connected. Refresh token saved; you can close this tab.</p>`,
  );
}

export function authenticateBot(config, presented, companyId) {
  if (!presented) {
    throw new GatewayError(401, 'UNAUTHENTICATED', 'Send X-Bot-Key or Authorization: Bearer <bot key>.');
  }
  const presentedHash = createHash('sha256').update(presented).digest();
  let matched = null;
  for (const bot of config.bots) {
    const storedHash = Buffer.from(bot.sha256, 'hex');
    if (storedHash.length === presentedHash.length && timingSafeEqual(storedHash, presentedHash)) {
      matched = bot;
    }
  }
  if (!matched) throw new GatewayError(401, 'UNAUTHENTICATED', 'Unknown bot key.');
  if (matched.enabled === false) {
    throw new GatewayError(403, 'BOT_DISABLED', `Bot ${matched.id} is disabled.`);
  }
  if (Array.isArray(matched.companies) && matched.companies.length > 0 && !matched.companies.includes(companyId)) {
    throw new GatewayError(403, 'COMPANY_NOT_ALLOWED', `Bot ${matched.id} may not read ${companyId}.`);
  }
  return matched;
}

function requireCompany(config, id) {
  const company = findCompany(config, id);
  if (!company) throw new GatewayError(404, 'COMPANY_NOT_FOUND', `Unknown company: ${id}`);
  return company;
}

function presentedKey(req) {
  const direct = req.headers['x-bot-key'];
  if (direct) return String(direct);
  const authorization = req.headers.authorization;
  if (authorization?.startsWith('Bearer ')) return authorization.slice('Bearer '.length);
  return null;
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': body.length });
  res.end(body);
}

function sendError(res, err) {
  if (res.headersSent) {
    res.end();
    return;
  }
  const gatewayError =
    err instanceof GatewayError
      ? err
      : new GatewayError(500, 'INTERNAL_ERROR', 'Unexpected gateway error.');
  if (!(err instanceof GatewayError)) {
    console.error('[fortnox-gateway]', err);
  }
  sendJson(res, gatewayError.status, {
    error: { code: gatewayError.code, message: gatewayError.message },
    ...gatewayError.extra,
  });
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[char]);
}

import { readFileSync } from 'node:fs';
import { GatewayError } from './errors.js';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

export function loadConfig(path) {
  let raw;
  try {
    raw = readFileSync(path, 'utf8');
  } catch (err) {
    throw new GatewayError(500, 'CONFIG_MISSING', `Cannot read config file ${path}: ${err.message}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new GatewayError(500, 'CONFIG_INVALID', `Config file ${path} is not valid JSON: ${err.message}`);
  }
  return normalizeConfig(parsed);
}

export function normalizeConfig(input = {}) {
  const fortnox = input.fortnox ?? {};
  const config = {
    host: input.host ?? '127.0.0.1',
    port: Number(input.port ?? 4711),
    rateLimit: {
      perMinute: Number(input.rateLimit?.perMinute ?? 300),
      windowMs: Number(input.rateLimit?.windowMs ?? 60_000),
    },
    fortnox: {
      apiBase: fortnox.apiBase ?? 'https://api.fortnox.se',
      tokenUrl: fortnox.tokenUrl ?? 'https://apps.fortnox.se/oauth-v1/token',
      authorizeUrl: fortnox.authorizeUrl ?? 'https://apps.fortnox.se/oauth-v1/auth',
      scopes:
        fortnox.scopes ??
        'companyinformation supplierinvoice supplier payment bookkeeping connectfile archive',
    },
    companies: Array.isArray(input.companies) ? input.companies : [],
    bots: Array.isArray(input.bots) ? input.bots : [],
    auditPath: input.auditPath ?? 'logs/read-audit.jsonl',
    secretsDir: input.secretsDir ?? '.secrets',
    tokenSkewMs: Number(input.tokenSkewMs ?? 300_000),
  };

  if (!LOOPBACK.has(config.host)) {
    throw new GatewayError(
      500,
      'CONFIG_HOST_NOT_LOOPBACK',
      `Refusing to bind to ${config.host}. The gateway only listens on loopback.`,
    );
  }
  if (!Number.isInteger(config.port) || config.port < 0 || config.port > 65535) {
    throw new GatewayError(500, 'CONFIG_PORT_INVALID', `Invalid port: ${input.port}`);
  }
  if (config.rateLimit.perMinute < 1) {
    throw new GatewayError(500, 'CONFIG_RATE_INVALID', 'rateLimit.perMinute must be at least 1');
  }

  const ids = new Set();
  for (const company of config.companies) {
    if (!company || typeof company.id !== 'string' || !company.id) {
      throw new GatewayError(500, 'CONFIG_COMPANY_INVALID', 'Every company needs a string id');
    }
    if (ids.has(company.id)) {
      throw new GatewayError(500, 'CONFIG_COMPANY_DUPLICATE', `Duplicate company id: ${company.id}`);
    }
    ids.add(company.id);
    if (company.mode && !['authorization_code', 'client_credentials'].includes(company.mode)) {
      throw new GatewayError(
        500,
        'CONFIG_COMPANY_MODE_INVALID',
        `Company ${company.id} has unknown mode ${company.mode}`,
      );
    }
  }

  for (const bot of config.bots) {
    if (!bot || typeof bot.id !== 'string' || !/^[a-f0-9]{64}$/i.test(bot.sha256 ?? '')) {
      throw new GatewayError(
        500,
        'CONFIG_BOT_INVALID',
        'Every bot needs an id and a sha256 hex hash of its key',
      );
    }
  }

  return config;
}

export function findCompany(config, id) {
  return config.companies.find((company) => company.id === id) ?? null;
}

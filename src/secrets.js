import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'node:fs';
import { join } from 'node:path';

const KEYCHAIN_SERVICE = process.env.FORTNOX_GATEWAY_KEYCHAIN_SERVICE ?? 'fortnox-gateway';

function envValue(name) {
  const value = process.env[name];
  return value && value.length > 0 ? value : null;
}

export function keychainGet(account, service = KEYCHAIN_SERVICE) {
  if (process.platform !== 'darwin') return null;
  try {
    const value = execFileSync(
      'security',
      ['find-generic-password', '-s', service, '-a', account, '-w'],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    )
      .toString()
      .trim();
    return value || null;
  } catch {
    return null;
  }
}

export function keychainSet(account, value, service = KEYCHAIN_SERVICE) {
  if (process.platform !== 'darwin') return false;
  try {
    execFileSync(
      'security',
      ['add-generic-password', '-U', '-s', service, '-a', account, '-w', value],
      { stdio: 'ignore' },
    );
    return true;
  } catch {
    return false;
  }
}

/**
 * Secrets come from environment variables or the macOS Keychain. The file
 * fallback exists for non-macOS users of this open source project and is
 * stored with mode 0600 outside git.
 */
export function createCredentialStore({ secretsDir = '.secrets', useKeychain = true } = {}) {
  const filePath = (companyId) => join(secretsDir, `${companyId}.refresh`);

  return {
    getClientId() {
      return envValue('FORTNOX_CLIENT_ID') ?? (useKeychain ? keychainGet('client_id') : null);
    },

    getClientSecret() {
      return envValue('FORTNOX_CLIENT_SECRET') ?? (useKeychain ? keychainGet('client_secret') : null);
    },

    async getRefreshToken(companyId) {
      const env = envValue(`FORTNOX_REFRESH_TOKEN_${companyId.replace(/[^A-Za-z0-9]/g, '_').toUpperCase()}`);
      if (env) return env;
      if (useKeychain) {
        const stored = keychainGet(`${companyId}:refresh_token`);
        if (stored) return stored;
      }
      const path = filePath(companyId);
      if (existsSync(path)) {
        const token = readFileSync(path, 'utf8').trim();
        if (token) return token;
      }
      return null;
    },

    async setRefreshToken(companyId, token) {
      if (useKeychain && keychainSet(`${companyId}:refresh_token`, token)) return;
      mkdirSync(secretsDir, { recursive: true });
      const path = filePath(companyId);
      writeFileSync(path, `${token}\n`, { mode: 0o600 });
      chmodSync(path, 0o600);
    },
  };
}

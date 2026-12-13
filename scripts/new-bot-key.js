#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

const [, , botId, companiesArg] = process.argv;
if (!botId) {
  console.error('Usage: npm run new-bot-key -- <bot-id> [company-id,company-id]');
  console.error('Example: npm run new-bot-key -- invoice-bot wd-clinic,west-estetik');
  process.exit(1);
}

const configPath = process.env.FORTNOX_GATEWAY_CONFIG ?? 'config/default.json';
const config = JSON.parse(readFileSync(configPath, 'utf8'));

const apiKey = `fng_${randomBytes(24).toString('base64url')}`;
const bot = {
  id: botId,
  sha256: createHash('sha256').update(apiKey).digest('hex'),
  enabled: true,
};
if (companiesArg) {
  bot.companies = companiesArg
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}

config.bots = [...(config.bots ?? []).filter((existing) => existing.id !== botId), bot];
writeFileSync(configPath, `${JSON.stringify(config, null, 2)}\n`);

console.log(`Bot id: ${botId}`);
console.log(`Allowed companies: ${bot.companies ? bot.companies.join(', ') : 'all'}`);
console.log('');
console.log('API key (shown once, store it in the bot now):');
console.log(apiKey);
console.log('');
console.log(`Only the sha256 hash was written to ${configPath}.`);

#!/usr/bin/env node
import { createGateway } from './server.js';
import { loadConfig } from './config.js';

const configPath = process.env.FORTNOX_GATEWAY_CONFIG ?? 'config/default.json';
const config = loadConfig(configPath);
if (process.env.FORTNOX_GATEWAY_PORT) {
  config.port = Number(process.env.FORTNOX_GATEWAY_PORT);
}

const { server } = createGateway({ config });

server.listen(config.port, config.host, () => {
  const address = server.address();
  console.log(`fortnox-gateway listening on http://${address.address}:${address.port}`);
  console.log(`companies: ${config.companies.map((company) => company.id).join(', ') || '(none)'}`);
  console.log(`bots: ${config.bots.length} configured`);
  console.log('read-only: GET only, allowlist enforced, every call audited');
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}

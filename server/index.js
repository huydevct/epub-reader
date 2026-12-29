import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { createApp } from './app.js';

const root = fileURLToPath(new URL('..', import.meta.url));
const envFile = path.join(root, '.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const dataDir = path.resolve(root, process.env.DATA_DIR || 'data');
const port = Number(process.env.PORT || 3000);
const host = process.env.HOST || '0.0.0.0';

fs.mkdirSync(dataDir, { recursive: true });
const configFile = path.join(dataDir, 'config.json');
let config;
if (fs.existsSync(configFile)) {
  config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
} else {
  config = { secret: randomBytes(32).toString('hex'), password: randomBytes(5).toString('hex') };
  fs.writeFileSync(configFile, JSON.stringify(config, null, 2), { mode: 0o600 });
}
const password = process.env.PASSWORD || config.password;

createApp({ dataDir, password, secret: config.secret }).listen(port, host, () => {
  console.log(`Trang đọc sách: http://localhost:${port}`);
  // Inside a container these would be Docker's own addresses, useless to other devices.
  if (host === '0.0.0.0' && !fs.existsSync('/.dockerenv')) {
    for (const a of Object.values(os.networkInterfaces()).flat()) {
      if (a.family === 'IPv4' && !a.internal) console.log(`  Thiết bị khác cùng mạng: http://${a.address}:${port}`);
    }
  }
  if (!process.env.PASSWORD) console.log(`Mật khẩu (tự tạo, đổi bằng PASSWORD trong .env): ${password}`);
});

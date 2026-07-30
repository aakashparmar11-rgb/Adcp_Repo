import { spawn, execSync, ChildProcess } from 'child_process';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';
import { setTimeout as sleep } from 'timers/promises';
import { createServer } from 'net';

const ROOT = join(import.meta.dirname || process.cwd(), '..');
const GENERATED_DIR = join(ROOT, 'catalog/generated');
const SELLER_COUNT = parseInt(process.argv[2] || '4', 10);
const BUYER_PORT = parseInt(process.env.BUYER_PORT || '4000', 10);
const DASHBOARD_PORT = parseInt(process.env.DASHBOARD_PORT || '5174', 10);
const processes: ChildProcess[] = [];

async function findFreePort(start: number): Promise<number> {
  for (let port = start; port < start + 100; port++) {
    try {
      await new Promise<void>((resolve, reject) => {
        const s = createServer();
        s.once('error', reject);
        s.listen(port, () => { s.close(() => resolve()); });
      });
      return port;
    } catch {}
  }
  throw new Error('No free ports found');
}

function cleanup() {
  for (const p of processes) {
    if (p.pid) {
      try { process.kill(-p.pid, 'SIGTERM'); } catch {}
      try { p.kill('SIGTERM'); } catch {}
    }
  }
  processes.length = 0;
}

process.on('SIGINT', () => { cleanup(); process.exit(0); });
process.on('SIGTERM', () => { cleanup(); process.exit(0); });
process.on('exit', cleanup);

function run(cmd: string, args: string[], opts: { cwd?: string; env?: Record<string, string>; stdio?: 'pipe' | 'inherit' } = {}): ChildProcess {
  const child = spawn(cmd, args, {
    cwd: opts.cwd || ROOT,
    env: { ...process.env, ...opts.env },
    stdio: opts.stdio || 'pipe',
    detached: false,
  });
  processes.push(child);
  child.on('exit', () => {
    const idx = processes.indexOf(child);
    if (idx !== -1) processes.splice(idx, 1);
  });
  return child;
}

function pipeOutput(prefix: string, child: ChildProcess) {
  child.stdout?.on('data', (data: Buffer) => {
    for (const line of data.toString().trim().split('\n')) {
      if (line.trim()) console.log(`${prefix} ${line}`);
    }
  });
  child.stderr?.on('data', (data: Buffer) => {
    for (const line of data.toString().trim().split('\n')) {
      if (line.trim()) console.log(`${prefix} ${line}`);
    }
  });
}

async function waitForServer(url: string, timeoutMs = 20000): Promise<boolean> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {}
    await sleep(500);
  }
  return false;
}

async function startSeller(entry: { name: string; port: number; catalog_file: string }): Promise<ChildProcess> {
  const child = run('npx', ['tsx', 'seller-agent/src/server.ts'], {
    env: {
      PORT: String(entry.port),
      SELLER_NAME: entry.name,
      CATALOG_FILE: entry.catalog_file,
      BUYER_URL: `http://localhost:${BUYER_PORT}`,
    },
    stdio: 'pipe',
  });
  pipeOutput(`[Seller :${entry.port}]`, child);
  return child;
}

async function main() {
  console.log(`\nADCP Multi-Seller Dev Environment (${SELLER_COUNT} sellers)\n`);

  // Step 1: Generate seller catalogs
  console.log('═══════════════════════════════════════════════════');
  console.log('  Step 1: Generating seller catalogs with Ollama');
  console.log('═══════════════════════════════════════════════════\n');

  try {
    execSync(`npx tsx scripts/generate-sellers.ts ${SELLER_COUNT}`, {
      cwd: ROOT,
      stdio: 'inherit',
      env: process.env,
    });
  } catch {
    console.error('Failed to generate seller catalogs. Is Ollama running?');
    cleanup();
    process.exit(1);
  }

  if (!existsSync(join(GENERATED_DIR, 'manifest.json'))) {
    console.error('manifest.json not found after generation');
    cleanup();
    process.exit(1);
  }

  const manifest = JSON.parse(readFileSync(join(GENERATED_DIR, 'manifest.json'), 'utf-8'));

  // Re-assign to dynamic ports if ports are busy
  console.log('\n  Checking port availability...');
  for (const entry of manifest) {
    const freePort = await findFreePort(entry.port);
    if (freePort !== entry.port) {
      console.log(`  Port ${entry.port} in use → reassigning ${entry.name} to :${freePort}`);
      entry.port = freePort;
    }
  }

  // Step 2: Start all sellers
  console.log('\n═══════════════════════════════════════════════════');
  console.log('  Step 2: Starting seller agents');
  console.log('═══════════════════════════════════════════════════\n');

  for (const entry of manifest) {
    console.log(`  Starting ${entry.name} → :${entry.port}`);
    await startSeller(entry);
  }

  // Wait for all sellers to be ready
  console.log('\n  Waiting for sellers...');
  for (const entry of manifest) {
    const ok = await waitForServer(`http://localhost:${entry.port}/health`);
    if (!ok) {
      console.error(`  Seller :${entry.port} failed to start`);
    } else {
      console.log(`  ${entry.name} (:${entry.port}) ready`);
    }
  }

  // Step 3: Start buyer agent
  console.log('\n═══════════════════════════════════════════════════');
  console.log('  Step 3: Starting buyer agent');
  console.log('═══════════════════════════════════════════════════\n');

  const buyerChild = run('npx', ['tsx', 'buyer-agent/src/server.ts'], {
    env: {
      PORT: String(BUYER_PORT),
      SELLER_URLS: '',
    },
    stdio: 'pipe',
  });
  pipeOutput('[Buyer]', buyerChild);

  const buyerOk = await waitForServer(`http://localhost:${BUYER_PORT}/health`);
  if (!buyerOk) {
    console.error('  Buyer agent failed to start');
    cleanup();
    process.exit(1);
  }
  console.log(`  Buyer agent ready on :${BUYER_PORT}`);

  // Wait for sellers to register
  console.log('\n  Waiting for seller registration...');
  await sleep(2000);

  // Step 4: Seller health monitoring
  const healthCheckers = new Map<number, ReturnType<typeof setInterval>>();
  for (const entry of manifest) {
    const checker = setInterval(async () => {
      const ok = await waitForServer(`http://localhost:${entry.port}/health`, 3000);
      if (!ok) {
        console.log(`  Restarting ${entry.name} (:${entry.port})...`);
        startSeller(entry);
      }
    }, 10000);
    healthCheckers.set(entry.port, checker);
  }

  // Step 5: Start dashboard
  console.log('\n═══════════════════════════════════════════════════');
  console.log('  Step 5: Starting dashboard');
  console.log('═══════════════════════════════════════════════════\n');

  const dashChild = run('npx', ['vite', '--port', String(DASHBOARD_PORT), '--host'], {
    cwd: join(ROOT, 'dashboard'),
    stdio: 'pipe',
  });
  pipeOutput('[Dashboard]', dashChild);

  const dashOk = await waitForServer(`http://localhost:${DASHBOARD_PORT}`);
  if (!dashOk) {
    console.log('  Dashboard may still be starting (Vite uses WebSocket)');
  } else {
    console.log('  Dashboard ready');
  }

  // Summary
  console.log('\n═══════════════════════════════════════════════════');
  console.log('  ADCP Multi-Seller Environment Ready');
  console.log('═══════════════════════════════════════════════════');
  console.log(`  Dashboard:    http://localhost:${DASHBOARD_PORT}`);
  console.log(`  Buyer Agent:  http://localhost:${BUYER_PORT}`);
  for (const entry of manifest) {
    console.log(`  Seller (${entry.name}): http://localhost:${entry.port}`);
  }
  console.log('═══════════════════════════════════════════════════');
  console.log('\nPress Ctrl+C to stop all services.\n');

  await new Promise(() => {});
}

main().catch((err) => {
  console.error(err);
  cleanup();
  process.exit(1);
});

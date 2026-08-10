import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.DATA_DIR = join(tmpdir(), 'adcp-poc-tests', String(process.pid));

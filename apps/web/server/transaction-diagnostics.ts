import { toEventSelector } from 'viem';
import deployment from '../../../deployments/mainnet.json' with { type: 'json' };
import type { DiagnosticFailure, TransactionDiagnostics } from '../src/diagnostics-types.ts';
import { renewedEvent } from '../src/renewed-event.ts';

const contract = deployment.address.toLowerCase();
const renewedTopic = toEventSelector(renewedEvent);
const weth = '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2';
const publicNode = 'https://ethereum-rpc.publicnode.com';
const defaultTraceRpc = 'https://eth.drpc.org';
const hashPattern = /^0x[0-9a-f]{64}$/i;
const addressPattern = /^0x[0-9a-f]{40}$/i;
const quantityPattern = /^0x[0-9a-f]+$/i;
const knownEnsProbes = new Set([
  '0x06fdd07f007adac667177b46ab2eb9a75132cfd5/0x394d8eb4a4fdf599384deab25f31d111d755c398',
  '0x394d8eb4a4fdf599384deab25f31d111d755c398/0x231b0ee14048e9dccd1d247744d114a4eb5e8e63',
]);

type Fields = Record<string, unknown>;

function fields(value: unknown): Fields | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Fields : undefined;
}

function hex(value: unknown, pattern: RegExp) {
  return typeof value === 'string' && pattern.test(value) ? value.toLowerCase() : undefined;
}

function quantity(value: unknown) {
  const encoded = hex(value, quantityPattern);
  return encoded === undefined ? undefined : BigInt(encoded);
}

function index(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

type Frame = {
  path: number[];
  subtraces: number;
  type: string;
  action: Fields;
  error?: string;
};

// Only a complete, block-matched call tree can establish that there were no failures.
function parseTrace(raw: unknown, tx: string, block: string) {
  if (!Array.isArray(raw) || raw.length === 0) return;

  const frames = new Map<string, Frame>();
  for (const item of raw) {
    const entry = fields(item);
    const action = fields(entry?.action);
    const path = entry?.traceAddress;
    if (!entry || !action || !Array.isArray(path) || !path.every(index) || !index(entry.subtraces)
      || typeof entry.type !== 'string' || (entry.error != null && typeof entry.error !== 'string')
      || hex(entry.transactionHash, hashPattern) !== tx || hex(entry.blockHash, hashPattern) !== block) return;
    const key = path.join('.');
    if (frames.has(key)) return;
    frames.set(key, {
      path, subtraces: entry.subtraces, type: entry.type, action,
      error: typeof entry.error === 'string' ? entry.error : undefined,
    });
  }

  if (!frames.has('') || frames.get('')?.error) return;

  const childCounts = new Map<string, number>();
  for (const { path } of frames.values()) {
    if (!path.length) continue;
    const parent = path.slice(0, -1).join('.');
    const frame = frames.get(parent);
    if (!frame || path[path.length - 1] >= frame.subtraces) return;
    childCounts.set(parent, (childCounts.get(parent) ?? 0) + 1);
  }
  if ([...frames].some(([key, frame]) => frame.subtraces !== (childCounts.get(key) ?? 0))) return;
  return frames;
}

export function analyzeTrace(raw: unknown, tx: string, block: string): TransactionDiagnostics {
  const frames = parseTrace(raw, tx, block);
  if (!frames) return { status: 'unavailable' };

  const entries = new Set<string>();
  let confirmedEntry = false;
  for (const [key, { action, path, type, error }] of frames) {
    const from = hex(action.from, addressPattern);
    if (type !== 'call' || action.callType !== 'call' || hex(action.to, addressPattern) !== contract
      || !from || from === weth || action.input !== '0x' || (quantity(action.value) ?? 0n) <= 0n) continue;
    entries.add(key);
    if (!error && path.every((_, depth) => !frames.get(path.slice(0, depth).join('.'))?.error)) {
      confirmedEntry = true;
    }
  }
  if (!confirmedEntry) return { status: 'unavailable' };

  const failures: DiagnosticFailure[] = [];
  let outsideFailures = 0;
  const entryPrefixes = [...entries].map(key => `${key}.`);
  for (const [key, { action, path, error }] of frames) {
    if (!error) continue;
    const inExtend = entries.has('') || entries.has(key) || entryPrefixes.some(prefix => key.startsWith(prefix));
    if (!inExtend) {
      outsideFailures++;
      continue;
    }
    const from = hex(action.from, addressPattern);
    const to = hex(action.to, addressPattern);
    const probe = action.callType === 'staticcall' && action.input === '0x'
      && (action.value == null || quantity(action.value) === 0n) && quantity(action.gas) === 5_000n
      && knownEnsProbes.has(`${from}/${to}`);
    failures.push({ path, kind: probe ? 'ens-probe' : 'other', error: error.slice(0, 120), from, to });
  }
  return { status: 'checked', failures, outsideFailures };
}

async function json(url: string, options?: RequestInit): Promise<unknown> {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(4_000) });
  if (!response.ok) throw new Error('Upstream request failed');
  return response.json();
}

async function rpc(url: string, method: string, tx: string) {
  const payload = fields(await json(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: [tx] }),
  }));
  if (!payload || payload.error || !('result' in payload)) throw new Error('Invalid RPC response');
  return payload.result;
}

function reply(status: number, body: TransactionDiagnostics) {
  const headers = new Headers({
    'Cache-Control': body.status === 'checked' ? 'public, max-age=300' : 'no-store',
  });
  if (body.status === 'checked') headers.set('Vercel-CDN-Cache-Control', 'public, s-maxage=86400');
  if (status === 405) headers.set('Allow', 'GET');
  return Response.json(body, { status, headers });
}

async function diagnose(request: Request) {
  const unavailable = { status: 'unavailable' } as const;
  if (request.method !== 'GET') return reply(405, unavailable);
  const { searchParams } = new URL(request.url);
  const tx = hex(searchParams.get('tx'), hashPattern);
  const block = hex(searchParams.get('block'), hashPattern);
  if (!tx || !block || searchParams.size !== 2) return reply(400, unavailable);

  try {
    const receipt = fields(await rpc(publicNode, 'eth_getTransactionReceipt', tx));
    if (!receipt || hex(receipt.transactionHash, hashPattern) !== tx || hex(receipt.blockHash, hashPattern) !== block
      || !Array.isArray(receipt.logs)) return reply(200, unavailable);
    const hasRenewal = receipt.logs.some(entry => {
      const log = fields(entry);
      return hex(log?.address, addressPattern) === contract
        && Array.isArray(log?.topics) && log.topics[0] === renewedTopic && log.removed !== true;
    });
    if (receipt.status !== '0x1' || !hasRenewal) return reply(404, unavailable);

    const trace = await rpc(process.env.TRACE_RPC_URL || defaultTraceRpc, 'trace_transaction', tx);
    return reply(200, analyzeTrace(trace, tx, block));
  } catch {
    return reply(200, unavailable);
  }
}

export default { fetch: diagnose };

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { toEventSelector } from 'viem';
import deployment from '../../../deployments/mainnet.json' with { type: 'json' };
import { renewedEvent } from '../src/renewed-event.ts';
import diagnostics, { analyzeTrace } from './transaction-diagnostics.ts';

const tx = `0x${'11'.repeat(32)}`;
const block = `0x${'22'.repeat(32)}`;
const payer = `0x${'33'.repeat(20)}`;
const wallet = `0x${'44'.repeat(20)}`;
const contract = deployment.address.toLowerCase();
const direct = { callType: 'call', from: payer, to: contract, value: '0x1', input: '0x' };
const probe = {
  callType: 'staticcall',
  from: '0x06fdd07f007adac667177b46ab2eb9a75132cfd5',
  to: '0x394d8eb4a4fdf599384deab25f31d111d755c398',
  input: '0x',
  value: '0x0',
  gas: '0x1388',
};

function call(traceAddress: number[], subtraces: number, action: typeof direct, error?: string) {
  return { transactionHash: tx, blockHash: block, type: 'call', traceAddress, subtraces, action, error };
}

test('detects a known ENS probe under a successful extension', () => {
  const frames = [call([], 1, direct), call([0], 0, probe, 'Reverted')];
  assert.deepEqual(analyzeTrace(frames, tx, block), {
    status: 'checked',
    failures: [{ kind: 'ens-probe', error: 'Reverted', path: [0], from: probe.from, to: probe.to }],
    outsideFailures: 0,
  });
});

test('separates a failed wallet call from a nested Extend call', () => {
  const frames = [
    call([], 2, { ...direct, to: wallet, input: '0x1234' }),
    call([0], 0, { ...direct, from: wallet }),
    call([1], 0, { ...direct, from: wallet, to: payer }, 'Reverted'),
  ];
  assert.deepEqual(analyzeTrace(frames, tx, block), { status: 'checked', failures: [], outsideFailures: 1 });
});

test('a WETH callback alone does not establish an Extend entry', () => {
  const callback = { ...direct, from: '0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2' };
  assert.deepEqual(analyzeTrace([call([], 0, callback)], tx, block), { status: 'unavailable' });
});

test('incomplete and mismatched traces are unavailable', () => {
  assert.deepEqual(analyzeTrace([call([], 1, direct)], tx, block), { status: 'unavailable' });
  assert.deepEqual(analyzeTrace([call([], 0, direct)], tx, tx), { status: 'unavailable' });
});

test('the handler checks the receipt before reading a trace and caches verified results only', async ({ mock }) => {
  const receipt = {
    transactionHash: tx,
    blockHash: block,
    status: '0x1',
    logs: [{ address: contract, topics: [toEventSelector(renewedEvent)] }],
  };
  const upstream = mock.method(globalThis, 'fetch', async (_url: string, request: RequestInit) => {
    const { method } = JSON.parse(String(request.body));
    if (method === 'eth_getTransactionReceipt') return Response.json({ result: receipt });
    return Response.json({ result: [call([], 0, direct)] });
  });
  const endpoint = `http://localhost/api/transaction-diagnostics?tx=${tx}&block=${block}`;

  const malformed = await diagnostics.fetch(new Request(`${endpoint}&block=${tx}`));
  assert.equal(malformed.status, 400);
  assert.equal(upstream.mock.callCount(), 0);

  const checked = await diagnostics.fetch(new Request(endpoint));
  assert.deepEqual(await checked.json(), { status: 'checked', failures: [], outsideFailures: 0 });
  assert.equal(checked.headers.get('vercel-cdn-cache-control'), 'public, s-maxage=86400');
  assert.equal(upstream.mock.callCount(), 2);

  upstream.mock.mockImplementation(async (_url: string, request: RequestInit) => {
    if (JSON.parse(String(request.body)).method === 'eth_getTransactionReceipt') {
      return Response.json({ result: receipt });
    }
    throw new DOMException('Trace timed out', 'TimeoutError');
  });
  const timeout = await diagnostics.fetch(new Request(endpoint));
  assert.deepEqual(await timeout.json(), { status: 'unavailable' });
  assert.equal(timeout.headers.get('cache-control'), 'no-store');

  upstream.mock.mockImplementation(async () => Response.json({ result: { ...receipt, logs: [] } }));
  const otherTx = await diagnostics.fetch(new Request(endpoint));
  assert.equal(otherTx.status, 404);
  assert.equal(upstream.mock.callCount(), 5);
});

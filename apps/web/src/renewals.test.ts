import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeAbiParameters, encodeEventTopics, parseAbiParameters } from 'viem';
import { renewedEvent } from './renewed-event.ts';
import { compactEther, deployment, readRenewalReceipt, readRenewals } from './renewals.ts';

const payer = `0x${'33'.repeat(20)}` as const;
const renewer = `0x${'44'.repeat(20)}` as const;
const node = `0x${'55'.repeat(32)}` as const;
const timestamp = '2026-12-11T14:07:35.000000Z';
const topics = encodeEventTopics({ abi: [renewedEvent], eventName: 'Renewed', args: { payer, node, renewer } });
const eventData = parseAbiParameters('string, uint256, uint256, uint256, uint256, uint64, uint256');

function log(index: number, block = deployment.deploymentBlock) {
  return {
    address: { hash: deployment.address },
    block_hash: `0x${block.toString(16).padStart(64, '0')}`,
    block_number: block,
    block_timestamp: timestamp,
    transaction_hash: `0x${index.toString(16).padStart(64, '0')}`,
    index,
    topics,
    data: encodeAbiParameters(eventData, [`${index}.eth`, 20n, 12n, 8n, 5n, 86_400n, 1_800_000_000n]),
  };
}

function routescanLog(index: number) {
  const item = log(index);
  const hex = (value: number) => '0x' + value.toString(16);
  return {
    address: item.address.hash,
    blockHash: item.block_hash,
    blockNumber: hex(item.block_number),
    logIndex: hex(item.index),
    timeStamp: hex(Date.parse(timestamp) / 1000),
    transactionHash: item.transaction_hash,
    data: item.data,
    topics: item.topics,
  };
}

test('requests indexed Extend logs and decodes the raw event and timestamp', async ({ mock }) => {
  const fetch = mock.method(globalThis, 'fetch', async (url: URL) => {
    assert.equal(url.origin, 'https://api.routescan.io');
    assert.equal(url.pathname, '/v2/network/mainnet/evm/1/etherscan/api');
    assert.equal(url.searchParams.get('action'), 'getLogs');
    assert.equal(url.searchParams.get('address'), deployment.address);
    assert.equal(url.searchParams.get('topic0'), topics[0]);
    assert.equal(url.searchParams.get('fromBlock'), String(deployment.deploymentBlock));
    return Response.json({
      status: '1',
      result: [routescanLog(1), { ...routescanLog(2), address: payer }, { ...routescanLog(3), topics: [node] }],
    });
  });
  const records = await readRenewals(new AbortController().signal);
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.timestamp, Date.parse(timestamp));
  assert.equal(record.args.name, '1.eth');
  assert.equal(record.args.ethSpent, 12n);
  assert.equal(record.args.ethRefunded, 8n);
  assert.equal(record.args.duration, 86_400n);
});

test('reads the final Routescan page before taking the newest ten', async ({ mock }) => {
  const item = routescanLog(1);
  const fetch = mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.searchParams.get('page') === '1') {
      const result = Array.from({ length: 1000 }, (_, i) => ({ ...item, logIndex: '0x' + i.toString(16) }));
      return Response.json({ status: '1', result });
    }
    assert.equal(url.searchParams.get('page'), '2');
    return Response.json({ status: '1', result: [routescanLog(1000), routescanLog(1001)] });
  });
  const records = await readRenewals(new AbortController().signal);
  assert.deepEqual(records.map(row => row.logIndex), Array.from({ length: 10 }, (_, i) => 1001 - i));
  assert.equal(fetch.mock.callCount(), 2);
});

test('falls back to Blockscout on a network error and follows its cursor', async ({ mock }) => {
  const block = deployment.deploymentBlock;
  const fetch = mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.hostname === 'api.routescan.io') throw new TypeError('Failed to fetch');
    assert.equal(url.origin, 'https://eth.blockscout.com');
    assert.equal(url.pathname, `/api/v2/addresses/${deployment.address}/logs`);
    if (!url.searchParams.has('block_number')) {
      return Response.json({
        items: [log(4, block + 1), log(12), log(11), log(10)],
        next_page_params: { block_number: block, index: 10, items_count: 4 },
      });
    }
    assert.equal(url.searchParams.get('topic'), topics[0]);
    assert.equal(url.searchParams.get('block_number'), String(block));
    assert.equal(url.searchParams.get('index'), '10');
    assert.equal(url.searchParams.get('items_count'), '4');
    return Response.json({
      items: Array.from({ length: 10 }, (_, i) => log(10 - i)),
      next_page_params: { block_number: block, index: 1, items_count: 14 },
    });
  });
  const records = await readRenewals(new AbortController().signal);
  assert.deepEqual(records.map(row => row.args.name), [
    '4.eth', '12.eth', '11.eth', '10.eth', '9.eth', '8.eth', '7.eth', '6.eth', '5.eth', '4.eth',
  ]);
  assert.equal(fetch.mock.callCount(), 3);
});

test('a successful refresh replaces results, while an outage at both indexes rejects', async ({ mock }) => {
  let response = () => Response.json({ status: '1', result: [routescanLog(1)] });
  mock.method(globalThis, 'fetch', async () => response());
  const signal = new AbortController().signal;
  assert.equal((await readRenewals(signal)).length, 1);
  response = () => new Response(null, { status: 429 });
  await assert.rejects(readRenewals(signal), { name: 'AggregateError', message: 'Both extension event indexes failed' });
  response = () => Response.json({ status: '1', result: [] });
  assert.deepEqual(await readRenewals(signal), []);
});

test('cancelling the list request does not start the fallback', async ({ mock }) => {
  const controller = new AbortController();
  const fetch = mock.method(globalThis, 'fetch', async () => {
    controller.abort();
    throw new TypeError('Aborted request');
  });
  await assert.rejects(readRenewals(controller.signal), { name: 'AbortError' });
  assert.equal(fetch.mock.callCount(), 1);
});

test('compact ETH preserves tiny refunds and rounds at four significant digits', () => {
  assert.equal(compactEther(0n), '0');
  assert.deepEqual(compactEther(1n), { zeros: 17, digits: '1' });
  assert.deepEqual(compactEther(999900000000000n), { zeros: 3, digits: '9999' });
  assert.deepEqual(compactEther(9243332211323n), { zeros: 5, digits: '9243' });
  assert.equal(compactEther(999950000000000n), '0.001');
  assert.deepEqual(compactEther(32252014822369n), { zeros: 4, digits: '3225' });
  assert.equal(compactEther(18745911256081714n), '0.01875');
  assert.equal(compactEther(999950000000000000n), '1');
  assert.equal(compactEther(1234567890123456789012345678n), '1.235e9');
});

test('missing RPC receipts fall back to matching successful indexed receipts only', async ({ mock }) => {
  const ref = { transactionHash: node, blockHash: node };
  const result = { ...ref, status: '0x1', gasUsed: '0x10', effectiveGasPrice: '0x20' };
  mock.method(globalThis, 'fetch', async (url: URL | string) =>
    Response.json({ jsonrpc: '2.0', id: 1, result: String(url).includes('api.routescan.io') ? result : null }));
  assert.deepEqual(await readRenewalReceipt(ref), { gasUsed: 16n, effectiveGasPrice: 32n });
  result.status = '0x0';
  await assert.rejects(readRenewalReceipt(ref), /Invalid Routescan receipt/);
  result.status = '0x1';
  await assert.rejects(readRenewalReceipt({ ...ref, blockHash: '0x1234' }), /Invalid Routescan receipt/);
});

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { encodeAbiParameters, encodeEventTopics, parseAbiParameters } from 'viem';
import { renewedEvent } from './renewed-event.ts';
import { deployment, readRenewals } from './renewals.ts';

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

test('requests indexed Extend logs and decodes the raw event and timestamp', async ({ mock }) => {
  const fetch = mock.method(globalThis, 'fetch', async (url: URL) => {
    assert.equal(url.origin, 'https://eth.blockscout.com');
    assert.equal(url.pathname, `/api/v2/addresses/${deployment.address}/logs`);
    assert.equal(url.searchParams.get('topic'), topics[0]);
    return Response.json({
      items: [log(1), { ...log(2), address: { hash: payer } }, { ...log(3), topics: [node] }],
      next_page_params: null,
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

test('follows the cursor once to fill the latest ten unique events', async ({ mock }) => {
  const block = deployment.deploymentBlock;
  const fetch = mock.method(globalThis, 'fetch', async (url: URL) => {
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
  assert.equal(fetch.mock.callCount(), 2);
});

test('a successful refresh replaces index results, while an outage rejects the request', async ({ mock }) => {
  let response = () => Response.json({ items: [log(1)], next_page_params: null });
  mock.method(globalThis, 'fetch', async () => response());
  const signal = new AbortController().signal;
  assert.equal((await readRenewals(signal)).length, 1);
  response = () => new Response(null, { status: 429 });
  await assert.rejects(readRenewals(signal), /HTTP 429/);
  response = () => Response.json({ items: [], next_page_params: null });
  assert.deepEqual(await readRenewals(signal), []);
});

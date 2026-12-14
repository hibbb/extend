import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readRenewalSnapshot, saveRenewalSnapshot } from './renewal-cache.ts';
import { deployment, type Renewal } from './renewals.ts';

const record: Renewal = {
  blockHash: `0x${'11'.repeat(32)}`,
  blockNumber: deployment.deploymentBlock,
  logIndex: 0,
  timestamp: 1_800_000_000_000,
  transactionHash: `0x${'22'.repeat(32)}`,
  args: {
    name: 'extend.eth',
    payer: `0x${'33'.repeat(20)}`,
    renewer: `0x${'44'.repeat(20)}`,
    node: `0x${'55'.repeat(32)}`,
    ethReceived: 19_000_000_000_000_001n,
    ethSpent: 10_000_000_000_000_001n,
    ethRefunded: 9_000_000_000_000_000n,
    usdcPaid: 2_500_000n,
    duration: 86_400n,
    newExpiry: 1_800_000_000n,
  },
};
const savedAt = 1_800_000_100_000;

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => { items.set(key, value); },
    items,
  };
}

test('the snapshot is scoped to the deployment and preserves BigInt precision', () => {
  const storage = memoryStorage();
  assert.equal(readRenewalSnapshot(storage), undefined);
  saveRenewalSnapshot([record], savedAt, storage);
  assert.deepEqual(readRenewalSnapshot(storage), { savedAt, records: [record] });
  const [key, raw] = [...storage.items.entries()][0];
  assert(key.endsWith(`:${deployment.chainId}:${deployment.address.toLowerCase()}`));
  assert.equal(JSON.parse(raw).records[0].args.ethSpent, '10000000000000001');
});

test('a successful empty list replaces a previous snapshot', () => {
  const storage = memoryStorage();
  saveRenewalSnapshot([record], savedAt, storage);
  saveRenewalSnapshot([], savedAt + 1, storage);
  assert.deepEqual(readRenewalSnapshot(storage), { savedAt: savedAt + 1, records: [] });
});

test('corrupt snapshots and blocked storage are ignored', () => {
  const storage = memoryStorage();
  saveRenewalSnapshot([record], savedAt, storage);
  const [key, raw] = [...storage.items.entries()][0];
  storage.setItem(key, '{');
  assert.equal(readRenewalSnapshot(storage), undefined);
  const broken = JSON.parse(raw);
  broken.records[0].args.newExpiry = '9000000000000';
  storage.setItem(key, JSON.stringify(broken));
  assert.equal(readRenewalSnapshot(storage), undefined);
  const blocked = () => { throw new Error('Storage is blocked'); };
  assert.equal(readRenewalSnapshot({ getItem: blocked }), undefined);
  assert.doesNotThrow(() => saveRenewalSnapshot([record], savedAt, { setItem: blocked }));
});

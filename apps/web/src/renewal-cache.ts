import { isAddress, isHash } from 'viem';
import { deployment, limit, type Renewal } from './renewals.ts';

const cacheKey = `extend:renewals:v1:${deployment.chainId}:${deployment.address.toLowerCase()}`;

type RenewalSnapshot = { savedAt: number; records: Renewal[] };
type StoredRenewal = Omit<Renewal, 'args'> & {
  args: { [K in keyof Renewal['args']]: Renewal['args'][K] extends bigint ? string : Renewal['args'][K] };
};

function readAmount(value: string) {
  if (typeof value !== 'string' || !/^\d{1,78}$/.test(value)) throw new Error('Invalid saved renewal amount');
  return BigInt(value);
}

function readRecord(record: StoredRenewal): Renewal {
  const { args, blockHash, blockNumber, logIndex, timestamp, transactionHash } = record;
  if (!isHash(blockHash) || !isHash(transactionHash) || !Number.isSafeInteger(blockNumber)
    || blockNumber < deployment.deploymentBlock || !Number.isSafeInteger(logIndex) || logIndex < 0
    || (timestamp !== undefined && (!Number.isSafeInteger(timestamp) || Math.abs(timestamp) > 8.64e15))
    || typeof args.name !== 'string' || !isAddress(args.payer) || !isAddress(args.renewer) || !isHash(args.node)) {
    throw new Error('Invalid saved renewal');
  }

  const newExpiry = readAmount(args.newExpiry);
  if (newExpiry > 8_640_000_000_000n) throw new Error('Invalid saved renewal expiry');
  return {
    blockHash, blockNumber, logIndex, timestamp, transactionHash,
    args: {
      name: args.name,
      payer: args.payer,
      renewer: args.renewer,
      node: args.node,
      ethReceived: readAmount(args.ethReceived),
      ethSpent: readAmount(args.ethSpent),
      ethRefunded: readAmount(args.ethRefunded),
      usdcPaid: readAmount(args.usdcPaid),
      duration: readAmount(args.duration),
      newExpiry,
    },
  };
}

export function readRenewalSnapshot(storage?: Pick<Storage, 'getItem'>): RenewalSnapshot | undefined {
  try {
    const raw = (storage ?? globalThis.localStorage).getItem(cacheKey);
    if (!raw) return;
    const { savedAt, records } = JSON.parse(raw) as { savedAt: number; records: StoredRenewal[] };
    if (!Number.isSafeInteger(savedAt) || savedAt <= 0 || savedAt > 8.64e15
      || !Array.isArray(records) || records.length > limit) return;
    return { savedAt, records: records.map(readRecord) };
  } catch {
    // Old or unavailable storage must never stop the live query.
    return;
  }
}

export function saveRenewalSnapshot(records: Renewal[], savedAt: number, storage?: Pick<Storage, 'setItem'>) {
  try {
    const encoded = JSON.stringify({ savedAt, records }, (_, value) => typeof value === 'bigint' ? value.toString() : value);
    (storage ?? globalThis.localStorage).setItem(cacheKey, encoded);
  } catch {
    // The live results remain usable when persistence is unavailable.
  }
}

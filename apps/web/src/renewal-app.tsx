import { faArrowRotateRight, faArrowUpRightFromSquare, faChevronDown, faPlane } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, useSyncExternalStore } from 'react';
import { formatEther, formatUnits } from 'viem';
import type { TransactionDiagnostics } from './diagnostics-types';
import { deployment, explorer, limit, readRenewalBlock, readRenewalReceipt, renewalKey, renewalPath, syncRenewals, type Renewal, type RenewalFeed } from './renewals';

const feedKey = ['renewals', deployment.chainId, deployment.address] as const;
const number = new Intl.NumberFormat('en-US');
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const narrowTable = '(max-width: 600px)';
const mediumTable = '(max-width: 900px)';

function watchTableWidth(onChange: () => void) {
  const queries = [window.matchMedia(narrowTable), window.matchMedia(mediumTable)];
  for (const query of queries) query.addEventListener('change', onChange);
  return () => {
    for (const query of queries) query.removeEventListener('change', onChange);
  };
}

function tableColumns() {
  if (window.matchMedia(narrowTable).matches) return 4;
  return window.matchMedia(mediumTable).matches ? 5 : 6;
}

function shortAddress(address: string) {
  return `${address.slice(0, 6)}…${address.slice(-4)}`;
}

function duration(seconds: bigint) {
  const units = [[365n * 86400n, 'y'], [86400n, 'd'], [3600n, 'h'], [60n, 'm'], [1n, 's']] as const;
  const parts: string[] = [];
  for (const [scale, symbol] of units) {
    const count = seconds / scale;
    if (count > 0n) parts.push(`${count}${symbol}`);
    seconds %= scale;
  }
  return parts.join(' ') || '0s';
}

function compactEther(wei: bigint) {
  const exact = formatEther(wei);
  const [whole, fraction = ''] = exact.split('.');
  const shown = fraction.slice(0, 8).replace(/0+$/, '');
  if (wei > 0n && whole === '0' && !shown) return exact;
  return shown ? `${whole}.${shown}` : whole;
}

async function readDiagnostics(tx: string, block: string, signal: AbortSignal): Promise<TransactionDiagnostics> {
  const query = new URLSearchParams({ tx, block });
  const response = await fetch(`/api/transaction-diagnostics?${query}`, { signal });
  if (!response.ok) return { status: 'unavailable' };
  const result = await response.json() as TransactionDiagnostics;
  return result?.status === 'checked' && Array.isArray(result.failures) ? result : { status: 'unavailable' };
}

function InternalCalls({ result, pending }: { result?: TransactionDiagnostics; pending: boolean }) {
  const hasFailures = result?.status === 'checked' && result.failures.length > 0;
  return (
    <div className={hasFailures ? 'internal-calls internal-calls-warning' : 'internal-calls'}>
      <p>
        <strong>Internal calls</strong>{' · '}
        {pending ? 'Checking…' : result?.status !== 'checked' ? 'Trace unavailable'
          : hasFailures ? 'Extension succeeded with internal call failures'
            : 'No internal call failures in the Extend call'}
      </p>
      {hasFailures && (
        <ul>
          {result.failures.map(({ path, kind, error, from, to }) => (
            <li key={path.join('.')}>
              {kind === 'ens-probe' ? 'ENS compatibility probe' : 'Failed call'}
              {' · '}{error}
              {from && to && <> · <span title={from}>{shortAddress(from)}</span> → <span title={to}>{shortAddress(to)}</span></>}
              {path.length > 0 && <> · <code>[{path.join(', ')}]</code></>}
            </li>
          ))}
        </ul>
      )}
      {result?.status === 'checked' && result.outsideFailures > 0 && (
        <p>{result.outsideFailures} failed {result.outsideFailures === 1 ? 'call' : 'calls'} outside Extend</p>
      )}
    </div>
  );
}

function RenewalRow({ log, columnCount, expanded, onToggle }: {
  log: Renewal;
  columnCount: number;
  expanded: boolean;
  onToggle: () => void;
}) {
  const detailId = useId();
  const { args, blockNumber, transactionHash } = log;
  const block = useQuery({
    queryKey: ['block', deployment.chainId, log.blockHash],
    queryFn: () => readRenewalBlock(log.blockHash),
    staleTime: Infinity,
  });
  const receipt = useQuery({
    queryKey: ['receipt', deployment.chainId, transactionHash],
    queryFn: () => readRenewalReceipt(transactionHash),
    enabled: expanded,
    staleTime: Infinity,
  });
  const diagnostics = useQuery({
    queryKey: ['transaction-diagnostics', deployment.chainId, deployment.address, transactionHash, log.blockHash],
    queryFn: ({ signal }) => readDiagnostics(transactionHash, log.blockHash, signal),
    retry: false,
    staleTime: query => query.state.data?.status === 'checked' ? Infinity : 60_000,
    refetchInterval: query => query.state.data?.status === 'checked' ? false : 120_000,
  });
  const hasInternalFailures = diagnostics.data?.status === 'checked' && diagnostics.data.failures.length > 0;
  const timestamp = block.data ? new Date(Number(block.data.timestamp) * 1000) : undefined;
  const expiry = new Date(Number(args.newExpiry) * 1000);
  const transactionUrl = `${explorer}/tx/${transactionHash}`;

  return (
    <>
      <tr className="renewal-row">
        <th scope="row">
          <a className="renewal-name" href={transactionUrl} target="_blank" rel="noreferrer">
            {args.name}
            {hasInternalFailures && (
              <span className="trace-warning" title="Extension succeeded with internal call failures">
                <svg viewBox="0 0 16 16" width="1em" height="1em" fill="none" aria-hidden="true">
                  <circle cx="8" cy="8" r="6.75" stroke="currentColor" strokeWidth="1.5" />
                  <path d="M8 4.5v4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                  <circle cx="8" cy="11.25" r=".85" fill="currentColor" />
                </svg>
                <span className="visually-hidden"> extension succeeded with internal call failures</span>
              </span>
            )}
            <FontAwesomeIcon icon={faArrowUpRightFromSquare} aria-hidden="true" />
            <span className="visually-hidden"> transaction on Etherscan</span>
          </a>
          <span className="renewal-time">
            {timestamp ? <time dateTime={timestamp.toISOString()}>{date.format(timestamp)} · {time.format(timestamp)} UTC</time> : `Block ${number.format(blockNumber)}`}
          </span>
        </th>
        <td className="duration-cell">{duration(args.duration)}</td>
        <td className="expiry-cell"><time dateTime={expiry.toISOString()}>{date.format(expiry)}</time></td>
        <td className="amount-cell" title={`${formatEther(args.ethSpent)} ETH`}>{compactEther(args.ethSpent)}</td>
        <td className="amount-cell refund-cell" title={`${formatEther(args.ethRefunded)} ETH`}>{compactEther(args.ethRefunded)}</td>
        <td className="row-actions">
          <button
            type="button"
            className="details-button"
            aria-label={`${expanded ? 'Hide' : 'Show'} details for ${args.name}`}
            aria-expanded={expanded}
            aria-controls={expanded ? detailId : undefined}
            onClick={onToggle}
          >
            <FontAwesomeIcon icon={faChevronDown} aria-hidden="true" />
          </button>
        </td>
      </tr>
      {expanded && (
        <tr className="details-row">
          <td colSpan={columnCount}>
            <div id={detailId}>
              <dl className="details-grid">
                <div><dt>Payer</dt><dd><a href={`${explorer}/address/${args.payer}`} target="_blank" rel="noreferrer" title={args.payer}>{shortAddress(args.payer)}</a></dd></div>
                <div><dt>ENS route</dt><dd>{renewalPath(args.renewer)}</dd></div>
                <div><dt>Time added</dt><dd>{number.format(args.duration)} s</dd></div>
                <div><dt>New expiry</dt><dd><time dateTime={expiry.toISOString()}>{date.format(expiry)} · {time.format(expiry)} UTC</time></dd></div>
                <div><dt>ETH sent</dt><dd>{formatEther(args.ethReceived)}</dd></div>
                <div><dt>ETH spent</dt><dd>{formatEther(args.ethSpent)}</dd></div>
                <div><dt>ETH refunded</dt><dd>{formatEther(args.ethRefunded)}</dd></div>
                <div><dt>ENS rent</dt><dd>{formatUnits(args.usdcPaid, 6)} USDC</dd></div>
                <div><dt>Gas used</dt><dd>{receipt.data ? number.format(receipt.data.gasUsed) : receipt.isError ? 'Unavailable' : 'Loading…'}</dd></div>
                <div><dt>Network fee (ETH)</dt><dd>{receipt.data ? formatEther(receipt.data.gasUsed * receipt.data.effectiveGasPrice) : receipt.isError ? 'Unavailable' : 'Loading…'}</dd></div>
              </dl>
              <InternalCalls result={diagnostics.data} pending={diagnostics.isPending} />
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

export function RenewalApp() {
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const columnCount = useSyncExternalStore(watchTableWidth, tableColumns);
  const queryClient = useQueryClient();
  const feed = useQuery({
    queryKey: feedKey,
    queryFn: ({ signal }) => syncRenewals(queryClient.getQueryData<RenewalFeed>(feedKey), signal),
    staleTime: 15_000,
    refetchInterval: query => query.state.data?.backfilling ? 4000 : 30_000,
    refetchIntervalInBackground: false,
  });
  const records = feed.data?.records ?? [];

  return (
    <div className="site">
      <header className="site-header">
        <div className="frame header-inner">
          <a className="brand" href="./" aria-label="extend.eth name extensions">
            <span className="brand-icon"><FontAwesomeIcon icon={faPlane} aria-hidden="true" /></span>
            extend<span className="brand-domain">.eth</span>
          </a>
          <div className="header-links">
            <span className="network">Ethereum mainnet</span>
            <a href={`${explorer}/address/${deployment.address}`} target="_blank" rel="noreferrer">
              Contract <FontAwesomeIcon icon={faArrowUpRightFromSquare} aria-hidden="true" />
            </a>
          </div>
        </div>
      </header>

      <main className="frame">
        <section className="activity" aria-labelledby="page-title">
          <div className="activity-header">
            <div>
              <h1 id="page-title">Name extensions</h1>
              <p>{feed.data ? `${records.length} confirmed ${records.length === 1 ? 'extension' : 'extensions'}` : `Latest ${limit} confirmed extensions`}</p>
            </div>
            <div className="sync">
              {feed.data && <span>Synced through <a href={`${explorer}/block/${feed.data.syncedThrough}`} target="_blank" rel="noreferrer">#{number.format(feed.data.syncedThrough)}</a></span>}
              <button className="refresh-button" type="button" disabled={feed.isFetching} onClick={() => void feed.refetch()}>
                <FontAwesomeIcon icon={faArrowRotateRight} spin={feed.isFetching} aria-hidden="true" />
                <span>Refresh</span>
              </button>
            </div>
          </div>

          {(feed.isError || feed.data?.backfilling) && (
            <p className="notice" role="status">
              {feed.isError
                ? records.length ? 'Sync delayed. Showing the last loaded records.' : 'Could not load extensions. Try refreshing.'
                : 'Loading more extension records…'}
            </p>
          )}

          {records.length > 0 ? (
            <table className="renewal-table">
              <caption className="visually-hidden">Confirmed extensions of ENS name registrations, newest first</caption>
              <thead>
                <tr>
                  <th scope="col">Name</th>
                  <th scope="col" className="duration-cell">Time added</th>
                  <th scope="col" className="expiry-cell">New expiry</th>
                  <th scope="col" className="amount-cell">Spent (ETH)</th>
                  <th scope="col" className="amount-cell refund-cell">Refund (ETH)</th>
                  <th scope="col"><span className="visually-hidden">Details</span></th>
                </tr>
              </thead>
              <tbody>
                {records.map(log => {
                  const key = renewalKey(log);
                  return (
                    <RenewalRow
                      key={key}
                      log={log}
                      columnCount={columnCount}
                      expanded={expandedKey === key}
                      onToggle={() => setExpandedKey(current => current === key ? null : key)}
                    />
                  );
                })}
              </tbody>
            </table>
          ) : !feed.isError && !feed.data?.backfilling && (
            <p className="empty" role="status">{feed.isPending ? 'Reading confirmed extensions…' : 'No confirmed extensions yet.'}</p>
          )}
        </section>
        <p className="fee-note">ETH spent excludes network fees. Times are shown in UTC.</p>
      </main>
    </div>
  );
}

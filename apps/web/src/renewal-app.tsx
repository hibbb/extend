import { faGithub } from '@fortawesome/free-brands-svg-icons';
import { faClock, faComments } from '@fortawesome/free-regular-svg-icons';
import { faArrowRotateRight, faArrowUpRightFromSquare, faChevronDown, faForward } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import { formatEther, formatUnits } from 'viem';
import type { TransactionDiagnostics } from './diagnostics-types';
import { readRenewalSnapshot, saveRenewalSnapshot } from './renewal-cache';
import { compactEther, deployment, explorer, readRenewalReceipt, readRenewals, renewalKey, renewalPath, type Renewal } from './renewals';

declare const __EXTEND_BUILD_TIME__: string;

const feedKey = ['renewals', deployment.chainId, deployment.address] as const;
const number = new Intl.NumberFormat('en-US');
const date = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const deploymentTimeFormat = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC',
});
const contractDeployedTime = deploymentTimeFormat.format(new Date(deployment.deploymentTimestamp));
const pageDeployedTime = deploymentTimeFormat.format(new Date(__EXTEND_BUILD_TIME__));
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

function EtherAmount({ wei }: { wei: bigint }) {
  const amount = compactEther(wei);
  if (typeof amount === 'string') return amount;
  return (
    <>
      <span aria-hidden="true">0.0<sub>{amount.zeros}</sub>{amount.digits}</span>
      <span className="visually-hidden">{formatEther(wei)} ETH</span>
    </>
  );
}

function DeploymentTimes() {
  const tooltipId = useId();
  const info = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false);
    }
    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !info.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('keydown', dismissOnEscape);
    document.addEventListener('pointerdown', dismissOutside);
    return () => {
      document.removeEventListener('keydown', dismissOnEscape);
      document.removeEventListener('pointerdown', dismissOutside);
    };
  }, [open]);

  return (
    <div className="deployment-info" ref={info} onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button
        type="button"
        className="deployment-button"
        aria-label="Deployment times"
        aria-describedby={tooltipId}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onClick={() => setOpen(true)}
      >
        <FontAwesomeIcon icon={faClock} aria-hidden="true" />
      </button>
      <div id={tooltipId} className="deployment-tooltip" role="tooltip" hidden={!open}>
        <dl>
          <dt>Contract deployed</dt>
          <dd><time dateTime={deployment.deploymentTimestamp}>{contractDeployedTime}</time> UTC</dd>
          <dt>Page deployed</dt>
          <dd><time dateTime={__EXTEND_BUILD_TIME__}>{pageDeployedTime}</time> UTC</dd>
        </dl>
      </div>
    </div>
  );
}

async function readDiagnostics(tx: string, block: string, signal: AbortSignal): Promise<TransactionDiagnostics> {
  const query = new URLSearchParams({ tx, block });
  const response = await fetch(`/api/transaction-diagnostics?${query}`, { signal });
  if (!response.ok) return { status: 'unavailable' };
  const result = await response.json() as TransactionDiagnostics;
  return result?.status === 'checked' && Array.isArray(result.failures) ? result : { status: 'unavailable' };
}

function InternalCalls({ failures, outsideFailures }: Extract<TransactionDiagnostics, { status: 'checked' }>) {
  return (
    <div className="internal-calls">
      <p><strong>Internal calls</strong> · Extension succeeded with internal call failures</p>
      <ul>
        {failures.map(({ path, kind, error, from, to }) => (
          <li key={path.join('.')}>
            {kind === 'ens-probe' ? 'ENS compatibility probe' : 'Failed call'}
            {' · '}{error}
            {from && to && <> · <span title={from}>{shortAddress(from)}</span> → <span title={to}>{shortAddress(to)}</span></>}
            {path.length > 0 && <> · <code>[{path.join(', ')}]</code></>}
          </li>
        ))}
      </ul>
      {outsideFailures > 0 && (
        <p>{outsideFailures} failed {outsideFailures === 1 ? 'call' : 'calls'} outside Extend</p>
      )}
    </div>
  );
}

function RenewalRow({ log, columnCount, expanded, showSaved, onToggle }: {
  log: Renewal;
  columnCount: number;
  expanded: boolean;
  showSaved: boolean;
  onToggle: () => void;
}) {
  const detailId = useId();
  const { args, blockNumber, transactionHash } = log;
  const receipt = useQuery({
    queryKey: ['receipt', deployment.chainId, transactionHash, log.blockHash],
    queryFn: () => readRenewalReceipt(log),
    enabled: expanded && !showSaved,
    staleTime: Infinity,
  });
  const diagnostics = useQuery({
    queryKey: ['transaction-diagnostics', deployment.chainId, deployment.address, transactionHash, log.blockHash],
    queryFn: ({ signal }) => readDiagnostics(transactionHash, log.blockHash, signal),
    enabled: !showSaved,
    retry: false,
    staleTime: query => query.state.data?.status === 'checked' ? Infinity : 60_000,
    refetchInterval: query => query.state.data?.status === 'checked' ? false : 120_000,
  });
  const failedCalls = !showSaved && diagnostics.data?.status === 'checked' && diagnostics.data.failures.length > 0
    ? diagnostics.data : undefined;
  const timestamp = log.timestamp === undefined ? undefined : new Date(log.timestamp);
  const expiry = new Date(Number(args.newExpiry) * 1000);
  const transactionUrl = `${explorer}/tx/${transactionHash}`;

  return (
    <>
      <tr className="renewal-row">
        <th scope="row">
          <a className="renewal-name" href={transactionUrl} target="_blank" rel="noreferrer">
            {args.name}
            {failedCalls && (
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
        <td className="amount-cell" title={`${formatEther(args.ethSpent)} ETH`}><EtherAmount wei={args.ethSpent} /></td>
        <td className="amount-cell refund-cell" title={`${formatEther(args.ethRefunded)} ETH`}><EtherAmount wei={args.ethRefunded} /></td>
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
                {!showSaved && (
                  <>
                    <div><dt>Gas used</dt><dd>{receipt.data ? number.format(receipt.data.gasUsed) : receipt.isError ? 'Unavailable' : 'Loading…'}</dd></div>
                    <div><dt>Network fee (ETH)</dt><dd>{receipt.data ? formatEther(receipt.data.gasUsed * receipt.data.effectiveGasPrice) : receipt.isError ? 'Unavailable' : 'Loading…'}</dd></div>
                  </>
                )}
              </dl>
              {failedCalls && <InternalCalls {...failedCalls} />}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}

export function RenewalApp() {
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [snapshot] = useState(readRenewalSnapshot);
  const columnCount = useSyncExternalStore(watchTableWidth, tableColumns);
  const feed = useQuery({
    queryKey: feedKey,
    queryFn: ({ signal }) => readRenewals(signal),
    staleTime: 15_000,
    refetchInterval: 30_000,
    refetchIntervalInBackground: false,
  });
  const { data, dataUpdatedAt } = feed;
  useEffect(() => {
    if (data !== undefined) saveRenewalSnapshot(data, dataUpdatedAt);
  }, [data, dataUpdatedAt]);

  const saved = data === undefined && snapshot?.records.length ? snapshot : undefined;
  const records = data ?? saved?.records ?? [];

  return (
    <div className="site">
      <header className="site-header">
        <div className="frame header-inner">
          <a className="brand" href="./" aria-label="extend.eth name extensions">
            <span className="brand-icon"><FontAwesomeIcon icon={faForward} aria-hidden="true" /></span>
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
        <section className="intro" aria-labelledby="intro-title">
          <h1 id="intro-title">Extend your .eth name with one ETH transfer</h1>
          <p>
            Send ETH to <strong>extend.eth</strong> to renew your wallet’s primary .eth name for up to six years.
            {' '}Only second-level names qualify. Any unused ETH comes back in the same transaction.
          </p>
          <nav className="intro-links" aria-label="Project resources">
            <a href="https://github.com/hibbb/extend" target="_blank" rel="noreferrer">
              <FontAwesomeIcon icon={faGithub} aria-hidden="true" /> GitHub
            </a>
            <a href="https://discuss.ens.domains/t/renew-your-eth-name-with-one-eth-transfer/22579" target="_blank" rel="noreferrer">
              <FontAwesomeIcon icon={faComments} aria-hidden="true" /> ENS Forum
            </a>
          </nav>
        </section>
        <section className="activity" aria-labelledby="page-title">
          <div className="activity-header">
            <h2 id="page-title">Recent extensions</h2>
            <button className="refresh-button" type="button" disabled={feed.isFetching} onClick={() => void feed.refetch()}>
              <FontAwesomeIcon icon={faArrowRotateRight} spin={feed.isFetching} aria-hidden="true" />
              <span>Refresh</span>
            </button>
          </div>

          {saved ? (
            <p className="notice" role="status">
              {feed.isError ? 'Could not refresh. ' : feed.isPaused ? 'Waiting for a connection. ' : 'Refreshing… '}
              Showing extensions saved on {deploymentTimeFormat.format(saved.savedAt)} UTC.
            </p>
          ) : feed.isError && (
            <p className="notice" role="status">
              {records.length ? 'Could not refresh. Showing the last loaded records.' : 'Could not load extensions. Try refreshing.'}
            </p>
          )}

          {records.length > 0 ? (
            <table className="renewal-table">
              <caption className="visually-hidden">On-chain extensions of ENS name registrations, newest first</caption>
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
              <tbody className={saved ? 'saved-renewals' : undefined}>
                {records.map(log => {
                  const key = renewalKey(log);
                  return (
                    <RenewalRow
                      key={key}
                      log={log}
                      columnCount={columnCount}
                      expanded={expandedKey === key}
                      showSaved={saved !== undefined}
                      onToggle={() => setExpandedKey(current => current === key ? null : key)}
                    />
                  );
                })}
              </tbody>
            </table>
          ) : !feed.isError && (
            <p className="empty" role="status">{feed.isPending ? 'Loading extensions…' : 'No extensions found yet.'}</p>
          )}
        </section>
        <footer className="page-footer">
          <p>Amounts are rounded. Subscripts count leading decimal zeros. Expand for exact values. ETH spent excludes network fees. Times are shown in UTC.</p>
          <DeploymentTimes />
        </footer>
      </main>
    </div>
  );
}

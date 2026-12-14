# Extend renewal activity

The browser queries the Routescan event index for up to 10 recent `Renewed` logs from the contract in [the mainnet deployment manifest](../../deployments/mainnet.json). If Routescan is unavailable, it tries Blockscout. The browser decodes the log data with the deployed contract's ABI and uses the indexed block timestamps. Each successful refresh replaces the list with the index's current results. If both indexes fail, the dashboard keeps the last records loaded in the current tab. Newly mined extensions appear after the active provider has indexed them.

The browser saves the last successful list per chain and contract in local storage. On a new visit, the saved rows are shown in gray while the live request runs. A successful request replaces the snapshot, including when the live list is empty. If the request fails, the saved rows remain visible with their last saved time.

The footer clock shows the contract's deployment block timestamp and the page's build time in UTC.

A yellow exclamation mark identifies a successful extension with one or more failed internal calls in the Extend call. Expand a marked row to see the failures and known ENS compatibility probes. The browser reads gas and network fees from PublicNode when a row is expanded. Etherscan applies its own display rules.

Vercel serves `api/transaction-diagnostics.ts` alongside the static build with `apps/web` as the project root. Keep **Include source files outside of the Root Directory** enabled so the function can read the deployment manifest. Diagnostics use PublicNode to verify the receipt and dRPC to read the trace. Optionally set the server-side `TRACE_RPC_URL` variable to an Ethereum mainnet RPC endpoint that supports `trace_transaction`. Verified results are cached by transaction hash and block hash.

Run from the repository root with Node.js 22.12 or later and pnpm 10.25.0.

```sh
pnpm --dir apps/web install --frozen-lockfile
pnpm --dir apps/web dev
```

To verify the build locally, run the commands below. The generated site is in `apps/web/dist/`. Both `dev` and `preview` serve the diagnostics route locally.

```sh
pnpm --dir apps/web build
pnpm --dir apps/web preview
```

Run the event list and transaction diagnostics regression tests with `pnpm --dir apps/web test`.

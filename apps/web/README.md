# Extend renewal activity

The dashboard lists the latest 10 successful Extend renewals through Ethereum's `safe` block, using the public PublicNode endpoint. The Vite build reads the contract address and starting block from [the mainnet deployment manifest](../../deployments/mainnet.json). The event definition comes from the ABI for the deployed v0.1.0 contract.

An amber triangle marks a confirmed extension with one or more failed internal call frames in the Extend call. Expand the row to see the trace result and known ENS compatibility probes. Etherscan applies its own display rules. If a trace cannot be verified, the row details show “Trace unavailable” and the extension remains visible.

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

Run the trace classification and HTTP handler regression tests with `pnpm --dir apps/web test`.

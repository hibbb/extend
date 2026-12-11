# Extend renewal activity

The dashboard lists the latest 10 successful Extend renewals through Ethereum's `safe` block, using the public PublicNode endpoint. The Vite build reads the contract address and starting block from [the mainnet deployment manifest](../../deployments/mainnet.json). The event definition comes from the ABI for the deployed v0.1.0 contract.

Run from the repository root with Node.js 22.12 or later and pnpm 10.25.0.

```sh
pnpm --dir apps/web install --frozen-lockfile
pnpm --dir apps/web dev
```

To verify the static build locally, run the commands below. The generated site is in `apps/web/dist/`.

```sh
pnpm --dir apps/web build
pnpm --dir apps/web preview
```

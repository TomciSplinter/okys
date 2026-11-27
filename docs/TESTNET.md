# Testnet guide

Goal: one real token exit on Elysium testnet, filled in seconds and then repaid through the real bridge. This proves the parts the local tests cannot.

Start with the token product. It needs nothing from the rollup except the mirror bridge, whose addresses are published. The HYPE product also needs the testnet rollup Bridge address, which I could not find published.

## Network details

| | Elysium testnet | HyperEVM testnet |
| --- | --- | --- |
| Chain id | 99801 | 998 |
| Public RPC | https://testnet-rpc.elysium.kinetiq.xyz | https://rpc.hyperliquid-testnet.xyz/evm |
| Explorer | https://elysium.kinetiq.xyz/testnet-explorer | |
| Faucet | https://elysium.kinetiq.xyz/testnet-faucet | Hyperliquid's testnet faucet |
| Bridge UI | https://elysium.kinetiq.xyz/testnet-bridge | |

Mirror bridge contracts, from Elysium's guide "Bridging Elysium tokens to HyperEVM":

| Contract | Chain | Testnet | Mainnet |
| --- | --- | --- | --- |
| ElysiumBridgeFactory | Elysium | 0xb94A38a4aC46970559E89E566f2486a3Fc56BE5a | 0x209B0476ec33841c661f41C0C260A3b8aF94164A |
| Router | Elysium | 0x89659883a9d980925733B0A698F117AAb65ac718 | 0x61EbbC3A29f1970aF2Ce862bA9c5364832E14d17 |
| ElysiumMirrorFactory | HyperEVM | 0xcaDb9986F3727177d48FA07294E1730f9D19290b | 0x473D61817Da6ce1a97aDC010FF1e96048504643B |

All of the above was read from public pages on 2026-11-27. Check each value against the official docs before use.

## 1. Wallet and funds

1. Create a new wallet used only for testing. Export its private key.
2. Get testnet HYPE on both chains. The Elysium faucet gives a small daily amount. For HyperEVM testnet use Hyperliquid's faucet, or move HYPE across with the testnet bridge UI.
3. Set your environment (Git Bash):

```
export DEPLOYER_KEY=0x...            # the test wallet
export ELYSIUM_TESTNET_RPC=https://testnet-rpc.elysium.kinetiq.xyz
export HYPEREVM_TESTNET_RPC=https://rpc.hyperliquid-testnet.xyz/evm
```

## 2. A test token with a mirror

```
BRIDGE_FACTORY=0xb94A38a4aC46970559E89E566f2486a3Fc56BE5a npx hardhat run scripts/testnet-token.js --network elysiumTestnet
```

This deploys a test token, mints you a supply and creates its escrow wallet. Then register the mirror on HyperEVM testnet with `createAndRegisterL1Mirror`, following Elysium's guide (it needs the exact name, symbol and decimals, plus a small HYPE payment for two messages). Skip this step if you use a token that already has a mirror.

## 3. Deploy Okys

```
npx hardhat run scripts/4-deploy-token-pool.js --network hyperevmTestnet
POOL=0x... INIT_HASH=0x... BRIDGE_FACTORY=0xb94A38a4aC46970559E89E566f2486a3Fc56BE5a ROUTER=0x89659883a9d980925733B0A698F117AAb65ac718 \
  npx hardhat run scripts/5-deploy-token-exit.js --network elysiumTestnet
POOL=0x... MIRROR=0x... CAP=100000 npx hardhat run scripts/6-enable-token.js --network hyperevmTestnet
```

If the pool deployment fails for gas on HyperEVM, switch the deployer address to big blocks and retry.

## 4. Seed the pool

The pool needs mirror tokens on HyperEVM. Get some by bridging the normal way once: on Elysium approve the escrow wallet and call `outboundTransfer(mirror, yourAddress, amount, 0, 0, "")` on the Router, or use the bridge UI. Claim on HyperEVM when it is ready, then deposit into the pool from the web app's Earn tab.

## 5. Relayer and web app

`tokens.json`:

```
{ "0xYourMirror": { "smallFill": "1000000000000000000000", "maxFill": "10000000000000000000000" } }
```

```
KIND=token TOKENS_FILE=./tokens.json MIRROR_FACTORY=0xcaDb9986F3727177d48FA07294E1730f9D19290b \
ELYSIUM_RPC=$ELYSIUM_TESTNET_RPC HYPEREVM_RPC=$HYPEREVM_TESTNET_RPC \
EXIT=0x... POOL=0x... FILLER_KEY=$DEPLOYER_KEY node relayer/index.js
```

Copy `web/config.example.js` to `web/config.js`, fill in `tokenExit` and `tokenPool`, add your token to `tokens`, then `npm run web` and open http://localhost:4173/app.html.

## 6. The test

1. Exit some of the token in the web app. Expect "Paid on HyperEVM" within seconds.
2. When the withdrawal becomes claimable, claim it (bridge UI, or `relayer/finalize.js`), then run `relayer/settle-token.js` with the same `TX`.
3. Check the Earn tab: "Lent to exits" drops to zero and the pool has grown by the fee.

## What this run will tell you

- Whether the bridge mints mirror tokens to an address that has no code yet. The design depends on it. Elysium's guide does not say either way.
- Whether `finalize.js` matches this rollup's Outbox. It has never run on a live chain.
- How long the challenge period really is. Elysium's guide says seconds on testnet and about 24 hours on mainnet; several third-party pages say 5.5 days for mainnet.

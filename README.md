# Okys contracts

Fast exits from Elysium to HyperEVM. Two independent products in one repo: native HYPE, and tokens launched on Elysium.

**Status: unaudited prototype. Tested against mocks only. Do not put real funds in it until it has run on testnet and been audited.**

## Start here

- **See it working in two minutes:** [docs/LOCAL-DEMO.md](docs/LOCAL-DEMO.md). Local chain, relayer and web app.
- **Take it to testnet:** [docs/TESTNET.md](docs/TESTNET.md).
- **Or run a small private test on mainnet:** [docs/MAINNET-SMALL-RUN.md](docs/MAINNET-SMALL-RUN.md).

| Folder | What is in it |
| --- | --- |
| `contracts/` | `OkysExit` + `OkysPool` (HYPE), `OkysTokenExit` + `OkysTokenPool` + `OkysReceiver` (tokens) |
| `relayer/` | Fills exits (`index.js`, `lib.js`); repays pools after the challenge period (`finalize.js`, `settle-token.js`) |
| `web/` | The website. Static files, no build step. `index.html` is the landing page, which opens on a 3D film of how Okys works. `app.html` is the app, opened from the Open app button. Both draw the 3D world with `scene.js`. Chain logic in `okys-core.js`, settings in `config.js` |
| `scripts/` | Deploy scripts 1 to 6, the local demo, a testnet token helper |
| `test/` | 46 tests: contracts, relayer, and the web app's logic |

## Bridge check (2026-11-27)

Checked against Elysium's own guide, "Bridging Elysium tokens to HyperEVM":

- **Confirmed:** `l2WalletFor`, `expectedL1Mirror`, `elysiumTokenOf` and `outboundTransfer(mirror, to, amount, 0, 0, "")` match `IElysiumTokenBridge.sol`. The user approves the escrow wallet, not the router, as `OkysTokenExit` does.
- **Confirmed:** the lock cannot carry data (non-empty data reverts with `EXTRA_DATA_DISABLED`). That is why each exit gets its own receiver address.
- **Open:** whether the bridge will mint to a receiver address that has no code yet. Standard ERC-20 minting would, but the guide does not say.
- **Conflict:** the guide gives the mainnet challenge period as about 24 hours. Several third-party pages say 5.5 days. This sets how long LP funds are tied up and how much a fast exit is worth. Read `confirmPeriodBlocks` from the Rollup contract to settle it.

## How it works

```
Elysium                                   HyperEVM
-------                                   --------
user -> OkysExit.requestExit{HYPE}
          | ArbSys.sendTxToL1 (canonical withdrawal, addressed to the pool)
          | emits ExitRequested(id, recipient, amount, payout)
          v
       relayer sees the event  ------->  OkysPool.fill(...)      user is paid `payout` now
                                          ...challenge period (~6-7 days)...
       anyone executes the Outbox ---->  OkysPool.finalizeExit   pool receives `amount`
                                                                 fee = amount - payout
```

- `OkysExit` (Elysium) never holds funds. It forwards every wei into the canonical bridge with a message that commits to the exit id, recipient, amount and payout.
- `OkysPool` (HyperEVM) is an LP vault for native HYPE. LPs get `okHYPE` shares. Fees raise the share price when the bridge repays; a configurable cut goes to the treasury.
- If nobody fills an exit, `finalizeExit` sends the user the **full** amount with no fee. The worst case for a user is the normal bridge wait.

## Trust model

| Party | What they can do | Limit |
| --- | --- | --- |
| Filler (relayer key) | Pay out pool funds for exits that are not yet proven on HyperEVM. A compromised or buggy filler can pay fake exits. | `maxOutstanding`, per-exit `maxAmount` |
| Owner | Change fee (max 5%), limits, filler, treasury, protocol cut (max 50%), pause, write off bad fills. Cannot take LP funds directly, but can appoint a malicious filler. | Use a multisig. Consider a timelock. |
| Elysium rollup | If an exit is reorged out or successfully challenged after it was filled, the pool is never repaid. Elysium runs a single sequencer and a permissioned validator set today. | Filler policy: wait for the batch to post before large fills. |
| Users | Nothing beyond their own exit. | |

`finalizeExit` is the trustless part: it only accepts calls from the rollup Bridge whose L2 sender is `OkysExit`.

## What is not here yet

1. **A live run of `relayer/finalize.js`.** It is written to the standard Arbitrum Nitro flow but has never touched a real chain.
2. **A testnet run.** The tests use mock ArbSys, Bridge and Outbox contracts. The real ones on Elysium are standard Arbitrum Nitro, but that needs proving end to end, including one real Outbox execution.
3. **An audit.**
4. **LP exit queue.** `withdraw` reverts when the pool is lent out; LPs wait for exits to finalize.
5. **A browser-wallet run of the web app on a real network.** It was driven end to end in a headless browser against the local demo, with a stand-in wallet.

## Relayer

`relayer/index.js` watches `ExitRequested` on Elysium and calls `fill` on HyperEVM. The logic lives in `relayer/lib.js` and is covered by `test/relayer.test.js`.

```
ELYSIUM_RPC=... ELYSIUM_RPC_2=... HYPEREVM_RPC=... \
EXIT=0x... POOL=0x... FILLER_KEY=0x... node relayer/index.js
```

Fill policy, all configurable:

| Setting | Default | Meaning |
| --- | --- | --- |
| `SOFT_CONFIRMATIONS` | 50 | Elysium blocks to wait before an exit is considered at all |
| `SMALL_FILL_HYPE` | 1 | Payouts up to this are filled on sequencer confirmation alone |
| `L1_CONFIRMATIONS` | 1 | Larger payouts wait until the batch has this many HyperEVM confirmations |
| `MAX_FILL_HYPE` | 25 | Larger payouts are never filled and take the slow path |
| `ELYSIUM_RPC_2` | unset | Second RPC from a different operator. Every exit must be confirmed by both |

It keeps its position in `relayer-state.json`. Losing that file is safe: it checks the pool before every fill and the pool rejects double fills.

Set `ELYSIUM_RPC_2`. With one RPC, whoever runs that RPC can invent exits and drain the pool up to `maxOutstanding`.

To repay the pool after the challenge period:

```
TX=0x<requestExit tx on Elysium> OUTBOX=0x... ROLLUP=0x... FINALIZER_KEY=0x... \
ELYSIUM_RPC=... HYPEREVM_RPC=... node relayer/finalize.js
```

Mainnet `OUTBOX` and `ROLLUP` are listed in Elysium's contract-addresses doc. The official bridge UI may also be able to claim these withdrawals; check before relying on either.

## Token exits

For tokens launched on Elysium, which leave through the mirror bridge (lock on Elysium, mint a mirror on HyperEVM after the challenge period).

```
Elysium                                        HyperEVM
-------                                        --------
user -> OkysTokenExit.requestExit(token, amount)
          | locks the token in the mirror bridge, addressed to a
          | receiver address unique to this exit: CREATE2(pool, exitKey)
          | emits ExitRequested(id, token, recipient, mirror, ...)
          v
       relayer sees the event  ------------>  OkysTokenPool.fill      user gets mirror tokens now
                                               ...challenge period...
       anyone claims the withdrawal ------->  mirror tokens minted to the receiver address
       anyone calls ----------------------->  OkysTokenPool.settle    pool repaid, fee booked
```

Why the receiver address: the mirror bridge cannot carry a message, so the pool cannot be told which exit a delivery belongs to. Instead the exit's id, recipient, amount and payout are hashed into the destination address. `settle` only succeeds for the exact details that produce an address holding the tokens.

- One `OkysTokenPool` holds a separate pool per mirror token. LP shares are internal balances, not transferable tokens.
- A token is unusable until the owner gives it a cap (`scripts/6-enable-token.js`). That cap is the LP loss limit for that token.
- Unfilled exits: `settle` sends the user the full amount, no fee.
- Fee-on-transfer and rebasing tokens are rejected.
- Accounting uses internal counters, so tokens sent to the pool by mistake do not move share prices (and are not recoverable).

Deploy:

```
npx hardhat run scripts/4-deploy-token-pool.js --network hyperevm
POOL=0x... INIT_HASH=0x... BRIDGE_FACTORY=0x... ROUTER=0x... npx hardhat run scripts/5-deploy-token-exit.js --network elysium
POOL=0x... MIRROR=0x... CAP=1000 npx hardhat run scripts/6-enable-token.js --network hyperevm
```

Relayer:

```
KIND=token TOKENS_FILE=./tokens.json MIRROR_FACTORY=0x... \
ELYSIUM_RPC=... ELYSIUM_RPC_2=... HYPEREVM_RPC=... EXIT=0x... POOL=0x... FILLER_KEY=0x... node relayer/index.js
```

`tokens.json` lists the mirror tokens the relayer may fill and its limits for each, in the token's smallest unit. Anything not listed is never filled:

```
{ "0xMirrorAddress": { "smallFill": "100000000000000000000", "maxFill": "5000000000000000000000" } }
```

Repay the pool after the challenge period: claim the withdrawal on HyperEVM (bridge UI, or `relayer/finalize.js` with the same `TX`), then run `relayer/settle-token.js`.

The hard part of this product is not the code. Each token needs LPs who already hold its mirror on HyperEVM, and a mirror only exists after someone has bridged the slow way. Expect to seed the first pools yourself, or to partner with the token's team.

## Run

```
npm install --legacy-peer-deps
npx hardhat test              # 46 tests
USE_SOLCJS=1 npx hardhat test # same, without downloading a native compiler
```

## Deploy

Set `DEPLOYER_KEY` and the RPC URLs (see `.env.example`), then:

```
npx hardhat run scripts/1-deploy-pool.js --network hyperevm
POOL=0x... npx hardhat run scripts/2-deploy-exit.js --network elysium
POOL=0x... EXIT=0x... npx hardhat run scripts/3-link.js --network hyperevm
```

Use the `...Testnet` networks first and pass `BRIDGE=` for the testnet rollup Bridge.

Notes:
- Chain ids: Elysium 99901 (testnet 99801), HyperEVM 999 (testnet 998).
- The mainnet Bridge address in `1-deploy-pool.js` was read from Elysium's contract-addresses doc on 2026-11-27. Check it yourself.
- `OkysPool` and `OkysTokenPool` each cost about 2.05M gas to deploy, `OkysTokenExit` about 1.06M, `OkysExit` about 0.74M. If that exceeds HyperEVM's small-block limit, switch the deployer to big blocks.
- `evmVersion` is `paris` to avoid newer opcodes. Raise it once you have confirmed support on both chains.
- Step 3 is one-time and cannot be undone. A wrong `EXIT` address means repayments revert forever.
- Start with a low `MAX_OUTSTANDING_HYPE`. It is the most LPs can lose to a bad filler.

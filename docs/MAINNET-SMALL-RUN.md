# Mainnet, as a small private test

This replaces the testnet run. The code has never touched Elysium's real bridge, so treat this as the test: tiny amounts, your own money only, nobody else invited. Do the HYPE product only. Token exits need a token with a mirror already set up, which is a second project.

**Budget:** about 0.5 HYPE in total, plus gas. The pool cap below means a bug cannot cost more than 0.2 HYPE.

**Do not** share the link, accept other people's deposits, raise the caps or announce anything until step 8 has succeeded.

## Network details

| | Elysium | HyperEVM |
| --- | --- | --- |
| Chain id | 99901 | 999 |
| RPC | https://rpc.elysium.kinetiq.xyz | https://rpc.hyperliquid.xyz/evm |

Rollup contracts on HyperEVM, from Elysium's contract-addresses doc (read 2026-11-27):

| Contract | Address |
| --- | --- |
| Bridge | 0x503D572157113fAaaD4DbeD2647Bb10b949216B6 |
| Outbox | 0xeC6B106DfA14428FE5Eec2a4065a7be599f02728 |
| Rollup | 0x508C173dFe5F737B3493195Bf785d71fA76fD217 |

Check all three on the docs page yourself before step 3. A wrong Bridge address means the pool can never be repaid.

## 1. A wallet just for this

In MetaMask on your computer, create a new account and use it for nothing else. Add both networks from the table (currency symbol HYPE). You will export this account's private key, so it must never hold more than the test amount.

## 2. Fund it

- Send about 0.5 HYPE to that address on HyperEVM (from an exchange that withdraws to HyperEVM, or from Hyperliquid).
- Move about 0.2 HYPE of it to Elysium at https://elysium.kinetiq.xyz/bridge. This arrives in seconds.

You should end with roughly 0.3 HYPE on HyperEVM and 0.2 on Elysium.

## 3. Deploy

In Git Bash, in the project folder. Paste the private key only into your own terminal. Never send it to anyone, and never paste it into a chat.

```
export DEPLOYER_KEY=0x...
export ELYSIUM_RPC=https://rpc.elysium.kinetiq.xyz
export HYPEREVM_RPC=https://rpc.hyperliquid.xyz/evm

MAX_OUTSTANDING_HYPE=0.2 npx hardhat run scripts/1-deploy-pool.js --network hyperevm
POOL=0x... MIN_HYPE=0.05 MAX_HYPE=0.1 npx hardhat run scripts/2-deploy-exit.js --network elysium
POOL=0x... EXIT=0x... npx hardhat run scripts/3-link.js --network hyperevm
```

Write down the two addresses the scripts print. Step 3 is permanent: check `EXIT` is the address printed by the second command.

If the pool deployment fails for gas, HyperEVM's fast blocks are too small for it. Switch the deployer address to big blocks (see Hyperliquid's HyperEVM docs), deploy, then switch back.

## 4. Point the web app at it

In `web/config.js` set `elysium.chainId` to 99901 and its `rpcUrl` to the Elysium RPC, `hyperevm.chainId` to 999 and its `rpcUrl` to the HyperEVM RPC, and fill in `hypeExit` and `hypePool`. Leave the token addresses empty.

Run it locally with `npm run web` and open http://localhost:4173/app.html. Pushing this file to GitHub makes the live app public on Vercel, so wait until after step 8.

## 5. Seed the pool

Connect the test wallet, open the Earn tab and deposit 0.15 HYPE.

## 6. Start the relayer

In a second Git Bash window, with the same three exports as step 3:

```
EXIT=0x... POOL=0x... FILLER_KEY=$DEPLOYER_KEY SMALL_FILL_HYPE=0.1 MAX_FILL_HYPE=0.1 node relayer/index.js
```

It will warn that `ELYSIUM_RPC_2` is not set. That is acceptable for a private test with a 0.2 HYPE cap. It is not acceptable once other people's money is in the pool.

## 7. Exit

On the Exit tab, exit 0.1 HYPE. Within seconds the relayer window should print "filled" and the page should show "Paid on HyperEVM". If it does, the fast half works.

Keep the transaction hash of the exit.

## 8. Wait, then claim

The pool is repaid only after the bridge's challenge period: about a day by Elysium's guide, possibly up to a week. Check now and then:

```
TX=0x<the exit transaction> OUTBOX=0xeC6B106DfA14428FE5Eec2a4065a7be599f02728 ROLLUP=0x508C173dFe5F737B3493195Bf785d71fA76fD217 \
FINALIZER_KEY=$DEPLOYER_KEY node relayer/finalize.js
```

It prints "Not ready" until the bridge allows it. When it prints "Executed", open the Earn tab: "Lent to exits" should be zero and the pool slightly larger than before. That is the whole loop proven.

`finalize.js` has never run on a live chain. If it errors rather than printing "Not ready", send the error. Your funds are not at risk while you sort it out: anyone can execute that withdrawal later, and Elysium's own bridge page may list it as claimable.

## If something goes wrong

- **Exit sent but never filled:** nothing is lost. Step 8 then delivers the full 0.1 HYPE to you instead of the pool.
- **Filled but step 8 never succeeds:** the pool is out 0.0995 HYPE until it does. This is the loss the cap limits.
- **To stop everything:** close the relayer window. Withdraw what is idle from the Earn tab.

## After it works

Before opening it to anyone else: a second Elysium RPC for the relayer, the owner role moved to a multisig, an audit, and the caps raised in small steps.

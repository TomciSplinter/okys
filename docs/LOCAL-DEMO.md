# Local demo

Runs the whole product on your own computer in about two minutes. Mock bridges stand in for Elysium's, and one local chain plays both Elysium and HyperEVM. Nothing here touches a real network.

Open three terminals in the project folder (Git Bash works).

**Terminal 1: the local chain.** Leave it running.

```
npx hardhat node
```

It prints 20 test accounts with their private keys. These keys are public knowledge. Never send real funds to them.

**Terminal 2: deploy, then run the relayer.** Leave the relayer running.

```
npm run demo:deploy
npm run demo:relayer
```

**Terminal 3: the website.**

```
npm run web
```

Open http://localhost:4173 for the landing page, then click **Open app**. The app itself lives at http://localhost:4173/app.html.

## Clicking through it

1. In MetaMask or Rabby, add a network: RPC `http://127.0.0.1:8545`, chain id `31337`, currency `HYPE`.
2. Import **Account #3** using its private key from terminal 1. It holds 10,000 test HYPE and 10,000 PROBE (a test token).
3. In the app, connect, enter an amount on the Exit tab, and confirm. The relayer fills it within a couple of seconds.
4. Try Token, then the PROBE button, for a token exit.
5. The Earn tab shows the pools. About 15 seconds after each fill, the local relayer simulates the bridge repaying the pool, and the pool size grows by the fee.

## Notes

- `npm run demo:deploy` overwrites `web/config.js`. The testnet template is kept in `web/config.example.js`.
- If you restart terminal 1, redeploy and restart the relayer. In your wallet, clear the account's activity data (MetaMask: Settings, Advanced, Clear activity tab data) or transactions will hang on a stale nonce.
- If the compiler download fails, prefix commands with `USE_SOLCJS=1`.
- The repayment here is simulated. On a real chain it happens through the bridge after the challenge period.

// Repay the token pool for one exit, after the bridge has delivered its tokens.
//
//   TX=0x<requestExit tx hash on Elysium> EXIT=0x... POOL=0x... SETTLER_KEY=0x... \
//   ELYSIUM_RPC=... HYPEREVM_RPC=... node relayer/settle-token.js
//
// Order of events for a token exit:
//   1. requestExit on Elysium (the user)
//   2. fill on HyperEVM (the relayer)
//   3. after the challenge period, claim the withdrawal on HyperEVM. Use Elysium's bridge
//      UI or relayer/finalize.js with the same TX. This mints the mirror tokens to the
//      exit's receiver address.
//   4. this script: pool.settle(...)
// Anyone can run steps 3 and 4. NOT YET RUN AGAINST A LIVE CHAIN.
const { JsonRpcProvider, Wallet, Contract, Interface } = require("ethers");
const { TOKEN_EXIT_ABI, TOKEN_POOL_ABI } = require("./lib");

function need(name) {
  if (!process.env[name]) throw new Error(`Missing env var ${name}`);
  return process.env[name];
}

async function main() {
  const elysium = new JsonRpcProvider(need("ELYSIUM_RPC"));
  const hyperevm = new JsonRpcProvider(need("HYPEREVM_RPC"));
  const pool = new Contract(need("POOL"), TOKEN_POOL_ABI, new Wallet(need("SETTLER_KEY"), hyperevm));
  const exitAddress = need("EXIT").toLowerCase();
  const exit = new Interface(TOKEN_EXIT_ABI);

  const receipt = await elysium.getTransactionReceipt(need("TX"));
  if (!receipt) throw new Error("Transaction not found on Elysium");
  const ev = receipt.logs
    .filter((l) => l.address.toLowerCase() === exitAddress)
    .map((l) => exit.parseLog(l))
    .find((l) => l && l.name === "ExitRequested");
  if (!ev) throw new Error("No ExitRequested event from EXIT in that transaction");
  const a = ev.args;
  const args = [a.id, a.mirror, a.recipient, a.amount, a.payout];

  if ((await pool.status(await pool.exitKey(...args))) === 2n) {
    console.log("Already settled.");
    return;
  }
  try {
    await pool.settle.staticCall(...args);
  } catch (e) {
    console.log("Not ready. The withdrawal has probably not been claimed on HyperEVM yet:", e.shortMessage || e.message);
    return;
  }
  const tx = await pool.settle(...args);
  console.log("Submitted:", tx.hash);
  await tx.wait();
  console.log("Settled.");
}

main().catch((e) => { console.error(e); process.exit(1); });

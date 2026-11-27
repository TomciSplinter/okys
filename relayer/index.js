// Okys relayer. Usage: node relayer/index.js   (configure with environment variables)
const fs = require("fs");
const { JsonRpcProvider, Wallet, Contract, parseEther } = require("ethers");
const { processOnce, newState, POOL_ABI, TOKEN_POOL_ABI } = require("./lib");

function need(name) {
  if (!process.env[name]) throw new Error(`Missing env var ${name}`);
  return process.env[name];
}

async function main() {
  const elysium = new JsonRpcProvider(need("ELYSIUM_RPC"));
  const hyperevm = new JsonRpcProvider(need("HYPEREVM_RPC"));
  const elysiumCheck = process.env.ELYSIUM_RPC_2 ? new JsonRpcProvider(process.env.ELYSIUM_RPC_2) : undefined;
  const signer = new Wallet(need("FILLER_KEY"), hyperevm);
  const kind = process.env.KIND || "hype"; // "hype" or "token"
  const exitAddress = need("EXIT");
  const poolAddress = need("POOL");

  const config = {
    softConfirmations: Number(process.env.SOFT_CONFIRMATIONS || 50), // ~5s of 100ms blocks
    smallFill: parseEther(process.env.SMALL_FILL_HYPE || "1"),
    l1Confirmations: Number(process.env.L1_CONFIRMATIONS || 1),
    maxFill: parseEther(process.env.MAX_FILL_HYPE || "25"),
    maxRange: Number(process.env.MAX_LOG_RANGE || 5000),
  };
  if (kind === "token") {
    // TOKENS_FILE: JSON { "<mirror address>": { "smallFill": "<wei>", "maxFill": "<wei>" } }
    const raw = JSON.parse(fs.readFileSync(need("TOKENS_FILE"), "utf8"));
    config.tokens = {};
    for (const [mirror, v] of Object.entries(raw)) {
      config.tokens[mirror.toLowerCase()] = { smallFill: BigInt(v.smallFill), maxFill: BigInt(v.maxFill) };
    }
    if (!process.env.MIRROR_FACTORY) console.warn("warning: MIRROR_FACTORY not set. Mirror addresses will not be cross-checked on HyperEVM.");
  }
  const intervalMs = Number(process.env.POLL_MS || 2000);
  const stateFile = process.env.STATE_FILE || `./relayer-state-${kind}.json`;

  const pool = new Contract(poolAddress, kind === "token" ? TOKEN_POOL_ABI : POOL_ABI, hyperevm);
  const filler = await pool.filler();
  if (filler.toLowerCase() !== signer.address.toLowerCase()) {
    throw new Error(`FILLER_KEY is ${signer.address} but the pool's filler is ${filler}`);
  }
  if (!elysiumCheck) console.warn("warning: ELYSIUM_RPC_2 not set. A faulty or malicious RPC could trick the relayer into paying fake exits.");

  let state;
  if (fs.existsSync(stateFile)) {
    state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  } else {
    // First run: start at START_BLOCK, or at the current head so old exits are not replayed.
    const start = process.env.START_BLOCK ? Number(process.env.START_BLOCK) : await elysium.getBlockNumber();
    state = newState(start);
  }
  const save = () => {
    fs.writeFileSync(stateFile + ".tmp", JSON.stringify(state));
    fs.renameSync(stateFile + ".tmp", stateFile);
  };

  console.log(`Okys relayer running as ${signer.address}, from Elysium block ${state.lastBlock + 1}`);
  const log = (m) => console.log(new Date().toISOString(), m);

  for (;;) {
    try {
      await processOnce({ kind, mirrorFactory: process.env.MIRROR_FACTORY, elysium, hyperevm, elysiumCheck, signer, exitAddress, poolAddress, state, config, log });
      save();
    } catch (e) {
      log(`pass failed: ${e.shortMessage || e.message}`);
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });

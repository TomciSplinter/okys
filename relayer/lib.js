// Okys relayer core. Watches ExitRequested on Elysium and fills from the pool on HyperEVM.
// Pure logic: providers, signer, config and state are passed in, so it can be tested.
const { Contract, formatEther } = require("ethers");

const EXIT_ABI = [
  "event ExitRequested(uint256 indexed id, address indexed sender, address indexed recipient, uint256 amount, uint256 payout, uint256 arbMessageId)",
];
const POOL_ABI = [
  "function fill(uint256 id, address recipient, uint256 amount, uint256 payout)",
  "function status(bytes32) view returns (uint8)",
  "function exitKey(uint256, address, uint256, uint256) pure returns (bytes32)",
  "function idle() view returns (uint256)",
  "function outstanding() view returns (uint256)",
  "function maxOutstanding() view returns (uint256)",
  "function paused() view returns (bool)",
  "function filler() view returns (address)",
];
// Arbitrum NodeInterface: a virtual contract answered by Nitro nodes over eth_call.
const NODE_INTERFACE = "0x00000000000000000000000000000000000000C8";
const NODE_ABI = ["function getL1Confirmations(bytes32 blockHash) view returns (uint64)"];

const TOKEN_EXIT_ABI = [
  "event ExitRequested(uint256 indexed id, address indexed token, address indexed recipient, address mirror, address sender, uint256 amount, uint256 payout)",
];
const TOKEN_POOL_ABI = [
  "function fill(uint256 id, address token, address recipient, uint256 amount, uint256 payout)",
  "function settle(uint256 id, address token, address recipient, uint256 amount, uint256 payout)",
  "function status(bytes32) view returns (uint8)",
  "function exitKey(uint256, address, address, uint256, uint256) pure returns (bytes32)",
  "function tokens(address) view returns (uint256 idle, uint256 outstanding, uint256 maxOutstanding, uint256 totalShares, uint256 protocolFees)",
  "function paused() view returns (bool)",
  "function filler() view returns (address)",
];
const MIRROR_FACTORY_ABI = ["function elysiumTokenOf(address mirror) view returns (address)"];

// The two products differ only in their events, call arguments and limits.
const KINDS = {
  hype: {
    exitAbi: EXIT_ABI,
    poolAbi: POOL_ABI,
    extra: () => ({}),
    callArgs: (p) => [p.id, p.recipient, BigInt(p.amount), BigInt(p.payout)],
    limits: (config) => ({ smallFill: config.smallFill, maxFill: config.maxFill }),
    liquidity: async (pool) => ({
      idle: await pool.idle(),
      outstanding: await pool.outstanding(),
      maxOutstanding: await pool.maxOutstanding(),
    }),
  },
  token: {
    exitAbi: TOKEN_EXIT_ABI,
    poolAbi: TOKEN_POOL_ABI,
    extra: (args) => ({ token: args.token, mirror: args.mirror }),
    callArgs: (p) => [p.id, p.mirror, p.recipient, BigInt(p.amount), BigInt(p.payout)],
    // Limits are per mirror token, in that token's smallest unit. Unlisted tokens are never filled.
    limits: (config, p) => (config.tokens || {})[p.mirror.toLowerCase()],
    liquidity: async (pool, p) => {
      const s = await pool.tokens(p.mirror);
      return { idle: s.idle, outstanding: s.outstanding, maxOutstanding: s.maxOutstanding };
    },
  },
};

function newState(startBlock = 0) {
  return { lastBlock: startBlock - 1, pending: {}, done: {} };
}

/**
 * One pass: scan new blocks for exits, then try to fill everything pending.
 *
 * ctx = {
 *   kind                     "hype" (default) or "token"
 *   mirrorFactory            token kind, optional: Elysium's mirror factory address on HyperEVM.
 *                            When set, each exit's mirror is checked against it before filling.
 *   elysium, hyperevm        ethers Providers
 *   elysiumCheck             optional second Elysium Provider from a different operator
 *   signer                   filler Signer connected to hyperevm
 *   exitAddress, poolAddress
 *   state                    from newState(), persisted by the caller
 *   config: {
 *     softConfirmations      Elysium blocks to wait before looking at an exit
 *     smallFill              wei. Payouts up to this are filled on sequencer confirmation alone
 *     l1Confirmations        HyperEVM confirmations of the batch required for larger payouts
 *     maxFill                wei. Larger payouts are never filled (they take the slow path)
 *     maxRange               blocks per getLogs call
 *     tokens                 token kind: { [mirror address, lower case]: { smallFill, maxFill } }
 *                            and smallFill/maxFill above are ignored
 *   }
 *   log                      optional (msg) => void
 * }
 * Returns [{ id, action, exit?, reason?, txHash? }] describing what happened this pass.
 */
async function processOnce(ctx) {
  const { elysium, hyperevm, signer, state, config } = ctx;
  const log = ctx.log || (() => {});
  const kind = KINDS[ctx.kind || "hype"];
  if (!kind) throw new Error(`Unknown kind ${ctx.kind}`);
  const exit = new Contract(ctx.exitAddress, kind.exitAbi, elysium);
  const pool = new Contract(ctx.poolAddress, kind.poolAbi, signer);
  const mirrorFactory = ctx.mirrorFactory ? new Contract(ctx.mirrorFactory, MIRROR_FACTORY_ABI, hyperevm) : null;
  const nodeInterface = new Contract(NODE_INTERFACE, NODE_ABI, elysium);
  const results = [];

  // 1. Scan. Stay `softConfirmations` behind the head so shallow reorgs are never seen.
  const head = await elysium.getBlockNumber();
  const safeHead = head - config.softConfirmations;
  const from = state.lastBlock + 1;
  if (safeHead >= from) {
    const to = Math.min(safeHead, from + config.maxRange - 1);
    const logs = await exit.queryFilter(exit.filters.ExitRequested(), from, to);
    for (const l of logs) {
      const id = l.args.id.toString();
      if (state.pending[id] || state.done[id]) continue;
      state.pending[id] = {
        id,
        ...kind.extra(l.args),
        recipient: l.args.recipient,
        amount: l.args.amount.toString(),
        payout: l.args.payout.toString(),
        blockNumber: l.blockNumber,
        blockHash: l.blockHash,
        txHash: l.transactionHash,
        logIndex: l.index,
      };
      log(`exit ${id}: seen, amount ${formatEther(l.args.amount)} to ${l.args.recipient}`);
    }
    state.lastBlock = to;
  }

  // 2. Fill.
  const finish = (p, action, extra = {}) => {
    delete state.pending[p.id];
    state.done[p.id] = { action, ...extra };
    results.push({ id: p.id, action, exit: { ...p }, ...extra });
    log(`exit ${p.id}: ${action}${extra.reason ? " (" + extra.reason + ")" : ""}`);
  };
  const wait = (p, reason) => results.push({ id: p.id, action: "waiting", reason });

  for (const p of Object.values(state.pending)) {
    const amount = BigInt(p.amount);
    const payout = BigInt(p.payout);

    // Still on the canonical chain?
    const block = await elysium.getBlock(p.blockNumber);
    if (!block || block.hash !== p.blockHash) {
      finish(p, "dropped", { reason: "reorged out" });
      continue;
    }

    // Does an independent node agree the event exists? Guards against a lying RPC.
    if (ctx.elysiumCheck) {
      const ok = await sameLogOn(ctx.elysiumCheck, exit, ctx.exitAddress, p);
      if (!ok) {
        wait(p, "second RPC does not confirm the event");
        continue;
      }
    }

    const limits = kind.limits(config, p);
    if (!limits) {
      finish(p, "skipped", { reason: "token not configured, left to the slow path" });
      continue;
    }
    if (payout > limits.maxFill) {
      finish(p, "skipped", { reason: "above maxFill, left to the slow path" });
      continue;
    }

    // Is the mirror really the HyperEVM copy of the token that was locked?
    if (mirrorFactory) {
      let original = null;
      try {
        original = await mirrorFactory.elysiumTokenOf(p.mirror);
      } catch {}
      if (!original || original.toLowerCase() !== p.token.toLowerCase()) {
        finish(p, "skipped", { reason: "mirror does not match the token" });
        continue;
      }
    }

    // Already handled (by us before a restart, or finalized by the slow path)?
    const args = kind.callArgs(p);
    const key = await pool.exitKey(...args);
    if ((await pool.status(key)) !== 0n) {
      finish(p, "skipped", { reason: "already filled or finalized" });
      continue;
    }

    // Larger payouts wait until the batch holding the exit is posted to HyperEVM.
    if (payout > limits.smallFill) {
      let confs = 0n;
      try {
        confs = await nodeInterface.getL1Confirmations(p.blockHash);
      } catch {
        confs = 0n; // RPC does not serve NodeInterface: treat as unconfirmed
      }
      if (confs < BigInt(config.l1Confirmations)) {
        wait(p, `batch has ${confs} of ${config.l1Confirmations} HyperEVM confirmations`);
        continue;
      }
    }

    if (await pool.paused()) {
      wait(p, "pool paused");
      continue;
    }
    const liq = await kind.liquidity(pool, p);
    if (payout > liq.idle) {
      wait(p, "not enough idle liquidity");
      continue;
    }
    if (liq.outstanding + payout > liq.maxOutstanding) {
      wait(p, "outstanding cap reached");
      continue;
    }

    try {
      await pool.fill.staticCall(...args);
      const tx = await pool.fill(...args);
      const receipt = await tx.wait();
      finish(p, "filled", { txHash: receipt.hash });
    } catch (e) {
      // Leave it pending and try again next pass. A recipient that rejects HYPE
      // will keep failing until the slow path finalizes it.
      wait(p, `fill failed: ${e.shortMessage || e.message}`);
    }
  }

  return results;
}

async function sameLogOn(provider, exit, exitAddress, p) {
  try {
    const receipt = await provider.getTransactionReceipt(p.txHash);
    if (!receipt || receipt.status !== 1 || receipt.blockHash !== p.blockHash) return false;
    for (const l of receipt.logs) {
      if (l.address.toLowerCase() !== exitAddress.toLowerCase()) continue;
      const parsed = exit.interface.parseLog(l);
      if (
        parsed && parsed.name === "ExitRequested" &&
        parsed.args.id.toString() === p.id &&
        parsed.args.recipient === p.recipient &&
        parsed.args.amount.toString() === p.amount &&
        parsed.args.payout.toString() === p.payout &&
        (p.mirror === undefined || (parsed.args.mirror === p.mirror && parsed.args.token === p.token))
      ) return true;
    }
    return false;
  } catch {
    return false;
  }
}

module.exports = { processOnce, newState, EXIT_ABI, POOL_ABI, TOKEN_EXIT_ABI, TOKEN_POOL_ABI, NODE_INTERFACE };

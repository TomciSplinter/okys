// Local demo relayer: fills HYPE and token exits on the local Hardhat node, then, after
// a short delay, SIMULATES the bridge repaying the pool. On a real chain the repayment is
// the bridge's job after the challenge period; see relayer/finalize.js and settle-token.js.
const fs = require("fs");
const path = require("path");
const { JsonRpcProvider, Contract, Interface, parseEther } = require("ethers");
const { processOnce, newState, TOKEN_POOL_ABI } = require("../relayer/lib");

const REPAY_AFTER_MS = Number(process.env.REPAY_AFTER_MS || 15000);

async function main() {
  const d = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "local-demo.json"), "utf8"));
  const provider = new JsonRpcProvider("http://127.0.0.1:8545");
  if ((await provider.getNetwork()).chainId !== 31337n) throw new Error("Local demo only");
  const owner = await provider.getSigner(0);
  const filler = await provider.getSigner(1); // the node signs for its own test accounts

  const base = { elysium: provider, hyperevm: provider, signer: filler, log: (m) => console.log(m) };
  const start = await provider.getBlockNumber();
  const hype = {
    ...base, kind: "hype", exitAddress: d.hypeExit, poolAddress: d.hypePool, state: newState(start),
    config: { softConfirmations: 0, smallFill: parseEther("50"), l1Confirmations: 1, maxFill: parseEther("50"), maxRange: 2000 },
  };
  const token = {
    ...base, kind: "token", exitAddress: d.tokenExit, poolAddress: d.tokenPool, state: newState(start),
    config: {
      softConfirmations: 0, l1Confirmations: 1, maxRange: 2000,
      tokens: { [d.mirror.toLowerCase()]: { smallFill: parseEther("100000"), maxFill: parseEther("100000") } },
    },
  };

  const bridge = new Contract(d.bridge, ["function execute(address l2Sender, address to, bytes data) payable"], owner);
  const poolIface = new Interface(["function finalizeExit(uint256 id, address recipient, uint256 amount, uint256 payout)"]);
  const tokenPool = new Contract(d.tokenPool, [...TOKEN_POOL_ABI, "function receiverFor(bytes32) view returns (address)"], owner);
  const mirror = new Contract(d.mirror, ["function mint(address to, uint256 amount)"], owner);
  async function simulateRepayment(kind, p) {
    try {
      if (kind === "hype") {
        const data = poolIface.encodeFunctionData("finalizeExit", [p.id, p.recipient, p.amount, p.payout]);
        await (await bridge.execute(d.hypeExit, d.hypePool, data, { value: p.amount })).wait();
      } else {
        const args = [p.id, p.mirror, p.recipient, p.amount, p.payout];
        const receiver = await tokenPool.receiverFor(await tokenPool.exitKey(...args));
        await (await mirror.mint(receiver, p.amount)).wait();
        await (await tokenPool.settle(...args)).wait();
      }
      console.log(`exit ${p.id} (${kind}): bridge repayment simulated, pool repaid with its fee`);
    } catch (e) {
      console.log(`exit ${p.id} (${kind}): simulated repayment failed: ${e.shortMessage || e.message}`);
    }
  }

  console.log("Local relayer running. Waiting for exits...");
  let busy = Promise.resolve();
  for (;;) {
    for (const ctx of [hype, token]) {
      try {
        const results = await processOnce(ctx);
        for (const r of results) {
          if (r.action !== "filled") continue;
          setTimeout(() => { busy = busy.then(() => simulateRepayment(ctx.kind, r.exit)); }, REPAY_AFTER_MS);
        }
      } catch (e) {
        console.log("pass failed:", e.shortMessage || e.message);
      }
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
}

main().catch((e) => { console.error(e); process.exit(1); });

const { expect } = require("chai");
const { ethers, network } = require("hardhat");
const { mine } = require("@nomicfoundation/hardhat-network-helpers");
const { processOnce, newState, NODE_INTERFACE } = require("../relayer/lib");

const ARB_SYS = "0x0000000000000000000000000000000000000064";
const E = (n) => ethers.parseEther(String(n));

// One local chain plays both Elysium and HyperEVM.
describe("Okys relayer", function () {
  let owner, fillerAcct, treasury, lp, user;
  let bridge, pool, exit, ctx;

  async function setCodeFrom(name, target) {
    const c = await (await ethers.getContractFactory(name)).deploy();
    await network.provider.send("hardhat_setCode", [target, await ethers.provider.getCode(c.target)]);
    return ethers.getContractAt(name, target);
  }

  beforeEach(async function () {
    [owner, fillerAcct, treasury, lp, user] = await ethers.getSigners();
    await setCodeFrom("MockArbSys", ARB_SYS);
    await network.provider.send("hardhat_setCode", [NODE_INTERFACE, "0x"]);

    bridge = await (await ethers.getContractFactory("MockBridge")).deploy();
    pool = await (await ethers.getContractFactory("OkysPool")).deploy(
      owner.address, bridge.target, fillerAcct.address, treasury.address, 2000, E(100)
    );
    exit = await (await ethers.getContractFactory("OkysExit")).deploy(owner.address, pool.target, 50, E(0.1), E(50));
    await pool.setExitContract(exit.target);
    await pool.connect(lp).deposit(lp.address, { value: E(100) });

    ctx = {
      elysium: ethers.provider,
      hyperevm: ethers.provider,
      signer: fillerAcct,
      exitAddress: exit.target,
      poolAddress: pool.target,
      state: newState(await ethers.provider.getBlockNumber()),
      config: { softConfirmations: 5, smallFill: E(1), l1Confirmations: 1, maxFill: E(25), maxRange: 1000 },
    };
  });

  const request = (amount) => exit.connect(user).requestExit(user.address, 0, { value: amount });
  const actions = (results) => results.map((r) => r.action);

  it("fills a small exit once it is a few blocks deep", async function () {
    await request(E(0.5));
    expect(await processOnce(ctx)).to.deep.equal([]); // too fresh to be seen
    await mine(5);
    const before = await ethers.provider.getBalance(user.address);
    const results = await processOnce(ctx);
    expect(actions(results)).to.deep.equal(["filled"]);
    expect((await ethers.provider.getBalance(user.address)) - before).to.equal(E(0.4975));
    expect(await processOnce(ctx)).to.deep.equal([]); // nothing left to do
  });

  it("holds a large exit until its batch is confirmed on HyperEVM", async function () {
    await request(E(10));
    await mine(5);
    let results = await processOnce(ctx);
    expect(actions(results)).to.deep.equal(["waiting"]); // RPC has no NodeInterface
    expect(await pool.outstanding()).to.equal(0n);

    const node = await setCodeFrom("MockNodeInterface", NODE_INTERFACE);
    results = await processOnce(ctx);
    expect(actions(results)).to.deep.equal(["waiting"]); // 0 confirmations

    await node.setConfirmations(1);
    results = await processOnce(ctx);
    expect(actions(results)).to.deep.equal(["filled"]);
    expect(await pool.outstanding()).to.equal(E(9.95));
  });

  it("leaves exits above maxFill to the slow path", async function () {
    await request(E(40));
    await mine(5);
    const results = await processOnce(ctx);
    expect(actions(results)).to.deep.equal(["skipped"]);
    expect(await pool.outstanding()).to.equal(0n);
  });

  it("does not pay twice after losing its state", async function () {
    const start = ctx.state.lastBlock + 1;
    await request(E(0.5));
    await mine(5);
    await processOnce(ctx);
    ctx.state = newState(start); // simulate a wiped state file
    const results = await processOnce(ctx);
    expect(actions(results)).to.deep.equal(["skipped"]);
    expect(await pool.outstanding()).to.equal(E(0.4975));
  });

  it("waits for liquidity, then fills", async function () {
    await pool.connect(lp).withdraw(await pool.balanceOf(lp.address), lp.address);
    await request(E(0.5));
    await mine(5);
    expect(actions(await processOnce(ctx))).to.deep.equal(["waiting"]);
    await pool.connect(lp).deposit(lp.address, { value: E(5) });
    expect(actions(await processOnce(ctx))).to.deep.equal(["filled"]);
  });

  it("refuses to fill when a second RPC does not confirm the event", async function () {
    await request(E(0.5));
    await mine(5);
    ctx.elysiumCheck = { getTransactionReceipt: async () => null };
    expect(actions(await processOnce(ctx))).to.deep.equal(["waiting"]);
    expect(await pool.outstanding()).to.equal(0n);
    ctx.elysiumCheck = ethers.provider;
    expect(actions(await processOnce(ctx))).to.deep.equal(["filled"]);
  });

  it("drops an exit whose block was reorged out", async function () {
    await request(E(0.5));
    await mine(5);
    ctx.config.maxFill = 0n; // record the exit without filling
    ctx.state.done = {};
    const scanOnly = { ...ctx, config: { ...ctx.config, smallFill: 0n, maxFill: E(25), l1Confirmations: 99 } };
    await processOnce(scanOnly); // seen, waiting on confirmations
    const id = Object.keys(ctx.state.pending)[0];
    ctx.state.pending[id].blockHash = ethers.ZeroHash; // the chain no longer has that block
    ctx.config.maxFill = E(25);
    const results = await processOnce(ctx);
    expect(actions(results)).to.deep.equal(["dropped"]);
    expect(await pool.outstanding()).to.equal(0n);
  });
});

describe("Okys relayer, token kind", function () {
  let owner, fillerAcct, treasury, lp, user;
  let token, mirror, tokenBridge, pool, exit, ctx;

  beforeEach(async function () {
    [owner, fillerAcct, treasury, lp, user] = await ethers.getSigners();
    const ERC20 = await ethers.getContractFactory("MockERC20");
    token = await ERC20.deploy("Probe", "PROBE");
    mirror = await ERC20.deploy("Probe", "PROBE");
    tokenBridge = await (await ethers.getContractFactory("MockTokenBridge")).deploy();
    await tokenBridge.register(token.target, mirror.target);
    pool = await (await ethers.getContractFactory("OkysTokenPool")).deploy(owner.address, fillerAcct.address, treasury.address, 2000);
    exit = await (await ethers.getContractFactory("OkysTokenExit")).deploy(
      owner.address, pool.target, await pool.RECEIVER_INIT_CODE_HASH(), tokenBridge.target, tokenBridge.target, 50
    );
    await pool.setMaxOutstanding(mirror.target, E(1000));
    await mirror.mint(lp.address, E(1000));
    await mirror.connect(lp).approve(pool.target, E(1000));
    await pool.connect(lp).deposit(mirror.target, E(1000), lp.address);
    await token.mint(user.address, E(500));
    await token.connect(user).approve(exit.target, E(500));

    ctx = {
      kind: "token",
      elysium: ethers.provider,
      hyperevm: ethers.provider,
      signer: fillerAcct,
      exitAddress: exit.target,
      poolAddress: pool.target,
      state: newState(await ethers.provider.getBlockNumber()),
      config: {
        softConfirmations: 5, l1Confirmations: 1, maxRange: 1000,
        tokens: { [mirror.target.toLowerCase()]: { smallFill: E(200), maxFill: E(300) } },
      },
    };
  });

  const actions = (results) => results.map((r) => r.action);

  it("fills a configured token", async function () {
    await exit.connect(user).requestExit(token.target, E(100), user.address, 0);
    await mine(5);
    expect(actions(await processOnce(ctx))).to.deep.equal(["filled"]);
    expect(await mirror.balanceOf(user.address)).to.equal(E(99.5));
  });

  it("never fills a token that is not configured", async function () {
    ctx.config.tokens = {};
    await exit.connect(user).requestExit(token.target, E(100), user.address, 0);
    await mine(5);
    expect(actions(await processOnce(ctx))).to.deep.equal(["skipped"]);
    expect(await mirror.balanceOf(user.address)).to.equal(0n);
  });

  it("checks the mirror against the mirror factory when one is given", async function () {
    // The mock bridge's tokenOf(mirror) is not elysiumTokenOf, so the lookup fails: no fill.
    ctx.mirrorFactory = tokenBridge.target;
    await exit.connect(user).requestExit(token.target, E(100), user.address, 0);
    await mine(5);
    expect(actions(await processOnce(ctx))).to.deep.equal(["skipped"]);
    expect(await mirror.balanceOf(user.address)).to.equal(0n);
  });
});

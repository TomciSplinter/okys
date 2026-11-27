const { expect } = require("chai");
const { ethers } = require("hardhat");

const E = (n) => ethers.parseEther(String(n));

// One local chain plays both sides. `token` is the Elysium original, `mirror` its HyperEVM copy.
describe("Okys token fast exit", function () {
  let owner, fillerAcct, treasury, lp, user, other;
  let token, mirror, tokenBridge, pool, exit;

  beforeEach(async function () {
    [owner, fillerAcct, treasury, lp, user, other] = await ethers.getSigners();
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
    await mirror.connect(lp).approve(pool.target, ethers.MaxUint256);
    await pool.connect(lp).deposit(mirror.target, E(1000), lp.address);

    await token.mint(user.address, E(500));
    await token.connect(user).approve(exit.target, ethers.MaxUint256);
  });

  async function requestExit(amount, recipient = user.address) {
    const tx = await exit.connect(user).requestExit(token.target, amount, recipient, 0);
    const receipt = await tx.wait();
    const ev = receipt.logs.map((l) => { try { return exit.interface.parseLog(l); } catch { return null; } }).find((l) => l && l.name === "ExitRequested");
    const a = ev.args;
    const args = [a.id, a.mirror, a.recipient, a.amount, a.payout];
    return { args, id: a.id, amount: a.amount, payout: a.payout, receiver: await tokenBridge.lastTo() };
  }

  // What claiming the withdrawal on HyperEVM does: the bridge mints mirror tokens to the receiver.
  const bridgeDelivers = (x) => mirror.mint(x.receiver, x.amount);

  it("locks the token in the bridge, addressed to the exit's own receiver", async function () {
    const x = await requestExit(E(100));
    expect(x.payout).to.equal(E(99.5));
    expect(await token.balanceOf(tokenBridge.target)).to.equal(E(100));
    expect(await token.balanceOf(exit.target)).to.equal(0n);
    expect(await tokenBridge.lastMirror()).to.equal(mirror.target);
    // Both chains derive the same address.
    const key = await pool.exitKey(...x.args);
    expect(key).to.equal(await exit.exitKey(...x.args));
    expect(x.receiver).to.equal(await pool.receiverFor(key));
    expect(x.receiver).to.equal(await exit.receiverFor(key));
  });

  it("fills, settles and splits the fee", async function () {
    const x = await requestExit(E(100));
    await expect(pool.connect(fillerAcct).fill(...x.args)).to.changeTokenBalance(mirror, user, E(99.5));
    expect(await pool.totalAssets(mirror.target)).to.equal(E(1000));

    await expect(pool.connect(other).settle(...x.args)).to.be.revertedWithCustomError(pool, "NotArrived");
    await bridgeDelivers(x);
    await expect(pool.connect(other).settle(...x.args)).to.emit(pool, "Settled").withArgs(x.id, mirror.target, user.address, E(100), E(0.4), E(0.1));

    const s = await pool.tokens(mirror.target);
    expect(s.outstanding).to.equal(0n);
    expect(s.protocolFees).to.equal(E(0.1));
    expect(await pool.totalAssets(mirror.target)).to.equal(E(1000.4));
    await expect(pool.settle(...x.args)).to.be.revertedWithCustomError(pool, "WrongStatus");

    await expect(pool.collectProtocolFees(mirror.target)).to.changeTokenBalance(mirror, treasury, E(0.1));
    await pool.connect(lp).withdraw(mirror.target, await pool.sharesOf(mirror.target, lp.address), lp.address);
    expect(E(1000.4) - (await mirror.balanceOf(lp.address))).to.be.lessThan(1000n); // rounding dust
    expect(await mirror.balanceOf(pool.target)).to.be.lessThan(1000n);
  });

  it("pays the user in full when nobody fills", async function () {
    const x = await requestExit(E(100));
    await bridgeDelivers(x);
    await expect(pool.connect(other).settle(...x.args)).to.changeTokenBalance(mirror, user, E(100));
    expect(await pool.totalAssets(mirror.target)).to.equal(E(1000));
    await expect(pool.connect(fillerAcct).fill(...x.args)).to.be.revertedWithCustomError(pool, "WrongStatus");
  });

  it("credits a claim when the token refuses the slow-path transfer", async function () {
    const x = await requestExit(E(100));
    await bridgeDelivers(x);
    await mirror.setBlocked(user.address, true);
    await expect(pool.settle(...x.args)).to.emit(pool, "SlowPathDelivered").withArgs(x.id, mirror.target, user.address, E(100), false);
    expect(await pool.claimable(mirror.target, user.address)).to.equal(E(100));
    expect(await pool.totalAssets(mirror.target)).to.equal(E(1000));
    await mirror.setBlocked(user.address, false);
    await expect(pool.connect(user).claim(mirror.target)).to.changeTokenBalance(mirror, user, E(100));
  });

  it("cannot settle with altered details", async function () {
    const x = await requestExit(E(100));
    await pool.connect(fillerAcct).fill(...x.args);
    await bridgeDelivers(x);
    // A different recipient or payout maps to a different, empty receiver.
    await expect(pool.settle(x.args[0], x.args[1], other.address, x.args[3], x.args[4])).to.be.revertedWithCustomError(pool, "NotArrived");
    await expect(pool.settle(x.args[0], x.args[1], x.args[2], x.args[3], E(1))).to.be.revertedWithCustomError(pool, "NotArrived");
  });

  it("gives tokens that arrive late or in excess to LPs", async function () {
    const x = await requestExit(E(100));
    await pool.connect(fillerAcct).fill(...x.args);
    await mirror.mint(x.receiver, E(101)); // 1 extra
    await pool.settle(...x.args);
    expect(await pool.totalAssets(mirror.target)).to.equal(E(1001.4));
    await mirror.mint(x.receiver, E(5));
    await pool.sweepLate(...x.args);
    expect(await pool.totalAssets(mirror.target)).to.equal(E(1006.4));
  });

  it("ignores tokens sent straight to the pool", async function () {
    await mirror.mint(pool.target, E(500));
    expect(await pool.totalAssets(mirror.target)).to.equal(E(1000));
  });

  it("only fills enabled tokens, within the cap and idle liquidity, by the filler", async function () {
    const x = await requestExit(E(100));
    await expect(pool.connect(other).fill(...x.args)).to.be.revertedWithCustomError(pool, "NotFiller");
    await pool.setMaxOutstanding(mirror.target, E(50));
    await expect(pool.connect(fillerAcct).fill(...x.args)).to.be.revertedWithCustomError(pool, "OutstandingCapExceeded");
    await pool.setMaxOutstanding(mirror.target, E(1000));
    await pool.connect(lp).withdraw(mirror.target, ((await pool.sharesOf(mirror.target, lp.address)) * 95n) / 100n, lp.address);
    await expect(pool.connect(fillerAcct).fill(...x.args)).to.be.revertedWithCustomError(pool, "InsufficientLiquidity");

    const junk = await (await ethers.getContractFactory("MockERC20")).deploy("Junk", "JUNK");
    await junk.mint(lp.address, E(10));
    await junk.connect(lp).approve(pool.target, E(10));
    await expect(pool.connect(lp).deposit(junk.target, E(10), lp.address)).to.be.revertedWithCustomError(pool, "TokenNotEnabled");
  });

  it("keeps each token's pool separate", async function () {
    const ERC20 = await ethers.getContractFactory("MockERC20");
    const token2 = await ERC20.deploy("Two", "TWO");
    const mirror2 = await ERC20.deploy("Two", "TWO");
    await tokenBridge.register(token2.target, mirror2.target);
    await pool.setMaxOutstanding(mirror2.target, E(1000));
    await token2.mint(user.address, E(100));
    await token2.connect(user).approve(exit.target, E(100));
    const tx = await exit.connect(user).requestExit(token2.target, E(100), user.address, 0);
    await tx.wait();
    // No liquidity in the second token, even though the first has plenty.
    await expect(pool.connect(fillerAcct).fill(1, mirror2.target, user.address, E(100), E(99.5))).to.be.revertedWithCustomError(pool, "InsufficientLiquidity");
  });

  it("writes off a bad fill and recovers it if the tokens arrive", async function () {
    const x = await requestExit(E(100));
    await pool.connect(fillerAcct).fill(...x.args);
    await pool.writeOff(...x.args);
    expect(await pool.totalAssets(mirror.target)).to.equal(E(900.5));
    await bridgeDelivers(x);
    await expect(pool.settle(...x.args)).to.emit(pool, "Recovered");
    expect(await pool.totalAssets(mirror.target)).to.equal(E(1000.5));
  });

  it("rejects unbridgeable and fee-on-transfer tokens, and a bridge that takes nothing", async function () {
    const junk = await (await ethers.getContractFactory("MockERC20")).deploy("Junk", "JUNK");
    await expect(exit.connect(user).requestExit(junk.target, E(1), user.address, 0)).to.be.revertedWithCustomError(exit, "TokenNotBridgeable");

    const fot = await (await ethers.getContractFactory("FeeOnTransferToken")).deploy();
    await tokenBridge.register(fot.target, mirror.target);
    await fot.mint(user.address, E(100));
    await fot.connect(user).approve(exit.target, E(100));
    await expect(exit.connect(user).requestExit(fot.target, E(100), user.address, 0)).to.be.revertedWithCustomError(exit, "UnsupportedToken");

    await tokenBridge.setTakeNothing(true);
    await expect(exit.connect(user).requestExit(token.target, E(100), user.address, 0)).to.be.revertedWithCustomError(exit, "BridgeDidNotTakeTokens");
  });

  it("pause stops deposits and fills but not withdrawals or settlement", async function () {
    const x = await requestExit(E(100));
    await pool.pause();
    await expect(pool.connect(fillerAcct).fill(...x.args)).to.be.revertedWithCustomError(pool, "EnforcedPause");
    await expect(pool.connect(lp).deposit(mirror.target, 1, lp.address)).to.be.revertedWithCustomError(pool, "EnforcedPause");
    await bridgeDelivers(x);
    await pool.settle(...x.args);
    await pool.connect(lp).withdraw(mirror.target, await pool.sharesOf(mirror.target, lp.address), lp.address);
  });
});

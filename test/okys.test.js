const { expect } = require("chai");
const { ethers, network } = require("hardhat");

const ARB_SYS = "0x0000000000000000000000000000000000000064";
const E = (n) => ethers.parseEther(String(n));

describe("Okys fast exit", function () {
  let owner, fillerAcct, treasury, lp, user, other;
  let bridge, pool, exit, arbSys;

  beforeEach(async function () {
    [owner, fillerAcct, treasury, lp, user, other] = await ethers.getSigners();

    // Put a mock ArbSys at the precompile address.
    const mock = await (await ethers.getContractFactory("MockArbSys")).deploy();
    const code = await ethers.provider.getCode(await mock.getAddress());
    await network.provider.send("hardhat_setCode", [ARB_SYS, code]);
    arbSys = await ethers.getContractAt("MockArbSys", ARB_SYS);

    bridge = await (await ethers.getContractFactory("MockBridge")).deploy();
    pool = await (await ethers.getContractFactory("OkysPool")).deploy(
      owner.address, await bridge.getAddress(), fillerAcct.address, treasury.address, 2000, E(100)
    );
    exit = await (await ethers.getContractFactory("OkysExit")).deploy(
      owner.address, await pool.getAddress(), 50, E(0.1), E(50)
    );
    await pool.setExitContract(await exit.getAddress());
  });

  // Request an exit on "Elysium" and return what the relayer would read from the event.
  async function requestExit(from, amount, recipient = from.address) {
    const tx = await exit.connect(from).requestExit(recipient, 0, { value: amount });
    const receipt = await tx.wait();
    const ev = receipt.logs.map((l) => exit.interface.parseLog(l)).find((l) => l && l.name === "ExitRequested");
    return { id: ev.args.id, recipient: ev.args.recipient, amount: ev.args.amount, payout: ev.args.payout, data: await arbSys.lastData() };
  }

  // Execute the canonical withdrawal on "HyperEVM", as the Outbox would after the challenge period.
  function finalize(x, l2Sender) {
    return bridge.execute(l2Sender ?? exit.target, pool.target, x.data, { value: x.amount });
  }

  describe("OkysExit", function () {
    it("forwards the full amount to ArbSys with the right message", async function () {
      const x = await requestExit(user, E(10));
      expect(x.payout).to.equal(E(9.95));
      expect(await arbSys.lastValue()).to.equal(E(10));
      expect(await arbSys.lastDestination()).to.equal(pool.target);
      expect(x.data).to.equal(pool.interface.encodeFunctionData("finalizeExit", [x.id, user.address, E(10), E(9.95)]));
      expect(await ethers.provider.getBalance(exit.target)).to.equal(0n);
    });

    it("gives each exit a new id", async function () {
      const a = await requestExit(user, E(1));
      const b = await requestExit(user, E(1));
      expect(b.id).to.equal(a.id + 1n);
    });

    it("enforces limits, slippage, pause and the fee ceiling", async function () {
      await expect(exit.connect(user).requestExit(user.address, 0, { value: E(0.01) })).to.be.revertedWithCustomError(exit, "AmountOutOfRange");
      await expect(exit.connect(user).requestExit(user.address, 0, { value: E(51) })).to.be.revertedWithCustomError(exit, "AmountOutOfRange");
      await expect(exit.connect(user).requestExit(user.address, E(9.96), { value: E(10) })).to.be.revertedWithCustomError(exit, "PayoutBelowMinimum");
      await expect(exit.connect(user).requestExit(ethers.ZeroAddress, 0, { value: E(10) })).to.be.revertedWithCustomError(exit, "ZeroAddress");
      await expect(exit.setFee(501)).to.be.revertedWithCustomError(exit, "FeeTooHigh");
      await expect(exit.connect(user).setFee(10)).to.be.revertedWithCustomError(exit, "OwnableUnauthorizedAccount");
      await exit.pause();
      await expect(exit.connect(user).requestExit(user.address, 0, { value: E(10) })).to.be.revertedWithCustomError(exit, "EnforcedPause");
    });
  });

  describe("OkysPool liquidity", function () {
    it("round-trips a deposit", async function () {
      await pool.connect(lp).deposit(lp.address, { value: E(100) });
      expect(await pool.totalAssets()).to.equal(E(100));
      const shares = await pool.balanceOf(lp.address);
      await expect(pool.connect(lp).withdraw(shares, lp.address)).to.changeEtherBalance(lp, E(100));
    });

    it("prices a second LP fairly after fees were earned", async function () {
      await pool.connect(lp).deposit(lp.address, { value: E(100) });
      const x = await requestExit(user, E(10));
      await pool.connect(fillerAcct).fill(x.id, x.recipient, x.amount, x.payout);
      await finalize(x);
      await pool.connect(other).deposit(other.address, { value: E(50) });
      const got = await pool.convertToAssets(await pool.balanceOf(other.address));
      expect(E(50) - got).to.be.lessThan(1000n); // rounding only
    });

    it("rejects plain HYPE transfers", async function () {
      await expect(lp.sendTransaction({ to: pool.target, value: E(1) })).to.be.reverted;
    });

    it("makes first-depositor inflation unprofitable", async function () {
      await pool.connect(other).deposit(other.address, { value: 1n });
      await pool.connect(lp).deposit(lp.address, { value: E(10) });
      const got = await pool.convertToAssets(await pool.balanceOf(lp.address));
      expect(E(10) - got).to.be.lessThan(E(0.000001));
    });
  });

  describe("fast exit flow", function () {
    beforeEach(async function () {
      await pool.connect(lp).deposit(lp.address, { value: E(100) });
    });

    it("fills, finalizes and splits the fee", async function () {
      const x = await requestExit(user, E(10));

      await expect(pool.connect(fillerAcct).fill(x.id, x.recipient, x.amount, x.payout)).to.changeEtherBalance(user, E(9.95));
      expect(await pool.outstanding()).to.equal(E(9.95));
      expect(await pool.totalAssets()).to.equal(E(100)); // no fee recognised yet

      await expect(finalize(x)).to.emit(pool, "Finalized").withArgs(x.id, user.address, E(10), E(0.04), E(0.01));
      expect(await pool.outstanding()).to.equal(0n);
      expect(await pool.protocolFees()).to.equal(E(0.01));
      expect(await pool.totalAssets()).to.equal(E(100.04));

      await expect(pool.collectProtocolFees()).to.changeEtherBalance(treasury, E(0.01));
      const shares = await pool.balanceOf(lp.address);
      await pool.connect(lp).withdraw(shares, lp.address);
      expect(await ethers.provider.getBalance(pool.target)).to.be.lessThan(1000n);
    });

    it("pays the user in full by the slow path when nobody fills", async function () {
      const x = await requestExit(user, E(10));
      await expect(finalize(x)).to.changeEtherBalance(user, E(10));
      expect(await pool.totalAssets()).to.equal(E(100));
      await expect(pool.connect(fillerAcct).fill(x.id, x.recipient, x.amount, x.payout)).to.be.revertedWithCustomError(pool, "WrongStatus");
    });

    it("credits a claim when slow-path delivery fails", async function () {
      const rejecting = await (await ethers.getContractFactory("RejectingRecipient")).deploy();
      const x = await requestExit(user, E(10), rejecting.target);
      await expect(finalize(x)).to.emit(pool, "SlowPathDelivered").withArgs(x.id, rejecting.target, E(10), false);
      expect(await pool.claimable(rejecting.target)).to.equal(E(10));
      expect(await pool.totalAssets()).to.equal(E(100)); // not LP money
      await rejecting.setAccept(true);
      await rejecting.claimFrom(pool.target);
      expect(await ethers.provider.getBalance(rejecting.target)).to.equal(E(10));
      expect(await pool.totalClaimable()).to.equal(0n);
    });

    it("only the filler can fill, and only once", async function () {
      const x = await requestExit(user, E(10));
      await expect(pool.connect(other).fill(x.id, x.recipient, x.amount, x.payout)).to.be.revertedWithCustomError(pool, "NotFiller");
      await pool.connect(fillerAcct).fill(x.id, x.recipient, x.amount, x.payout);
      await expect(pool.connect(fillerAcct).fill(x.id, x.recipient, x.amount, x.payout)).to.be.revertedWithCustomError(pool, "WrongStatus");
      await expect(pool.connect(fillerAcct).fill(99, user.address, E(1), E(2))).to.be.revertedWithCustomError(pool, "BadPayout");
    });

    it("only accepts repayments from the bridge, sent by the exit contract, with the right value", async function () {
      const x = await requestExit(user, E(10));
      await expect(pool.connect(other).finalizeExit(x.id, x.recipient, x.amount, x.payout, { value: x.amount })).to.be.revertedWithCustomError(pool, "NotBridge");
      await expect(finalize(x, other.address)).to.be.revertedWithCustomError(pool, "NotExitContract");
      await expect(bridge.execute(exit.target, pool.target, x.data, { value: E(9) })).to.be.revertedWithCustomError(pool, "BadValue");
      await finalize(x);
      await expect(finalize(x)).to.be.revertedWithCustomError(pool, "WrongStatus");
    });

    it("caps what can be outstanding and what is idle", async function () {
      await pool.setMaxOutstanding(E(15));
      const a = await requestExit(user, E(10));
      const b = await requestExit(user, E(10));
      await pool.connect(fillerAcct).fill(a.id, a.recipient, a.amount, a.payout);
      await expect(pool.connect(fillerAcct).fill(b.id, b.recipient, b.amount, b.payout)).to.be.revertedWithCustomError(pool, "OutstandingCapExceeded");

      await pool.setMaxOutstanding(E(1000));
      const shares = await pool.balanceOf(lp.address);
      await pool.connect(lp).withdraw((shares * 85n) / 100n, lp.address);
      await expect(pool.connect(fillerAcct).fill(b.id, b.recipient, b.amount, b.payout)).to.be.revertedWithCustomError(pool, "InsufficientLiquidity");
    });

    it("blocks LP withdrawals beyond idle liquidity", async function () {
      const x = await requestExit(user, E(50));
      await pool.connect(fillerAcct).fill(x.id, x.recipient, x.amount, x.payout);
      const shares = await pool.balanceOf(lp.address);
      await expect(pool.connect(lp).withdraw(shares, lp.address)).to.be.revertedWithCustomError(pool, "InsufficientLiquidity");
      await pool.connect(lp).withdraw(shares / 4n, lp.address);
      await finalize(x);
      await pool.connect(lp).withdraw(await pool.balanceOf(lp.address), lp.address);
    });

    it("a fill with wrong arguments is a loss the owner can write off", async function () {
      const x = await requestExit(user, E(10));
      // Filler mistake: wrong payout. The real exit will not match this fill.
      await pool.connect(fillerAcct).fill(x.id, x.recipient, x.amount, E(9.9));
      await expect(finalize(x)).to.changeEtherBalance(user, E(10)); // slow path pays again
      expect(await pool.outstanding()).to.equal(E(9.9));

      await expect(pool.connect(other).writeOff(x.id, x.recipient, x.amount, E(9.9))).to.be.revertedWithCustomError(pool, "OwnableUnauthorizedAccount");
      await pool.writeOff(x.id, x.recipient, x.amount, E(9.9));
      expect(await pool.outstanding()).to.equal(0n);
      expect(await pool.totalAssets()).to.equal(E(90.1));
    });

    it("recovers a written-off fill if the bridge repays later", async function () {
      const x = await requestExit(user, E(10));
      await pool.connect(fillerAcct).fill(x.id, x.recipient, x.amount, x.payout);
      await pool.writeOff(x.id, x.recipient, x.amount, x.payout);
      expect(await pool.totalAssets()).to.equal(E(90.05));
      await expect(finalize(x)).to.emit(pool, "Recovered");
      expect(await pool.totalAssets()).to.equal(E(100.05));
    });

    it("blocks re-entry from a recipient", async function () {
      const re = await (await ethers.getContractFactory("ReentrantRecipient")).deploy(pool.target);
      const x = await requestExit(user, E(10), re.target);
      await pool.connect(fillerAcct).fill(x.id, x.recipient, x.amount, x.payout);
      expect(await re.reentered()).to.equal(false);
      expect(await ethers.provider.getBalance(re.target)).to.equal(E(9.95));
    });

    it("pause stops deposits and fills but not withdrawals or repayments", async function () {
      const a = await requestExit(user, E(10));
      const b = await requestExit(user, E(10));
      await pool.connect(fillerAcct).fill(a.id, a.recipient, a.amount, a.payout);
      await pool.pause();
      await expect(pool.connect(lp).deposit(lp.address, { value: E(1) })).to.be.revertedWithCustomError(pool, "EnforcedPause");
      await expect(pool.connect(fillerAcct).fill(b.id, b.recipient, b.amount, b.payout)).to.be.revertedWithCustomError(pool, "EnforcedPause");
      await finalize(a);
      await finalize(b);
      await pool.connect(lp).withdraw(await pool.balanceOf(lp.address), lp.address);
    });
  });

  describe("admin", function () {
    it("links the exit contract once only", async function () {
      await expect(pool.setExitContract(other.address)).to.be.revertedWithCustomError(pool, "AlreadySet");
    });

    it("guards settings", async function () {
      await expect(pool.setProtocolFee(5001)).to.be.revertedWithCustomError(pool, "FeeTooHigh");
      await expect(pool.connect(other).setFiller(other.address)).to.be.revertedWithCustomError(pool, "OwnableUnauthorizedAccount");
      await expect(pool.connect(other).pause()).to.be.revertedWithCustomError(pool, "OwnableUnauthorizedAccount");
    });
  });
});

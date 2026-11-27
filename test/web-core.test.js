const { expect } = require("chai");
const hre = require("hardhat");
const { ethers, network } = hre;
const plainEthers = require("ethers");
const OkysCore = require("../web/okys-core");

const ARB_SYS = "0x0000000000000000000000000000000000000064";
const E = (n) => ethers.parseEther(String(n));

// The front end's logic, run against real contracts on a local chain.
describe("Okys web core", function () {
  let owner, fillerAcct, treasury, lp, user;
  let hypePool, hypeExit, token, mirror, tokenPool, tokenExit, core;

  beforeEach(async function () {
    [owner, fillerAcct, treasury, lp, user] = await ethers.getSigners();
    const arb = await (await ethers.getContractFactory("MockArbSys")).deploy();
    await network.provider.send("hardhat_setCode", [ARB_SYS, await ethers.provider.getCode(arb.target)]);

    const bridge = await (await ethers.getContractFactory("MockBridge")).deploy();
    hypePool = await (await ethers.getContractFactory("OkysPool")).deploy(owner.address, bridge.target, fillerAcct.address, treasury.address, 2000, E(100));
    hypeExit = await (await ethers.getContractFactory("OkysExit")).deploy(owner.address, hypePool.target, 50, E(0.1), E(50));
    await hypePool.setExitContract(hypeExit.target);

    const ERC20 = await ethers.getContractFactory("MockERC20");
    token = await ERC20.deploy("Probe", "PROBE");
    mirror = await ERC20.deploy("Probe", "PROBE");
    const tokenBridge = await (await ethers.getContractFactory("MockTokenBridge")).deploy();
    await tokenBridge.register(token.target, mirror.target);
    tokenPool = await (await ethers.getContractFactory("OkysTokenPool")).deploy(owner.address, fillerAcct.address, treasury.address, 2000);
    tokenExit = await (await ethers.getContractFactory("OkysTokenExit")).deploy(
      owner.address, tokenPool.target, await tokenPool.RECEIVER_INIT_CODE_HASH(), tokenBridge.target, tokenBridge.target, 100
    );
    await tokenPool.setMaxOutstanding(mirror.target, E(1000));
    await token.mint(user.address, E(500));
    await mirror.mint(lp.address, E(1000));

    const config = { contracts: { hypeExit: hypeExit.target, hypePool: hypePool.target, tokenExit: tokenExit.target, tokenPool: tokenPool.target } };
    core = OkysCore.create(plainEthers, config, { elysium: ethers.provider, hyperevm: ethers.provider });
  });

  it("reports which products are configured", async function () {
    expect(core.has).to.deep.equal({ hype: true, token: true });
    const none = OkysCore.create(plainEthers, { contracts: {} }, { elysium: ethers.provider, hyperevm: ethers.provider });
    expect(none.has).to.deep.equal({ hype: false, token: false });
  });

  it("HYPE: LP deposit, quote, exit, status, withdraw", async function () {
    let q = await core.hypeQuote(E(10));
    expect(q.payout).to.equal(E(9.95));
    expect(q.problem).to.equal(null);
    expect(q.fastAvailable).to.equal(false); // pool is empty

    await core.hypeDeposit(lp, E(100));
    let info = await core.hypePoolInfo(lp.address);
    expect(info.total).to.equal(E(100));
    expect(info.value).to.equal(E(100));

    q = await core.hypeQuote(E(10));
    expect(q.fastAvailable).to.equal(true);
    expect((await core.hypeQuote(E(0.01))).problem).to.match(/minimum/);
    expect((await core.hypeQuote(E(60))).problem).to.match(/maximum/);

    const x = await core.hypeExit(user, E(10), user.address, q.payout);
    expect(await core.exitStatus(x)).to.equal("waiting");
    await hypePool.connect(fillerAcct).fill(x.id, x.recipient, x.amount, x.payout);
    expect(await core.exitStatus(x)).to.equal("filled");

    await core.hypeWithdraw(lp, E(40));
    info = await core.hypePoolInfo(lp.address);
    expect(E(60) - info.value).to.be.lessThan(1000n);
  });

  it("tokens: lookup, LP deposit, quote, approve and exit, status, withdraw", async function () {
    const info = await core.tokenInfo(token.target, user.address);
    expect(info.symbol).to.equal("PROBE");
    expect(info.mirror).to.equal(mirror.target);
    expect(info.bridgeable).to.equal(true);
    expect(info.balance).to.equal(E(500));

    const steps = [];
    await core.tokenDeposit(lp, mirror.target, E(1000), (s) => steps.push(s));
    expect(steps).to.deep.equal(["approve", "deposit"]);
    let p = await core.tokenPoolInfo(mirror.target, lp.address);
    expect(p.total).to.equal(E(1000));
    expect(p.enabled).to.equal(true);

    const q = await core.tokenQuote(info, E(100));
    expect(q.payout).to.equal(E(99));
    expect(q.fastAvailable).to.equal(true);
    expect((await core.tokenQuote(info, E(600))).problem).to.match(/balance/);

    const exitSteps = [];
    const x = await core.tokenExit(user, info, E(100), user.address, q.payout, (s) => exitSteps.push(s));
    expect(exitSteps).to.deep.equal(["approve", "exit"]);
    expect(await core.exitStatus(x)).to.equal("waiting");
    await tokenPool.connect(fillerAcct).fill(x.id, x.mirror, x.recipient, x.amount, x.payout);
    expect(await core.exitStatus(x)).to.equal("filled");
    expect(await mirror.balanceOf(user.address)).to.equal(E(99));

    await core.tokenWithdraw(lp, mirror.target, E(500));
    p = await core.tokenPoolInfo(mirror.target, lp.address);
    expect(E(500) - p.value).to.be.lessThan(1000n);
  });

  it("tokens: flags a token that is not on the mirror bridge", async function () {
    const junk = await (await ethers.getContractFactory("MockERC20")).deploy("Junk", "JUNK");
    const info = await core.tokenInfo(junk.target, user.address);
    expect(info.bridgeable).to.equal(false);
    expect((await core.tokenQuote(info, 1n)).problem).to.match(/mirror bridge/);
  });
});

// Local demo: deploys everything, with mock bridges, to a local Hardhat node and points
// the web app at it. One local chain plays both Elysium and HyperEVM.
//
//   terminal 1:  npx hardhat node
//   terminal 2:  npx hardhat run scripts/local-demo.js --network localhost
//                node scripts/local-relayer.js
//   terminal 3:  node scripts/serve.js        then open http://localhost:4173 and click Open app
//
// Uses Hardhat's public test accounts. Never send real funds to them.
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");

const ARB_SYS = "0x0000000000000000000000000000000000000064";
const E = (n) => ethers.parseEther(String(n));

async function main() {
  if (network.name !== "localhost" || (await ethers.provider.getNetwork()).chainId !== 31337n) {
    throw new Error("Local demo only. Run with --network localhost");
  }
  const [owner, filler, lp, user] = await ethers.getSigners();
  const deploy = async (name, ...args) => {
    const c = await (await ethers.getContractFactory(name)).deploy(...args);
    await c.waitForDeployment();
    return c;
  };

  // Mock ArbSys at the precompile address.
  const arb = await deploy("MockArbSys");
  await network.provider.send("hardhat_setCode", [ARB_SYS, await ethers.provider.getCode(arb.target)]);

  // HYPE product.
  const bridge = await deploy("MockBridge");
  const hypePool = await deploy("OkysPool", owner.address, bridge.target, filler.address, owner.address, 2000, E(500));
  const hypeExit = await deploy("OkysExit", owner.address, hypePool.target, 50, E(0.1), E(50));
  await (await hypePool.setExitContract(hypeExit.target)).wait();
  await (await hypePool.connect(lp).deposit(lp.address, { value: E(200) })).wait();

  // Token product, with a test token "PROBE".
  const token = await deploy("MockERC20", "Probe", "PROBE");
  const mirror = await deploy("MockERC20", "Probe", "PROBE");
  const tokenBridge = await deploy("MockTokenBridge");
  await (await tokenBridge.register(token.target, mirror.target)).wait();
  const tokenPool = await deploy("OkysTokenPool", owner.address, filler.address, owner.address, 2000);
  const tokenExit = await deploy("OkysTokenExit", owner.address, tokenPool.target, await tokenPool.RECEIVER_INIT_CODE_HASH(), tokenBridge.target, tokenBridge.target, 100);
  await (await tokenPool.setMaxOutstanding(mirror.target, E(100000))).wait();
  await (await mirror.mint(lp.address, E(50000))).wait();
  await (await mirror.connect(lp).approve(tokenPool.target, E(50000))).wait();
  await (await tokenPool.connect(lp).deposit(mirror.target, E(50000), lp.address)).wait();
  await (await token.mint(user.address, E(10000))).wait();
  await (await mirror.mint(user.address, E(1000))).wait(); // so the user can try being an LP too

  const local = { chainId: 31337, name: "Local demo", rpcUrl: "http://127.0.0.1:8545", explorer: "" };
  const config = {
    elysium: local,
    hyperevm: local,
    contracts: { hypeExit: hypeExit.target, hypePool: hypePool.target, tokenExit: tokenExit.target, tokenPool: tokenPool.target },
    tokens: [{ symbol: "PROBE", elysium: token.target, mirror: mirror.target }],
    slowRoute: "the bridge's challenge period",
    slowRouteHours: 24,
  };
  fs.writeFileSync(
    path.join(__dirname, "..", "web", "config.js"),
    "// Written by scripts/local-demo.js. Local demo only.\nwindow.OKYS_CONFIG = " + JSON.stringify(config, null, 2) + ";\n"
  );
  fs.writeFileSync(
    path.join(__dirname, "..", "local-demo.json"),
    JSON.stringify({ ...config.contracts, bridge: bridge.target, token: token.target, mirror: mirror.target }, null, 2)
  );

  console.log("Deployed. web/config.js now points at the local chain.");
  console.log("Demo user (import into MetaMask to click through):", user.address);
  console.log("  It is Hardhat test account #3. `npx hardhat node` prints its private key.");
  console.log("  It holds 10000 HYPE and 10000 PROBE. Add network http://127.0.0.1:8545, chain id 31337.");
}

main().catch((e) => { console.error(e); process.exit(1); });

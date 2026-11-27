// Step 2. Run on Elysium:  POOL=0x... npx hardhat run scripts/2-deploy-exit.js --network elysium
const { ethers } = require("hardhat");

async function main() {
  const [deployer] = await ethers.getSigners();
  if (!process.env.POOL) throw new Error("Set POOL to the OkysPool address on HyperEVM");

  const owner = process.env.OWNER || deployer.address;
  const feeBps = process.env.FEE_BPS || 50; // 0.5%
  const minAmount = ethers.parseEther(process.env.MIN_HYPE || "0.1");
  const maxAmount = ethers.parseEther(process.env.MAX_HYPE || "25");

  const exit = await (await ethers.getContractFactory("OkysExit")).deploy(
    owner, process.env.POOL, feeBps, minAmount, maxAmount
  );
  await exit.waitForDeployment();
  console.log("OkysExit:", await exit.getAddress());
}

main().catch((e) => { console.error(e); process.exit(1); });

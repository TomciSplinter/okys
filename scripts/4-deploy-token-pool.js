// Step 4 (tokens). Run on HyperEVM:  npx hardhat run scripts/4-deploy-token-pool.js --network hyperevm
const { ethers } = require("hardhat");

async function main() {
  const [deployer] = await ethers.getSigners();
  const owner = process.env.OWNER || deployer.address;
  const filler = process.env.FILLER || deployer.address;
  const treasury = process.env.TREASURY || deployer.address;
  const protocolFeeBps = process.env.PROTOCOL_FEE_BPS || 2000;

  const pool = await (await ethers.getContractFactory("OkysTokenPool")).deploy(owner, filler, treasury, protocolFeeBps);
  await pool.waitForDeployment();
  console.log("OkysTokenPool:", await pool.getAddress());
  console.log("RECEIVER_INIT_CODE_HASH:", await pool.RECEIVER_INIT_CODE_HASH());
  console.log("Pass both to step 5. No token can be used until you run step 6 for it.");
}

main().catch((e) => { console.error(e); process.exit(1); });

// Step 5 (tokens). Run on Elysium:
//   POOL=0x... INIT_HASH=0x... BRIDGE_FACTORY=0x... ROUTER=0x... \
//   npx hardhat run scripts/5-deploy-token-exit.js --network elysium
// BRIDGE_FACTORY and ROUTER are Elysium's bridge factory and gateway router on Elysium.
// From Elysium's "Bridging Elysium tokens to HyperEVM" guide (read 2026-11-27, verify them):
//   testnet  BRIDGE_FACTORY=0xb94A38a4aC46970559E89E566f2486a3Fc56BE5a  ROUTER=0x89659883a9d980925733B0A698F117AAb65ac718
//   mainnet  BRIDGE_FACTORY=0x209B0476ec33841c661f41C0C260A3b8aF94164A  ROUTER=0x61EbbC3A29f1970aF2Ce862bA9c5364832E14d17 INIT_HASH must be the value printed
// by step 4: a wrong value sends users' tokens to addresses nobody can empty.
const { ethers } = require("hardhat");

async function main() {
  const [deployer] = await ethers.getSigners();
  for (const k of ["POOL", "INIT_HASH", "BRIDGE_FACTORY", "ROUTER"]) {
    if (!process.env[k]) throw new Error(`Set ${k}`);
  }
  const owner = process.env.OWNER || deployer.address;
  const feeBps = process.env.FEE_BPS || 100; // 1%

  const exit = await (await ethers.getContractFactory("OkysTokenExit")).deploy(
    owner, process.env.POOL, process.env.INIT_HASH, process.env.BRIDGE_FACTORY, process.env.ROUTER, feeBps
  );
  await exit.waitForDeployment();
  console.log("OkysTokenExit:", await exit.getAddress());
}

main().catch((e) => { console.error(e); process.exit(1); });

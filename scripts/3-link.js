// Step 3. Run on HyperEVM:  POOL=0x... EXIT=0x... npx hardhat run scripts/3-link.js --network hyperevm
// One-time and irreversible. Double-check EXIT is the OkysExit address on Elysium.
const { ethers } = require("hardhat");

async function main() {
  if (!process.env.POOL || !process.env.EXIT) throw new Error("Set POOL and EXIT");
  const pool = await ethers.getContractAt("OkysPool", process.env.POOL);
  await (await pool.setExitContract(process.env.EXIT)).wait();
  console.log("Linked. exitContract =", await pool.exitContract());
}

main().catch((e) => { console.error(e); process.exit(1); });

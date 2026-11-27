// Step 6 (tokens). Run on HyperEVM, once per token:
//   POOL=0x... MIRROR=0x... CAP=<amount in whole tokens> npx hardhat run scripts/6-enable-token.js --network hyperevm
// MIRROR is the token's mirror address on HyperEVM. CAP is the most LPs can lose to a bad fill.
const { ethers } = require("hardhat");

async function main() {
  for (const k of ["POOL", "MIRROR", "CAP"]) if (!process.env[k]) throw new Error(`Set ${k}`);
  const erc20 = await ethers.getContractAt(["function decimals() view returns (uint8)", "function symbol() view returns (string)"], process.env.MIRROR);
  const cap = ethers.parseUnits(process.env.CAP, await erc20.decimals());
  const pool = await ethers.getContractAt("OkysTokenPool", process.env.POOL);
  await (await pool.setMaxOutstanding(process.env.MIRROR, cap)).wait();
  console.log(`Enabled ${await erc20.symbol()} with cap ${process.env.CAP}`);
}

main().catch((e) => { console.error(e); process.exit(1); });

// Step 1. Run on HyperEVM:  npx hardhat run scripts/1-deploy-pool.js --network hyperevm
const { ethers, network } = require("hardhat");

// Elysium mainnet rollup Bridge on HyperEVM, from elysium.kinetiq.xyz/docs/contract-addresses
// (read 2026-11-27). Verify it yourself before deploying. Testnet: set BRIDGE.
const MAINNET_BRIDGE = "0x503D572157113fAaaD4DbeD2647Bb10b949216B6";

async function main() {
  const [deployer] = await ethers.getSigners();
  const bridge = process.env.BRIDGE || (network.name === "hyperevm" ? MAINNET_BRIDGE : null);
  if (!bridge) throw new Error("Set BRIDGE to the rollup Bridge address on this network");

  const owner = process.env.OWNER || deployer.address;
  const filler = process.env.FILLER || deployer.address;
  const treasury = process.env.TREASURY || deployer.address;
  const protocolFeeBps = process.env.PROTOCOL_FEE_BPS || 2000; // 20% of exit fees
  const maxOutstanding = ethers.parseEther(process.env.MAX_OUTSTANDING_HYPE || "100"); // LP loss cap

  const pool = await (await ethers.getContractFactory("OkysPool")).deploy(
    owner, bridge, filler, treasury, protocolFeeBps, maxOutstanding
  );
  await pool.waitForDeployment();
  console.log("OkysPool:", await pool.getAddress());
  console.log({ owner, bridge, filler, treasury, protocolFeeBps, maxOutstanding: maxOutstanding.toString() });
}

main().catch((e) => { console.error(e); process.exit(1); });

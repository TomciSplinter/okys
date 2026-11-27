// Testnet helper. Deploys a plain test token on Elysium testnet, mints you a supply and
// creates its escrow wallet on the mirror bridge.
//   BRIDGE_FACTORY=0xb94A38a4aC46970559E89E566f2486a3Fc56BE5a npx hardhat run scripts/testnet-token.js --network elysiumTestnet
// Afterwards, register its mirror on HyperEVM testnet by following Elysium's guide
// "Bridging Elysium tokens to HyperEVM" (createAndRegisterL1Mirror).
const { ethers, network } = require("hardhat");

async function main() {
  if (network.name !== "elysiumTestnet") throw new Error("Testnet only: this token has an open mint function");
  if (!process.env.BRIDGE_FACTORY) throw new Error("Set BRIDGE_FACTORY");
  const [me] = await ethers.getSigners();
  const name = process.env.TOKEN_NAME || "Okys Test";
  const symbol = process.env.TOKEN_SYMBOL || "OKT";

  const token = await (await ethers.getContractFactory("MockERC20")).deploy(name, symbol);
  await token.waitForDeployment();
  await (await token.mint(me.address, ethers.parseEther("1000000"))).wait();

  const factory = await ethers.getContractAt(
    ["function createL2Wallet(address) returns (address)", "function l2WalletFor(address) view returns (address)", "function expectedL1Mirror(address) view returns (address)"],
    process.env.BRIDGE_FACTORY
  );
  await (await factory.createL2Wallet(token.target)).wait();

  console.log("Token on Elysium testnet:", token.target, `(${name} / ${symbol} / 18 decimals)`);
  console.log("Escrow wallet:", await factory.l2WalletFor(token.target));
  console.log("Mirror address on HyperEVM testnet (after you register it):", await factory.expectedL1Mirror(token.target));
}

main().catch((e) => { console.error(e); process.exit(1); });

require("@nomicfoundation/hardhat-ethers");
require("@nomicfoundation/hardhat-chai-matchers");

const accounts = process.env.DEPLOYER_KEY ? [process.env.DEPLOYER_KEY] : [];

/** @type import('hardhat/config').HardhatUserConfig */
module.exports = {
  solidity: {
    version: "0.8.24",
    settings: {
      optimizer: { enabled: true, runs: 200 },
      // "paris" avoids PUSH0/MCOPY. Raise it once you have confirmed what both chains support.
      evmVersion: "paris",
    },
  },
  networks: {
    localhost: { url: "http://127.0.0.1:8545" },
    // Chain ids from public docs. RPC URLs come from your environment: check them
    // against the official Elysium and Hyperliquid docs before use.
    elysium: { url: process.env.ELYSIUM_RPC || "", chainId: 99901, accounts },
    elysiumTestnet: { url: process.env.ELYSIUM_TESTNET_RPC || "", chainId: 99801, accounts },
    hyperevm: { url: process.env.HYPEREVM_RPC || "", chainId: 999, accounts },
    hyperevmTestnet: { url: process.env.HYPEREVM_TESTNET_RPC || "", chainId: 998, accounts },
  },
};

// Optional: compile with the solc npm package instead of downloading a native compiler.
// Useful offline or behind a firewall: USE_SOLCJS=1 npx hardhat test
if (process.env.USE_SOLCJS) {
  const { subtask } = require("hardhat/config");
  const { TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD } = require("hardhat/builtin-tasks/task-names");
  subtask(TASK_COMPILE_SOLIDITY_GET_SOLC_BUILD, async (args, hre, runSuper) => {
    if (args.solcVersion === "0.8.24") {
      return {
        compilerPath: require.resolve("solc/soljson.js"),
        isSolcJs: true,
        version: args.solcVersion,
        longVersion: require("solc/package.json").version,
      };
    }
    return runSuper();
  });
}

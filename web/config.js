// Okys front-end settings. Fill in your contract addresses after deploying.
// `scripts/local-demo.js` overwrites this file for the local demo; this is the testnet template.
window.OKYS_CONFIG = {
  elysium: {
    chainId: 99801,
    name: "Elysium Testnet",
    rpcUrl: "https://testnet-rpc.elysium.kinetiq.xyz",
    explorer: "https://elysium.kinetiq.xyz/testnet-explorer",
  },
  hyperevm: {
    chainId: 998,
    name: "HyperEVM Testnet",
    rpcUrl: "https://rpc.hyperliquid-testnet.xyz/evm",
    explorer: "",
  },
  contracts: {
    hypeExit: "",   // OkysExit on Elysium
    hypePool: "",   // OkysPool on HyperEVM
    tokenExit: "",  // OkysTokenExit on Elysium
    tokenPool: "",  // OkysTokenPool on HyperEVM
  },
  // Optional shortcuts shown as buttons: [{ symbol, elysium: "0x...", mirror: "0x..." }]
  tokens: [],
  // How long the normal bridge route takes. Shown next to the quote. Check Elysium's docs.
  slowRoute: "the bridge's challenge period",
};

// Landing page extras. The landing page does not load the wallet library. Only if contract
// addresses are set in config.js does it fetch that library, after the page has settled,
// to show the live pool numbers in the Earn section.
(function () {
  const cfg = window.OKYS_CONFIG || {}, c = cfg.contracts || {};
  const isSet = (a) => typeof a === "string" && /^0x[0-9a-fA-F]{40}$/.test(a) && !/^0x0{40}$/.test(a);
  if (!isSet(c.hypeExit) || !isSet(c.hypePool)) return;

  const load = (src) => new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src; s.onload = resolve; s.onerror = reject;
    document.head.appendChild(s);
  });
  const $ = (id) => document.getElementById(id);

  function start() {
    load("vendor/ethers.umd.min.js").then(() => load("okys-core.js")).then(() => {
      const core = OkysCore.create(ethers, cfg);
      const fmt = (wei) => {
        const n = Number(ethers.formatEther(wei));
        return n.toLocaleString("en-US", { maximumFractionDigits: n < 10 ? 2 : n < 1000 ? 1 : 0 }) + " HYPE";
      };
      async function tick() {
        try {
          const [info, q] = await Promise.all([core.hypePoolInfo(null), core.hypeQuote(ethers.parseEther("1"))]);
          $("st-pool").textContent = fmt(info.total);
          $("st-idle").textContent = fmt(info.idle);
          $("st-fee").textContent = Number(q.feeBps) / 100 + "%";
          $("stats").hidden = false;
        } catch (e) {}
      }
      tick();
      setInterval(tick, 20000);
    }).catch(() => {});
  }
  if ("requestIdleCallback" in window) requestIdleCallback(start, { timeout: 3000 }); else setTimeout(start, 1200);
})();

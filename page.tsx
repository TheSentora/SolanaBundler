"use client";

import { useState, useRef } from "react";

export default function PumpMasterPage() {
  const [mode, setMode] = useState<"sell" | "buy">("sell");
  const [masterKey, setMasterKey] = useState("");
  const [altKeys, setAltKeys] = useState("");
  const [tokenMint, setTokenMint] = useState("");
  const [solAmount, setSolAmount] = useState("0.1");
  const [slippageBps, setSlippageBps] = useState("100");
  const [priorityMicrolamports, setPriorityMicrolamports] = useState("50000");
  const [showMaster, setShowMaster] = useState(false);
  const [running, setRunning] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [error, setError] = useState("");
  const logsEndRef = useRef<HTMLDivElement>(null);

  const start = async () => {
    setError("");
    setLogs([]);

    if (!altKeys.trim()) { setError("At least one alt key required."); return; }
    if (!tokenMint.trim()) { setError("Token mint required."); return; }

    if (mode === "sell" && !masterKey.trim()) { setError("Master key required for sell."); return; }
    if (mode === "buy" && (!solAmount || Number(solAmount) <= 0)) { setError("SOL amount must be > 0."); return; }

    const alts = altKeys.split(/[\n,]+/).map(k => k.trim()).filter(Boolean);
    if (!alts.length) { setError("No valid alt keys."); return; }

    setRunning(true);

    const payload: any = {
      mode,
      altKeys: alts,
      tokenMint: tokenMint.trim(),
      slippageBps: Number(slippageBps),
      priorityMicrolamports: Number(priorityMicrolamports),
    };

    if (mode === "sell") payload.masterKey = masterKey.trim();
    if (mode === "buy") payload.solAmountPerWallet = Number(solAmount);

    const res = await fetch("/api/pump-master", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    if (!res.ok || !res.body) {
      setError("Failed to start.");
      setRunning(false);
      return;
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split("\n");
      buf = lines.pop() || "";
      for (const line of lines) {
        if (line.startsWith("data: ")) {
          const msg = line.slice(6);
          if (msg === "__DONE__") { setRunning(false); return; }
          setLogs(prev => [...prev.slice(-499), msg]);
          setTimeout(() => logsEndRef.current?.scrollIntoView({ behavior: "smooth" }), 50);
        }
      }
    }
    setRunning(false);
  };

  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-white">Bundler</h1>
        <p className="text-xs text-zinc-500 mt-1">Bundle buy or collect &amp; sell tokens across multiple wallets via Jupiter.</p>
      </div>

      {/* Mode Toggle */}
      <div className="flex rounded-lg border border-zinc-800 overflow-hidden">
        <button onClick={() => !running && setMode("buy")}
          className={`flex-1 py-2 text-sm font-semibold transition-colors ${mode === "buy" ? "bg-[#00E5FF] text-black" : "bg-zinc-900 text-zinc-500 hover:text-zinc-300"}`}>
          Buy
        </button>
        <button onClick={() => !running && setMode("sell")}
          className={`flex-1 py-2 text-sm font-semibold transition-colors ${mode === "sell" ? "bg-[#00E5FF] text-black" : "bg-zinc-900 text-zinc-500 hover:text-zinc-300"}`}>
          Sell
        </button>
      </div>

      <div className="rounded-xl border border-zinc-800 bg-[#0a0a0a] p-5 space-y-4">

        <div className="space-y-1.5">
          <label className="text-xs text-zinc-400 font-medium">Token Mint</label>
          <input value={tokenMint} onChange={e => setTokenMint(e.target.value)} disabled={running}
            placeholder="Token CA"
            className="w-full rounded-lg bg-zinc-900 border border-zinc-800 px-3 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-zinc-600 disabled:opacity-50" />
        </div>

        {mode === "sell" && (
          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400 font-medium">Master Wallet Private Key</label>
            <div className="relative">
              <input value={masterKey} onChange={e => setMasterKey(e.target.value)} disabled={running}
                type={showMaster ? "text" : "password"} placeholder="Base58 private key"
                className="w-full rounded-lg bg-zinc-900 border border-zinc-800 px-3 py-2.5 pr-10 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-zinc-600 disabled:opacity-50" />
              <button type="button" onClick={() => setShowMaster(v => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 transition">
                {showMaster
                  ? <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/><path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/><line x1="1" y1="1" x2="23" y2="23" stroke="currentColor" strokeWidth="2" strokeLinecap="round"/></svg>
                  : <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" stroke="currentColor" strokeWidth="2"/><circle cx="12" cy="12" r="3" stroke="currentColor" strokeWidth="2"/></svg>}
              </button>
            </div>
            <p className="text-[11px] text-zinc-600">Never stored. Used only in memory to sign transactions.</p>
          </div>
        )}

        <div className="space-y-1.5">
          <label className="text-xs text-zinc-400 font-medium">{mode === "sell" ? "Alt Wallet Private Keys" : "Wallet Private Keys"}</label>
          <textarea value={altKeys} onChange={e => setAltKeys(e.target.value)} disabled={running}
            rows={4} placeholder="One base58 key per line or comma separated"
            className="w-full rounded-lg bg-zinc-900 border border-zinc-800 px-3 py-2.5 text-sm text-white placeholder:text-zinc-600 focus:outline-none focus:border-zinc-600 disabled:opacity-50 resize-none font-mono text-xs" />
          <p className="text-[11px] text-zinc-600">{altKeys.split(/[\n,]+/).filter(k => k.trim()).length} wallets detected</p>
        </div>

        <div className={`grid gap-3 ${mode === "buy" ? "grid-cols-3" : "grid-cols-2"}`}>
          {mode === "buy" && (
            <div className="space-y-1.5">
              <label className="text-xs text-zinc-400 font-medium">SOL per wallet</label>
              <input value={solAmount} onChange={e => setSolAmount(e.target.value)} disabled={running}
                type="number" min="0.001" step="0.01"
                className="w-full rounded-lg bg-zinc-900 border border-zinc-800 px-3 py-2.5 text-sm text-white focus:outline-none focus:border-zinc-600 disabled:opacity-50" />
            </div>
          )}
          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400 font-medium">Slippage (bps)</label>
            <input value={slippageBps} onChange={e => setSlippageBps(e.target.value)} disabled={running}
              type="number" min="10" step="10"
              className="w-full rounded-lg bg-zinc-900 border border-zinc-800 px-3 py-2.5 text-sm text-white focus:outline-none focus:border-zinc-600 disabled:opacity-50" />
          </div>
          <div className="space-y-1.5">
            <label className="text-xs text-zinc-400 font-medium">Priority (μlamp)</label>
            <input value={priorityMicrolamports} onChange={e => setPriorityMicrolamports(e.target.value)} disabled={running}
              type="number" min="0" step="10000"
              className="w-full rounded-lg bg-zinc-900 border border-zinc-800 px-3 py-2.5 text-sm text-white focus:outline-none focus:border-zinc-600 disabled:opacity-50" />
          </div>
        </div>

        {error && <p className="text-xs text-red-400 bg-red-500/10 border border-red-500/20 rounded-lg px-3 py-2">{error}</p>}

        <button onClick={running ? () => setRunning(false) : start}
          className={`w-full rounded-lg py-2.5 text-sm font-semibold transition-colors ${
            running
              ? "bg-red-500/20 text-red-400 border border-red-500/30 hover:bg-red-500/30"
              : "bg-[#00E5FF] text-black hover:bg-[#00cce6]"
          }`}>
          {running ? "⏹ Stop" : mode === "buy" ? "▶ Bundle Buy" : "▶ Collect & Sell"}
        </button>
      </div>

      <div className="rounded-xl border border-zinc-800 bg-[#050505] p-4">
        <div className="flex items-center justify-between mb-3">
          <span className="text-xs font-medium text-zinc-400">Logs</span>
          <button onClick={() => setLogs([])} className="text-xs text-zinc-600 hover:text-zinc-400 transition">Clear</button>
        </div>
        <div className="h-80 overflow-y-auto space-y-1 font-mono text-xs">
          {logs.length === 0
            ? <p className="text-zinc-600">Waiting for activity...</p>
            : logs.map((line, i) => (
              <p key={i} className={`leading-relaxed ${line.includes("❌") ? "text-red-400" : line.includes("✅") ? "text-green-400" : line.includes("Alt #") || line.includes("Wallet #") ? "text-[#00E5FF]" : "text-zinc-400"}`}>
                {line}
              </p>
            ))}
          <div ref={logsEndRef} />
        </div>
      </div>
    </div>
  );
}
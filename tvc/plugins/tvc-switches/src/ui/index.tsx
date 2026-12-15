import { useState } from "react";
import { usePluginAction, usePluginData } from "@paperclipai/plugin-sdk/ui";

type Usage = { h5: number | null; d7: number | null };
type Snapshot = { at: string; ceiling: number; companies: Record<string, { usage: Record<string, Usage>; active: string }> };
type Status = { company: string; content: string; account: string; usage: Snapshot | null };

function Bar({ name, v, ceiling }: { name: string; v: number | null; ceiling: number }) {
  const pct = Math.round((v ?? 0) * 100);
  const color = v != null && v >= ceiling ? "#dc2626" : pct >= 50 ? "#d97706" : "#16a34a";
  return (
    <div style={{ display: "flex", alignItems: "center", gap: 6, fontSize: 11 }}>
      <span style={{ width: 18, opacity: 0.7 }}>{name}</span>
      <div role="progressbar" aria-label={`${name} usage`} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}
        style={{ flex: 1, height: 6, borderRadius: 3, background: "rgba(127,127,127,.25)", overflow: "hidden" }}>
        <div style={{ width: `${Math.min(pct, 100)}%`, height: "100%", background: color }} />
      </div>
      <span style={{ width: 30, textAlign: "right" }}>{v == null ? "?" : `${pct}%`}</span>
    </div>
  );
}

function Switch({ label, line, target, busy, onSet }: {
  label: string; line: string; target: "company" | "content"; busy: string | null; onSet: (t: string, to: string) => void;
}) {
  const on = /: on$/.test(line);
  const btn = (to: "on" | "off") => (
    <button type="button" disabled={!!busy} onClick={() => onSet(target, to)} aria-pressed={on === (to === "on")}
      style={{ fontSize: 11, padding: "2px 10px", borderRadius: 4, cursor: "pointer", color: "inherit",
        border: "1px solid rgba(127,127,127,.4)", background: on === (to === "on") ? "rgba(37,99,235,.25)" : "transparent" }}>
      {busy === `${target}:${to}` ? "…" : to === "on" ? "On" : "Off"}
    </button>
  );
  return (
    <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 8 }}>
      <span><strong>{label}</strong> <span style={{ opacity: 0.7 }}>{line.replace(/^\w+: /, "")}</span></span>
      <span style={{ display: "flex", gap: 4 }}>{btn("on")}{btn("off")}</span>
    </div>
  );
}

export function SwitchesPanel() {
  const { data, loading, error, refresh } = usePluginData<Status>("status");
  const set = usePluginAction("set");
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState("");

  const onSet = async (target: string, to: string) => {
    setBusy(`${target}:${to}`);
    setMsg("");
    try {
      await set({ target, to });
      refresh();
    } catch (e) {
      setMsg(`Failed: ${(e as Error).message}`);
    } finally {
      setBusy(null);
    }
  };

  const companies = data?.usage ? Object.values(data.usage.companies) : [];
  return (
    <div style={{ padding: "8px 12px", display: "grid", gap: 8, fontSize: 12 }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <strong>TVC switches</strong>
        <button type="button" onClick={refresh} disabled={loading} aria-label="Refresh"
          style={{ background: "none", border: 0, cursor: "pointer", opacity: 0.7, fontSize: 12, color: "inherit" }}>{loading ? "…" : "↻"}</button>
      </div>
      {error && <div style={{ color: "#dc2626" }}>{error.message}</div>}
      {data && <>
        <Switch label="Company" line={data.company} target="company" busy={busy} onSet={onSet} />
        <Switch label="Content" line={data.content} target="content" busy={busy} onSet={onSet} />
      </>}
      {data && <div style={{ fontSize: 11, opacity: 0.8 }}>Claude account for agents</div>}
      {companies.slice(0, 1).map((c) => Object.entries(c.usage).map(([acct, u]) => (
        <div key={acct} style={{ display: "grid", gap: 3, padding: 6, borderRadius: 6,
          border: `1px solid ${acct === data?.account ? "#2563eb" : "rgba(127,127,127,.3)"}` }}>
          <span style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <span style={{ textTransform: "capitalize", fontWeight: 600 }}>{acct}{acct === data?.account ? " · in use" : ""}</span>
            {acct !== data?.account && <button type="button" disabled={!!busy} onClick={() => onSet("account", acct)}
              style={{ fontSize: 11, padding: "2px 10px", borderRadius: 4, cursor: "pointer", color: "inherit",
                border: "1px solid rgba(127,127,127,.4)", background: "transparent" }}>
              {busy === `account:${acct}` ? "…" : "Use"}</button>}
          </span>
          <Bar name="5h" v={u.h5} ceiling={data!.usage!.ceiling} />
          <Bar name="7d" v={u.d7} ceiling={data!.usage!.ceiling} />
        </div>
      )))}
      {data?.usage && <div style={{ fontSize: 10, opacity: 0.6 }}>
        Pauses at {Math.round(data.usage.ceiling * 100)}% · checked {new Date(data.usage.at).toLocaleTimeString()}</div>}
      {msg && <div role="status" style={{ fontSize: 11, opacity: 0.8 }}>{msg}</div>}
    </div>
  );
}

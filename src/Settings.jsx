import React, { useState } from "react";
import { MapPin, Plus, Trash2 } from "lucide-react";
import { fmt } from "./domain";
import { mapsLink } from "../supabase/functions/_shared/shop";
export function Address({ db }) {
  const link = mapsLink(db);
  return (
    <section className="locationCard">
      <div>
        <strong>
          <MapPin />
          {db.branch_name || db.name || "Pangkas"}
        </strong>
        <small>{db.address || "Alamat belum diatur"}</small>
      </div>
      {link && (
        <a href={link} rel="noreferrer">
          Buka di Google Maps
        </a>
      )}
    </section>
  );
}
function Editor({ db, run, kind }) {
  const [cfg, set] = useState({ ...db }),
    [error, E] = useState("");
  const staff = kind === "staff";
  const [rows, R] = useState(() =>
    kind === "rules"
      ? []
      : (staff ? db.staff : Object.keys(db[kind])).map((name) => ({
          name,
          enabled: !db.inactive?.[kind]?.includes(name),
          value: staff
            ? db.accounts.find((a) => a.name === name)?.email || ""
            : db[kind][name],
          amount: staff
            ? (db.rates?.[name] ?? db.commission)
            : (db.durations?.[kind]?.[name] ??
              (kind === "services" ? db.minutes : 0)),
        })),
  );
  function patch(i, field, value) {
    R(
      rows.map((row, index) =>
        index === i ? { ...row, [field]: value } : row,
      ),
    );
  }
  function change(k, v) {
    set((x) => ({ ...x, [k]: v }));
  }
  function submit(e) {
    e.preventDefault();
    const {
      staff,
      accounts,
      extras,
      services,
      minutes,
      opens,
      closes,
      commission,
      points,
      cooldown,
      tolerance,
      retention,
      address,
      coords,
    } = cfg;
    const s = {
      staff,
      accounts,
      extras,
      services,
      minutes,
      opens,
      closes,
      commission,
      points,
      cooldown,
      tolerance,
      retention,
      address: address.trim() || "Alamat belum diatur",
      coords: coords?.map(Number) || null,
    };
    s.branch_name = (cfg.branch_name ?? cfg.name ?? "Pangkas").trim();
    s.maps_url = (cfg.maps_url || "").trim();
    s.inactive = { ...cfg.inactive };
    s.durations = { ...cfg.durations };
    s.rates = { ...cfg.rates };
    if (kind !== "rules") {
      const list = rows.map((r) => ({ ...r, name: r.name.trim() }));
      if (new Set(list.map((r) => r.name.toLowerCase())).size !== list.length)
        return E("Nama tidak boleh ganda.");
      s.inactive[kind] = list.filter((r) => !r.enabled).map((r) => r.name);
      const amounts = Object.fromEntries(
        list.map((r) => [r.name, Number(r.amount)]),
      );
      if (kind === "staff") {
        s.staff = list.map((r) => r.name);
        s.accounts = list
          .filter((r) => r.value)
          .map((r) => ({ name: r.name, email: r.value.trim().toLowerCase() }));
        s.rates = amounts;
      } else {
        s[kind] = Object.fromEntries(
          list.map((r) => [r.name, Number(r.value)]),
        );
        s.durations[kind] = amounts;
      }
    }
    run({ type: "settings", settings: s });
  }
  return (
    <form onSubmit={submit}>
      {kind === "rules" ? (
        <>
          <label>
            Nama cabang
            <input
              required
              maxLength={40}
              value={cfg.branch_name ?? cfg.name ?? "Pangkas"}
              onChange={(e) => change("branch_name", e.target.value)}
            />
          </label>
          <label>
            Alamat lengkap
            <input
              value={cfg.address}
              maxLength={120}
              required
              onChange={(e) => change("address", e.target.value)}
            />
          </label>
          <label>
            Link Google Maps
            <input
              type="url"
              placeholder="https://maps.app.goo.gl/…"
              value={cfg.maps_url || ""}
              onChange={(e) => change("maps_url", e.target.value)}
            />
          </label>
          <small>
            Jika tautan kosong, tombol peta memakai koordinat cabang.
          </small>
          {cfg.coords ? (
            <>
              <div className="pair">
                {["Lintang (latitude)", "Bujur (longitude)"].map((l, i) => (
                  <label key={i}>
                    {l}
                    <input
                      required
                      type="number"
                      step="any"
                      value={cfg.coords[i]}
                      onChange={(e) =>
                        change(
                          "coords",
                          cfg.coords.map((v, j) =>
                            i === j ? e.target.value : v,
                          ),
                        )
                      }
                    />
                  </label>
                ))}
              </div>
              <button type="button" onClick={() => change("coords", null)}>
                Hapus titik
              </button>
            </>
          ) : (
            <button type="button" onClick={() => change("coords", ["", ""])}>
              Isi koordinat manual
            </button>
          )}
          <div className="pair">
            {[
              ["opens", "Buka"],
              ["closes", "Tutup"],
              ["minutes", "Slot (menit)", 5, 240],
              ["tolerance", "Toleransi (menit)", 0, 120],
              ["commission", "Komisi awal (%)", 0, 100],
              ["points", "Target stamp", 1, 20],
              ["cooldown", "Jeda stamp (hari)", 0, 365],
              ["retention", "Pengingat (hari)", 1, 365],
            ].map(([k, n, min, max]) => (
              <label key={k}>
                {n}
                <input
                  required
                  type={max ? "number" : "time"}
                  min={min}
                  max={max}
                  value={cfg[k]}
                  onChange={(e) =>
                    change(k, max ? Number(e.target.value) : e.target.value)
                  }
                />
              </label>
            ))}
          </div>
        </>
      ) : (
        <>
          <small>
            {staff
              ? "Email opsional. Isi hanya jika kapster boleh mengakses kasir."
              : kind === "services"
                ? "Tipe layanan (service) · durasi menentukan ketersediaan slot."
                : "Tipe produk (product) · durasi boleh 0 menit."}
          </small>
          {rows.map(({ name, value, amount, enabled }, i) => (
            <div className="catalog" key={i}>
              <div className="pair">
                <label>
                  Nama
                  <input
                    required
                    maxLength={50}
                    value={name}
                    onChange={(e) => patch(i, "name", e.target.value)}
                  />
                </label>
                <label>
                  {staff ? "Email kasir" : "Harga"}
                  <input
                    type={staff ? "email" : "number"}
                    min={1}
                    required={!staff}
                    value={value}
                    onChange={(e) => patch(i, "value", e.target.value)}
                  />
                </label>
                <label>
                  {staff ? "Komisi (%)" : "Durasi (menit)"}
                  <input
                    type="number"
                    min={kind === "services" ? 1 : 0}
                    max={staff ? 100 : 1440}
                    step={staff ? "0.01" : 1}
                    required
                    value={amount}
                    onChange={(e) => patch(i, "amount", e.target.value)}
                  />
                </label>
                <div className="between">
                  <label className="simulate">
                    <input
                      type="checkbox"
                      checked={enabled}
                      onChange={(e) => patch(i, "enabled", e.target.checked)}
                    />
                    Aktif
                  </label>
                  <button
                    type="button"
                    aria-label={"Hapus " + name}
                    onClick={() => R(rows.filter((_, j) => j !== i))}
                  >
                    <Trash2 />
                  </button>
                </div>
              </div>
            </div>
          ))}
          <button
            type="button"
            onClick={() =>
              R([
                ...rows,
                {
                  name: "",
                  value: "",
                  amount: staff
                    ? db.commission
                    : kind === "services"
                      ? db.minutes
                      : 0,
                  enabled: true,
                },
              ])
            }
          >
            <Plus />
            Tambah
          </button>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <button className="primary">Simpan pengaturan</button>
    </form>
  );
}
export function Settings({ db, show }) {
  return (
    <section className="list settings">
      {[
        ["staff", "Kapster & akses kasir"],
        ["services", "Layanan"],
        ["extras", "Produk"],
        ["rules", "Lokasi & aturan cabang"],
      ].map(([k, n]) => (
        <div className="row" key={k}>
          <div>
            <strong>{n}</strong>
            <small>
              {k === "rules"
                ? db.opens + " – " + db.closes + " · " + db.minutes + " menit"
                : k === "staff"
                  ? db.staff.join(", ") || "Belum ada kapster"
                  : Object.keys(db[k]).join(", ") || "Belum ada data"}
            </small>
          </div>
          <button
            className="dark"
            onClick={() => show(n, (ctx) => <Editor {...ctx} kind={k} />)}
          >
            Kelola
          </button>
        </div>
      ))}
      <div className="row">Langganan aktif hingga {fmt(db.until_ms - 1)}</div>
    </section>
  );
}

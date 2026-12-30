import React, { useState } from "react";
export function Brand({ name = "Pangkas", logo }) {
  return (
    <div className="brand">
      <img src={logo || "/pole.svg"} alt="" />
      <span title={name}>{name}</span>
    </div>
  );
}
export function BrandSettings({ db, run }) {
  const [name, N] = useState(db.name || "Pangkas"),
    [logo, L] = useState(db.logo),
    [error, E] = useState(""),
    [loading, B] = useState(false);
  async function upload(e) {
    const file = e.target.files[0];
    if (!file) return;
    e.target.value = "";
    B(true);
    E("");
    try {
      if (
        !["image/png", "image/jpeg", "image/webp"].includes(file.type) ||
        file.size > 3 * 1024 * 1024
      )
        throw Error();
      const img = await createImageBitmap(file);
      let c = document.createElement("canvas"),
        scale = Math.min(256 / img.width, 256 / img.height, 1);
      c.width = Math.max(1, img.width * scale);
      c.height = Math.max(1, img.height * scale);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      img.close();
      L(c.toDataURL("image/png"));
    } catch {
      E("Pilih gambar PNG, JPG atau WebP hingga 3 MB.");
    } finally {
      B(false);
    }
  }
  return (
    <>
      <Brand name={name.trim() || "Pangkas"} logo={logo} />
      <label>
        Nama barbershop
        <input
          required
          maxLength={40}
          value={name}
          onChange={(e) => N(e.target.value)}
        />
      </label>
      <label>
        Logo cabang
        <input
          type="file"
          disabled={loading}
          accept="image/png,image/jpeg,image/webp"
          onChange={upload}
        />
      </label>
      <small>PNG, JPG atau WebP · maks. 3 MB</small>
      {error && <p role="alert">{error}</p>}
      {logo && <button onClick={() => L(null)}>Gunakan logo bawaan</button>}
      <button
        className="primary"
        disabled={!name.trim() || loading}
        onClick={() =>
          run({ type: "brand", name: name.trim(), logo: logo || null })
        }
      >
        Simpan Identitas
      </button>
    </>
  );
}

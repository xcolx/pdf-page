// PDF tools: everything runs in the browser. PDF.js renders pages to images,
// pdf-lib builds new PDFs. Both are loaded only when a tool first needs them.

"use strict";

const LIB = new URL("lib/", import.meta.url).href;

let pdfjsPromise = null;
function loadPdfjs() {
  pdfjsPromise ??= import("./lib/pdf.min.mjs").then((pdfjs) => {
    pdfjs.GlobalWorkerOptions.workerSrc = LIB + "pdf.worker.min.mjs";
    return pdfjs;
  });
  return pdfjsPromise;
}

let pdfLibPromise = null;
function loadPdfLib() {
  pdfLibPromise ??= import("./lib/pdf-lib.esm.min.js");
  return pdfLibPromise;
}

/* ---------- small helpers ---------- */

const $ = (sel, root = document) => root.querySelector(sel);

function baseName(name) {
  return name.replace(/\.[^.]+$/, "") || "file";
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(0) + " KB";
  return (bytes / 1024 / 1024).toFixed(1) + " MB";
}

function download(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function pdfBlob(bytes) {
  return new Blob([bytes], { type: "application/pdf" });
}

// Explains the errors people actually run into instead of a stack trace.
function describeError(err) {
  if (err && err.forUser) return err.message;
  const msg = String(err && (err.message || err));
  if (/encrypt|password/i.test(msg)) return "This PDF is password-protected. Remove the password first.";
  if (/Invalid PDF|No PDF header|Failed to parse/i.test(msg)) return "This file doesn't look like a valid PDF.";
  return "Something went wrong: " + msg;
}

/* ---------- ZIP (stored, no compression) ---------- */

// Images and PDFs are already compressed, so storing them is as small as
// deflating them and needs no library.
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

async function makeZip(entries) {
  const enc = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, blob } of entries) {
    const data = new Uint8Array(await blob.arrayBuffer());
    const nameBytes = enc.encode(name);
    const crc = crc32(data);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint32(14, crc, true);
    local.setUint32(18, data.length, true);
    local.setUint32(22, data.length, true);
    local.setUint16(26, nameBytes.length, true);
    parts.push(local, nameBytes, data);

    const cd = new DataView(new ArrayBuffer(46));
    cd.setUint32(0, 0x02014b50, true);
    cd.setUint16(4, 20, true);
    cd.setUint16(6, 20, true);
    cd.setUint16(8, 0x0800, true);
    cd.setUint32(16, crc, true);
    cd.setUint32(20, data.length, true);
    cd.setUint32(24, data.length, true);
    cd.setUint16(28, nameBytes.length, true);
    cd.setUint32(42, offset, true);
    central.push(cd, nameBytes);
    offset += 30 + nameBytes.length + data.length;
  }
  const cdSize = central.reduce((n, p) => n + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: "application/zip" });
}

/* ---------- tool panels ---------- */

// Wires up a panel's file input, drop area, optional reorderable list,
// run button and status line. `multiple` panels keep a list of files.
function setupPanel(id, { multiple, onRun, onFiles }) {
  const panel = document.getElementById(id);
  const input = $('[data-role="input"]', panel);
  const drop = $(".drop", panel);
  const dropText = $('[data-role="drop-text"]', panel);
  const list = $('[data-role="list"]', panel);
  const run = $('[data-role="run"]', panel);
  const status = $('[data-role="status"]', panel);
  const defaultDropText = dropText.textContent;
  const defaultStatus = status.textContent;
  let files = [];
  let busy = false;

  const setStatus = (text, isError = false) => {
    status.textContent = text;
    status.classList.toggle("error", isError);
  };

  function render() {
    run.disabled = busy || files.length === 0;
    if (multiple) {
      dropText.textContent = files.length ? "Add more files" : defaultDropText;
      list.replaceChildren(
        ...files.map((file, i) => {
          const li = document.createElement("li");
          const name = document.createElement("span");
          name.className = "name";
          name.textContent = file.name;
          const size = document.createElement("span");
          size.className = "size";
          size.textContent = formatSize(file.size);
          const up = iconButton("↑", "Move up", i === 0, () => move(i, -1));
          const down = iconButton("↓", "Move down", i === files.length - 1, () => move(i, 1));
          const remove = iconButton("✕", "Remove", false, () => {
            files.splice(i, 1);
            render();
          });
          li.append(name, size, up, down, remove);
          return li;
        }),
      );
    } else {
      dropText.textContent = files.length ? `${files[0].name} (${formatSize(files[0].size)})` : defaultDropText;
    }
  }

  function iconButton(text, label, disabled, onClick) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "icon";
    b.textContent = text;
    b.title = label;
    b.setAttribute("aria-label", label);
    b.disabled = disabled || busy;
    b.addEventListener("click", onClick);
    return b;
  }

  function move(i, delta) {
    const [f] = files.splice(i, 1);
    files.splice(i + delta, 0, f);
    render();
  }

  function addFiles(newFiles) {
    if (!newFiles.length || busy) return;
    files = multiple ? files.concat(newFiles) : [newFiles[0]];
    setStatus(defaultStatus);
    render();
    onFiles?.(files, setStatus);
  }

  input.addEventListener("change", () => {
    addFiles([...input.files]);
    input.value = "";
  });

  for (const type of ["dragenter", "dragover"]) {
    drop.addEventListener(type, (e) => {
      e.preventDefault();
      drop.classList.add("over");
    });
  }
  for (const type of ["dragleave", "drop"]) {
    drop.addEventListener(type, () => drop.classList.remove("over"));
  }
  drop.addEventListener("drop", (e) => {
    e.preventDefault();
    addFiles([...e.dataTransfer.files]);
  });

  run.addEventListener("click", async () => {
    busy = true;
    render();
    try {
      await onRun(files, setStatus);
    } catch (err) {
      console.error(err);
      setStatus(describeError(err), true);
    } finally {
      busy = false;
      render();
    }
  });

  render();
}

const checked = (name) => $(`input[name="${name}"]:checked`).value;

/* ---------- PDF → Images ---------- */

// Browsers refuse canvases much beyond ~16 megapixels (Safari is strictest).
const MAX_PIXELS = 16_000_000;

setupPanel("panel-images", {
  multiple: false,
  async onRun([file], setStatus) {
    const format = checked("img-format");
    const dpi = Number(checked("img-dpi"));
    const mime = format === "png" ? "image/png" : "image/jpeg";
    setStatus("Opening PDF…");
    const pdfjs = await loadPdfjs();
    const task = pdfjs.getDocument({
      data: new Uint8Array(await file.arrayBuffer()),
      cMapUrl: LIB + "cmaps/",
      cMapPacked: true,
      standardFontDataUrl: LIB + "standard_fonts/",
      wasmUrl: LIB + "wasm/",
      iccUrl: LIB + "iccs/",
    });
    task.onPassword = (updatePassword, reason) => {
      const again = reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD;
      const pw = prompt(again ? "Wrong password. Try again:" : "This PDF is password-protected. Password:");
      if (pw === null) task.destroy();
      else updatePassword(pw);
    };
    const doc = await task.promise;
    try {
      const name = baseName(file.name);
      const digits = String(doc.numPages).length;
      const images = [];
      for (let n = 1; n <= doc.numPages; n++) {
        setStatus(`Rendering page ${n} of ${doc.numPages}…`);
        const page = await doc.getPage(n);
        let viewport = page.getViewport({ scale: dpi / 72 });
        const pixels = viewport.width * viewport.height;
        if (pixels > MAX_PIXELS) {
          viewport = page.getViewport({ scale: (dpi / 72) * Math.sqrt(MAX_PIXELS / pixels) });
        }
        const canvas = document.createElement("canvas");
        canvas.width = Math.floor(viewport.width);
        canvas.height = Math.floor(viewport.height);
        const ctx = canvas.getContext("2d");
        // PDF pages have no background of their own; white is what viewers show.
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvas, canvasContext: ctx, viewport }).promise;
        const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, 0.92));
        page.cleanup();
        canvas.width = canvas.height = 0;
        const ext = format === "png" ? "png" : "jpg";
        images.push({ name: `${name}-${String(n).padStart(digits, "0")}.${ext}`, blob });
      }
      if (images.length === 1) {
        download(images[0].blob, images[0].name);
      } else {
        setStatus("Packing ZIP…");
        download(await makeZip(images), `${name}-pages.zip`);
      }
      setStatus(`Done: ${images.length} ${images.length === 1 ? "image" : "images"}.`);
    } finally {
      await task.destroy();
    }
  },
});

/* ---------- Images → PDF ---------- */

const PAGE_SIZES = { a4: [595.28, 841.89], letter: [612, 792] };
const MARGIN = 28; // points, about 1 cm, for A4 and Letter

function loadImage(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => resolve({ img, url });
    img.onerror = () => {
      URL.revokeObjectURL(url);
      const err = new Error(`Your browser can't open ${file.name}. Convert it to JPEG or PNG first, for example with convert.colinrueegg.com.`);
      err.forUser = true;
      reject(err);
    };
    img.src = url;
  });
}

// EXIF orientation of a JPEG (1 = upright), or 1 when there is none. A JPEG
// that is already upright is embedded as is, without re-encoding it.
function jpegOrientation(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (v.byteLength < 4 || v.getUint16(0) !== 0xffd8) return 1;
  let p = 2;
  while (p + 4 <= v.byteLength) {
    const marker = v.getUint16(p);
    const len = v.getUint16(p + 2);
    if (marker === 0xffe1 && v.getUint32(p + 4) === 0x45786966) {
      const tiff = p + 10;
      const le = v.getUint16(tiff) === 0x4949;
      const ifd = tiff + v.getUint32(tiff + 4, le);
      const count = v.getUint16(ifd, le);
      for (let i = 0; i < count; i++) {
        const e = ifd + 2 + i * 12;
        if (e + 12 > v.byteLength) break;
        if (v.getUint16(e, le) === 0x0112) return v.getUint16(e + 8, le);
      }
      return 1;
    }
    if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) break;
    p += 2 + len;
  }
  return 1;
}

async function imageForPdf(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const isJpeg = bytes[0] === 0xff && bytes[1] === 0xd8;
  const isPng = bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (isPng) return { kind: "png", bytes };
  if (isJpeg && jpegOrientation(bytes) === 1) return { kind: "jpg", bytes };

  // Anything else (rotated JPEGs, WebP, GIF, AVIF, SVG, HEIC in Safari...)
  // goes through a canvas. The browser applies the EXIF rotation there.
  const { img, url } = await loadImage(file);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth || 1000;
    canvas.height = img.naturalHeight || 1000;
    const ctx = canvas.getContext("2d");
    const lossless = /gif|svg|bmp/i.test(file.type);
    if (!lossless) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
    }
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const mime = lossless ? "image/png" : "image/jpeg";
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, mime, 0.92));
    return { kind: lossless ? "png" : "jpg", bytes: new Uint8Array(await blob.arrayBuffer()) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

setupPanel("panel-pdf", {
  multiple: true,
  async onRun(files, setStatus) {
    const { PDFDocument } = await loadPdfLib();
    const size = checked("page-size");
    const doc = await PDFDocument.create();
    for (const [i, file] of files.entries()) {
      setStatus(`Adding image ${i + 1} of ${files.length}…`);
      const { kind, bytes } = await imageForPdf(file);
      const image = kind === "png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      // Image pixels at 96 dpi, the size a browser shows them at.
      const w = image.width * 0.75;
      const h = image.height * 0.75;
      if (size === "fit") {
        doc.addPage([w, h]).drawImage(image, { x: 0, y: 0, width: w, height: h });
      } else {
        let [pw, ph] = PAGE_SIZES[size];
        if (w > h) [pw, ph] = [ph, pw]; // landscape images get landscape pages
        const scale = Math.min((pw - 2 * MARGIN) / w, (ph - 2 * MARGIN) / h, 1);
        const dw = w * scale;
        const dh = h * scale;
        doc.addPage([pw, ph]).drawImage(image, { x: (pw - dw) / 2, y: (ph - dh) / 2, width: dw, height: dh });
      }
    }
    setStatus("Saving PDF…");
    const name = files.length === 1 ? baseName(files[0].name) : "images";
    download(pdfBlob(await doc.save()), `${name}.pdf`);
    setStatus(`Done: ${files.length} ${files.length === 1 ? "page" : "pages"}.`);
  },
});

/* ---------- Merge ---------- */

async function openPdf(file) {
  const { PDFDocument } = await loadPdfLib();
  return PDFDocument.load(await file.arrayBuffer(), { updateMetadata: false });
}

setupPanel("panel-merge", {
  multiple: true,
  async onRun(files, setStatus) {
    const { PDFDocument } = await loadPdfLib();
    const out = await PDFDocument.create();
    for (const [i, file] of files.entries()) {
      setStatus(`Adding ${file.name} (${i + 1} of ${files.length})…`);
      let src;
      try {
        src = await openPdf(file);
      } catch (err) {
        throw new Error(`${file.name}: ${describeError(err)}`);
      }
      const pages = await out.copyPages(src, src.getPageIndices());
      pages.forEach((p) => out.addPage(p));
    }
    setStatus("Saving PDF…");
    download(pdfBlob(await out.save()), "merged.pdf");
    setStatus(`Done: ${out.getPageCount()} pages from ${files.length} files.`);
  },
});

/* ---------- Split ---------- */

// "1-3, 5, 8-" → [0, 1, 2, 4, 7, 8, ...] (zero-based, in the order given).
function parsePages(text, count) {
  const trimmed = text.trim();
  if (!trimmed) return [...Array(count).keys()];
  const pages = [];
  for (const part of trimmed.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d*)\s*-\s*(\d*)$|^(\d+)$/);
    if (!m) throw new RangeError(`"${part}" is not a page or range.`);
    const from = Number(m[3] ?? (m[1] || 1));
    const to = Number(m[3] ?? (m[2] || count));
    if (from < 1 || to > count || from > to) {
      throw new RangeError(`"${part}" is outside pages 1–${count}.`);
    }
    for (let p = from; p <= to; p++) pages.push(p - 1);
  }
  return pages;
}

setupPanel("panel-split", {
  multiple: false,
  async onFiles([file], setStatus) {
    try {
      const doc = await openPdf(file);
      setStatus(`${doc.getPageCount()} pages.`);
    } catch (err) {
      setStatus(describeError(err), true);
    }
  },
  async onRun([file], setStatus) {
    const { PDFDocument } = await loadPdfLib();
    const src = await openPdf(file);
    let pages;
    try {
      pages = parsePages($("#split-pages").value, src.getPageCount());
    } catch (err) {
      setStatus(err.message, true);
      return;
    }
    const name = baseName(file.name);
    if (checked("split-mode") === "one") {
      const out = await PDFDocument.create();
      (await out.copyPages(src, pages)).forEach((p) => out.addPage(p));
      download(pdfBlob(await out.save()), `${name}-pages.pdf`);
      setStatus(`Done: ${pages.length} ${pages.length === 1 ? "page" : "pages"}.`);
      return;
    }
    const digits = String(src.getPageCount()).length;
    const parts = [];
    for (const [i, index] of pages.entries()) {
      setStatus(`Saving page ${i + 1} of ${pages.length}…`);
      const out = await PDFDocument.create();
      const [p] = await out.copyPages(src, [index]);
      out.addPage(p);
      parts.push({ name: `${name}-${String(index + 1).padStart(digits, "0")}.pdf`, blob: pdfBlob(await out.save()) });
    }
    if (parts.length === 1) download(parts[0].blob, parts[0].name);
    else download(await makeZip(parts), `${name}-split.zip`);
    setStatus(`Done: ${parts.length} ${parts.length === 1 ? "file" : "files"}.`);
  },
});

/* ---------- tool switcher ---------- */

const panels = { images: "panel-images", pdf: "panel-pdf", merge: "panel-merge", split: "panel-split" };

function showTool(tool) {
  for (const [key, id] of Object.entries(panels)) {
    document.getElementById(id).hidden = key !== tool;
  }
}

for (const radio of document.querySelectorAll('input[name="tool"]')) {
  radio.addEventListener("change", () => {
    showTool(radio.value);
    history.replaceState(null, "", "#" + radio.value);
  });
}

// Deep links such as #merge open that tool.
function showToolFromHash() {
  const tool = location.hash.slice(1);
  if (!panels[tool]) return;
  document.getElementById("tool-" + tool).checked = true;
  showTool(tool);
}
window.addEventListener("hashchange", showToolFromHash);
showToolFromHash();

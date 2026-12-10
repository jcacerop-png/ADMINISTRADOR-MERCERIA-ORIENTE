"use strict";
/* =========================================================
   Utilidades compartidas por el catálogo y el panel.
   Requiere config.js (cargado antes).
   ========================================================= */

const CONFIGURADO = !CONFIG.SUPABASE_URL.includes("PEGA_AQUI");

// Con persistSession y autoRefreshToken activos: la sesión se renueva sola y no expira en segundo plano
const sb = CONFIGURADO
  ? window.supabase.createClient(CONFIG.SUPABASE_URL, CONFIG.SUPABASE_ANON_KEY, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storageKey: "mo_admin_auth",
      },
    })
  : null;

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const usd = n => "$" + (Number(n) || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/* Precios: el teclado numérico del iPhone solo tiene coma, así que se acepta coma o punto.
   leerPrecio devuelve un número con 2 decimales, o null si el texto no es un precio válido. */
const leerPrecio = v => {
  const s = String(v ?? "").trim().replace(/\s/g, "").replace(",", ".");
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null;
};
const escribirPrecio = v => (v === "" || v === null || v === undefined ? "" : String(v).replace(".", ","));

function toast(msg) {
  const t = $("#toast");
  if (!t) return;
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove("show"), 3000);
}

function abrirModal() {
  if (typeof cerrarMenuAcciones === "function") cerrarMenuAcciones();
  $("#modal").hidden = false;
  document.body.classList.add("lock");
}

function cerrarModal() {
  $("#modal").hidden = true;
  $("#modal .sheet").innerHTML = "";
  document.body.classList.remove("lock");
}

/* ---------- Tema claro / oscuro (recordado en el navegador) con interruptor estilo iOS ---------- */
function aplicarTema(tema) {
  const esClaro = tema === "claro";
  document.documentElement.dataset.theme = tema;
  try { localStorage.setItem("mo_tema", tema); } catch { /* navegador sin almacenamiento */ }
  $$("[data-tema]").forEach(b => {
    b.classList.add("ios-tema-btn");
    b.classList.toggle("on", esClaro);
    b.setAttribute("role", "switch");
    b.setAttribute("aria-checked", String(esClaro));
    b.setAttribute("aria-label", esClaro ? "Tema claro activado (cambiar a oscuro)" : "Tema oscuro activado (cambiar a claro)");
    if (!b.querySelector(".ios-switch")) {
      b.innerHTML = `
        <span class="ios-tema-ico" aria-hidden="true">${esClaro ? "☀" : "🌙"}</span>
        <span class="ios-tema-lbl">${esClaro ? "Tema claro" : "Tema oscuro"}</span>
        <span class="ios-switch ${esClaro ? "on" : ""}" aria-hidden="true">
          <span class="ios-knob"></span>
        </span>`;
    } else {
      const ico = b.querySelector(".ios-tema-ico");
      const lbl = b.querySelector(".ios-tema-lbl");
      const sw = b.querySelector(".ios-switch");
      if (ico) ico.textContent = esClaro ? "☀" : "🌙";
      if (lbl) lbl.textContent = esClaro ? "Tema claro" : "Tema oscuro";
      if (sw) sw.classList.toggle("on", esClaro);
    }
  });
}

function alternarTema() {
  aplicarTema(document.documentElement.dataset.theme === "oscuro" ? "claro" : "oscuro");
}

/* ---------- Utilidades de variantes (medidas y colores) ---------- */
// Extrae un valor numérico comparable para ordenar medidas de menor a mayor (ej. "1,5 cm" < "2,0 cm" < "5,0 cm")
function valorMedidaVariante(etiqueta) {
  const s = String(etiqueta ?? "").trim().toLowerCase().replace(/,/g, ".");
  if (!s) return Number.POSITIVE_INFINITY;
  // Si empieza por Talla #0, #000, #00, #0, #1...
  const mHash = s.match(/#(0+|[0-9]+)/);
  const mNum = s.match(/([0-9]+(?:\.[0-9]+)?)/);
  if (!mNum) return Number.POSITIVE_INFINITY;
  let val = parseFloat(mNum[1]);
  if (!Number.isFinite(val)) return Number.POSITIVE_INFINITY;
  if (/\bmm\b|[0-9]\s*mm/.test(s)) {
    val = val / 10; // normaliza mm a cm
  } else if ((/\bmts?\b|\bmetros?\b/.test(s)) && !/cm|mm/.test(s)) {
    val = val * 100;
  } else if (/"|pulg/.test(s)) {
    val = val * 2.54;
  }
  if (mHash && mHash[1] && /^0+$/.test(mHash[1]) && val === 0) {
    // #000 < #00 < #0
    val = -mHash[1].length * 0.001;
  }
  return val;
}

function compararVariantes(a, b) {
  const nomA = String((a && a.nombre) ?? a ?? "").trim();
  const nomB = String((b && b.nombre) ?? b ?? "").trim();
  const valA = valorMedidaVariante(nomA);
  const valB = valorMedidaVariante(nomB);
  const esNumA = Number.isFinite(valA);
  const esNumB = Number.isFinite(valB);
  if (esNumA && esNumB && Math.abs(valA - valB) > 1e-6) {
    return valA - valB;
  }
  if (esNumA !== esNumB) return esNumA ? -1 : 1;
  return nomA.localeCompare(nomB, "es", { numeric: true, sensitivity: "base" });
}

function ordenarVariantesLista(lista) {
  return [...(lista || [])].sort(compararVariantes);
}

// Detecta si el nombre de un producto contiene una medida o talla para agrupar en Producto Base + Variante
function extraerBaseYVariante(nombreRaw) {
  const nombre = String(nombreRaw || "").replace(/\s+/g, " ").trim();
  if (!nombre) return { base: "", variante: "" };

  // Caso 1: Patrón intermedio tipo "CROCHET 3 MM ROLLO 100 MTS NEGRO"
  let m = nombre.match(/^(.+?)\s+([0-9]+(?:[.,][0-9]+)?\s*(?:MM|CM))\s+(ROLLO\s+.+)$/i);
  if (m) {
    return {
      base: `${m[1].trim()} ${m[3].trim()}`,
      variante: m[2].replace(/\s+/g, " ").trim().toLowerCase().replace(".", ","),
    };
  }

  // Caso 2: Patrón con guion y pulgadas/mm tipo 'K89 - 7,5" 190MM'
  m = nombre.match(/^([A-Z0-9]+)\s*-\s*([0-9]+(?:[.,][0-9]+)?\s*"\s*[0-9]+\s*MM)$/i);
  if (m) {
    return {
      base: m[1].trim(),
      variante: m[2].replace(/\s+/g, " ").trim(),
    };
  }

  // Caso 3: Medida al final con número de serie opcional tipo "NODRIZA METALICA 20MM #00" o "ARGOLLA NIQUELADA 1,5 CM"
  m = nombre.match(/^(.+?)\s+([0-9]+(?:[.,][0-9]+)?\s*(?:MM|CM|MTS?|")(?:\s*(?:X\s*[0-9]+(?:[.,][0-9]+)?\s*(?:MM|CM)|#[0-9A-Z]+))?)$/i);
  if (m && m[1].trim().length >= 3) {
    const varTxt = m[2].trim()
      .replace(/\bcm\b/gi, "cm")
      .replace(/\bmm\b/gi, "mm")
      .replace(/([0-9])\.(?=[0-9])/g, "$1,");
    return {
      base: m[1].trim(),
      variante: varTxt,
    };
  }

  // Caso 4: Talla al final tipo "COPA DE SUJETADOR PUSH-UP TALLA 34" o "TENSOR CON OJAL Y GANCHO TALLA #0"
  m = nombre.match(/^(.+?)\s+(TALLA\s+#?[0-9A-Z]+)$/i);
  if (m && m[1].trim().length >= 3) {
    const varTxt = m[2].trim().replace(/^talla\s+/i, "Talla ");
    return {
      base: m[1].trim(),
      variante: varTxt,
    };
  }

  return { base: nombre, variante: "" };
}

/* ---------- Validar y reducir fotos antes de subirlas ---------- */
const EXTENSIONES_IMAGEN = /\.(png|jpe?g|jfif|webp|gif|bmp|avif|svg|heic|heif)$/i;

function esArchivoImagen(file) {
  if (!file) return false;
  const tipo = String(file.type || "").toLowerCase();
  const nombre = String(file.name || "");
  return tipo.startsWith("image/") || EXTENSIONES_IMAGEN.test(nombre);
}

function uuidSeguro() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function dibujarEnCanvas(fuente, w, h, max) {
  const s = Math.min(1, max / Math.max(w, h, 1));
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  const ctx = c.getContext("2d");
  if (!ctx) throw new Error("No se pudo iniciar el procesador de imagen");
  // Fondo blanco para que los PNG o WebP con transparencia no queden con fondo negro al pasar a JPEG
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(fuente, 0, 0, c.width, c.height);
  return new Promise((resolve, reject) => {
    c.toBlob(b => {
      c.width = 0;
      c.height = 0;
      if (b) resolve(b);
      else reject(new Error("No se pudo procesar la foto"));
    }, "image/jpeg", 0.86);
  });
}

async function comprimir(file, max = 1000) {
  if (!file) throw new Error("No se seleccionó ninguna imagen");
  // 1) Intento principal con Image + ObjectURL
  try {
    return await new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        URL.revokeObjectURL(url);
        if (!w || !h) return reject(new Error("Dimensiones de imagen no válidas"));
        dibujarEnCanvas(img, w, h, max).then(resolve, reject);
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error("No se pudo decodificar la imagen"));
      };
      img.src = url;
    });
  } catch (err1) {
    // 2) Segundo intento con createImageBitmap (soporta más variantes en navegadores modernos)
    if (typeof createImageBitmap === "function") {
      try {
        const bmp = await createImageBitmap(file);
        const blob = await dibujarEnCanvas(bmp, bmp.width, bmp.height, max);
        if (typeof bmp.close === "function") bmp.close();
        return blob;
      } catch { /* continúa al respaldo */ }
    }
    // 3) Respaldo: si ya es un archivo de imagen válido, copia sus bytes en memoria para no fallar la subida
    if (esArchivoImagen(file) && file.size > 0 && file.size <= 25 * 1024 * 1024) {
      const buffer = await file.arrayBuffer();
      return new Blob([buffer], { type: file.type && file.type.startsWith("image/") ? file.type : "image/jpeg" });
    }
    throw new Error(err1 && err1.message ? err1.message : "Imagen no válida");
  }
}

/* ---------- Visor de foto grande: tocar la foto para acercarla ---------- */
function crearVisor() {
  const v = document.createElement("div");
  v.id = "visor";
  v.className = "visor";
  v.hidden = true;
  v.innerHTML = `
    <button class="visor-x" type="button" aria-label="Cerrar foto">✕</button>
    <div class="visor-marco"><img alt=""></div>
    <p class="visor-ayuda">Toca la foto para acercarla · Esc para cerrar</p>`;
  document.body.appendChild(v);
  v.addEventListener("click", e => {
    if (e.target.closest(".visor-x")) return cerrarZoom();
    if (e.target.tagName === "IMG") return v.classList.toggle("cerca");
    if (!v.classList.contains("cerca")) cerrarZoom();
  });
  return v;
}

function abrirZoom(src, texto = "") {
  const v = $("#visor") || crearVisor();
  const img = $("img", v);
  img.src = src;
  img.alt = texto;
  v.classList.remove("cerca");
  v.hidden = false;
  document.body.classList.add("lock");
}

function cerrarZoom() {
  const v = $("#visor");
  if (!v || v.hidden) return;
  v.hidden = true;
  v.classList.remove("cerca");
  $("img", v).removeAttribute("src");
  const modal = $("#modal");
  if (!modal || modal.hidden) document.body.classList.remove("lock");
}

/* ---------- Eventos comunes ---------- */
document.addEventListener("click", (e) => {
  if (e.target.closest("[data-tema]")) return alternarTema();
  const zoom = e.target.closest("[data-zoom]");
  if (zoom) return abrirZoom(zoom.dataset.zoom, zoom.getAttribute("alt") || "");
  if (e.target.closest("[data-cerrar]") || e.target.id === "modal") return cerrarModal();
});

document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    const v = $("#visor");
    if (v && !v.hidden) return cerrarZoom();
    const mAcc = $("#menuAcciones");
    if (mAcc && !mAcc.hidden) return cerrarMenuAcciones(true);
    if (!$("#modal").hidden) cerrarModal();
    return;
  }
  const mAcc = $("#menuAcciones");
  if (!mAcc || mAcc.hidden) return;
  if (["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) {
    const items = $$('[role="menuitem"]:not(:disabled)', mAcc);
    if (!items.length) return;
    e.preventDefault();
    const actual = items.indexOf(document.activeElement);
    let sig = 0;
    if (e.key === "ArrowDown") sig = actual < 0 ? 0 : (actual + 1) % items.length;
    else if (e.key === "ArrowUp") sig = actual <= 0 ? items.length - 1 : actual - 1;
    else if (e.key === "Home") sig = 0;
    else if (e.key === "End") sig = items.length - 1;
    items[sig].focus();
  }
});

aplicarTema(localStorage.getItem("mo_tema") === "claro" ? "claro" : "oscuro");

/* =========================================================
   Iconos SVG ligeros y menú desplegable flotante de acciones.
   Se posiciona con position: fixed en el body para evitar
   recortes dentro de tablas con desplazamiento horizontal.
   ========================================================= */
const ICONOS_ACC = {
  opciones: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="1.75" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.75" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.75" fill="currentColor" stroke="none"/></svg>',
  ver: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/></svg>',
  comprobar: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M9 12.2l2 2 4.2-4.4"/></svg>',
  cobrada: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M20 6L9 17l-5-5"/></svg>',
  editar: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  candado: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>',
  anular: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/></svg>',
  descargar: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12m0 0l-4-4m4 4l4-4"/><path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2"/></svg>',
  imprimir: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9V3h12v6"/><rect x="6" y="14" width="12" height="7" rx="1"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/></svg>',
  calendario: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="17" rx="2"/><path d="M3 9h18M8 2v4M16 2v4"/></svg>',
};

const menuAccEstado = { trigger: null, fila: null, items: [], alElegir: null };

function obtenerMenuAcciones() {
  let el = $("#menuAcciones");
  if (!el) {
    el = document.createElement("div");
    el.id = "menuAcciones";
    el.className = "acc-menu";
    el.setAttribute("role", "menu");
    el.hidden = true;
    document.body.appendChild(el);
  }
  return el;
}

function cerrarMenuAcciones(devolverFoco = false) {
  const el = $("#menuAcciones");
  const prevTrigger = menuAccEstado.trigger;
  if (el) {
    el.classList.remove("visible", "hacia-arriba");
    el.hidden = true;
    el.innerHTML = "";
  }
  if (menuAccEstado.trigger) {
    menuAccEstado.trigger.classList.remove("abierto");
    menuAccEstado.trigger.setAttribute("aria-expanded", "false");
  }
  if (menuAccEstado.fila) {
    menuAccEstado.fila.classList.remove("menu-activo");
  }
  menuAccEstado.trigger = null;
  menuAccEstado.fila = null;
  menuAccEstado.items = [];
  menuAccEstado.alElegir = null;
  if (devolverFoco && prevTrigger && prevTrigger.isConnected) {
    prevTrigger.focus();
  }
}

function abrirMenuAcciones(trigger, { titulo = "", subtitulo = "", insignia = "", items = [], alElegir = null } = {}) {
  if (!trigger) return;
  if (menuAccEstado.trigger === trigger) {
    cerrarMenuAcciones(false);
    return;
  }
  cerrarMenuAcciones(false);

  const el = obtenerMenuAcciones();
  const cab = (titulo || subtitulo || insignia)
    ? `<div class="acc-menu-cab">
        <div class="acc-menu-cab-txt">
          ${titulo ? `<strong>${esc(titulo)}</strong>` : ""}
          ${subtitulo ? `<small>${esc(subtitulo)}</small>` : ""}
        </div>
        ${insignia || ""}
      </div>`
    : "";

  const cuerpo = items.map((it, idx) => {
    if (it.tipo === "sep") return `<div class="acc-menu-sep" role="separator"></div>`;
    if (it.tipo === "nota") return `<div class="acc-menu-nota">${esc(it.texto || "")}</div>`;
    const cls = ["acc-menu-item", it.variante || ""].filter(Boolean).join(" ");
    return `<button type="button" class="${cls}" role="menuitem" data-acc-item="${idx}" ${it.deshabilitado ? "disabled" : ""}>
      <span class="acc-menu-ico">${it.icono || ""}</span>
      <span class="acc-menu-lbl">
        <strong>${esc(it.etiqueta || "")}</strong>
        ${it.detalle ? `<small>${esc(it.detalle)}</small>` : ""}
      </span>
    </button>`;
  }).join("");

  el.innerHTML = `${cab}<div class="acc-menu-lista">${cuerpo}</div>`;
  el.classList.remove("visible", "hacia-arriba");
  el.style.visibility = "hidden";
  el.hidden = false;

  const btnRect = trigger.getBoundingClientRect();
  const menuRect = el.getBoundingClientRect();
  const margen = 12;
  const espacioAbajo = window.innerHeight - btnRect.bottom - margen;
  const espacioArriba = btnRect.top - margen;
  const abrirArriba = espacioAbajo < menuRect.height + 6 && espacioArriba > espacioAbajo;

  let left = btnRect.right - menuRect.width;
  if (left < margen) left = margen;
  if (left + menuRect.width > window.innerWidth - margen) {
    left = Math.max(margen, window.innerWidth - menuRect.width - margen);
  }

  let top = abrirArriba
    ? btnRect.top - menuRect.height - 6
    : btnRect.bottom + 6;
  if (top < margen) top = margen;
  if (top + menuRect.height > window.innerHeight - margen) {
    top = Math.max(margen, window.innerHeight - menuRect.height - margen);
  }

  el.style.left = `${Math.round(left)}px`;
  el.style.top = `${Math.round(top)}px`;
  el.classList.toggle("hacia-arriba", abrirArriba);
  el.style.visibility = "";
  void el.offsetHeight;
  el.classList.add("visible");

  const fila = trigger.closest("tr, .cs-card");
  trigger.classList.add("abierto");
  trigger.setAttribute("aria-expanded", "true");
  if (fila) fila.classList.add("menu-activo");

  menuAccEstado.trigger = trigger;
  menuAccEstado.fila = fila;
  menuAccEstado.items = items;
  menuAccEstado.alElegir = alElegir;
}

document.addEventListener("click", (e) => {
  const mAcc = $("#menuAcciones");
  if (!mAcc || mAcc.hidden) return;
  const itemBtn = e.target.closest("#menuAcciones [data-acc-item]");
  if (itemBtn) {
    if (itemBtn.disabled) return;
    const idx = Number(itemBtn.dataset.accItem);
    const item = menuAccEstado.items[idx];
    const cb = menuAccEstado.alElegir;
    cerrarMenuAcciones(false);
    if (item && typeof cb === "function") cb(item);
    return;
  }
  if (e.target.closest("#menuAcciones") || e.target.closest(".acc-trigger")) return;
  cerrarMenuAcciones(false);
});

window.addEventListener("scroll", (e) => {
  const mAcc = $("#menuAcciones");
  if (!mAcc || mAcc.hidden) return;
  if (e.target && e.target.id === "menuAcciones") return;
  cerrarMenuAcciones(false);
}, true);

window.addEventListener("resize", () => {
  const mAcc = $("#menuAcciones");
  if (mAcc && !mAcc.hidden) cerrarMenuAcciones(false);
});

/* =========================================================
   Categorías de productos. Se cargan desde la base de datos
   (tabla tipos): el panel las ve todas y el catálogo público
   solo las visibles. fijarCategorias() las deja en orden.
   ========================================================= */
let CATEGORIAS = {};

// Recibe filas { codigo, nombre, orden } y deja CATEGORIAS en ese mismo orden
function fijarCategorias(filas) {
  const ordenadas = [...(filas || [])].sort((a, b) =>
    (Number(a.orden) || 0) - (Number(b.orden) || 0)
    || String(a.nombre || a.codigo).localeCompare(String(b.nombre || b.codigo), "es"));
  CATEGORIAS = {};
  ordenadas.forEach(f => { CATEGORIAS[f.codigo] = f.nombre || f.codigo; });
}

// Texto sin tildes ni mayúsculas, para buscar y comparar
const normaTexto = s => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/* Reordenar con el mouse (arrastrar y soltar). En el celular se usan las flechas ▲ ▼.
   contenedor: elemento que tiene las filas · item: selector de cada fila (con data-id)
   agarre: selector de la parte que se arrastra (si no se indica, arrastra la fila completa)
   alSoltar(ids): recibe los ids en su nuevo orden, solo si el orden cambió */
function habilitarArrastre(contenedor, { item, agarre = null, alSoltar }) {
  let arrastrando = null;
  let ordenInicial = [];
  const ids = () => [...contenedor.querySelectorAll(item)].map(f => f.dataset.id);

  contenedor.addEventListener("dragstart", (e) => {
    const origen = agarre ? e.target.closest(agarre) : e.target;
    const fila = origen && origen.closest(item);
    if (!fila || !contenedor.contains(fila)) return e.preventDefault();
    arrastrando = fila;
    ordenInicial = ids();
    fila.classList.add("arrastrando");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", fila.dataset.id || "");
  });

  contenedor.addEventListener("dragover", (e) => {
    if (!arrastrando) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const destino = e.target.closest(item);
    if (!destino || destino === arrastrando || !contenedor.contains(destino)) return;
    const lista = destino.parentNode;
    if (lista !== arrastrando.parentNode) return; // solo se reordena dentro de su misma lista
    const r = destino.getBoundingClientRect();
    const despues = e.clientY > r.top + r.height / 2;
    lista.insertBefore(arrastrando, despues ? destino.nextSibling : destino);
  });

  contenedor.addEventListener("drop", (e) => {
    if (arrastrando) e.preventDefault();
  });

  contenedor.addEventListener("dragend", () => {
    if (!arrastrando) return;
    arrastrando.classList.remove("arrastrando");
    arrastrando = null;
    const nuevoOrden = ids();
    if (nuevoOrden.join("|") !== ordenInicial.join("|")) alSoltar(nuevoOrden);
  });
}

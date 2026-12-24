"use strict";
/* =========================================================
   Carrusel de fotos: es el fondo de la entrada y el banner
   del catálogo público. Máximo 10 fotos, en el orden que
   elijas. Cada cambio avisa al catálogo en vivo (trigger).
   Requiere config.js, comun.js y admin.js.
   ========================================================= */

const MAX_CARRUSEL = 10;
const CAR_BANNER_REQ = {
  cantidad: 4,
  minAncho: 1200,
  minAlto: 500,
  minRatio: 1.5,
  maxRatio: 2.8,
};
const car = { lista: [], dims: {} };

function evaluarDimCarrusel(dim) {
  if (!dim || !dim.w || !dim.h) {
    return { pendiente: true, ok: false, etiqueta: "Analizando tamaño…", motivo: "midiendo" };
  }
  const { w, h } = dim;
  const ratio = w / h;
  if (ratio < CAR_BANNER_REQ.minRatio) {
    const tipo = ratio < 0.95 ? "Vertical" : "Cuadrada";
    return {
      pendiente: false,
      ok: false,
      etiqueta: `⚠ ${tipo} (${w}×${h})`,
      motivo: `${tipo.toLowerCase()} ${w}×${h}`,
    };
  }
  if (ratio > CAR_BANNER_REQ.maxRatio) {
    return {
      pendiente: false,
      ok: false,
      etiqueta: `⚠ Muy alargada (${w}×${h})`,
      motivo: `muy alargada ${w}×${h}`,
    };
  }
  if (w < CAR_BANNER_REQ.minAncho || h < CAR_BANNER_REQ.minAlto) {
    return {
      pendiente: false,
      ok: false,
      etiqueta: `⚠ Resolución baja (${w}×${h})`,
      motivo: `resolución baja ${w}×${h} (mín. ${CAR_BANNER_REQ.minAncho}×${CAR_BANNER_REQ.minAlto})`,
    };
  }
  return {
    pendiente: false,
    ok: true,
    etiqueta: `✓ Banner horizontal (${w}×${h})`,
    motivo: "válida",
  };
}

function medirImagenUrl(url) {
  return new Promise(resolve => {
    const img = new Image();
    img.onload = () => resolve({ w: img.naturalWidth || 0, h: img.naturalHeight || 0 });
    img.onerror = () => resolve({ w: 0, h: 0 });
    img.src = url;
  });
}

function leerDimArchivo(file) {
  return new Promise(resolve => {
    const objUrl = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const res = { w: img.naturalWidth || 0, h: img.naturalHeight || 0 };
      URL.revokeObjectURL(objUrl);
      resolve(res);
    };
    img.onerror = () => {
      URL.revokeObjectURL(objUrl);
      resolve({ w: 0, h: 0 });
    };
    img.src = objUrl;
  });
}

async function medirFotosCarrusel() {
  const faltantes = car.lista.filter(f => f.url && !car.dims[f.url]);
  if (!faltantes.length) return pintarValidacionCarrusel();
  await Promise.all(faltantes.map(async f => {
    car.dims[f.url] = await medirImagenUrl(f.url);
  }));
  pintarCarrusel(false);
}

function pintarValidacionCarrusel() {
  const box = $("#carValidacion");
  if (!box) return;
  const activas = car.lista.filter(f => f.activo);
  if (!activas.length) {
    box.hidden = true;
    box.innerHTML = "";
    return;
  }

  const analisis = activas.map(f => {
    const lugar = car.lista.indexOf(f) + 1;
    const ev = evaluarDimCarrusel(car.dims[f.url]);
    return { lugar, f, ev };
  });

  if (analisis.some(x => x.ev.pendiente)) {
    box.hidden = false;
    box.className = "car-validacion";
    box.innerHTML = `<strong>Analizando dimensiones de las fotos del carrusel…</strong>`;
    return;
  }

  const invalidas = analisis.filter(x => !x.ev.ok);
  const cumpleCantidad = activas.length === CAR_BANNER_REQ.cantidad;

  if (cumpleCantidad && invalidas.length === 0) {
    box.hidden = false;
    box.className = "car-validacion is-ok";
    box.innerHTML = `
      <strong>✔ Modo Banner Completo activado (4 de 4 fotos válidas)</strong>
      <p>Las 4 imágenes visibles cumplen con el tamaño horizontal panorámico requerido (mínimo ${CAR_BANNER_REQ.minAncho}×${CAR_BANNER_REQ.minAlto} px, proporción 16:9 / 2:1). El catálogo público muestra el carrusel a ancho completo.</p>`;
    return;
  }

  const detalles = [];
  if (invalidas.length > 0) {
    const listaErr = invalidas
      .map(x => `Lugar ${x.lugar} (${x.ev.motivo})`)
      .join(", ");
    detalles.push(`<b>${invalidas.length} foto(s) visible(s) tienen un tamaño diferente al requerido:</b> ${esc(listaErr)}.`);
  }
  if (!cumpleCantidad) {
    detalles.push(`Se requieren exactamente <b>${CAR_BANNER_REQ.cantidad} fotos visibles</b> en formato horizontal panorámico (mín. ${CAR_BANNER_REQ.minAncho}×${CAR_BANNER_REQ.minAlto} px) para activar el banner completo; actualmente hay <b>${activas.length} visible(s)</b>.`);
  }

  box.hidden = false;
  box.className = "car-validacion is-error";
  box.innerHTML = `
    <strong>⚠ Error de tamaño para Banner Completo</strong>
    <p>${detalles.join(" ")}</p>
    <p class="car-val-sub">Mientras existan fotos de tamaños diferentes o no estén exactamente las 4 imágenes panorámicas, el catálogo público las mostrará automáticamente en <b>diseño dividido (texto a la izquierda + imagen completa a la derecha)</b> sin recortes.</p>`;
}

async function refrescarCarrusel() {
  if (!sb) return;
  const { data, error } = await sb.from("carrusel").select("*").order("orden", { ascending: true });
  if (error) return toast("No se pudo cargar el carrusel: " + error.message);
  car.lista = data || [];
  pintarCarrusel(true);
}

function pintarCarrusel(dispararMedicion = true) {
  const visibles = car.lista.filter(f => f.activo).length;
  $("#carCuenta").textContent = `${car.lista.length} de ${MAX_CARRUSEL} fotos · ${visibles} visible(s)`;
  $("#carIn").disabled = car.lista.length >= MAX_CARRUSEL;

  $("#carGrid").innerHTML = car.lista.map((f, i) => {
    const ev = evaluarDimCarrusel(car.dims[f.url]);
    const dimClase = ev.pendiente ? "" : (ev.ok ? "ok" : "err");
    return `
    <article class="car-item ${f.activo ? "" : "off"}" data-id="${esc(f.id)}" draggable="true" title="Arrastra para cambiar el orden">
      <img src="${esc(f.url)}" alt="Foto ${i + 1}" data-zoom="${esc(f.url)}">
      <div class="car-acc">
        <span class="pill ${f.activo ? "ok" : "agotado"}">${f.activo ? "Visible" : "Oculta"}</span>
        <span class="muted small">Lugar ${i + 1}</span>
      </div>
      <div class="car-dim-row">
        <span class="car-dim-badge ${dimClase}">${esc(ev.etiqueta)}</span>
      </div>
      <div class="car-acc">
        <button type="button" class="btn sm ghost" data-cmover="${esc(f.id)}" data-d="-1" ${i === 0 ? "disabled" : ""} aria-label="Subir">▲</button>
        <button type="button" class="btn sm ghost" data-cmover="${esc(f.id)}" data-d="1" ${i === car.lista.length - 1 ? "disabled" : ""} aria-label="Bajar">▼</button>
        <button type="button" class="ios-toggle-btn sm" data-cactivo="${esc(f.id)}" role="switch" aria-checked="${!!f.activo}" title="${f.activo ? "Visible en el carrusel (toca para ocultar)" : "Oculta (toca para mostrar)"}">
          <span class="ios-toggle-lbl">${f.activo ? "Visible" : "Oculta"}</span>
          <span class="ios-switch ${f.activo ? "on ok" : ""}" aria-hidden="true"><span class="ios-knob"></span></span>
        </button>
        <button type="button" class="btn sm peligro" data-cborrar="${esc(f.id)}">Quitar</button>
      </div>
    </article>`;
  }).join("")
    || `<p class="muted">Aún no hay fotos. Sube 4 fotos horizontales (mín. 1200×500 px) para el banner completo, o cualquier foto para mostrarla con texto a la izquierda e imagen a la derecha.</p>`;

  pintarValidacionCarrusel();
  if (dispararMedicion) medirFotosCarrusel();
}

async function subirFotosCarrusel(files) {
  const lista = [...files];
  const libres = MAX_CARRUSEL - car.lista.length;
  if (!lista.length) return;
  if (libres <= 0) return toast(`Ya hay ${MAX_CARRUSEL} fotos. Quita una para subir otra.`);

  let orden = car.lista.reduce((m, f) => Math.max(m, Number(f.orden) || 0), 0);
  let subidas = 0;
  let conAvisoTamano = 0;
  for (const file of lista.slice(0, libres)) {
    const valida = typeof esArchivoImagen === "function" ? esArchivoImagen(file) : (file.type || "").startsWith("image/");
    if (!valida) { toast("Solo se pueden subir imágenes"); continue; }
    if (file.size > 20 * 1024 * 1024) { toast("Esa foto pesa más de 20 MB"); continue; }
    try {
      const dimOrig = await leerDimArchivo(file);
      const evOrig = evaluarDimCarrusel(dimOrig);
      if (!evOrig.ok) conAvisoTamano += 1;

      toast("Subiendo foto…");
      const blob = await comprimir(file, 1920);
      const uid = typeof uuidSeguro === "function" ? uuidSeguro() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const ruta = `carrusel/${uid}.jpg`;
      const { error: errSubida } = await sb.storage.from("catalogo").upload(ruta, blob, {
        contentType: blob.type || "image/jpeg",
        cacheControl: "31536000",
        upsert: true,
      });
      if (errSubida) throw errSubida;
      const url = sb.storage.from("catalogo").getPublicUrl(ruta).data.publicUrl;
      orden += 1;
      const { error: errFila } = await sb.from("carrusel").insert({ url, orden, activo: true });
      if (errFila) throw errFila;
      subidas += 1;
    } catch (err) {
      toast("No se pudo subir la foto: " + (err.message || "error"));
    }
  }
  await refrescarCarrusel();
  if (subidas) {
    toast(
      conAvisoTamano
        ? `${subidas} foto(s) subidas. Aviso: ${conAvisoTamano} no cumple(n) el tamaño de banner horizontal (1200×500); el catálogo usará diseño dividido.`
        : `${subidas} foto(s) agregadas ✔`
    );
  }
}

// Guarda el orden nuevo: cada foto recibe su número de lugar (1, 2, 3…), así no quedan empates
async function reordenarCarrusel(ids) {
  const nueva = ids.map(id => car.lista.find(f => f.id === id)).filter(Boolean);
  if (nueva.length !== car.lista.length) return refrescarCarrusel();
  const resultados = await Promise.all(
    nueva.map((f, k) => sb.from("carrusel").update({ orden: k + 1 }).eq("id", f.id))
  );
  if (resultados.some(r => r.error)) return toast("No se pudo cambiar el orden");
  await refrescarCarrusel();
}

// Flechas ▲ ▼ (para el celular)
async function moverFoto(id, d) {
  const i = car.lista.findIndex(f => f.id === id);
  const j = i + d;
  if (i < 0 || j < 0 || j >= car.lista.length) return;
  const ids = car.lista.map(f => f.id);
  [ids[i], ids[j]] = [ids[j], ids[i]];
  return reordenarCarrusel(ids);
}

async function alternarFoto(id) {
  const f = car.lista.find(x => x.id === id);
  if (!f) return;
  const { error } = await sb.from("carrusel").update({ activo: !f.activo }).eq("id", id);
  if (error) return toast("No se pudo cambiar: " + error.message);
  toast(f.activo ? "Foto oculta en el catálogo" : "Foto visible en el catálogo ✔");
  await refrescarCarrusel();
}

async function quitarFoto(id) {
  const f = car.lista.find(x => x.id === id);
  if (!f || !confirm("¿Quitar esta foto del carrusel? No se puede deshacer.")) return;
  const { error } = await sb.from("carrusel").delete().eq("id", id);
  if (error) return toast("No se pudo quitar: " + error.message);
  // Borra también el archivo de la foto para no dejar basura en el almacenamiento
  const ruta = (f.url.split("/catalogo/")[1] || "");
  if (ruta) await sb.storage.from("catalogo").remove([decodeURIComponent(ruta)]);
  toast("Foto quitada");
  await refrescarCarrusel();
}

/* ---------- Imagen Hero Full-Bleed del pie de página (configuracion_catalogo) ---------- */
const heroPie = { url: "", actualizadoEn: "", actualizadoPor: "", subiendo: false };

async function refrescarHeroPie() {
  if (!sb) return;
  const estado = $("#heroPieEstado");
  try {
    const { data, error } = await sb
      .from("configuracion_catalogo")
      .select("*")
      .eq("clave", "hero_pie_url")
      .maybeSingle();
    if (error) throw error;
    heroPie.url = (data && data.valor) ? String(data.valor) : "";
    heroPie.actualizadoEn = (data && data.actualizado_en) ? data.actualizado_en : "";
    heroPie.actualizadoPor = (data && data.actualizado_por) ? data.actualizado_por : "";
    pintarHeroPie();
  } catch (err) {
    heroPie.url = "";
    pintarHeroPie(err.message || "Corre supabase-v17-correcciones.sql en Supabase para activar esta sección.");
  }
}

function pintarHeroPie(avisoError = "") {
  const vista = $("#heroPieVista");
  const estado = $("#heroPieEstado");
  const btnQuitar = $("#btnHeroPieQuitar");
  const lblSubir = $("#lblHeroPieSubir");
  if (!vista || !estado) return;

  if (btnQuitar) btnQuitar.hidden = !heroPie.url;
  if (lblSubir) lblSubir.textContent = heroPie.url ? "↻ Reemplazar imagen Hero" : "+ Subir imagen Hero";

  if (avisoError) {
    estado.textContent = "Aviso: " + avisoError;
  } else if (heroPie.url) {
    const infoFecha = heroPie.actualizadoEn ? ` · actualizada ${fechaHora(heroPie.actualizadoEn)}` : "";
    const infoPor = heroPie.actualizadoPor ? ` por ${heroPie.actualizadoPor}` : "";
    estado.textContent = `Imagen activa en el pie del catálogo público${infoPor}${infoFecha}.`;
  } else {
    estado.textContent = "Aún no hay imagen personalizada. El catálogo público muestra actualmente su diseño oscuro elegante de respaldo.";
  }

  vista.innerHTML = heroPie.url
    ? `<div class="hero-pie-demo" style="background-image:url('${esc(heroPie.url)}')">
        <div class="hero-pie-demo-velo"></div>
        <div class="hero-pie-demo-contenido">
          <span class="eyebrow">Vista previa · Hero Full-Bleed</span>
          <h4>Mercería Oriente</h4>
          <p class="small">Todo para coser, bordar y crear · Atención personalizada por WhatsApp</p>
        </div>
      </div>`
    : `<div class="hero-pie-demo sin-imagen">
        <div class="hero-pie-demo-velo"></div>
        <div class="hero-pie-demo-contenido">
          <span class="eyebrow">Vista previa · Respaldo elegante</span>
          <h4>Mercería Oriente</h4>
          <p class="small">Sube una foto horizontal (recomendado 1920×800 px) para personalizar el pie del catálogo.</p>
        </div>
      </div>`;
}

async function subirHeroPie(file) {
  if (!file || heroPie.subiendo) return;
  const valida = typeof esArchivoImagen === "function" ? esArchivoImagen(file) : (file.type || "").startsWith("image/");
  if (!valida) return toast("El archivo elegido no es una imagen válida.");
  if (file.size > 20 * 1024 * 1024) return toast("Esa imagen pesa más de 20 MB.");
  if (typeof asegurarSesion === "function") {
    const sesion = await asegurarSesion();
    if (!sesion) return;
  }

  heroPie.subiendo = true;
  const estado = $("#heroPieEstado");
  if (estado) estado.textContent = "Optimizando y subiendo imagen Hero…";
  try {
    const blob = await comprimir(file, 1920);
    const uid = typeof uuidSeguro === "function" ? uuidSeguro() : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const ruta = `hero-pie/${uid}.jpg`;
    let urlPublica = "";

    const { error: errBucket } = await sb.storage.from("personalizacion").upload(ruta, blob, {
      contentType: blob.type || "image/jpeg",
      cacheControl: "31536000",
      upsert: false,
    });
    if (errBucket) {
      // Respaldo en bucket público 'catalogo' si 'personalizacion' aún no fue creado
      const rutaResp = `personalizacion/${uid}.jpg`;
      const { error: errCat } = await sb.storage.from("catalogo").upload(rutaResp, blob, {
        contentType: blob.type || "image/jpeg",
        cacheControl: "31536000",
        upsert: false,
      });
      if (errCat) throw errBucket;
      urlPublica = sb.storage.from("catalogo").getPublicUrl(rutaResp).data.publicUrl;
    } else {
      urlPublica = sb.storage.from("personalizacion").getPublicUrl(ruta).data.publicUrl;
    }

    const anterior = heroPie.url;
    const { error: errBD } = await sb
      .from("configuracion_catalogo")
      .upsert({ clave: "hero_pie_url", valor: urlPublica }, { onConflict: "clave" });
    if (errBD) throw errBD;

    if (anterior) borrarArchivoHeroAnterior(anterior).catch(() => {});
    toast("Imagen Hero del pie de página actualizada ✔");
    await refrescarHeroPie();
  } catch (err) {
    if (typeof esErrorDeSesion === "function" && esErrorDeSesion(err)) {
      if (typeof salir === "function") await salir("Tu sesión expiró. Vuelve a iniciar sesión.");
      return;
    }
    toast("No se pudo guardar la imagen Hero: " + (err.message || "error"));
    await refrescarHeroPie();
  } finally {
    heroPie.subiendo = false;
  }
}

async function borrarArchivoHeroAnterior(url) {
  if (!url) return;
  if (url.includes("/personalizacion/")) {
    const ruta = url.split("/personalizacion/")[1] || "";
    if (ruta) await sb.storage.from("personalizacion").remove([decodeURIComponent(ruta)]);
  } else if (url.includes("/catalogo/")) {
    const ruta = url.split("/catalogo/")[1] || "";
    if (ruta) await sb.storage.from("catalogo").remove([decodeURIComponent(ruta)]);
  }
}

async function quitarHeroPie() {
  if (!heroPie.url) return;
  if (!confirm("¿Quitar la imagen personalizada del pie de página? El catálogo mostrará el fondo oscuro elegante por defecto.")) return;
  if (typeof asegurarSesion === "function") {
    const sesion = await asegurarSesion();
    if (!sesion) return;
  }
  try {
    const anterior = heroPie.url;
    const { error } = await sb
      .from("configuracion_catalogo")
      .upsert({ clave: "hero_pie_url", valor: null }, { onConflict: "clave" });
    if (error) throw error;
    await borrarArchivoHeroAnterior(anterior).catch(() => {});
    toast("Imagen del pie de página quitada.");
    await refrescarHeroPie();
  } catch (err) {
    toast("No se pudo quitar la imagen: " + (err.message || "error"));
  }
}

/* ---------- Eventos ---------- */
document.addEventListener("click", (e) => {
  const t = e.target;
  if (t.closest("#btnHeroPieQuitar")) return quitarHeroPie();
  let n;
  if ((n = t.closest("[data-cmover]"))) return moverFoto(n.dataset.cmover, Number(n.dataset.d));
  if ((n = t.closest("[data-cactivo]"))) return alternarFoto(n.dataset.cactivo);
  if ((n = t.closest("[data-cborrar]"))) return quitarFoto(n.dataset.cborrar);
});

document.addEventListener("change", (e) => {
  if (e.target.id === "heroPieIn") {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (file) subirHeroPie(file);
    return;
  }
  if (e.target.id !== "carIn") return;
  const files = [...(e.target.files || [])];
  e.target.value = "";
  if (files.length) subirFotosCarrusel(files);
});

// Arrastrar una foto a otro lugar (en la computadora)
habilitarArrastre($("#carGrid"), { item: ".car-item", alSoltar: reordenarCarrusel });

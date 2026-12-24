"use strict";
/* ==========================================================================
   MERCERÍA ORIENTE · Módulo de Pedidos en Vivo (Cola FIFO + Realtime)
   Replicado del sistema completo de pedidos de El Punto Repostero:
   - Cola estricta FIFO (el primer cliente que pidió aparece arriba)
   - 3 respuestas en tiempo real: Aceptar, Aceptar con condiciones, Rechazar
     (con confirmación en rojo "¿Está seguro?" y motivo obligatorio)
   - Mensaje de WhatsApp prellenado directo al teléfono del cliente
   - Notificaciones en tiempo real (Web Audio + Notification API + banner vivo)
   - Registro de pedidos manuales, recibo imprimible y descarga CSV
   ========================================================================== */

const PED_SOUND_KEY = "mo_admin_notif_sound";
const PED_BCV_KEY = "mo_bcv_tasa_oficial";
const PED_ESTADOS = [
  { id: "pendiente", label: "Pendiente" },
  { id: "aceptado", label: "Aceptado" },
  { id: "aceptado_con_condiciones", label: "Aceptado con condiciones" },
  { id: "rechazado", label: "Rechazado" },
];
const PED_METODOS_PAGO = [
  "Pago Móvil",
  "Efectivo USD",
  "Transferencia",
  "Punto de venta",
  "Biopago",
  "Cashea",
  "Zelle",
];

const ped = {
  lista: [],
  filtroQ: "",
  filtroEstado: "",
  cargando: false,
  faltaTabla: false,
  tasaBcv: 0,
  notifOpen: false,
  borradorManual: null,
  watcher: null,
};

/* ---------- Utilidades locales ---------- */
function pedRound2(n) {
  const x = Number(n);
  return Number.isFinite(x) ? Math.round((x + Number.EPSILON) * 100) / 100 : 0;
}
function pedBsFmt(n) {
  return pedRound2(n).toLocaleString("es-VE", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function pedFechaHora(iso) {
  try {
    return new Intl.DateTimeFormat("es-VE", {
      timeZone: "America/Caracas",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return String(iso || "");
  }
}
function pedNormalizarEstado(st) {
  if (st === "pendiente" || st === "aceptado" || st === "aceptado_con_condiciones" || st === "rechazado") return st;
  return "pendiente";
}
function pedOrdenarFifo(lista) {
  return [...(lista || [])].sort((a, b) =>
    new Date(a && a.createdAt ? a.createdAt : 0).getTime() -
    new Date(b && b.createdAt ? b.createdAt : 0).getTime()
  );
}
function pedFormatearTelWa(tel) {
  let d = String(tel || "").replace(/\D/g, "");
  if (!d) return "";
  if (d.startsWith("00")) d = d.slice(2);
  if (d.startsWith("0") && d.length === 11) return "58" + d.slice(1);
  if (d.length === 10 && (d.charAt(0) === "4" || d.charAt(0) === "2")) return "58" + d;
  return d;
}
function pedCodigoNuevo() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let tail = "";
  for (let i = 0; i < 2; i++) tail += chars.charAt(Math.floor(Math.random() * chars.length));
  return "MO-" + String(Math.floor(1000 + Math.random() * 9000)) + tail;
}
function pedDesdeFila(r) {
  return {
    id: r.id,
    code: r.codigo_pedido || "",
    status: pedNormalizarEstado(r.estado),
    createdAt: r.created_at || new Date().toISOString(),
    updatedAt: r.updated_at || r.created_at || new Date().toISOString(),
    source: r.origen || "web",
    customer: { name: r.cliente_nombre || "", phone: r.cliente_telefono || "" },
    delivery: { mode: r.entrega_modo || "pickup", zone: r.entrega_zona || "" },
    paymentMethod: r.metodo_pago || "",
    notes: r.notas_cliente || "",
    rejectReason: r.motivo_rechazo || "",
    adminNote: r.nota_admin || "",
    acceptedPolicies: !!r.acepto_politicas,
    totalUsd: pedRound2(r.total_usd || 0),
    bcvRate: r.tasa_bcv != null ? Number(r.tasa_bcv) : null,
    totalBs: r.total_bs != null ? pedRound2(r.total_bs) : null,
    items: Array.isArray(r.items) ? r.items : [],
  };
}

/* ---------- Tasa manual del día (desde configuracion_catalogo; sin API automática) ---------- */
function fijarTasaPedidos(tasa) {
  const n = Number(tasa);
  ped.tasaBcv = Number.isFinite(n) && n > 0 ? pedRound2(n) : 0;
  try {
    if (ped.tasaBcv > 0) localStorage.setItem(PED_BCV_KEY, String(ped.tasaBcv));
    else localStorage.removeItem(PED_BCV_KEY);
  } catch { /* noop */ }
  if (typeof adm !== "undefined" && adm.tab === "pedidos") pintarPedidos();
}
window.fijarTasaPedidos = fijarTasaPedidos;

async function cargarTasaBcvPedidos() {
  if (typeof adm !== "undefined" && adm.tasaManual && adm.tasaManual.valor > 0) {
    ped.tasaBcv = pedRound2(adm.tasaManual.valor);
    return ped.tasaBcv;
  }
  if (!sb) {
    ped.tasaBcv = 0;
    return 0;
  }
  try {
    const { data, error } = await sb
      .from("configuracion_catalogo")
      .select("valor")
      .eq("clave", "tasa_bcv")
      .maybeSingle();
    if (!error && data && data.valor != null && String(data.valor).trim() !== "") {
      const t = Number(String(data.valor).replace(",", "."));
      if (Number.isFinite(t) && t > 0) {
        fijarTasaPedidos(t);
        return ped.tasaBcv;
      }
    }
  } catch { /* sin conexión */ }
  fijarTasaPedidos(0);
  return 0;
}

/* ---------- Audio y notificaciones del dispositivo ---------- */
let pedAudioCtx = null;
function pedSonidoActivo() {
  try { return localStorage.getItem(PED_SOUND_KEY) !== "false"; } catch { return true; }
}
function pedFijarSonido(on) {
  try { localStorage.setItem(PED_SOUND_KEY, on ? "true" : "false"); } catch { /* noop */ }
}
function pedSonarAlerta() {
  if (!pedSonidoActivo()) return;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  try {
    if (!pedAudioCtx) pedAudioCtx = new AC();
    if (pedAudioCtx.state === "suspended") pedAudioCtx.resume();
    const notas = [660, 880, 1046];
    const t = pedAudioCtx.currentTime;
    notas.forEach((freq, i) => {
      const osc = pedAudioCtx.createOscillator();
      const g = pedAudioCtx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(freq, t + i * 0.12);
      g.gain.setValueAtTime(0.001, t + i * 0.12);
      g.gain.exponentialRampToValueAtTime(0.18, t + i * 0.12 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.001, t + i * 0.12 + 0.28);
      osc.connect(g);
      g.connect(pedAudioCtx.destination);
      osc.start(t + i * 0.12);
      osc.stop(t + i * 0.12 + 0.30);
    });
  } catch { /* sin audio */ }
}
function pedPermisoNotif() {
  return ("Notification" in window) ? Notification.permission : "unsupported";
}
function pedSolicitarNotificaciones() {
  if (!("Notification" in window)) {
    toast("Este navegador no admite alertas externas, pero verás los avisos aquí dentro.");
    return Promise.resolve("unsupported");
  }
  if (Notification.permission === "denied") {
    toast("Las notificaciones están bloqueadas en el navegador. Actívalas junto a la dirección web.");
    return Promise.resolve("denied");
  }
  return Notification.requestPermission().then(perm => {
    if (perm === "granted") {
      toast("Notificaciones de pedidos activadas ✔");
      pedSonarAlerta();
    }
    pintarPopoverNotif();
    return perm;
  });
}
function pedNotificarDispositivo(titulo, cuerpo, orderId) {
  if (pedPermisoNotif() !== "granted") return;
  try {
    const n = new Notification(titulo, {
      body: cuerpo,
      icon: "logo.png",
      tag: orderId ? `mo-order-${orderId}` : "mo-order-alert",
      renotify: true,
    });
    n.onclick = () => {
      window.focus();
      irA("pedidos");
      if (orderId) abrirDetallePedido(orderId);
      n.close();
    };
  } catch { /* noop */ }
}

/* ---------- Construcción de WhatsApp directo al cliente ---------- */
function construirWhatsappCliente(order) {
  const phone = pedFormatearTelWa(order && order.customer && order.customer.phone);
  if (!phone) return "";
  const store = (typeof CONFIG !== "undefined" && CONFIG.NOMBRE) || "Mercería Oriente";
  const name = ((order && order.customer && order.customer.name) || "estimado cliente").trim();
  const isCond = order.status === "aceptado_con_condiciones";

  const lines = [
    `*${store}*`,
    `Código de pedido: *${order.code || ""}*`,
    "",
    `¡Hola, ${name}! ${isCond
      ? `Tu pedido *${order.code}* ha sido *aceptado con condiciones*.`
      : `¡Confirmamos que tu pedido *${order.code}* ha sido *aceptado*!`}`,
  ];
  if (isCond && order.adminNote) {
    lines.push("", `*Condiciones indicadas:* ${order.adminNote}`);
  }
  lines.push("", "*Detalle de tu pedido:*");
  (order.items || []).forEach(it => {
    const qty = Number(it.qty) || 1;
    const sub = pedRound2((Number(it.priceUsd) || 0) * qty);
    lines.push(`• ${qty} × ${it.name || "Producto"}${it.variantLabel ? ` (${it.variantLabel})` : ""} — ${usd(sub)}`);
  });

  const rate = order.bcvRate > 0 ? order.bcvRate : (ped.tasaBcv > 0 ? ped.tasaBcv : null);
  const totalUsd = pedRound2(order.totalUsd || 0);
  const totalBs = order.totalBs > 0 ? order.totalBs : (rate ? pedRound2(totalUsd * rate) : null);

  lines.push("", `*Total a pagar:* ${usd(totalUsd)}`);
  if (totalBs > 0) {
    lines.push(`*Equivalente en Bs.:* Bs. ${pedBsFmt(totalBs)}${rate ? ` (Tasa BCV: ${pedBsFmt(rate)})` : ""}`);
  }
  lines.push(
    "",
    "Por favor indícanos tu *método de pago* preferido y la *hora en que pasarás a retirar tu pedido* (o confirmar entrega). ¡Gracias por preferirnos!"
  );
  return `https://wa.me/${phone}?text=${encodeURIComponent(lines.join("\n"))}`;
}

/* ---------- Consultas Supabase ---------- */
function contarPedidosPendientes() {
  return (ped.lista || []).filter(o => o.status === "pendiente").length;
}
window.contarPedidosPendientes = contarPedidosPendientes;

async function cargarPedidosRemotos() {
  if (!sb || !adm.usuaria) return [];
  const sesion = await asegurarSesion();
  if (!sesion) return [];
  const { data, error } = await sb
    .from("pedidos")
    .select("*")
    .order("created_at", { ascending: true })
    .limit(500);

  if (error) {
    const code = String(error.code || "");
    const msg = String(error.message || "");
    if (code === "PGRST205" || /Could not find the table|pedidos/i.test(msg)) {
      ped.faltaTabla = true;
      ped.lista = [];
      return [];
    }
    throw error;
  }
  ped.faltaTabla = false;
  return pedOrdenarFifo((data || []).map(pedDesdeFila));
}

async function actualizarPedidoRemoto(id, patch) {
  const sesion = await asegurarSesion();
  if (!sesion) throw new Error("Sesión expirada");
  const body = {};
  if (patch.status) body.estado = pedNormalizarEstado(patch.status);
  if (patch.rejectReason !== undefined) body.motivo_rechazo = String(patch.rejectReason || "");
  if (patch.adminNote !== undefined) body.nota_admin = String(patch.adminNote || "");

  const { error } = await sb.from("pedidos").update(body).eq("id", id);
  if (error) throw error;

  const target = ped.lista.find(x => x.id === id);
  if (target) {
    if (patch.status) target.status = pedNormalizarEstado(patch.status);
    if (patch.rejectReason !== undefined) target.rejectReason = String(patch.rejectReason || "");
    if (patch.adminNote !== undefined) target.adminNote = String(patch.adminNote || "");
    target.updatedAt = new Date().toISOString();
  }
  sincronizarBadgesPedidos();
  pintarPedidos();
  if (typeof pintarInicio === "function") pintarInicio();
}

async function eliminarPedidoRemoto(id) {
  const sesion = await asegurarSesion();
  if (!sesion) throw new Error("Sesión expirada");
  const { error } = await sb.from("pedidos").delete().eq("id", id);
  if (error) throw error;
  ped.lista = ped.lista.filter(x => x.id !== id);
  sincronizarBadgesPedidos();
  pintarPedidos();
  if (typeof pintarInicio === "function") pintarInicio();
}

/* ---------- Sincronización de badges, alerta en vivo y campana ---------- */
function sincronizarBadgesPedidos() {
  const n = contarPedidosPendientes();
  ["#navCountPedidos", "#tabCountPedidos", "#inicioPedidosBadge", "#notifBadge"].forEach(sel => {
    const el = $(sel);
    if (!el) return;
    el.textContent = String(n);
    el.hidden = n === 0;
  });
  const bell = $("#notifBellBtn");
  if (bell) bell.classList.toggle("has-new", n > 0);
  if (ped.notifOpen) pintarPopoverNotif();
}

function mostrarBannerPedidoNuevo(order) {
  const bar = $("#orderAlertBar");
  if (!bar) return;
  bar.innerHTML = `
    <div class="order-alert-left">
      <svg class="ped-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M18 9a6 6 0 0 0-12 0c0 6-2.5 7.5-2.5 7.5h17S18 15 18 9z"/><path d="M10.3 20a2 2 0 0 0 3.4 0"/></svg>
      <span><strong>¡Pedido nuevo!</strong> Código <strong class="tabular">${esc(order.code)}</strong> · ${esc((order.customer && order.customer.name) || "Cliente")} · <strong class="tabular">${esc(usd(order.totalUsd))}</strong></span>
    </div>
    <div class="order-alert-actions">
      <button type="button" class="btn sm" data-tab="pedidos">Ir a Pedidos</button>
      <button type="button" class="btn ghost sm" data-ped-ver="${esc(order.id)}">Revisar</button>
      <button type="button" class="x" id="dismissOrderAlert" aria-label="Cerrar aviso">✕</button>
    </div>`;
  bar.hidden = false;
}

function manejarPedidosEntrantes(nuevos) {
  if (!nuevos || !nuevos.length) return;
  const ultimo = nuevos[nuevos.length - 1];
  pedSonarAlerta();
  mostrarBannerPedidoNuevo(ultimo);
  const quien = (ultimo.customer && ultimo.customer.name) || "Nuevo cliente";
  pedNotificarDispositivo(
    `¡Pedido nuevo! ${ultimo.code} · Mercería Oriente`,
    `${quien} · ${usd(ultimo.totalUsd)}. Toca para aceptar o responder al cliente.`,
    ultimo.id
  );
  toast(`¡Pedido nuevo! ${ultimo.code} de ${quien}`);
  sincronizarBadgesPedidos();
  if (adm.tab === "pedidos") pintarPedidos();
  if (adm.tab === "inicio" && typeof pintarInicio === "function") pintarInicio();
}

function pintarPopoverNotif() {
  const pop = $("#notifPopover");
  if (!pop) return;
  const pendientes = (ped.lista || []).filter(o => o.status === "pendiente");
  const perm = pedPermisoNotif();

  const permHtml = perm === "default"
    ? `<div class="ped-info-box">
         <div><strong>Activa las alertas en tu teléfono o PC</strong> para enterarte al instante cuando llegue un pedido.</div>
         <button type="button" class="btn sm" id="popEnableNotif" style="margin-top:8px">Activar notificaciones</button>
       </div>`
    : (perm === "denied"
        ? `<div class="ped-info-box is-warn">Las notificaciones del navegador están bloqueadas. Actívalas en los permisos del sitio.</div>`
        : "");

  const listHtml = pendientes.length
    ? pendientes.slice(0, 6).map((o, idx) => `
        <div class="notif-item">
          <div class="notif-item-top">
            <strong>#${idx + 1} · ${esc(o.code)} · ${esc((o.customer && o.customer.name) || "Cliente")}</strong>
            <span class="tabular" style="font-weight:800;color:var(--acc)">${esc(usd(o.totalUsd))}</span>
          </div>
          <span class="hint">${esc(pedFechaHora(o.createdAt))} · Pendiente por responder</span>
          <div class="notif-item-actions">
            <button type="button" class="btn sm" data-ped-aceptar="${esc(o.id)}">Aceptar</button>
            <button type="button" class="btn ghost sm" data-ped-ver="${esc(o.id)}">Revisar</button>
          </div>
        </div>`).join("")
    : `<p class="hint" style="text-align:center;padding:10px 4px">No tienes pedidos pendientes por atender.</p>`;

  pop.innerHTML = `
    <div class="notif-pop-head">
      <strong>Pedidos pendientes (${pendientes.length})</strong>
      <div style="display:flex;align-items:center;gap:6px">
        <label class="ped-sound-lbl" title="Sonido de alerta">
          <input type="checkbox" id="popSoundToggle" ${pedSonidoActivo() ? "checked" : ""}>
          <span>Sonido</span>
        </label>
        <button type="button" class="btn ghost sm" data-tab="pedidos">Ver cola</button>
      </div>
    </div>
    ${permHtml}
    ${listHtml}`;
}

function alternarPopoverNotif(force) {
  ped.notifOpen = typeof force === "boolean" ? force : !ped.notifOpen;
  const pop = $("#notifPopover");
  const btn = $("#notifBellBtn");
  if (ped.notifOpen) pintarPopoverNotif();
  if (pop) pop.hidden = !ped.notifOpen;
  if (btn) btn.setAttribute("aria-expanded", String(ped.notifOpen));
}
window.alternarPopoverNotif = alternarPopoverNotif;

/* ---------- Monitor en tiempo real (Realtime + polling respaldo cada 6s) ---------- */
function detenerMonitorPedidos() {
  if (ped.watcher) {
    ped.watcher.stop();
    ped.watcher = null;
  }
}
window.detenerMonitorPedidos = detenerMonitorPedidos;

function iniciarMonitorPedidos() {
  detenerMonitorPedidos();
  if (!sb || !adm.usuaria) return;

  cargarTasaBcvPedidos();
  const vistos = new Set();
  let inicializado = false;
  let cerrado = false;
  let canal = null;

  const sincronizarAhora = async (notificarSiNuevo) => {
    if (cerrado || !adm.usuaria) return;
    try {
      const ords = await cargarPedidosRemotos();
      const nuevos = [];
      ords.forEach(o => {
        if (!vistos.has(o.id)) {
          vistos.add(o.id);
          if (inicializado && notificarSiNuevo && o.status === "pendiente") nuevos.push(o);
        }
      });
      inicializado = true;
      ped.lista = ords;
      sincronizarBadgesPedidos();
      if (nuevos.length) {
        manejarPedidosEntrantes(nuevos);
      } else {
        if (adm.tab === "pedidos") pintarPedidos();
        if (adm.tab === "inicio" && typeof pintarInicio === "function") pintarInicio();
      }
    } catch { /* sin red momentánea */ }
  };

  sincronizarAhora(false).then(() => {
    if (cerrado || ped.faltaTabla) return;
    try {
      canal = sb
        .channel(`admin-pedidos-fifo-${Date.now()}`)
        .on("postgres_changes", { event: "*", schema: "public", table: "pedidos" }, payload => {
          if (cerrado) return;
          if (payload && payload.eventType === "INSERT" && payload.new) {
            const ord = pedDesdeFila(payload.new);
            if (!vistos.has(ord.id)) {
              vistos.add(ord.id);
              ped.lista = pedOrdenarFifo([...ped.lista, ord]);
              manejarPedidosEntrantes([ord]);
              return;
            }
          }
          sincronizarAhora(true);
        })
        .subscribe();
    } catch {
      canal = null;
    }
  });

  const pollId = setInterval(() => {
    if (!document.hidden && !ped.faltaTabla) sincronizarAhora(true);
  }, 6000);

  const onVis = () => {
    if (!document.hidden && adm.usuaria) sincronizarAhora(true);
  };
  document.addEventListener("visibilitychange", onVis);

  ped.watcher = {
    stop() {
      cerrado = true;
      clearInterval(pollId);
      document.removeEventListener("visibilitychange", onVis);
      if (canal && sb) {
        try { sb.removeChannel(canal); } catch { /* noop */ }
      }
    },
    checkNow: () => sincronizarAhora(true),
  };
}
window.iniciarMonitorPedidos = iniciarMonitorPedidos;

async function refrescarPedidos(conToast = false) {
  ped.cargando = true;
  pintarPedidos();
  try {
    const ords = await cargarPedidosRemotos();
    ped.lista = ords;
    sincronizarBadgesPedidos();
    if (conToast) toast("Cola de pedidos actualizada ✔");
  } catch (err) {
    if (conToast) toast("No se pudieron cargar los pedidos: " + (err && err.message ? err.message : "error"));
  } finally {
    ped.cargando = false;
    pintarPedidos();
  }
}
window.refrescarPedidos = refrescarPedidos;

/* ---------- Render de la vista Pedidos (Cola FIFO en vivo) ---------- */
function badgeEstadoPedido(st) {
  const mapa = {
    pendiente: "ped-badge-pending",
    aceptado: "ped-badge-ok",
    aceptado_con_condiciones: "ped-badge-cond",
    rechazado: "ped-badge-rej",
  };
  const label = (PED_ESTADOS.find(x => x.id === st) || { label: st }).label;
  return `<span class="ped-badge ${mapa[st] || ""}">${esc(label)}</span>`;
}

function pintarPedidos() {
  const host = $("#pedidosContenido");
  if (!host) return;

  if (ped.faltaTabla) {
    host.innerHTML = `
      <div class="card ped-setup-box">
        <span class="eyebrow">Activación única en Supabase</span>
        <h3>Falta ejecutar el script SQL de pedidos</h3>
        <p class="hint" style="margin:6px 0 12px">
          El módulo de pedidos en vivo ya está instalado, pero la tabla <code>public.pedidos</code> aún no existe en tu base de datos de Supabase.
          Abre el <b>SQL Editor</b> de tu proyecto, pega el contenido del archivo <code>supabase-v19-pedidos.sql</code> y pulsa <b>Run</b>.
          No borra ningún producto, foto ni venta Cashea.
        </p>
        <div class="ped-actions-row">
          <a class="btn sm" href="https://supabase.com/dashboard/project/rilvpaopsnstcemtshlo/sql/new" target="_blank" rel="noopener noreferrer">Abrir SQL Editor de Supabase →</a>
          <button type="button" class="btn ghost sm" id="pedRetryTable">Ya lo ejecuté · Reintentar</button>
        </div>
      </div>`;
    return;
  }

  const q = normaTexto(ped.filtroQ);
  const filtrados = pedOrdenarFifo(ped.lista).filter(o => {
    if (ped.filtroEstado && o.status !== ped.filtroEstado) return false;
    if (q) {
      const hay = normaTexto([
        o.code,
        o.customer && o.customer.name,
        o.customer && o.customer.phone,
        o.notes,
        o.rejectReason,
        o.adminNote,
      ].join(" "));
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const pendientesN = contarPedidosPendientes();
  const aceptadosN = ped.lista.filter(o => o.status === "aceptado" || o.status === "aceptado_con_condiciones").length;
  const totalUsd = pedRound2(
    ped.lista.filter(o => o.status !== "rechazado").reduce((a, o) => a + (Number(o.totalUsd) || 0), 0)
  );

  const kpisHtml = `
    <div class="kpis" style="margin-top:0">
      <div class="card kpi ped-kpi-dest"><small>Pendientes en cola</small><strong class="tabular">${pendientesN}</strong><span>Orden estricto por llegada</span></div>
      <div class="card kpi"><small>Aceptados</small><strong class="tabular">${aceptadosN}</strong><span>De ${ped.lista.length} totales</span></div>
      <div class="card kpi"><small>Monto en pedidos</small><strong class="tabular">${esc(usd(totalUsd))}</strong><span class="tabular">${ped.tasaBcv > 0 ? `≈ Bs. ${pedBsFmt(totalUsd * ped.tasaBcv)}` : "Excluye rechazados"}</span></div>
    </div>`;

  const cardsHtml = filtrados.map((o, idx) => {
    const rate = o.bcvRate > 0 ? o.bcvRate : (ped.tasaBcv > 0 ? ped.tasaBcv : null);
    const totalBs = o.totalBs > 0 ? o.totalBs : (rate ? pedRound2(o.totalUsd * rate) : null);
    const bsTxt = totalBs > 0 ? `Bs. ${pedBsFmt(totalBs)}` : "Por confirmar";
    const isPending = o.status === "pendiente";
    const isAccepted = o.status === "aceptado" || o.status === "aceptado_con_condiciones";
    const waHref = isAccepted ? construirWhatsappCliente(o) : "";

    const itemsHtml = (o.items || []).map(it => {
      const qty = Number(it.qty) || 1;
      const sub = pedRound2((Number(it.priceUsd) || 0) * qty);
      return `
        <div class="order-fifo-item-row">
          <span><strong>${qty} ×</strong> ${esc(it.name || "Producto")}${it.variantLabel ? ` <span class="muted">(${esc(it.variantLabel)})</span>` : ""}</span>
          <strong class="tabular">${esc(usd(sub))}</strong>
        </div>`;
    }).join("");

    let actionsHtml = "";
    if (isPending) {
      actionsHtml = `
        <button type="button" class="btn sm" data-ped-aceptar="${esc(o.id)}">✔ Aceptar</button>
        <button type="button" class="btn ghost sm" data-ped-cond="${esc(o.id)}">Aceptar con condiciones</button>
        <button type="button" class="btn peligro sm" data-ped-rechazar="${esc(o.id)}">✕ Rechazar</button>`;
    } else if (isAccepted) {
      actionsHtml = waHref
        ? `<a class="btn wa sm" style="width:auto" href="${esc(waHref)}" target="_blank" rel="noopener noreferrer">Enviar pedido por WhatsApp</a>`
        : `<span class="hint">Sin teléfono registrado para WhatsApp</span>`;
    }

    return `
      <article class="card order-fifo-card ${isPending ? "is-pending" : ""}" data-order-code="${esc(o.code)}">
        <div class="order-fifo-head">
          <div class="order-fifo-id">
            <span class="order-queue-pos tabular">#${idx + 1} en cola</span>
            <span class="order-code-big tabular">${esc(o.code)}</span>
            ${badgeEstadoPedido(o.status)}
          </div>
          <span class="hint tabular">${esc(pedFechaHora(o.createdAt))}</span>
        </div>

        <div class="order-fifo-grid">
          <div class="order-fifo-client">
            <div><strong>Cliente:</strong> ${esc((o.customer && o.customer.name) || "—")}</div>
            <div><strong>Teléfono:</strong> <span class="tabular">${esc((o.customer && o.customer.phone) || "No indicado")}</span></div>
            <div><strong>Entrega:</strong> ${esc((o.delivery && o.delivery.mode === "delivery") ? `Delivery${o.delivery.zone ? ` — ${o.delivery.zone}` : ""}` : "Retiro en tienda")}</div>
            ${o.paymentMethod ? `<div><strong>Pago:</strong> ${esc(o.paymentMethod)}</div>` : ""}
            ${o.notes ? `<div><strong>Nota del cliente:</strong> ${esc(o.notes)}</div>` : ""}
          </div>
          <div class="order-fifo-items">
            ${itemsHtml || `<span class="hint">Sin productos detallados</span>`}
            <div class="order-fifo-totals">
              <span>Total: <strong class="tabular" style="font-size:16px">${esc(usd(o.totalUsd))}</strong></span>
              <span class="tabular" style="color:var(--acc);font-weight:800">${esc(bsTxt)}</span>
            </div>
          </div>
        </div>

        ${o.status === "aceptado_con_condiciones" && o.adminNote
          ? `<div class="order-cond-box"><strong>Condiciones indicadas:</strong> ${esc(o.adminNote)}</div>`
          : ""}
        ${o.status === "rechazado" && o.rejectReason
          ? `<div class="order-reject-box"><strong>Motivo del rechazo:</strong> ${esc(o.rejectReason)}</div>`
          : ""}

        <div class="order-fifo-actions">
          ${actionsHtml}
          <div class="order-fifo-right-acc">
            <button type="button" class="btn ghost sm" data-ped-ver="${esc(o.id)}">Detalle / Recibo</button>
            <button type="button" class="btn ghost sm" data-ped-borrar="${esc(o.id)}" title="Eliminar pedido">🗑</button>
          </div>
        </div>
      </article>`;
  }).join("");

  host.innerHTML = `
    ${kpisHtml}
    <div class="card">
      <div class="ped-head">
        <div>
          <span class="eyebrow">Pedidos en tiempo real</span>
          <h2 style="margin:0">Cola de pedidos (FIFO)</h2>
          <p class="hint" style="margin-top:4px">Orden estricto por llegada: el primer cliente que realizó su pedido aparece arriba con prioridad.</p>
        </div>
        <div class="ped-actions-row">
          <button type="button" class="btn ghost sm" id="pedRefrescarBtn">⟳ Actualizar</button>
          <button type="button" class="btn ghost sm" id="pedExportarCsvBtn">↓ Descargar CSV</button>
          <button type="button" class="btn sm" id="pedNuevoManualBtn">+ Pedido manual</button>
        </div>
      </div>

      <div class="toolbar" style="margin-top:12px;margin-bottom:14px">
        <input class="input" id="pedBuscarQ" type="search" placeholder="Buscar por código, cliente o teléfono…" value="${esc(ped.filtroQ)}">
        <select id="pedFiltroEstado" aria-label="Filtrar por estado">
          <option value="">Todos los estados</option>
          ${PED_ESTADOS.map(st => `<option value="${st.id}" ${ped.filtroEstado === st.id ? "selected" : ""}>${esc(st.label)}</option>`).join("")}
        </select>
      </div>

      ${filtrados.length
        ? `<div class="fifo-orders-list">${cardsHtml}</div>`
        : `<p class="hint" style="padding:26px 0;text-align:center">${ped.cargando ? "Cargando pedidos…" : "No hay pedidos para mostrar todavía."}</p>`}
    </div>`;
}

/* ---------- Modales: Rechazar ("¿Está seguro?" en rojo), Condiciones, Detalle/Recibo y Manual ---------- */
function abrirModalRechazarPedido(orderId) {
  const o = ped.lista.find(x => x.id === orderId);
  if (!o) return;
  $("#modal .sheet").innerHTML = `
    <div class="stack">
      <div class="sheet-head">
        <h2 class="reject-heading">¿Está seguro?</h2>
        <button type="button" class="x" data-cerrar aria-label="Cerrar">✕</button>
      </div>
      <p class="hint" style="font-size:14px">
        Vas a rechazar el pedido <strong class="tabular">${esc(o.code)}</strong> de <strong>${esc((o.customer && o.customer.name) || "Cliente")}</strong>.
        El cliente verá el motivo al instante en su pantalla.
      </p>
      <label>Motivo del rechazo / ¿Por qué? *
        <textarea id="pedRejReason" rows="3" placeholder="Ej. Producto agotado por hoy, vuelve a llegar mañana…" required></textarea>
      </label>
      <p class="error" id="pedRejErr" hidden>Escribe el motivo del rechazo para continuar.</p>
      <div class="acciones-sheet">
        <button type="button" class="btn ghost" data-cerrar>Cancelar</button>
        <button type="button" class="btn peligro" id="pedRejConfirmBtn" data-id="${esc(o.id)}">Confirmar rechazo</button>
      </div>
    </div>`;
  abrirModal();
  setTimeout(() => { $("#pedRejReason")?.focus(); }, 60);
}

function abrirModalCondicionesPedido(orderId) {
  const o = ped.lista.find(x => x.id === orderId);
  if (!o) return;
  $("#modal .sheet").innerHTML = `
    <div class="stack">
      <div class="sheet-head">
        <h2>Aceptar con condiciones</h2>
        <button type="button" class="x" data-cerrar aria-label="Cerrar">✕</button>
      </div>
      <p class="hint" style="font-size:14px">
        Pedido <strong class="tabular">${esc(o.code)}</strong> de <strong>${esc((o.customer && o.customer.name) || "Cliente")}</strong>.
        Puedes añadir una nota breve opcional sobre las condiciones:
      </p>
      <label>Nota o condición para el cliente (opcional)
        <textarea id="pedCondNote" rows="3" placeholder="Ej. Disponible en color negro o retiro antes de las 4:00 p. m.">${esc(o.adminNote || "")}</textarea>
      </label>
      <div class="acciones-sheet">
        <button type="button" class="btn ghost" data-cerrar>Cancelar</button>
        <button type="button" class="btn" id="pedCondConfirmBtn" data-id="${esc(o.id)}">Confirmar con condiciones</button>
      </div>
    </div>`;
  abrirModal();
  setTimeout(() => { $("#pedCondNote")?.focus(); }, 60);
}

function textoResumenPedido(o) {
  const store = (typeof CONFIG !== "undefined" && CONFIG.NOMBRE) || "Mercería Oriente";
  const lines = [
    `Pedido ${o.code} — ${store}`,
    `Fecha: ${pedFechaHora(o.createdAt)}`,
    `Estado: ${o.status}`,
    `Cliente: ${(o.customer && o.customer.name) || "—"}${o.customer && o.customer.phone ? ` (${o.customer.phone})` : ""}`,
    `Entrega: ${o.delivery && o.delivery.mode === "delivery" ? `Delivery${o.delivery.zone ? ` — ${o.delivery.zone}` : ""}` : "Retiro en tienda"}`,
    `Pago: ${o.paymentMethod || "—"}`,
    "",
    "Productos:",
  ];
  (o.items || []).forEach(it => {
    lines.push(`• ${it.qty} x ${it.name}${it.variantLabel ? ` (${it.variantLabel})` : ""} — ${usd(pedRound2(it.priceUsd * it.qty))}`);
  });
  lines.push("", `Total USD: ${usd(o.totalUsd)}`);
  if (o.totalBs && o.bcvRate) lines.push(`Total Bs.: Bs. ${pedBsFmt(o.totalBs)} (Tasa: ${pedBsFmt(o.bcvRate)})`);
  if (o.adminNote) lines.push(`Condiciones: ${o.adminNote}`);
  if (o.rejectReason) lines.push(`Motivo rechazo: ${o.rejectReason}`);
  if (o.notes) lines.push(`Notas: ${o.notes}`);
  return lines.join("\n");
}

function abrirDetallePedido(orderId) {
  const o = ped.lista.find(x => x.id === orderId);
  if (!o) return;
  const isPending = o.status === "pendiente";
  const isAccepted = o.status === "aceptado" || o.status === "aceptado_con_condiciones";
  const waHref = isAccepted ? construirWhatsappCliente(o) : "";
  const rate = o.bcvRate > 0 ? o.bcvRate : (ped.tasaBcv > 0 ? ped.tasaBcv : null);
  const totalBs = o.totalBs > 0 ? o.totalBs : (rate ? pedRound2(o.totalUsd * rate) : null);

  const decisionBlock = isPending
    ? `<div class="ped-actions-row">
         <button type="button" class="btn sm" data-ped-aceptar="${esc(o.id)}">✔ Aceptar</button>
         <button type="button" class="btn ghost sm" data-ped-cond="${esc(o.id)}">Aceptar con condiciones</button>
         <button type="button" class="btn peligro sm" data-ped-rechazar="${esc(o.id)}">✕ Rechazar</button>
       </div>`
    : (isAccepted && waHref
        ? `<a class="btn wa" href="${esc(waHref)}" target="_blank" rel="noopener noreferrer">Enviar pedido por WhatsApp</a>`
        : "");

  $("#modal .sheet").innerHTML = `
    <div class="stack">
      <div class="sheet-head">
        <div>
          <strong class="order-code-big tabular">${esc(o.code)}</strong>
          <div class="hint">${esc(pedFechaHora(o.createdAt))}</div>
        </div>
        <div style="display:flex;align-items:center;gap:8px">
          ${badgeEstadoPedido(o.status)}
          <button type="button" class="x" data-cerrar aria-label="Cerrar">✕</button>
        </div>
      </div>

      ${decisionBlock}
      ${o.status === "aceptado_con_condiciones" && o.adminNote ? `<div class="order-cond-box"><strong>Condiciones indicadas:</strong> ${esc(o.adminNote)}</div>` : ""}
      ${o.status === "rechazado" && o.rejectReason ? `<div class="order-reject-box"><strong>Motivo del rechazo:</strong> ${esc(o.rejectReason)}</div>` : ""}

      <div class="ped-info-box">
        <div><strong>Cliente:</strong> ${esc((o.customer && o.customer.name) || "—")}${o.customer && o.customer.phone ? ` · ${esc(o.customer.phone)}` : ""}</div>
        <div><strong>Entrega:</strong> ${esc(o.delivery && o.delivery.mode === "delivery" ? "Delivery" : "Retiro en tienda")}${o.delivery && o.delivery.zone ? ` — ${esc(o.delivery.zone)}` : ""}</div>
        <div><strong>Pago preferido:</strong> ${esc(o.paymentMethod || "—")}</div>
        ${o.notes ? `<div><strong>Notas:</strong> ${esc(o.notes)}</div>` : ""}
      </div>

      <div class="tabla-wrap">
        <table class="ped-table">
          <thead><tr><th>Producto</th><th>Cant.</th><th>Precio</th><th>Subtotal</th></tr></thead>
          <tbody>
            ${(o.items || []).map(it => `
              <tr>
                <td><strong>${esc(it.name)}</strong>${it.variantLabel ? `<div class="hint" style="margin:0">${esc(it.variantLabel)}</div>` : ""}</td>
                <td class="tabular">${it.qty}</td>
                <td class="tabular">${esc(usd(it.priceUsd))}</td>
                <td class="tabular"><strong>${esc(usd(pedRound2(it.priceUsd * it.qty)))}</strong></td>
              </tr>`).join("")}
          </tbody>
        </table>
      </div>

      <div class="ped-info-box">
        <div style="display:flex;justify-content:space-between;font-size:16px"><strong>Total USD</strong><strong class="tabular">${esc(usd(o.totalUsd))}</strong></div>
        <div style="display:flex;justify-content:space-between;margin-top:4px">
          <span>Total Bs.${rate ? ` (Tasa ${pedBsFmt(rate)})` : ""}</span>
          <strong class="tabular">${totalBs > 0 ? `Bs. ${pedBsFmt(totalBs)}` : "Por confirmar"}</strong>
        </div>
      </div>

      <div class="acciones-sheet">
        <button type="button" class="btn ghost sm" data-ped-copiar="${esc(o.id)}">Copiar resumen</button>
        <button type="button" class="btn sm" data-ped-imprimir="${esc(o.id)}">Imprimir recibo</button>
      </div>
    </div>`;
  abrirModal();
}

function imprimirReciboPedido(orderId) {
  const o = ped.lista.find(x => x.id === orderId);
  const area = $("#printArea");
  if (!o || !area) return;
  const store = (typeof CONFIG !== "undefined" && CONFIG.NOMBRE) || "Mercería Oriente";
  const rate = o.bcvRate > 0 ? o.bcvRate : (ped.tasaBcv > 0 ? ped.tasaBcv : null);
  const totalBs = o.totalBs > 0 ? o.totalBs : (rate ? pedRound2(o.totalUsd * rate) : null);

  area.innerHTML = `
    <div class="print-head">
      <div>
        <h2>${esc(store)}</h2>
        <div>WhatsApp +58 424-890-1496</div>
      </div>
      <div style="text-align:right">
        <strong>Pedido ${esc(o.code)}</strong>
        <div>${esc(pedFechaHora(o.createdAt))}</div>
      </div>
    </div>
    <p>
      <strong>Cliente:</strong> ${esc((o.customer && o.customer.name) || "—")}${o.customer && o.customer.phone ? ` (${esc(o.customer.phone)})` : ""}<br>
      <strong>Entrega:</strong> ${esc(o.delivery && o.delivery.mode === "delivery" ? `Delivery — ${o.delivery.zone || ""}` : "Retiro en tienda")}<br>
      <strong>Pago:</strong> ${esc(o.paymentMethod || "—")}
      ${o.notes ? `<br><strong>Notas:</strong> ${esc(o.notes)}` : ""}
    </p>
    <table class="print-table">
      <thead><tr><th>Producto</th><th>Cant.</th><th>Unit. USD</th><th>Subtotal</th></tr></thead>
      <tbody>
        ${(o.items || []).map(it => `
          <tr>
            <td>${esc(it.name + (it.variantLabel ? ` (${it.variantLabel})` : ""))}</td>
            <td>${it.qty}</td>
            <td>${esc(usd(it.priceUsd))}</td>
            <td>${esc(usd(pedRound2(it.priceUsd * it.qty)))}</td>
          </tr>`).join("")}
      </tbody>
    </table>
    <div class="print-totals">
      <div><strong>Total USD: ${esc(usd(o.totalUsd))}</strong></div>
      ${totalBs > 0 ? `<div>Total Bs.: Bs. ${pedBsFmt(totalBs)}${rate ? ` (Tasa ${pedBsFmt(rate)})` : ""}</div>` : ""}
    </div>`;
  const limpiarPrint = () => document.body.classList.remove("printing-pedido");
  document.body.classList.add("printing-pedido");
  window.addEventListener("afterprint", limpiarPrint, { once: true });
  window.print();
  setTimeout(limpiarPrint, 1200);
}

function exportarPedidosCsv() {
  const cell = v => {
    const s = String(v == null ? "" : v);
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const headers = ["Codigo", "Fecha", "Estado", "Cliente", "Telefono", "Entrega", "Zona", "Pago", "Total_USD", "Tasa_BCV", "Total_Bs", "Productos", "Notas"];
  const rows = [headers.join(",")];
  pedOrdenarFifo(ped.lista).forEach(o => {
    const itemsTxt = (o.items || []).map(i => `${i.qty}x ${i.name}${i.variantLabel ? ` (${i.variantLabel})` : ""}`).join(" | ");
    rows.push([
      o.code, pedFechaHora(o.createdAt), o.status,
      o.customer && o.customer.name, o.customer && o.customer.phone,
      o.delivery && o.delivery.mode === "delivery" ? "Delivery" : "Retiro", o.delivery && o.delivery.zone,
      o.paymentMethod, o.totalUsd, o.bcvRate == null ? "" : o.bcvRate, o.totalBs == null ? "" : o.totalBs,
      itemsTxt, o.notes,
    ].map(cell).join(","));
  });
  const blob = new Blob(["\uFEFF" + rows.join("\r\n")], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `pedidos-merceria-oriente-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(url); a.remove(); }, 400);
  toast("Lista de pedidos descargada ✔");
}

/* ---------- Pedido manual desde el panel ---------- */
function abrirPedidoManual() {
  ped.borradorManual = {
    name: "",
    phone: "",
    deliveryMode: "pickup",
    zone: "",
    paymentMethod: PED_METODOS_PAGO[0],
    notes: "",
    items: [],
  };
  pintarPedidoManual();
  abrirModal();
}

function pintarPedidoManual() {
  const d = ped.borradorManual;
  if (!d) return;
  const opciones = [];
  (adm.productos || []).forEach(p => {
    const vars = Array.isArray(p.variantes) && p.variantes.length
      ? p.variantes
      : [{ nombre: "Única", precio: p.precio || 0 }];
    vars.forEach((v, idx) => {
      const pr = (v.precio !== undefined && v.precio !== null && v.precio !== "") ? Number(v.precio) : Number(p.precio) || 0;
      const lblVar = v.nombre && normaTexto(v.nombre) !== "unica" ? ` (${v.nombre})` : "";
      opciones.push(`<option value="${esc(`${p.id}::${idx}`)}">${esc(`${p.nombre}${lblVar} — ${usd(pr)}`)}</option>`);
    });
  });

  const totalUsd = pedRound2(d.items.reduce((a, i) => a + pedRound2(i.priceUsd * i.qty), 0));
  const bsTxt = ped.tasaBcv > 0 ? `Bs. ${pedBsFmt(totalUsd * ped.tasaBcv)}` : "Por confirmar";

  $("#modal .sheet").innerHTML = `
    <div class="stack">
      <div class="sheet-head">
        <h2>Registrar pedido manual</h2>
        <button type="button" class="x" data-cerrar aria-label="Cerrar">✕</button>
      </div>
      <div class="grid-form">
        <label>Nombre del cliente *<input id="moPedName" value="${esc(d.name)}" placeholder="Nombre y apellido"></label>
        <label>WhatsApp / Teléfono *<input id="moPedPhone" value="${esc(d.phone)}" placeholder="0424-000-0000"></label>
      </div>
      <div class="grid-form">
        <label>Modalidad
          <select id="moPedDel">
            <option value="pickup" ${d.deliveryMode === "pickup" ? "selected" : ""}>Retiro en tienda</option>
            <option value="delivery" ${d.deliveryMode === "delivery" ? "selected" : ""}>Delivery</option>
          </select>
        </label>
        <label>Método de pago
          <select id="moPedPay">
            ${PED_METODOS_PAGO.map(m => `<option value="${esc(m)}" ${d.paymentMethod === m ? "selected" : ""}>${esc(m)}</option>`).join("")}
          </select>
        </label>
      </div>
      <label>Zona / referencia (si aplica)<input id="moPedZone" value="${esc(d.zone)}"></label>
      <div>
        <span class="label">Agregar producto</span>
        <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:6px">
          <select id="moPedPick" style="flex:1;min-width:200px">${opciones.join("")}</select>
          <input id="moPedQty" type="number" min="1" value="1" style="width:80px">
          <button type="button" class="btn ghost sm" id="moPedAddItem">+ Agregar</button>
        </div>
      </div>
      ${d.items.length
        ? `<div class="tabla-wrap"><table class="ped-table">
             <thead><tr><th>Producto</th><th>Cant.</th><th>Subtotal</th><th></th></tr></thead>
             <tbody>
               ${d.items.map((it, idx) => `
                 <tr>
                   <td>${esc(it.name)}${it.variantLabel ? ` (${esc(it.variantLabel)})` : ""}</td>
                   <td class="tabular">${it.qty}</td>
                   <td class="tabular">${esc(usd(pedRound2(it.priceUsd * it.qty)))}</td>
                   <td><button type="button" class="x" data-mo-ped-rm="${idx}">✕</button></td>
                 </tr>`).join("")}
             </tbody>
           </table></div>`
        : `<p class="hint">Agrega al menos un producto para guardar el pedido.</p>`}
      <label>Notas<textarea id="moPedNotes" rows="2">${esc(d.notes)}</textarea></label>
      <div class="ped-info-box">
        <strong class="tabular">Total: ${esc(usd(totalUsd))}</strong> · <span class="tabular">${esc(bsTxt)}</span>
      </div>
      <div class="acciones-sheet">
        <button type="button" class="btn ghost" data-cerrar>Cancelar</button>
        <button type="button" class="btn" id="moPedSaveBtn">Guardar pedido</button>
      </div>
    </div>`;
}

async function guardarPedidoManual() {
  const d = ped.borradorManual;
  if (!d) return;
  if (!d.name.trim()) return toast("Escribe el nombre del cliente");
  if (!d.phone.trim() || d.phone.replace(/\D/g, "").length < 7) return toast("Escribe un teléfono válido");
  if (!d.items.length) return toast("Agrega al menos un producto");

  const sesion = await asegurarSesion();
  if (!sesion) return;

  const totalUsd = pedRound2(d.items.reduce((a, i) => a + pedRound2(i.priceUsd * i.qty), 0));
  const rate = ped.tasaBcv > 0 ? ped.tasaBcv : null;
  const totalBs = rate ? pedRound2(totalUsd * rate) : null;
  const row = {
    id: uuidSeguro(),
    codigo_pedido: pedCodigoNuevo(),
    cliente_nombre: d.name.trim().slice(0, 120),
    cliente_telefono: d.phone.trim().slice(0, 30),
    items: d.items,
    total_usd: totalUsd,
    total_bs: totalBs,
    tasa_bcv: rate,
    estado: "pendiente",
    motivo_rechazo: "",
    nota_admin: "",
    acepto_politicas: true,
    entrega_modo: d.deliveryMode || "pickup",
    entrega_zona: d.zone.trim().slice(0, 160),
    metodo_pago: d.paymentMethod || "",
    notas_cliente: d.notes.trim().slice(0, 400),
    origen: "manual",
  };

  const { error } = await sb.from("pedidos").insert(row);
  if (error) return toast("No se pudo guardar el pedido: " + error.message);
  ped.borradorManual = null;
  cerrarModal();
  toast("Pedido manual guardado ✔");
  await refrescarPedidos(false);
}

/* ---------- Eventos del módulo Pedidos ---------- */
document.addEventListener("click", e => {
  const t = e.target;

  // Campana de notificaciones
  if (t.closest("#notifBellBtn")) {
    e.stopPropagation();
    return alternarPopoverNotif();
  }
  if (ped.notifOpen && !t.closest(".notif-wrap")) {
    alternarPopoverNotif(false);
  }
  if (t.closest("#popEnableNotif")) return pedSolicitarNotificaciones();
  if (t.closest("#dismissOrderAlert")) {
    const bar = $("#orderAlertBar");
    if (bar) bar.hidden = true;
    return;
  }

  // Botones de cabecera de Pedidos
  if (t.closest("#pedRefrescarBtn") || t.closest("#pedRetryTable")) {
    return refrescarPedidos(true);
  }
  if (t.closest("#pedExportarCsvBtn")) return exportarPedidosCsv();
  if (t.closest("#pedNuevoManualBtn")) return abrirPedidoManual();

  // Acciones sobre pedidos (Aceptar / Con condiciones / Rechazar / Ver / Copiar / Imprimir / Eliminar)
  const bAcc = t.closest("[data-ped-aceptar]");
  if (bAcc) {
    const id = bAcc.dataset.pedAceptar;
    alternarPopoverNotif(false);
    actualizarPedidoRemoto(id, { status: "aceptado", rejectReason: "", adminNote: "" })
      .then(() => {
        toast("Pedido aceptado ✔ Ya puedes enviarlo por WhatsApp.");
        if (!$("#modal").hidden) abrirDetallePedido(id);
      })
      .catch(err => toast("No se pudo aceptar: " + (err && err.message ? err.message : "error")));
    return;
  }

  const bCond = t.closest("[data-ped-cond]");
  if (bCond) {
    alternarPopoverNotif(false);
    return abrirModalCondicionesPedido(bCond.dataset.pedCond);
  }

  const bRej = t.closest("[data-ped-rechazar]");
  if (bRej) {
    alternarPopoverNotif(false);
    return abrirModalRechazarPedido(bRej.dataset.pedRechazar);
  }

  if (t.closest("#pedCondConfirmBtn")) {
    const id = $("#pedCondConfirmBtn").dataset.id;
    const note = ($("#pedCondNote")?.value || "").trim();
    actualizarPedidoRemoto(id, { status: "aceptado_con_condiciones", adminNote: note, rejectReason: "" })
      .then(() => {
        cerrarModal();
        toast("Pedido aceptado con condiciones ✔");
      })
      .catch(err => toast("No se pudo actualizar: " + (err && err.message ? err.message : "error")));
    return;
  }

  if (t.closest("#pedRejConfirmBtn")) {
    const id = $("#pedRejConfirmBtn").dataset.id;
    const reason = ($("#pedRejReason")?.value || "").trim();
    if (!reason) {
      if ($("#pedRejErr")) $("#pedRejErr").hidden = false;
      $("#pedRejReason")?.focus();
      return;
    }
    if ($("#pedRejErr")) $("#pedRejErr").hidden = true;
    actualizarPedidoRemoto(id, { status: "rechazado", rejectReason: reason, adminNote: "" })
      .then(() => {
        cerrarModal();
        toast("Pedido rechazado y motivo enviado al cliente");
      })
      .catch(err => toast("No se pudo rechazar: " + (err && err.message ? err.message : "error")));
    return;
  }

  const bVer = t.closest("[data-ped-ver]");
  if (bVer) {
    alternarPopoverNotif(false);
    return abrirDetallePedido(bVer.dataset.pedVer);
  }

  const bCop = t.closest("[data-ped-copiar]");
  if (bCop) {
    const o = ped.lista.find(x => x.id === bCop.dataset.pedCopiar);
    if (o && navigator.clipboard) {
      navigator.clipboard.writeText(textoResumenPedido(o))
        .then(() => toast("Resumen del pedido copiado ✔"))
        .catch(() => toast("No se pudo copiar el resumen"));
    }
    return;
  }

  const bImp = t.closest("[data-ped-imprimir]");
  if (bImp) return imprimirReciboPedido(bImp.dataset.pedImprimir);

  const bDel = t.closest("[data-ped-borrar]");
  if (bDel) {
    if (!window.confirm("¿Eliminar este pedido del historial?")) return;
    eliminarPedidoRemoto(bDel.dataset.pedBorrar)
      .then(() => toast("Pedido eliminado"))
      .catch(err => toast("No se pudo eliminar: " + (err && err.message ? err.message : "error")));
    return;
  }

  // Pedido manual
  if (t.closest("#moPedAddItem") && ped.borradorManual) {
    const val = $("#moPedPick")?.value || "";
    const qty = Math.max(1, parseInt($("#moPedQty")?.value, 10) || 1);
    const [pid, vIdxStr] = val.split("::");
    const prod = (adm.productos || []).find(p => p.id === pid);
    const vars = prod && Array.isArray(prod.variantes) && prod.variantes.length
      ? prod.variantes
      : (prod ? [{ nombre: "Única", precio: prod.precio || 0 }] : []);
    const vari = vars[Number(vIdxStr) || 0] || vars[0];
    if (prod && vari) {
      const pr = (vari.precio !== undefined && vari.precio !== null && vari.precio !== "") ? Number(vari.precio) : Number(prod.precio) || 0;
      const lbl = vari.nombre && normaTexto(vari.nombre) !== "unica" ? vari.nombre : "";
      ped.borradorManual.items.push({
        productId: prod.id,
        variantId: vari.nombre || "Única",
        name: prod.nombre,
        variantLabel: lbl,
        sku: vari.codigo || prod.codigo || "",
        qty,
        priceUsd: pedRound2(pr),
      });
      pintarPedidoManual();
    }
    return;
  }
  const rmManual = t.closest("[data-mo-ped-rm]");
  if (rmManual && ped.borradorManual) {
    ped.borradorManual.items.splice(Number(rmManual.dataset.moPedRm), 1);
    return pintarPedidoManual();
  }
  if (t.closest("#moPedSaveBtn")) return guardarPedidoManual();
});

document.addEventListener("input", e => {
  const id = e.target.id;
  if (id === "pedBuscarQ") {
    ped.filtroQ = e.target.value;
    pintarPedidos();
    return;
  }
  if (!ped.borradorManual) return;
  if (id === "moPedName") ped.borradorManual.name = e.target.value;
  else if (id === "moPedPhone") ped.borradorManual.phone = e.target.value;
  else if (id === "moPedZone") ped.borradorManual.zone = e.target.value;
  else if (id === "moPedNotes") ped.borradorManual.notes = e.target.value;
});

document.addEventListener("change", e => {
  const id = e.target.id;
  if (id === "pedFiltroEstado") {
    ped.filtroEstado = e.target.value;
    pintarPedidos();
    return;
  }
  if (id === "popSoundToggle") {
    pedFijarSonido(e.target.checked);
    toast(e.target.checked ? "Sonido de pedidos activado" : "Sonido de pedidos desactivado");
    if (e.target.checked) pedSonarAlerta();
    return;
  }
  if (!ped.borradorManual) return;
  if (id === "moPedDel") ped.borradorManual.deliveryMode = e.target.value;
  else if (id === "moPedPay") ped.borradorManual.paymentMethod = e.target.value;
});

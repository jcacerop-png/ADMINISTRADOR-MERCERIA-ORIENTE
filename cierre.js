/* =========================================================
   Cierre de mes de Cashea (solo panel de administración).
   - Totales de cada caja (Mercería Oriente, DECOCINTAS, Caracas) del mes elegido.
   - Cierre manual con el botón "Cerrar mes". El cierre automático lo corre la base de
     datos a las 11:59 p. m. del último día (hora de Caracas). Si ya se cerró a mano,
     el automático no hace nada: el manual tiene prioridad.
   - Un mes cerrado guarda su resumen y deja de admitir cambios en los datos de sus ventas.
   - Exporta un Excel contable: hoja "Resumen" y una hoja por caja, con encabezados
     azul marino, bordes y totales. Si ExcelJS no carga, se exporta un Excel simple.
   Requiere cashea.js (datos) y la librería ExcelJS (opcional).
   ========================================================= */

const CAJAS_CIERRE = [
  { clave: "merceria", nombre: "MERCERÍA ORIENTE", hoja: "Mercería Oriente" },
  { clave: "decocintas", nombre: "DECOCINTAS", hoja: "Decocintas" },
  { clave: "caracas", nombre: "CARACAS", hoja: "Caracas" },
];
const MESES_CIERRE = ["Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio", "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre"];
const cierreVista = { periodo: null };
let cierreEnCurso = false;
let cierreDescargaEnCurso = false;

const nombreMesCierre = periodo => {
  const [anio, mes] = String(periodo).split("-");
  return `${MESES_CIERRE[Number(mes) - 1] || mes} ${anio}`;
};

function ultimoDiaMes(periodo) {
  const [anio, mes] = String(periodo).split("-").map(Number);
  const ultimo = new Date(anio, mes, 0).getDate();
  return `${periodo}-${String(ultimo).padStart(2, "0")}`;
}

// Meses que tienen ventas o cierre, más el mes actual. Del más nuevo al más viejo.
function periodosCierre() {
  const conjunto = new Set([mesActualPeriodo()]);
  adm.cashea.forEach(v => { if (v.fecha) conjunto.add(periodoDe(v.fecha)); });
  (adm.cierres || []).forEach(c => conjunto.add(c.periodo));
  return [...conjunto].sort().reverse();
}

// Meses ya terminados que tienen ventas y todavía no se cerraron
function mesesVencidosSinCerrar() {
  const actual = mesActualPeriodo();
  return [...new Set(adm.cashea.map(v => periodoDe(v.fecha)))]
    .filter(p => p && p < actual && !mesCerrado(p))
    .sort();
}

function ventasDelPeriodo(periodo) {
  return adm.cashea.filter(v => periodoDe(v.fecha) === periodo);
}

// Garantiza todas las ventas del período al descargar un mes cerrado antiguo (aunque supere el límite inicial en memoria)
async function obtenerVentasPeriodo(periodo, archivo) {
  const locales = ventasDelPeriodo(periodo);
  const activasLocales = locales.filter(v => v.estado !== "anulada").length;
  const esperadas = archivo ? (Number(archivo.ventas) || 0) : 0;
  if (archivo && esperadas > 0 && activasLocales < esperadas && typeof sb !== "undefined" && sb) {
    try {
      if (typeof asegurarSesion === "function") await asegurarSesion();
      const { data, error } = await sb
        .from("cashea_ventas")
        .select("*")
        .gte("fecha", `${periodo}-01`)
        .lte("fecha", ultimoDiaMes(periodo))
        .order("fecha", { ascending: true });
      if (!error && Array.isArray(data) && data.length >= locales.length) {
        return data;
      }
    } catch { /* respaldo con las ventas cargadas en memoria */ }
  }
  return locales;
}

// Totales por caja. Un mes cerrado usa el resumen guardado; un mes abierto se calcula con las ventas actuales.
function resumenCierre(periodo) {
  const archivo = (adm.cierres || []).find(c => c.periodo === periodo) || null;
  const filas = CAJAS_CIERRE.map(caja => {
    if (archivo) {
      const guardado = (archivo.resumen || []).find(f => f.tienda === caja.clave) || {};
      return {
        caja,
        ventas: Number(guardado.ventas) || 0,
        anuladas: Number(guardado.anuladas) || 0,
        total: redondeo2(guardado.total_usd),
        inicial: redondeo2(guardado.inicial_usd),
        descuento: redondeo2(guardado.descuento_usd),
        liquidacion: redondeo2(guardado.liquidacion_usd),
      };
    }
    const lista = ventasDelPeriodo(periodo).filter(v => v.tienda === caja.clave);
    const activas = lista.filter(v => v.estado !== "anulada").map(v => ({ v, c: calculoCashea(v) }));
    const suma = f => redondeo2(activas.reduce((s, x) => s + f(x), 0));
    return {
      caja,
      ventas: activas.length,
      anuladas: lista.length - activas.length,
      total: suma(x => Number(x.v.monto_total_usd) || 0),
      inicial: suma(x => x.c.inicialUsd),
      descuento: suma(x => x.c.descuentoUsd),
      liquidacion: suma(x => x.c.liquidacionUsd),
    };
  });
  const totales = filas.reduce((t, f) => ({
    ventas: t.ventas + f.ventas,
    anuladas: t.anuladas + f.anuladas,
    total: redondeo2(t.total + f.total),
    inicial: redondeo2(t.inicial + f.inicial),
    descuento: redondeo2(t.descuento + f.descuento),
    liquidacion: redondeo2(t.liquidacion + f.liquidacion),
  }), { ventas: 0, anuladas: 0, total: 0, inicial: 0, descuento: 0, liquidacion: 0 });
  return { archivo, filas, totales };
}

/* ---------- Pantalla ---------- */
function pintarCierre() {
  if (typeof cerrarMenuAcciones === "function") cerrarMenuAcciones();
  const selector = $("#cierrePeriodo");
  if (!selector) return;
  const periodos = periodosCierre();
  if (!cierreVista.periodo || !periodos.includes(cierreVista.periodo)) cierreVista.periodo = mesActualPeriodo();
  const p = cierreVista.periodo;

  selector.innerHTML = periodos.map(x =>
    `<option value="${x}" ${x === p ? "selected" : ""}>${nombreMesCierre(x)}${mesCerrado(x) ? " · Cerrado" : " · Abierto"}</option>`).join("");

  const { archivo, filas, totales } = resumenCierre(p);
  const esFuturo = p > mesActualPeriodo();
  const icoDescarga = typeof ICONOS_ACC !== "undefined" ? ICONOS_ACC.descargar : "";
  const icoOpciones = typeof ICONOS_ACC !== "undefined" ? ICONOS_ACC.opciones : "⋮";

  const txtExportar = $("#btnExportarCierreTxt");
  if (txtExportar) {
    txtExportar.textContent = archivo
      ? `Descargar cierre · ${nombreMesCierre(p)}`
      : `Exportar Excel · ${nombreMesCierre(p)}`;
  }

  const estadoBox = $("#cierreEstado");
  if (estadoBox) {
    estadoBox.classList.toggle("es-cerrado", Boolean(archivo));
    estadoBox.classList.toggle("es-abierto", !archivo);
    estadoBox.innerHTML = archivo
      ? `<div class="cierre-estado-row">
          <div class="cierre-estado-info">
            <div class="cierre-estado-cab">
              <span class="pill-estado cobrada">Cerrado</span>
              <strong>${esc(nombreMesCierre(p))}</strong>
              <span class="pill-tipo ${archivo.tipo === "manual" ? "manual" : "auto"}">${archivo.tipo === "manual" ? "Cierre manual" : "Automático · 11:59 p. m."}</span>
            </div>
            <p class="cierre-estado-meta">Cerrado el <b>${esc(fechaHoraTxt(archivo.cerrado_en))}</b> por <b>${esc(archivo.cerrado_por)}</b>. Resumen archivado: sus ventas solo admiten cobro, comprobación o anulación.</p>
          </div>
          <div class="cierre-estado-acc">
            <button type="button" class="btn sm cierre-estado-dl" data-cierre="exportar" data-periodo="${esc(p)}">
              ${icoDescarga}
              <span>Descargar cierre (.xlsx)</span>
            </button>
          </div>
        </div>`
      : `<div class="cierre-estado-row">
          <div class="cierre-estado-info">
            <div class="cierre-estado-cab">
              <span class="pill-estado pendiente">Abierto</span>
              <strong>${esc(nombreMesCierre(p))}</strong>
            </div>
            <p class="cierre-estado-meta">Se cierra automáticamente a las 11:59 p. m. del último día del mes (hora de Caracas), o manualmente cuando lo necesites.</p>
          </div>
          <div class="cierre-estado-acc">
            <span class="cierre-chip">${esFuturo ? "Mes próximo" : p < mesActualPeriodo() ? "Mes vencido sin cerrar" : "Mes en curso"}</span>
          </div>
        </div>`;
  }

  const kpisBox = $("#cierreKpis");
  if (kpisBox) {
    const subVentas = `${totales.ventas} venta${totales.ventas === 1 ? "" : "s"}${totales.anuladas ? ` · ${totales.anuladas} anulada${totales.anuladas === 1 ? "" : "s"}` : ""}`;
    const pctIni = totales.total > 0 ? `${Math.round((totales.inicial / totales.total) * 100)}% del total` : "Cobrado en tienda";
    kpisBox.innerHTML = `
      <div class="card kpi cierre-kpi">
        <small>Total vendido</small>
        <strong class="num-val">${usd(totales.total)}</strong>
        <span>${esc(subVentas)}</span>
      </div>
      <div class="card kpi cierre-kpi">
        <small>Inicial en caja</small>
        <strong class="num-val">${usd(totales.inicial)}</strong>
        <span>${esc(pctIni)}</span>
      </div>
      <div class="card kpi cierre-kpi">
        <small>Descuentos Cashea</small>
        <strong class="num-val">${usd(totales.descuento)}</strong>
        <span>Pronto pago + plataforma</span>
      </div>
      <div class="card kpi cierre-kpi cierre-kpi-dest">
        <small>Liquidación neta</small>
        <strong class="num-val">${usd(totales.liquidacion)}</strong>
        <span>${archivo ? "Resumen archivado" : "Neto por liquidar"}</span>
      </div>`;
  }

  const cajasChip = $("#cierreCajasPeriodo");
  if (cajasChip) {
    cajasChip.textContent = `${nombreMesCierre(p)} · ${archivo ? "Cerrado" : "En vivo"}`;
  }

  const cuerpo = filas.map(f => {
    const sinMov = f.ventas === 0 && f.anuladas === 0;
    return `<tr class="${sinMov ? "fila-cero" : ""}">
      <td><span class="caja-nombre">${esc(f.caja.nombre)}</span></td>
      <td class="num">${f.ventas}</td>
      <td class="num">${f.anuladas}</td>
      <td class="num">${usd(f.total)}</td>
      <td class="num">${usd(f.inicial)}</td>
      <td class="num">${usd(f.descuento)}</td>
      <td class="num"><strong>${usd(f.liquidacion)}</strong></td>
    </tr>`;
  }).join("");
  $("#cierreCajas").innerHTML = `
    <div class="tabla-scroll">
      <table class="tabla-inv cierre-tabla">
        <thead><tr>
          <th>Caja</th>
          <th class="num">Ventas</th>
          <th class="num">Anuladas</th>
          <th class="num">Total US$</th>
          <th class="num">Inicial US$</th>
          <th class="num">Descuentos US$</th>
          <th class="num">Liquidación US$</th>
        </tr></thead>
        <tbody>${cuerpo}
          <tr class="fila-total">
            <td><strong>TOTAL</strong></td>
            <td class="num"><strong>${totales.ventas}</strong></td>
            <td class="num"><strong>${totales.anuladas}</strong></td>
            <td class="num"><strong>${usd(totales.total)}</strong></td>
            <td class="num"><strong>${usd(totales.inicial)}</strong></td>
            <td class="num"><strong>${usd(totales.descuento)}</strong></td>
            <td class="num"><strong>${usd(totales.liquidacion)}</strong></td>
          </tr>
        </tbody>
      </table>
    </div>`;

  const pendientes = mesesVencidosSinCerrar();
  $("#cierrePendientes").innerHTML = pendientes.length
    ? `<div class="card cierre-aviso">
        <p><strong>Hay meses terminados sin cerrar:</strong> ${pendientes.map(nombreMesCierre).map(esc).join(", ")}. Ciérralos para guardar su resumen y bloquear sus datos.</p>
        <button class="btn ghost sm" data-cierre="vencidos">Cerrar meses vencidos</button>
      </div>`
    : "";

  const boton = $("#btnCerrarMes");
  const botonTxt = $("#btnCerrarMesTxt");
  if (boton) {
    boton.hidden = Boolean(archivo) || esFuturo;
    if (botonTxt) botonTxt.textContent = `Cerrar ${nombreMesCierre(p)}`;
    else boton.textContent = `Cerrar ${nombreMesCierre(p)}`;
  }

  const historial = adm.cierres || [];
  const archivoChip = $("#cierreArchivoConteo");
  if (archivoChip) {
    archivoChip.textContent = historial.length
      ? `${historial.length} ${historial.length === 1 ? "mes archivado" : "meses archivados"}`
      : "Sin archivo";
  }

  $("#cierreArchivo").innerHTML = historial.length
    ? `<div class="tabla-scroll"><table class="tabla-inv cierre-tabla cierre-tabla-archivo">
        <thead><tr>
          <th>Mes</th>
          <th>Tipo</th>
          <th>Cerrado por</th>
          <th>Cerrado el</th>
          <th class="num">Ventas</th>
          <th class="num">Total US$</th>
          <th class="col-acc-cierre">Acciones</th>
        </tr></thead>
        <tbody>${historial.map(c => {
          const activo = c.periodo === p;
          const nomMes = nombreMesCierre(c.periodo);
          return `<tr class="${activo ? "fila-activa" : ""}">
            <td>
              <button type="button" class="cierre-mes-link" data-cierre="ver" data-periodo="${esc(c.periodo)}" title="Ver resumen de ${esc(nomMes)}">
                <strong>${esc(nomMes)}</strong>
                ${activo ? '<span class="cierre-viendo">Viendo</span>' : ""}
              </button>
            </td>
            <td><span class="pill-tipo ${c.tipo === "manual" ? "manual" : "auto"}">${c.tipo === "manual" ? "Manual" : "Automático"}</span></td>
            <td>${esc(c.cerrado_por)}</td>
            <td class="nowrap">${esc(fechaHoraTxt(c.cerrado_en))}</td>
            <td class="num">${Number(c.ventas) || 0}</td>
            <td class="num"><strong>${usd(c.total_usd)}</strong></td>
            <td class="col-acc-cierre">
              <div class="cierre-row-acc">
                <button type="button" class="btn-cierre-dl" data-cierre="exportar" data-periodo="${esc(c.periodo)}" title="Descargar cierre de ${esc(nomMes)} en Excel">
                  ${icoDescarga}
                  <span>Excel</span>
                </button>
                <button type="button" class="acc-trigger" data-cierre="menu" data-periodo="${esc(c.periodo)}" aria-haspopup="menu" aria-expanded="false" aria-label="Opciones de ${esc(nomMes)}" title="Opciones">
                  ${icoOpciones}
                </button>
              </div>
            </td>
          </tr>`;
        }).join("")}</tbody>
      </table></div>`
    : `<p class="muted cierre-vacio">Todavía no hay meses cerrados. Cuando cierres un mes aparecerá aquí con opción de descarga directa.</p>`;
}

function abrirMenuCierre(periodo, trigger) {
  if (!periodo || typeof abrirMenuAcciones !== "function") return;
  const archivo = (adm.cierres || []).find(c => c.periodo === periodo) || null;
  const nomMes = nombreMesCierre(periodo);
  const activo = cierreVista.periodo === periodo;
  const ico = typeof ICONOS_ACC !== "undefined" ? ICONOS_ACC : {};
  abrirMenuAcciones(trigger, {
    titulo: nomMes,
    subtitulo: archivo ? `${Number(archivo.ventas) || 0} ventas · ${usd(archivo.total_usd)}` : "Cierre mensual",
    insignia: '<span class="pill-estado cobrada">Cerrado</span>',
    items: [
      {
        accion: "exportar",
        etiqueta: "Descargar cierre (Excel)",
        detalle: `Cierre_Cashea_${periodo}.xlsx`,
        icono: ico.descargar || "",
        variante: "destacada",
      },
      {
        accion: "imprimir",
        etiqueta: "Imprimir / Guardar PDF",
        detalle: "Resumen contable listo para imprimir",
        icono: ico.imprimir || "",
      },
      { tipo: "sep" },
      {
        accion: "ver",
        etiqueta: activo ? "Mostrando en pantalla" : "Ver resumen en pantalla",
        detalle: activo ? "Ya estás viendo este período arriba" : "Cargar desglose por caja arriba",
        icono: ico.ver || "",
        deshabilitado: activo,
      },
    ],
    alElegir: (item) => {
      if (item.accion === "exportar") return exportarCierre(periodo, null);
      if (item.accion === "imprimir") return imprimirCierre(periodo);
      if (item.accion === "ver") return verPeriodoCierre(periodo);
    },
  });
}

function verPeriodoCierre(periodo) {
  if (!periodo) return;
  cierreVista.periodo = periodo;
  pintarCierre();
  const vista = $('[data-view="cierre"]');
  if (vista) vista.scrollIntoView({ behavior: "smooth", block: "start" });
}

/* ---------- Imprimir / Guardar PDF ---------- */
function imprimirCierre(periodoParam) {
  const periodo = periodoParam || cierreVista.periodo;
  if (!periodo) return;
  const { archivo, filas, totales } = resumenCierre(periodo);
  let area = $("#cierrePrintArea");
  if (!area) {
    area = document.createElement("div");
    area.id = "cierrePrintArea";
    area.className = "cierre-print-area";
    document.body.appendChild(area);
  }
  const estadoTxt = archivo
    ? `Cerrado el ${fechaHoraTxt(archivo.cerrado_en)} por ${archivo.cerrado_por} (${archivo.tipo === "manual" ? "manual" : "automático"})`
    : "Mes abierto · corte parcial";
  area.innerHTML = `
    <div class="cp-head">
      <div>
        <div class="cp-brand">MERCERÍA ORIENTE · CASHEA</div>
        <h1>Cierre de mes · ${esc(nombreMesCierre(periodo))}</h1>
        <p>${esc(estadoTxt)}</p>
      </div>
      <div class="cp-meta">
        <span>Período: <strong>${esc(periodo)}</strong></span>
        <span>Generado: ${esc(fechaHoraTxt(new Date().toISOString()))}</span>
        <span>Usuario: ${esc(adm.usuaria || "—")}</span>
      </div>
    </div>
    <div class="cp-kpis">
      <div><small>Total vendido</small><strong>${usd(totales.total)}</strong><span>${totales.ventas} ventas · ${totales.anuladas} anuladas</span></div>
      <div><small>Inicial en caja</small><strong>${usd(totales.inicial)}</strong></div>
      <div><small>Descuentos Cashea</small><strong>${usd(totales.descuento)}</strong></div>
      <div><small>Liquidación neta</small><strong>${usd(totales.liquidacion)}</strong></div>
    </div>
    <h2>Resumen por caja</h2>
    <table class="cp-table">
      <thead><tr>
        <th>Caja</th><th class="num">Ventas</th><th class="num">Anuladas</th>
        <th class="num">Total US$</th><th class="num">Inicial US$</th>
        <th class="num">Descuentos US$</th><th class="num">Liquidación US$</th>
      </tr></thead>
      <tbody>
        ${filas.map(f => `<tr>
          <td><strong>${esc(f.caja.nombre)}</strong></td>
          <td class="num">${f.ventas}</td>
          <td class="num">${f.anuladas}</td>
          <td class="num">${usd(f.total)}</td>
          <td class="num">${usd(f.inicial)}</td>
          <td class="num">${usd(f.descuento)}</td>
          <td class="num"><strong>${usd(f.liquidacion)}</strong></td>
        </tr>`).join("")}
        <tr class="cp-total">
          <td><strong>TOTAL</strong></td>
          <td class="num"><strong>${totales.ventas}</strong></td>
          <td class="num"><strong>${totales.anuladas}</strong></td>
          <td class="num"><strong>${usd(totales.total)}</strong></td>
          <td class="num"><strong>${usd(totales.inicial)}</strong></td>
          <td class="num"><strong>${usd(totales.descuento)}</strong></td>
          <td class="num"><strong>${usd(totales.liquidacion)}</strong></td>
        </tr>
      </tbody>
    </table>`;
  window.print();
}

/* ---------- Cierre ---------- */
async function cerrarMesManual() {
  const p = cierreVista.periodo;
  if (!p || cierreEnCurso) return;
  if (!confirm(`¿Cerrar ${nombreMesCierre(p)}?\n\nSe guarda el resumen del mes. Después, las ventas de ese mes ya no podrán cambiar sus datos: solo se podrán cobrar, anular y comprobar.`)) return;
  cierreEnCurso = true;
  try {
    const { data, error } = await sb.rpc("cerrar_mes", { p_periodo: p });
    if (error) throw error;
    toast(data && data.ya_cerrado
      ? "Ese mes ya estaba cerrado."
      : `${nombreMesCierre(p)} cerrado: ${data.ventas} venta(s), ${usd(data.total_usd)}.`);
    await refrescarCashea();
  } catch (err) {
    toast("No se pudo cerrar el mes: " + (err.message || "error"));
  } finally {
    cierreEnCurso = false;
  }
}

async function cerrarMesesVencidos() {
  if (cierreEnCurso) return;
  const pendientes = mesesVencidosSinCerrar();
  if (!pendientes.length) return toast("No hay meses vencidos sin cerrar.");
  if (!confirm(`¿Cerrar estos meses terminados?\n\n${pendientes.map(nombreMesCierre).join("\n")}`)) return;
  cierreEnCurso = true;
  try {
    const { data, error } = await sb.rpc("cerrar_meses_vencidos");
    if (error) throw error;
    toast(`Meses cerrados: ${data.cerrados}.`);
    await refrescarCashea();
  } catch (err) {
    toast("No se pudieron cerrar los meses: " + (err.message || "error"));
  } finally {
    cierreEnCurso = false;
  }
}

/* ---------- Excel contable ---------- */
const XL = {
  azul: "FF1F3864",
  gris: "FFD9D9D9",
  grisTexto: "FF595959",
  blanco: "FFFFFFFF",
  linea: "FF8C8C8C",
  formato: "#,##0.00",
};
const bordeXL = {
  top: { style: "thin", color: { argb: XL.linea } },
  left: { style: "thin", color: { argb: XL.linea } },
  bottom: { style: "thin", color: { argb: XL.linea } },
  right: { style: "thin", color: { argb: XL.linea } },
};
const rellenoXL = argb => ({ type: "pattern", pattern: "solid", fgColor: { argb } });

function encabezadoBloqueXL(ws, periodo, columnas, archivo = null) {
  ws.mergeCells(1, 1, 1, columnas);
  const titulo = ws.getCell(1, 1);
  titulo.value = "MERCERÍA ORIENTE · CASHEA";
  titulo.font = { bold: true, size: 13, color: { argb: XL.blanco } };
  titulo.fill = rellenoXL(XL.azul);
  titulo.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws.getRow(1).height = 26;

  ws.mergeCells(2, 1, 2, columnas);
  const subtitulo = ws.getCell(2, 1);
  subtitulo.value = archivo
    ? `Cierre oficial · ${nombreMesCierre(periodo)} (${periodo})`
    : `Corte de ventas (mes abierto) · ${nombreMesCierre(periodo)} (${periodo})`;
  subtitulo.font = { bold: true, size: 11, color: { argb: XL.azul } };

  ws.mergeCells(3, 1, 3, columnas);
  const generado = ws.getCell(3, 1);
  const infoCierre = archivo
    ? `Cerrado el ${fechaHoraTxt(archivo.cerrado_en)} por ${archivo.cerrado_por} · `
    : "";
  generado.value = `${infoCierre}Descargado el ${fechaHoraTxt(new Date().toISOString())} por ${adm.usuaria || "—"}`;
  generado.font = { italic: true, size: 9, color: { argb: XL.grisTexto } };
}

function encabezadoTablaXL(ws, fila, titulos) {
  const fijas = ws.getRow(fila);
  titulos.forEach((titulo, i) => {
    const celda = fijas.getCell(i + 1);
    celda.value = titulo;
    celda.font = { bold: true, size: 10, color: { argb: XL.blanco } };
    celda.fill = rellenoXL(XL.azul);
    celda.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    celda.border = bordeXL;
  });
  fijas.height = 32;
}

function hojaResumenXL(libro, periodo, filas, totales, archivo = null) {
  const ws = libro.addWorksheet("Resumen");
  const columnas = ["Caja", "Ventas", "Anuladas", "Total (US$)", "Inicial (US$)", "Descuentos (US$)", "Liquidación (US$)"];
  encabezadoBloqueXL(ws, periodo, columnas.length, archivo);
  encabezadoTablaXL(ws, 5, columnas);
  ws.columns = [{ width: 26 }, { width: 10 }, { width: 11 }, { width: 16 }, { width: 16 }, { width: 18 }, { width: 18 }];

  filas.forEach((f, i) => {
    const fila = 6 + i;
    const valores = [f.caja.nombre, f.ventas, f.anuladas, f.total, f.inicial, f.descuento, f.liquidacion];
    valores.forEach((valor, j) => {
      const celda = ws.getRow(fila).getCell(j + 1);
      celda.value = valor;
      celda.border = bordeXL;
      if (j >= 3) celda.numFmt = XL.formato;
      if (j === 0) celda.font = { bold: true };
    });
  });

  const ultima = 6 + filas.length - 1;
  const filaTotal = ultima + 1;
  const celdas = [
    { valor: "TOTAL", formula: null },
    { valor: totales.ventas, formula: `SUM(B6:B${ultima})` },
    { valor: totales.anuladas, formula: `SUM(C6:C${ultima})` },
    { valor: totales.total, formula: `SUM(D6:D${ultima})` },
    { valor: totales.inicial, formula: `SUM(E6:E${ultima})` },
    { valor: totales.descuento, formula: `SUM(F6:F${ultima})` },
    { valor: totales.liquidacion, formula: `SUM(G6:G${ultima})` },
  ];
  celdas.forEach((c, j) => {
    const celda = ws.getRow(filaTotal).getCell(j + 1);
    celda.value = c.formula ? { formula: c.formula, result: c.valor } : c.valor;
    celda.font = { bold: true };
    celda.fill = rellenoXL(XL.gris);
    celda.border = bordeXL;
    if (j >= 3) celda.numFmt = XL.formato;
  });
  ws.views = [{ state: "frozen", ySplit: 5 }];
}

function hojaCajaXL(libro, periodo, caja, listaPeriodo = null, archivo = null) {
  const ws = libro.addWorksheet(caja.hoja);
  const columnas = [
    "Nº", "Fecha", "Factura Fiscal", "Factura Cashea", "Nombre", "Apellido", "Cédula", "Monto total (US$)", "Tasa BCV de venta (Bs)",
    "Método de pago (inicial)", "Inicial (US$)", "Financiado (US$)", "Descuentos (US$)", "Liquidación (US$)",
    "Estado", "Pago de Cashea (Bs)", "Resultado de la comprobación", "Detalles",
  ];
  encabezadoBloqueXL(ws, periodo, columnas.length, archivo);
  encabezadoTablaXL(ws, 5, columnas);
  ws.columns = [
    { width: 6 }, { width: 12 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 16 }, { width: 14 },
    { width: 15 }, { width: 15 }, { width: 18 }, { width: 13 }, { width: 14 }, { width: 14 }, { width: 15 },
    { width: 12 }, { width: 16 }, { width: 22 }, { width: 46 },
  ];

  const fiscalDe = v => (typeof facturaFiscalDe === "function" ? facturaFiscalDe(v) : String(v.factura_fiscal || v.factura || ""));
  const casheaDe = v => (typeof facturaCasheaDe === "function" ? facturaCasheaDe(v) : String(v.factura_cashea || ""));

  const origen = Array.isArray(listaPeriodo) ? listaPeriodo : ventasDelPeriodo(periodo);
  const lista = origen
    .filter(v => v.tienda === caja.clave)
    .sort((a, b) => (a.fecha < b.fecha ? -1 : a.fecha > b.fecha ? 1 : fiscalDe(a).localeCompare(fiscalDe(b), "es")));

  if (!lista.length) {
    ws.mergeCells(6, 1, 6, columnas.length);
    const vacio = ws.getCell(6, 1);
    vacio.value = "Sin ventas en este mes";
    vacio.font = { italic: true, color: { argb: XL.grisTexto } };
    vacio.alignment = { horizontal: "center" };
    vacio.border = bordeXL;
  }

  let sumas = { total: 0, inicial: 0, financiado: 0, descuento: 0, liquidacion: 0, pagado: 0 };
  lista.forEach((v, i) => {
    const fila = 6 + i;
    const c = calculoCashea(v);
    const r = compararCashea(v);
    const anulada = v.estado === "anulada";
    const detalles = [`Registrada por ${v.registrado_por || "—"}`];
    if (v.liq_fecha) detalles.push(`Pagada por Cashea el ${fechaTxt(v.liq_fecha)} a tasa ${numeroVE(v.liq_tasa)}`);
    if (v.liq_nota) detalles.push(`Nota: ${v.liq_nota}`);
    if (anulada) detalles.push("Anulada (no suma en los totales)");

    const valores = [
      i + 1,
      v.fecha ? new Date(`${v.fecha}T00:00:00`) : "",
      fiscalDe(v),
      casheaDe(v) || "—",
      v.nombre,
      v.apellido,
      v.cedula || "",
      Number(v.monto_total_usd) || 0,
      Number(v.tasa) || 0,
      v.metodo_pago || "",
      c.inicialUsd,
      c.financiadoUsd,
      c.descuentoUsd,
      c.liquidacionUsd,
      ESTADOS_CASHEA[v.estado] || v.estado,
      r ? r.recibidoBs : "",
      r ? RESULTADO_CASHEA[r.estado] : "Sin comprobar",
      detalles.join(" · "),
    ];
    valores.forEach((valor, j) => {
      const celda = ws.getRow(fila).getCell(j + 1);
      celda.value = valor;
      celda.border = bordeXL;
      celda.alignment = { vertical: "middle", wrapText: j === 17 };
      if (j === 1) celda.numFmt = "dd/mm/yyyy";
      if ([7, 8, 10, 11, 12, 13, 15].includes(j)) celda.numFmt = XL.formato;
      if (anulada) celda.font = { italic: true, color: { argb: XL.grisTexto } };
    });

    if (!anulada) {
      sumas.total += Number(v.monto_total_usd) || 0;
      sumas.inicial += c.inicialUsd;
      sumas.financiado += c.financiadoUsd;
      sumas.descuento += c.descuentoUsd;
      sumas.liquidacion += c.liquidacionUsd;
      sumas.pagado += r ? r.recibidoBs : 0;
    }
  });

  // Fila de totales: suma solo las ventas que no están anuladas
  const filaTotal = 6 + Math.max(lista.length, 1);
  const ultima = filaTotal - 1;
  ws.mergeCells(filaTotal, 1, filaTotal, 7);
  const etiqueta = ws.getCell(filaTotal, 1);
  etiqueta.value = `TOTAL ${caja.nombre} (sin anuladas)`;
  etiqueta.font = { bold: true };
  const formulaSuma = col => `SUMIFS(${col}6:${col}${ultima},O6:O${ultima},"<>Anulada")`;
  const totales = [
    { col: 8, letra: "H", valor: redondeo2(sumas.total) },
    { col: 11, letra: "K", valor: redondeo2(sumas.inicial) },
    { col: 12, letra: "L", valor: redondeo2(sumas.financiado) },
    { col: 13, letra: "M", valor: redondeo2(sumas.descuento) },
    { col: 14, letra: "N", valor: redondeo2(sumas.liquidacion) },
    { col: 16, letra: "P", valor: redondeo2(sumas.pagado) },
  ];
  for (let j = 1; j <= columnas.length; j++) {
    const celda = ws.getRow(filaTotal).getCell(j);
    celda.fill = rellenoXL(XL.gris);
    celda.border = bordeXL;
    celda.font = { bold: true };
  }
  totales.forEach(t => {
    const celda = ws.getRow(filaTotal).getCell(t.col);
    celda.value = lista.length ? { formula: formulaSuma(t.letra), result: t.valor } : 0;
    celda.numFmt = XL.formato;
  });

  ws.views = [{ state: "frozen", ySplit: 5, xSplit: 4 }];
  ws.autoFilter = { from: { row: 5, column: 1 }, to: { row: Math.max(5, 5 + lista.length), column: columnas.length } };
  ws.pageSetup = { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };
}

function descargarArchivo(blob, nombre) {
  const url = URL.createObjectURL(blob);
  const enlace = document.createElement("a");
  enlace.href = url;
  enlace.download = nombre;
  document.body.appendChild(enlace);
  enlace.click();
  enlace.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Respaldo sin formato, por si ExcelJS no cargó
function exportarCierreSimple(periodo, listaPeriodo = null) {
  const libro = XLSX.utils.book_new();
  const { filas, totales } = resumenCierre(periodo);
  const fiscalDe = v => (typeof facturaFiscalDe === "function" ? facturaFiscalDe(v) : String(v.factura_fiscal || v.factura || ""));
  const casheaDe = v => (typeof facturaCasheaDe === "function" ? facturaCasheaDe(v) : String(v.factura_cashea || ""));
  const origen = Array.isArray(listaPeriodo) ? listaPeriodo : ventasDelPeriodo(periodo);
  const resumen = [
    ["Caja", "Ventas", "Anuladas", "Total (US$)", "Inicial (US$)", "Descuentos (US$)", "Liquidación (US$)"],
    ...filas.map(f => [f.caja.nombre, f.ventas, f.anuladas, f.total, f.inicial, f.descuento, f.liquidacion]),
    ["TOTAL", totales.ventas, totales.anuladas, totales.total, totales.inicial, totales.descuento, totales.liquidacion],
  ];
  XLSX.utils.book_append_sheet(libro, XLSX.utils.aoa_to_sheet(resumen), "Resumen");
  CAJAS_CIERRE.forEach(caja => {
    const filasCaja = origen.filter(v => v.tienda === caja.clave).map(v => {
      const c = calculoCashea(v);
      const r = compararCashea(v);
      return [fechaTxt(v.fecha), fiscalDe(v), casheaDe(v), v.nombre, v.apellido, v.cedula || "", Number(v.monto_total_usd) || 0,
        v.metodo_pago || "", c.inicialUsd, c.financiadoUsd, c.descuentoUsd, c.liquidacionUsd,
        ESTADOS_CASHEA[v.estado] || v.estado, r ? r.recibidoBs : "", v.registrado_por || ""];
    });
    const cab = ["Fecha", "Factura Fiscal", "Factura Cashea", "Nombre", "Apellido", "Cédula", "Monto total (US$)", "Método de pago",
      "Inicial (US$)", "Financiado (US$)", "Descuentos (US$)", "Liquidación (US$)", "Estado", "Pago de Cashea (Bs)", "Registrada por"];
    XLSX.utils.book_append_sheet(libro, XLSX.utils.aoa_to_sheet([cab, ...filasCaja]), caja.hoja);
  });
  XLSX.writeFile(libro, `Cierre_Cashea_${periodo}.xlsx`);
}

async function exportarCierre(periodoParam = null, btnOrigen = null) {
  const periodo = periodoParam || cierreVista.periodo;
  if (!periodo || cierreDescargaEnCurso) return;
  cierreDescargaEnCurso = true;
  const spanBtn = btnOrigen ? btnOrigen.querySelector("span") : null;
  const txtOrig = spanBtn ? spanBtn.textContent : (btnOrigen ? btnOrigen.textContent : "");
  if (btnOrigen) {
    btnOrigen.disabled = true;
    if (spanBtn) spanBtn.textContent = "Generando…";
  }
  try {
    const { archivo, filas, totales } = resumenCierre(periodo);
    const listaPeriodo = await obtenerVentasPeriodo(periodo, archivo);
    if (typeof ExcelJS === "undefined") {
      toast("No cargó el formato contable de Excel: se exporta una versión simple.");
      exportarCierreSimple(periodo, listaPeriodo);
      return;
    }
    const libro = new ExcelJS.Workbook();
    libro.creator = "Mercería Oriente";
    libro.created = new Date();
    hojaResumenXL(libro, periodo, filas, totales, archivo);
    CAJAS_CIERRE.forEach(caja => hojaCajaXL(libro, periodo, caja, listaPeriodo, archivo));
    const buffer = await libro.xlsx.writeBuffer();
    descargarArchivo(
      new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }),
      `Cierre_Cashea_${periodo}.xlsx`
    );
    toast(`${archivo ? "Cierre" : "Excel"} de ${nombreMesCierre(periodo)} descargado.`);
  } catch (err) {
    toast("No se pudo crear el Excel: " + (err.message || "error"));
  } finally {
    cierreDescargaEnCurso = false;
    if (btnOrigen && btnOrigen.isConnected) {
      btnOrigen.disabled = false;
      if (spanBtn) spanBtn.textContent = txtOrig;
    }
  }
}

/* ---------- Eventos ---------- */
document.addEventListener("change", (e) => {
  if (e.target.id !== "cierrePeriodo") return;
  cierreVista.periodo = e.target.value;
  pintarCierre();
});

document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-cierre]");
  if (!b) return;
  const accion = b.dataset.cierre;
  const periodo = b.dataset.periodo || cierreVista.periodo;
  if (accion === "exportar") return exportarCierre(periodo, b);
  if (accion === "imprimir") return imprimirCierre(periodo);
  if (accion === "ver") return verPeriodoCierre(periodo);
  if (accion === "menu") return abrirMenuCierre(periodo, b);
  if (accion === "cerrar") return cerrarMesManual();
  if (accion === "vencidos") return cerrarMesesVencidos();
});

import nodemailer from 'nodemailer';
import { APP_URL, WHATSAPP_URL, EQUIPO_NOTIF, EQUIPO_ACADEMICO, TABS, colorCurso } from './constants';
import { appendRow } from './sheets';
import { bloqueAlertasFormulariosHTML } from './alertasEmail';
import { enlaceWhatsapp } from './waLink';
import { aplicarVariables, urlSegura } from './formularioConfirmacion';

// Nombre de curso en su color — mismo criterio (colorCurso) que ya usa toda la app en
// ── Seguridad de los mails ───────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Todo lo que escribe una persona (nombre, apellido, email, medio, actividad…) se ESCAPA antes de entrar en el HTML del mail: si no, alguien podía poner en la ficha el email de
// otra persona y un "nombre" con enlaces o texto armado, y ILCE le mandaba un mail con ese contenido desde su propia dirección (phishing). El HTML que sí es de confianza (el enlace de
// WhatsApp, la clave temporal en tipografía fija) se marca de forma explícita con seguro(): cualquier otro valor que llegue a infoBox se escapa.
const escHtml = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const seguro = (html) => ({ __html: String(html) });
const valorHtml = (v) => (v && typeof v === 'object' && '__html' in v ? v.__html : escHtml(v));

// Fichas/Reportes, para que de un vistazo se distinga qué fila es de qué curso en una tabla
// con varios cursos mezclados (pedido de Diego para el Resumen semanal).
function cursoColoreado(nombre) {
  if (!nombre) return '';
  return `<span style="color:${colorCurso(nombre)};font-weight:700">${escHtml(nombre)}</span>`;
}

function getTransporter() {
  return nodemailer.createTransport({
    service: 'gmail',
    auth: { user: process.env.GMAIL_SENDER_EMAIL, pass: process.env.GMAIL_APP_PASSWORD }
  });
}

// Registra cada envío automático en la pestaña Emails (Fecha, Tipo, Para, Asunto, Estado,
// Detalle, Payload). El Payload es lo que permite "Reintentar" un correo fallido sin tener
// que rearmarlo a mano — para Credenciales de acceso se manda vacío a propósito (ver abajo),
// para no guardar una contraseña en texto plano dos veces.
async function logEmail(tipo, para, asunto, estado, detalle = '', payload = null) {
  try {
    await appendRow(TABS.EMAILS, [
      new Date().toISOString(), tipo, para || '', asunto || '', estado, detalle,
      payload ? JSON.stringify(payload) : ''
    ]);
  } catch { /* el log nunca rompe el envío */ }
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

// Reintento automático: muchos "Falló" no son un problema real sino un corte momentáneo de
// Gmail (rate limit, timeout de red, etc.) — antes se daban por perdidos en el primer intento
// y quedaban dependiendo de que alguien entrara a Emails y tocara "Reintentar" a mano. Ahora
// se reintenta solo, un par de veces, antes de recién ahí loguear "Falló" (pedido de Diego:
// que todas las respuestas de actividad le lleguen al estudiante, y lo mismo para el aviso
// al docente). Se aplica acá, en el helper compartido, así vale para los 6 tipos de correo
// por igual, no solo para esos dos.
const REINTENTOS_ENVIO = 3; // 1 intento original + 2 reintentos
const ESPERA_ENTRE_INTENTOS_MS = [1500, 4000];

// Envía y registra en el log. Reintenta en el momento si falla; si los 3 intentos fallan,
// registra "Falló" (reintentable a mano desde Emails) y relanza (el caller ya maneja el error).
async function enviarYlog(transporter, tipo, options, payload = null) {
  // 25/12/2026 (Diego): la app vieja ya no manda mails; los manda el Campus (nuevo.institutoilce.com).
  // Para volver a encenderla sin tocar código: cargar en Vercel la variable ENVIO_MAILS_ACTIVO = si.
  if (process.env.ENVIO_MAILS_ACTIVO !== 'si') {
    await logEmail(tipo, options.to, options.subject, 'No enviado', 'App vieja apagada: este mail lo manda el Campus.', null);
    return;
  }
  let ultimoError = null;
  for (let intento = 1; intento <= REINTENTOS_ENVIO; intento++) {
    try {
      await transporter.sendMail(options);
      await logEmail(tipo, options.to, options.subject, 'Enviado', '', payload);
      return;
    } catch (e) {
      ultimoError = e;
      if (intento < REINTENTOS_ENVIO) await sleep(ESPERA_ENTRE_INTENTOS_MS[intento - 1]);
    }
  }
  await logEmail(tipo, options.to, options.subject, 'Falló', ultimoError && ultimoError.message ? ultimoError.message : '', payload);
  throw ultimoError;
}

// "Edición 15 — Lunes 31 de agosto" -> "Edición 15"
function edicionCorta(edicion) {
  if (!edicion) return '';
  return edicion.split('—')[0].split('-')[0].trim();
}

// "2026-09-19" -> "19 de septiembre de 2026"
function fechaLarga(fecha) {
  if (!fecha) return '';
  const d = new Date(fecha.length === 10 ? `${fecha}T00:00:00` : fecha);
  if (isNaN(d)) return fecha;
  return d.toLocaleDateString('es-AR', { day: 'numeric', month: 'long', year: 'numeric' });
}

// ===================== Identidad visual compartida =====================
// Estructura común a los 6 mails (pedido explícito: "todos los mails deberían compartir una
// misma identidad visual"): franja INSTITUTO ILCE + título -> saludo -> mensaje -> bloque de
// info -> acción principal -> info secundaria -> pie. Todo con estilos inline y tablas, para
// que se vea bien en Gmail (web/Android/iPhone) y Outlook. Nada de flexbox/grid/box-shadow.
const WRAP_OPEN = `
<div style="background:#061424;margin:0;padding:0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#061424;padding:24px 0">
  <tr><td align="center">
    <table role="presentation" width="540" cellpadding="0" cellspacing="0" style="max-width:540px;width:100%;background:#0c1e32;border:1px solid #1e3a58;border-radius:18px;overflow:hidden">`;
const WRAP_CLOSE = (footer) => `
    </table>
    <div style="color:#68809c;font-family:Arial,sans-serif;font-size:11px;margin-top:14px">${footer || 'Instituto ILCE · Formando personas reflexivas'}</div>
  </td></tr>
</table></div>`;

function encabezado(curso) {
  return `
  <tr><td style="background:linear-gradient(120deg,#01233f 0%,#065f74 52%,#0595ad 100%);padding:26px 30px">
    <div style="font-family:'Jost',Arial,sans-serif;letter-spacing:4px;font-size:11px;color:#dbe7ef">INSTITUTO ILCE</div>
    <div style="font-family:'Jost',Arial,sans-serif;font-weight:700;font-size:25px;color:#fff;margin-top:6px">${escHtml(curso)}</div>
  </td></tr>`;
}

// "Hola, {nombre}:" — el saludo del cuerpo del mail, para las plantillas dirigidas a una persona.
function saludo(nombre) {
  return `<p style="margin:0 0 14px">Hola${nombre ? `, ${escHtml(nombre)}` : ''}:</p>`;
}

// El bloque de "información relevante" que se repite en casi todos los mails (datos en
// filas de dos columnas, dentro de una caja). titulo es opcional (algunos mails no lo llevan).
function infoBox(titulo, filas) {
  const visibles = (filas || []).filter(([, v]) => v);
  if (visibles.length === 0) return '';
  const rows = visibles.map(([k, v]) => `<tr><td style="padding:6px 0;color:#96aac4;font-size:13px;width:150px;vertical-align:top">${k}</td><td style="padding:6px 0;color:#e7eef6;font-size:14px;font-weight:600">${valorHtml(v)}</td></tr>`).join('');
  return `
      ${titulo ? `<div style="font-family:'Jost',Arial,sans-serif;font-size:11px;letter-spacing:1.5px;text-transform:uppercase;color:#7fa0bd;margin:4px 0 8px">${titulo}</div>` : ''}
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#12233b;border:1px solid #1e3a58;border-radius:12px;padding:6px 16px;margin:0 0 18px">
        ${rows}
      </table>`;
}

// Botón de acción principal (degradé violeta/magenta, el mismo de los botones sólidos del
// panel). El de WhatsApp es aparte porque usa el verde de la marca — se mantiene así a propósito.
function botonAccion(href, label) {
  return `<div style="text-align:center;margin:8px 0 0"><a href="${href}" style="display:inline-block;background:linear-gradient(135deg,#4a128b,#96198f);color:#fff;text-decoration:none;font-size:14px;font-weight:700;padding:13px 28px;border-radius:999px;font-family:Arial,sans-serif">${label}</a></div>`;
}
function botonWhatsapp(href, label) {
  return `<div style="text-align:center;margin:8px 0 0"><a href="${href}" style="display:inline-block;background:#25D366;color:#0b2e18;text-decoration:none;font-size:15px;font-weight:700;padding:14px 30px;border-radius:999px;font-family:Arial,sans-serif">${label}</a></div>`;
}

// ================= 1) Confirmación de inscripción — al ESTUDIANTE =================
export function asuntoConfirmacion({ curso }) {
  return `¡Recibimos tu inscripción a ${curso}! 🎉`;
}
export function plantillaConfirmacion({ nombre, curso, edicion, medio, fecha, id }) {
  const ed = edicionCorta(edicion);
  // Si viene el ID de la ficha, el botón pasa primero por /api/click/whatsapp (registra el
  // clic en la Sheet y recién ahí redirige a WhatsApp) — así se puede ver en Fichas completadas
  // quién hizo clic. Sin ID (por ejemplo la Vista previa de Emails) va directo, como antes.
  const linkWhatsapp = id ? `${APP_URL}/api/click/whatsapp?id=${encodeURIComponent(id)}` : WHATSAPP_URL;
  return `${WRAP_OPEN}
    ${encabezado(curso)}
    <tr><td style="padding:28px 30px;color:#e7eef6;font-family:Arial,sans-serif;font-size:15px;line-height:1.55">
      <div style="font-family:'Jost',Arial,sans-serif;font-size:22px;font-weight:700;color:#fff;margin-bottom:10px">¡Gracias por inscribirte${nombre ? `, ${escHtml(nombre)}` : ''}! 🎉</div>
      <p style="margin:0 0 18px">Recibimos correctamente tu inscripción a <b>${escHtml(curso)}</b>.</p>
      ${infoBox('Tu inscripción', [['Programa', curso], ['Edición', ed], ['Fecha de inscripción', fechaLarga(fecha)]])}
      <div style="font-family:'Jost',Arial,sans-serif;font-size:16px;font-weight:700;color:#fff;margin:4px 0 8px">¿Qué sigue?</div>
      <p style="margin:0 0 18px">Nuestro equipo va a revisar tu inscripción y te va a contactar para indicarte los próximos pasos${medio ? ` por <b>${escHtml(medio)}</b>` : ''}. Si querés adelantar cualquier consulta, escribinos directo:</p>
      ${botonWhatsapp(linkWhatsapp, '💬 Hablar por WhatsApp')}
      <p style="margin:22px 0 0;color:#96aac4;font-size:12px">Si no completaste esta ficha, podés ignorar este correo.</p>
    </td></tr>
  ${WRAP_CLOSE()}`;
}
export async function enviarConfirmacionInscripcion({ email, nombre, curso, edicion, medio, fecha, id }) {
  const transporter = getTransporter();
  const payload = { nombre, curso, edicion, medio, fecha, id };
  await enviarYlog(transporter, 'Confirmación inscripción', {
    from: `Instituto ILCE <${process.env.GMAIL_SENDER_EMAIL}>`,
    to: email,
    subject: asuntoConfirmacion({ curso }),
    html: plantillaConfirmacion(payload),
    text: `¡Gracias por inscribirte${nombre ? `, ${nombre}` : ''}! 🎉\n\nRecibimos tu inscripción a ${curso}${edicion ? ` (${edicionCorta(edicion)})` : ''}.\n\nNuestro equipo la va a revisar y te va a contactar con los próximos pasos.\nHablá con nosotros por WhatsApp: ${WHATSAPP_URL}\n\nInstituto ILCE`
  }, { ...payload, email });
}

// ================= 1b) Confirmación al responder un FORMULARIO — a quien respondió =================
// Es el correo automático que se configura en cada formulario ("Después de enviar" en el constructor). El texto lo escribe el equipo, pero se trata como
// texto de una persona: se ESCAPA entero y solo se convierten en enlace las direcciones https. Los botones solo aceptan enlaces https (urlSegura).
const enlazar = (textoEscapado) => textoEscapado.replace(/https:\/\/(?:(?!&quot;|&#39;|&lt;|&gt;)[^\s<])+/g, (u) => {
  const m = u.match(/^(.*?)([).,;:!?]*)$/);
  return `<a href="${m[1]}" style="color:#5fd2e6">${m[1]}</a>${m[2]}`;
});
const parrafos = (texto) => String(texto || '').split(/\n{2,}/).map((p) => p.trim()).filter(Boolean)
  .map((p) => `<p style="margin:0 0 14px">${enlazar(escHtml(p)).replace(/\n/g, '<br>')}</p>`).join('');
const esWhatsapp = (u) => /^https:\/\/(wa\.me|chat\.whatsapp\.com|api\.whatsapp\.com|whatsapp\.com)\//i.test(u);
const sinSaltos = (t) => String(t || '').replace(/[\r\n]+/g, ' ').trim();

export function asuntoConfirmacionFormulario({ asunto, nombre, formulario, curso }) {
  const a = sinSaltos(aplicarVariables(asunto, { nombre: sinSaltos(nombre), formulario, curso }));
  return a || `Recibimos tu respuesta a ${formulario || 'el formulario'}`;
}
export function plantillaConfirmacionFormulario({ nombre, formulario, curso, cuerpo, botones }) {
  const texto = aplicarVariables(cuerpo, { nombre: sinSaltos(nombre), formulario, curso });
  const btns = (Array.isArray(botones) ? botones : []).filter((b) => b && b.texto && urlSegura(b.url))
    .map((b) => (esWhatsapp(b.url) ? botonWhatsapp(escHtml(b.url), escHtml(b.texto)) : botonAccion(escHtml(b.url), escHtml(b.texto)))).join('');
  return `${WRAP_OPEN}
    ${encabezado(formulario || 'Instituto ILCE')}
    <tr><td style="padding:28px 30px;color:#e7eef6;font-family:Arial,sans-serif;font-size:15px;line-height:1.55">
      ${parrafos(texto)}
      ${btns}
      <p style="margin:22px 0 0;color:#96aac4;font-size:12px">Si no completaste este formulario, podés ignorar este correo.</p>
    </td></tr>
  ${WRAP_CLOSE()}`;
}
export async function enviarConfirmacionFormulario({ email, nombre, formulario, curso, asunto, cuerpo, botones }) {
  const transporter = getTransporter();
  const payload = { nombre, formulario, curso, asunto, cuerpo, botones };
  const lineasBotones = (Array.isArray(botones) ? botones : []).filter((b) => b && b.texto && urlSegura(b.url)).map((b) => `${b.texto}: ${b.url}`).join('\n');
  await enviarYlog(transporter, 'Confirmación formulario', {
    from: `Instituto ILCE <${process.env.GMAIL_SENDER_EMAIL}>`,
    to: email,
    subject: asuntoConfirmacionFormulario(payload),
    html: plantillaConfirmacionFormulario(payload),
    text: `${aplicarVariables(cuerpo, { nombre: sinSaltos(nombre), formulario, curso })}${lineasBotones ? `\n\n${lineasBotones}` : ''}\n\nSi no completaste este formulario, podés ignorar este correo.`
  }, { ...payload, email });
}

// ================= 2) Aviso interno de nueva inscripción — al EQUIPO =================
export function asuntoAvisoEquipo({ nombre, apellido, curso }) {
  return `📥 Nueva inscripción · ${`${nombre || ''} ${apellido || ''}`.trim()} · ${curso}`;
}
export function plantillaAvisoEquipo({ nombre, apellido, curso, edicion, email, whatsapp, pais, medio, origen }) {
  const ed = edicionCorta(edicion);
  // El WhatsApp se guarda en formato internacional completo: acá es un enlace que abre el chat (https://wa.me/<número>). Los números viejos, cargados a mano, se muestran como texto.
  const linkWa = enlaceWhatsapp(whatsapp);
  const waHtml = linkWa ? seguro(`<a href="${linkWa}" style="color:#7dd3fc;text-decoration:underline">${escHtml(whatsapp)}</a> <span style="color:#96aac4;font-size:12px">· tocá para abrir el chat en WhatsApp</span>`) : whatsapp;
  const medioOrigen = origen && medio && origen !== medio ? `${origen} · ${medio}` : (origen || medio || '');
  return `${WRAP_OPEN}
    ${encabezado(curso)}
    <tr><td style="padding:26px 30px;color:#e7eef6;font-family:Arial,sans-serif;font-size:15px;line-height:1.5">
      <div style="font-family:'Jost',Arial,sans-serif;font-size:20px;font-weight:700;color:#fff;margin-bottom:14px">📥 Nueva inscripción</div>
      ${infoBox(null, [
        ['Nombre', `${nombre || ''} ${apellido || ''}`.trim()],
        ['Curso', curso],
        ['Edición', ed],
        ['Email', email],
        ['WhatsApp', waHtml],
        ['País', pais],
        ['Medio/origen', medioOrigen]
      ])}
      ${botonAccion(`${APP_URL}/panel?tab=inscripciones&q=${encodeURIComponent(email || '')}`, 'Ver inscripción en el panel →')}
    </td></tr>
  ${WRAP_CLOSE('Aviso automático · Plataforma ILCE')}`;
}
export async function enviarAvisoEquipo({ nombre, apellido, curso, edicion, email, whatsapp, pais, medio, origen }) {
  const transporter = getTransporter();
  const payload = { nombre, apellido, curso, edicion, email, whatsapp, pais, medio, origen };
  await enviarYlog(transporter, 'Aviso equipo', {
    from: `Plataforma ILCE <${process.env.GMAIL_SENDER_EMAIL}>`,
    to: EQUIPO_NOTIF.join(', '),
    subject: asuntoAvisoEquipo({ nombre, apellido, curso }),
    html: plantillaAvisoEquipo(payload),
    text: `Nueva inscripción.\nNombre: ${nombre || ''} ${apellido || ''}\nCurso: ${curso}${edicion ? ` (${edicionCorta(edicion)})` : ''}\nEmail: ${email || ''}\nWhatsApp: ${whatsapp || ''}${enlaceWhatsapp(whatsapp) ? ` → ${enlaceWhatsapp(whatsapp)}` : ''}\nPaís: ${pais || ''}\n\nVer en el panel: ${APP_URL}/panel?tab=inscripciones&q=${encodeURIComponent(email || '')}`
  }, payload);
}

// ================= 3) Credenciales de acceso =================
// Por seguridad esta NO guarda payload reintentable (incluiría la contraseña en texto plano
// una segunda vez en la planilla). Si falla, se genera un acceso nuevo desde Accesos.
export function plantillaCredenciales({ nombre, email, password }) {
  return `${WRAP_OPEN}
    ${encabezado('Plataforma ILCE')}
    <tr><td style="padding:28px 30px;color:#e7eef6;font-family:Arial,sans-serif;font-size:15px;line-height:1.55">
      <div style="font-family:'Jost',Arial,sans-serif;font-size:20px;font-weight:700;color:#fff;margin-bottom:8px">Tu acceso al panel</div>
      ${saludo(nombre)}
      <p style="margin:0 0 16px">Ya podés entrar al panel de gestión de fichas de ILCE con estos datos:</p>
      ${infoBox(null, [['Usuario', email], ['Contraseña temporal', seguro(`<span style="font-family:monospace;font-size:16px">${escHtml(password)}</span>`)]])}
      ${botonAccion(`${APP_URL}/panel/login`, 'Entrar al panel →')}
      <p style="margin:16px 0 0">La primera vez que ingreses, el panel te va a pedir que elijas una contraseña propia (mínimo 8 caracteres, con letras y números). Por seguridad, no compartas esta clave.</p>
      <p style="margin:20px 0 0;color:#96aac4;font-size:12px">Guardá este correo. Si tenés dudas, escribile a Diego.</p>
    </td></tr>
  ${WRAP_CLOSE('Plataforma ILCE · Acceso del equipo')}`;
}
export async function enviarMailContrasena(email, nombre, password) {
  const transporter = getTransporter();
  const asunto = 'Tu acceso al panel de ILCE';
  await enviarYlog(transporter, 'Credenciales acceso', {
    from: `Plataforma ILCE <${process.env.GMAIL_SENDER_EMAIL}>`,
    to: email,
    subject: asunto,
    html: plantillaCredenciales({ nombre, email, password }),
    text: `Hola${nombre ? `, ${nombre}` : ''}:\nTu acceso al panel de ILCE:\nUsuario: ${email}\nContraseña temporal: ${password}\nLa primera vez que ingreses, el panel te va a pedir que elijas una contraseña propia (mínimo 8 caracteres, con letras y números).\nEntrá en: ${APP_URL}/panel/login`
  } /* sin payload: no reintentable automáticamente, ver comentario arriba */);
}

// ================= 3b) Recuperar contraseña ("olvidé mi contraseña") =================
// Tampoco guarda payload reintentable: el enlace es secreto y no tiene que quedar escrito en la planilla.
export function plantillaRecuperacion({ nombre, enlace, minutos }) {
  return `${WRAP_OPEN}
    ${encabezado('Plataforma ILCE')}
    <tr><td style="padding:28px 30px;color:#e7eef6;font-family:Arial,sans-serif;font-size:15px;line-height:1.55">
      <div style="font-family:'Jost',Arial,sans-serif;font-size:20px;font-weight:700;color:#fff;margin-bottom:8px">Elegí tu contraseña nueva</div>
      ${saludo(nombre)}
      <p style="margin:0 0 16px">Recibimos un pedido para elegir una contraseña nueva en el panel de Fichas de ILCE. Tocá el botón para hacerlo:</p>
      ${botonAccion(enlace, 'Elegir mi contraseña nueva')}
      <p style="margin:16px 0 0">El enlace sirve <b>una sola vez</b> y vence en ${minutos} minutos.</p>
      <p style="margin:12px 0 0">Si vos no lo pediste, ignorá este correo: tu contraseña actual sigue funcionando y no cambió nada.</p>
      <p style="margin:20px 0 0;color:#96aac4;font-size:12px">Si el botón no funciona, copiá y pegá esta dirección en el navegador:<br>${escHtml(enlace)}</p>
    </td></tr>
  ${WRAP_CLOSE('Plataforma ILCE  Acceso del equipo')}`;
}
export async function enviarMailRecuperacion(email, nombre, enlace) {
  const transporter = getTransporter();
  await enviarYlog(transporter, 'Recuperar contraseña', {
    from: `Plataforma ILCE <${process.env.GMAIL_SENDER_EMAIL}>`,
    to: email,
    subject: 'Elegí tu contraseña nueva · Fichas ILCE',
    html: plantillaRecuperacion({ nombre, enlace, minutos: 30 }),
    text: `Hola${nombre ? `, ${nombre}` : ''}:\nRecibimos un pedido para elegir una contraseña nueva en el panel de Fichas de ILCE.\nEntrá a este enlace (sirve una sola vez y vence en 30 minutos):\n${enlace}\nSi vos no lo pediste, ignorá este correo: tu contraseña actual sigue funcionando.`
  } /* sin payload: el enlace es secreto */);
}

// ================= 4) Resultado de actividad — al ESTUDIANTE =================
function mensajePorPuntaje(pct) {
  if (pct >= 90) return '¡Excelente trabajo!';
  if (pct >= 70) return '¡Muy buen trabajo!';
  if (pct >= 50) return 'Buen comienzo.';
  return 'Te recomendamos revisar el contenido y volver a intentarlo.';
}
export function asuntoResultadoActividad({ actividad }) {
  return `Resultado de tu actividad · ${actividad}`;
}
export function plantillaResultadoActividad({ nombre, curso, actividad, puntaje, total, slug }) {
  const pct = total ? Math.round((puntaje / total) * 100) : 0;
  return `${WRAP_OPEN}
    ${encabezado(curso)}
    <tr><td style="padding:28px 30px;color:#e7eef6;font-family:Arial,sans-serif;font-size:15px;line-height:1.55">
      <div style="font-family:'Jost',Arial,sans-serif;font-size:20px;font-weight:700;color:#fff;margin-bottom:6px">Resultado de tu actividad ✅</div>
      ${saludo(nombre)}
      <p style="margin:0 0 16px">Así te fue en <b>${escHtml(actividad)}</b>:</p>
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#12233b;border:1px solid #1e3a58;border-radius:12px;margin:0 0 14px">
        <tr><td style="padding:18px;text-align:center">
          <div style="font-family:'Jost',Arial,sans-serif;font-size:32px;font-weight:700;color:#0aa7c2">${puntaje} / ${total}</div>
          <div style="font-size:13px;color:#96aac4;margin-top:2px">${pct}% correctas</div>
        </td></tr>
      </table>
      <p style="margin:0 0 20px;font-weight:700;color:#fff">${mensajePorPuntaje(pct)}</p>
      ${slug ? botonAccion(`${APP_URL}/actividad/${slug}`, 'Volver a la actividad →') : ''}
    </td></tr>
  ${WRAP_CLOSE('Instituto ILCE · Área académica')}`;
}
export async function enviarResultadoActividad({ email, nombre, curso, actividad, puntaje, total, slug }) {
  const transporter = getTransporter();
  const pct = total ? Math.round((puntaje / total) * 100) : 0;
  const payload = { nombre, curso, actividad, puntaje, total, slug };
  await enviarYlog(transporter, 'Resultado actividad', {
    from: `Instituto ILCE <${process.env.GMAIL_SENDER_EMAIL}>`,
    to: email,
    subject: asuntoResultadoActividad({ actividad }),
    html: plantillaResultadoActividad(payload),
    text: `Hola${nombre ? `, ${nombre}` : ''}:\nResultado de "${actividad}": ${puntaje}/${total} (${pct}%). ${mensajePorPuntaje(pct)}\nInstituto ILCE`
  }, { ...payload, email });
}

// ============ 5) Aviso al DOCENTE cuando un estudiante completa una actividad ============
export function asuntoAvisoActividadDocente({ estudiante, estudianteEmail, actividad, puntaje, total }) {
  return `📝 ${estudiante || estudianteEmail} completó “${actividad}” · ${puntaje}/${total}`;
}
export function plantillaAvisoActividadDocente({ estudiante, estudianteEmail, actividad, curso, edicion, puntaje, total }) {
  const pct = total ? Math.round((puntaje / total) * 100) : 0;
  return `${WRAP_OPEN}
    ${encabezado(curso)}
    <tr><td style="padding:24px 30px;color:#e7eef6;font-family:Arial,sans-serif;font-size:14px;line-height:1.5">
      <div style="font-family:'Jost',Arial,sans-serif;font-size:18px;font-weight:700;color:#fff;margin-bottom:14px">📝 Actividad completada</div>
      ${infoBox(null, [
        ['Estudiante', estudiante || estudianteEmail],
        ['Actividad', actividad],
        ['Curso', curso],
        ['Edición', edicion],
        ['Resultado', `${puntaje}/${total} (${pct}%)`]
      ])}
      ${botonAccion(`${APP_URL}/panel?tab=actividades`, 'Ver actividad en el panel →')}
    </td></tr>
  ${WRAP_CLOSE('Instituto ILCE · Área académica')}`;
}
export async function enviarAvisoActividadDocente({ docenteEmail, docenteNombre, estudiante, estudianteEmail, actividad, curso, edicion, puntaje, total }) {
  const transporter = getTransporter();
  const pct = total ? Math.round((puntaje / total) * 100) : 0;
  const payload = { docenteNombre, estudiante, estudianteEmail, actividad, curso, edicion, puntaje, total };
  await enviarYlog(transporter, 'Aviso actividad docente', {
    from: `Instituto ILCE <${process.env.GMAIL_SENDER_EMAIL}>`,
    to: docenteEmail,
    subject: asuntoAvisoActividadDocente({ estudiante, estudianteEmail, actividad, puntaje, total }),
    html: plantillaAvisoActividadDocente(payload),
    text: `Hola${docenteNombre ? `, ${docenteNombre}` : ''}:\n${estudiante || estudianteEmail} completó "${actividad}"${edicion ? ` (Edición ${edicion})` : ''}. Resultado: ${puntaje}/${total} (${pct}%).\nInstituto ILCE`
  }, { ...payload, docenteEmail });
}

// ================= 6) Resumen académico semanal — al EQUIPO ACADÉMICO =================
export function asuntoResumenActividades({ filas, filasForm, alertasForm }) {
  const nAlertas = (alertasForm || []).length;
  const sufijoAlertas = nAlertas ? ` · ${nAlertas} alerta${nAlertas === 1 ? '' : 's'}` : '';
  return `📊 Resumen semanal · ${(filas || []).length} actividades y ${(filasForm || []).length} formularios${sufijoAlertas}`;
}
export function plantillaResumenActividades({ desde, hasta, filas, filasForm, alertasForm }) {
  filas = filas || [];
  filasForm = filasForm || [];
  const estudiantes = new Set(filas.map((f) => (f.email || f.nombre || '').toLowerCase()).filter(Boolean)).size;
  const cursos = new Set(filas.map((f) => f.curso).filter(Boolean)).size;

  const rows = filas.map((r) =>
    `<tr><td style="padding:5px 8px;border-bottom:1px solid #1e3a58;font-size:13px;white-space:nowrap">${escHtml(r.fecha)}</td>
     <td style="padding:5px 8px;border-bottom:1px solid #1e3a58;font-size:13px;white-space:nowrap">${escHtml(r.nombre)}</td>
     <td style="padding:5px 8px;border-bottom:1px solid #1e3a58;font-size:13px;white-space:nowrap">${cursoColoreado(r.curso)}${r.edicion ? ' · ' + escHtml(r.edicion) : ''}</td>
     <td style="padding:5px 8px;border-bottom:1px solid #1e3a58;font-size:13px;white-space:nowrap">${escHtml(r.actividad)}</td>
     <td style="padding:5px 8px;border-bottom:1px solid #1e3a58;font-size:13px;text-align:right;font-weight:700;white-space:nowrap">${r.puntaje}/${r.total}</td></tr>`
  ).join('');

  // "Para revisar": solo si hay algo que señalar (pedido: "si los datos están disponibles").
  // Bajo resultado individual (<50%), actividades con promedio bajo (<60%) y hasta 5
  // estudiantes que conviene seguir de cerca — todo calculado de los datos reales de la
  // semana, nada inventado.
  const bajos = filas.filter((f) => f.total && (f.puntaje / f.total) < 0.5);
  const porActividad = {};
  filas.forEach((f) => {
    const k = f.actividad || '—';
    if (!porActividad[k]) porActividad[k] = { suma: 0, tot: 0 };
    if (f.total) { porActividad[k].suma += Number(f.puntaje) || 0; porActividad[k].tot += Number(f.total) || 0; }
  });
  const actividadesBajoPromedio = Object.entries(porActividad)
    .filter(([, v]) => v.tot > 0 && (v.suma / v.tot) < 0.6)
    .map(([k, v]) => ({ actividad: k, prom: Math.round((v.suma / v.tot) * 100) }));
  const seguimiento = bajos.slice(0, 5).map((f) => ({ nombre: f.nombre || '—', actividad: f.actividad, pct: f.total ? Math.round((f.puntaje / f.total) * 100) : 0 }));

  const hayParaRevisar = bajos.length > 0 || actividadesBajoPromedio.length > 0;
  const bloqueRevisar = !hayParaRevisar ? '' : `
      <div style="font-family:'Jost',Arial,sans-serif;font-size:15px;font-weight:700;color:#fff;margin:22px 0 8px">🔎 Para revisar</div>
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#2a1730;border:1px solid #4a2a55;border-radius:12px;padding:4px 16px;margin:0 0 8px">
        ${bajos.length ? `<tr><td style="padding:8px 0;font-size:13px;color:#e7eef6">${bajos.length} respuesta${bajos.length === 1 ? '' : 's'} con menos del 50% de aciertos</td></tr>` : ''}
        ${actividadesBajoPromedio.map((a) => `<tr><td style="padding:8px 0;font-size:13px;color:#e7eef6;border-top:1px solid #4a2a55">Promedio bajo en <b>${escHtml(a.actividad)}</b>: ${a.prom}%</td></tr>`).join('')}
        ${seguimiento.map((s) => `<tr><td style="padding:8px 0;font-size:12.5px;color:#c7b3cc;border-top:1px solid #4a2a55">${escHtml(s.nombre)} — ${escHtml(s.actividad)} (${s.pct}%): conviene hacer seguimiento</td></tr>`).join('')}
      </table>`;

  return `${WRAP_OPEN}
    ${encabezado('Resumen académico semanal')}
    <tr><td style="padding:24px 26px;color:#e7eef6;font-family:Arial,sans-serif;font-size:14px;line-height:1.5">
      <div style="font-family:'Jost',Arial,sans-serif;font-size:19px;font-weight:700;color:#fff;margin-bottom:4px">📊 Resumen académico semanal</div>
      <p style="margin:6px 0 14px;color:#96aac4">Período: ${desde} a ${hasta}</p>

      <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:0 0 18px">
        <tr>
          <td width="33%" style="background:#12233b;border:1px solid #1e3a58;border-radius:10px;padding:12px;text-align:center">
            <div style="font-family:'Jost',Arial,sans-serif;font-size:22px;font-weight:700;color:#0aa7c2">${filas.length}</div>
            <div style="font-size:11px;color:#96aac4">Actividades respondidas</div>
          </td>
          <td width="4"></td>
          <td width="33%" style="background:#12233b;border:1px solid #1e3a58;border-radius:10px;padding:12px;text-align:center">
            <div style="font-family:'Jost',Arial,sans-serif;font-size:22px;font-weight:700;color:#fff">${estudiantes}</div>
            <div style="font-size:11px;color:#96aac4">Estudiantes</div>
          </td>
          <td width="4"></td>
          <td width="33%" style="background:#12233b;border:1px solid #1e3a58;border-radius:10px;padding:12px;text-align:center">
            <div style="font-family:'Jost',Arial,sans-serif;font-size:22px;font-weight:700;color:#fff">${cursos}</div>
            <div style="font-size:11px;color:#96aac4">Cursos</div>
          </td>
        </tr>
      </table>

      ${filas.length ? `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#12233b;border:1px solid #1e3a58;border-radius:10px;border-collapse:collapse">
        <tr><td style="padding:6px 8px;color:#96aac4;font-size:12px">Fecha</td><td style="padding:6px 8px;color:#96aac4;font-size:12px">Estudiante</td><td style="padding:6px 8px;color:#96aac4;font-size:12px">Curso</td><td style="padding:6px 8px;color:#96aac4;font-size:12px">Actividad</td><td style="padding:6px 8px;color:#96aac4;font-size:12px;text-align:right">Puntaje</td></tr>
        ${rows}
      </table>` : '<p style="color:#96aac4">No hubo respuestas en el período.</p>'}

      ${bloqueRevisar}

      ${filasForm.length ? `<div style="font-family:'Jost',Arial,sans-serif;font-size:15px;font-weight:700;color:#fff;margin:22px 0 8px">📝 Formularios completados (${filasForm.length})</div>
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#12233b;border:1px solid #1e3a58;border-radius:10px;border-collapse:collapse">
        <tr><td style="padding:6px 8px;color:#96aac4;font-size:12px">Fecha</td><td style="padding:6px 8px;color:#96aac4;font-size:12px">Persona</td><td style="padding:6px 8px;color:#96aac4;font-size:12px">Formulario</td><td style="padding:6px 8px;color:#96aac4;font-size:12px">Curso</td></tr>
        ${filasForm.map((r) => `<tr><td style="padding:5px 8px;border-bottom:1px solid #1e3a58;font-size:13px">${escHtml(r.fecha)}</td><td style="padding:5px 8px;border-bottom:1px solid #1e3a58;font-size:13px">${escHtml(r.nombre)}</td><td style="padding:5px 8px;border-bottom:1px solid #1e3a58;font-size:13px">${escHtml(r.formulario)}</td><td style="padding:5px 8px;border-bottom:1px solid #1e3a58;font-size:13px">${cursoColoreado(r.curso)}</td></tr>`).join('')}
      </table>` : ''}

      ${bloqueAlertasFormulariosHTML(alertasForm)}

      ${botonAccion(`${APP_URL}/panel?tab=reportes`, 'Ver análisis completo en la plataforma →')}
    </td></tr>
  ${WRAP_CLOSE('Plataforma ILCE · Resumen automático')}`;
}
export async function enviarResumenActividades({ destinatarios, desde, hasta, filas, filasForm, alertasForm }) {
  const transporter = getTransporter();
  const payload = { desde, hasta, filas, filasForm, alertasForm: alertasForm || [] };
  await enviarYlog(transporter, 'Resumen viernes', {
    from: `Plataforma ILCE <${process.env.GMAIL_SENDER_EMAIL}>`,
    to: destinatarios.join(', '),
    subject: asuntoResumenActividades({ filas, filasForm, alertasForm }),
    html: plantillaResumenActividades(payload),
    text: `Resumen semanal ${desde} a ${hasta}: ${(filas || []).length} actividad(es) y ${(filasForm || []).length} formulario(s).`
  }, payload);
}

// ================= 7) Resumen semanal de fichas de inscripción — al EQUIPO DE INSCRIPCIONES (viernes 10 h) =================
export function asuntoResumenInscripciones({ filas }) {
  const n = (filas || []).length;
  return `📥 Fichas de inscripción de la semana · ${n} ${n === 1 ? 'ficha' : 'fichas'}`;
}
// "Macarena.Juncos@institutoilce.com" → "Macarena" (el saludo sale de los mismos correos de EQUIPO_NOTIF, así si cambia el equipo cambia el saludo).
function nombresDeCorreos(correos) {
  const n = (correos || []).map((c) => String(c).split('@')[0].split('.')[0]).filter(Boolean)
    .map((x) => x.charAt(0).toUpperCase() + x.slice(1).toLowerCase());
  if (n.length <= 1) return n.join('');
  return `${n.slice(0, -1).join(', ')} y ${n[n.length - 1]}`;
}
export function plantillaResumenInscripciones({ desde, hasta, filas, destinatarios }) {
  filas = filas || [];
  const nombres = nombresDeCorreos(destinatarios && destinatarios.length ? destinatarios : EQUIPO_NOTIF);
  const porCurso = {};
  filas.forEach((f) => { const k = f.curso || 'Sin curso'; porCurso[k] = (porCurso[k] || 0) + 1; });
  const cursos = Object.entries(porCurso).sort((a, b) => b[1] - a[1]);
  const td = 'padding:5px 8px;border-bottom:1px solid #1e3a58;font-size:13px;color:#e7eef6';
  const filasHtml = filas.map((r) =>
    `<tr><td style="${td};white-space:nowrap">${escHtml(r.fecha)}</td>
     <td style="${td}">${escHtml(r.nombre)}</td>
     <td style="${td}">${cursoColoreado(r.curso)}${r.edicion ? ' · ' + escHtml(edicionCorta(r.edicion)) : ''}</td>
     <td style="${td}">${escHtml(r.pais)}</td></tr>`
  ).join('');
  const th = 'padding:6px 8px;color:#96aac4;font-size:12px';
  return `${WRAP_OPEN}
    ${encabezado('Fichas de la semana')}
    <tr><td style="padding:24px 26px;color:#e7eef6;font-family:Arial,sans-serif;font-size:14px;line-height:1.5">
      <p style="margin:0 0 4px;font-size:16px;color:#fff;font-weight:700">Hola${nombres ? `, ${escHtml(nombres)}` : ''}:</p>
      <p style="margin:0 0 12px">¿Cómo están?</p>
      <p style="margin:0 0 14px">Les envío el recordatorio semanal: estas fueron las fichas de inscripción completadas en la semana.</p>
      <p style="margin:0 0 14px;color:#96aac4;font-size:13px">Período: ${escHtml(desde)} a ${escHtml(hasta)}</p>

      <table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:0 0 18px">
        <tr>
          <td width="50%" style="background:#12233b;border:1px solid #1e3a58;border-radius:10px;padding:12px;text-align:center">
            <div style="font-family:'Jost',Arial,sans-serif;font-size:22px;font-weight:700;color:#0aa7c2">${filas.length}</div>
            <div style="font-size:11px;color:#96aac4">Fichas recibidas</div>
          </td>
          <td width="4"></td>
          <td width="50%" style="background:#12233b;border:1px solid #1e3a58;border-radius:10px;padding:12px;text-align:center">
            <div style="font-family:'Jost',Arial,sans-serif;font-size:22px;font-weight:700;color:#fff">${cursos.length}</div>
            <div style="font-size:11px;color:#96aac4">Cursos</div>
          </td>
        </tr>
      </table>

      ${cursos.length ? `<div style="font-family:'Jost',Arial,sans-serif;font-size:15px;font-weight:700;color:#fff;margin:4px 0 8px">Por curso</div>
      <table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#12233b;border:1px solid #1e3a58;border-radius:10px;border-collapse:collapse;margin:0 0 18px">
        ${cursos.map(([c, n]) => `<tr><td style="${td}">${cursoColoreado(c)}</td><td style="${td};text-align:right;font-weight:700">${n}</td></tr>`).join('')}
      </table>` : ''}

      ${filas.length ? `<table role="presentation" cellpadding="0" cellspacing="0" style="width:100%;background:#12233b;border:1px solid #1e3a58;border-radius:10px;border-collapse:collapse">
        <tr><td style="${th}">Fecha</td><td style="${th}">Nombre</td><td style="${th}">Curso</td><td style="${th}">País</td></tr>
        ${filasHtml}
      </table>` : '<p style="color:#96aac4">Esta semana no se recibieron fichas de inscripción.</p>'}

      <div style="height:18px;line-height:18px">&nbsp;</div>
      ${botonAccion(`${APP_URL}/panel?tab=inscripciones`, 'Ver las inscripciones en el panel →')}
    </td></tr>
  ${WRAP_CLOSE('Plataforma ILCE · Resumen automático')}`;
}
export async function enviarResumenInscripciones({ destinatarios, desde, hasta, filas }) {
  const transporter = getTransporter();
  const payload = { desde, hasta, filas };
  await enviarYlog(transporter, 'Resumen inscripciones', {
    from: `Plataforma ILCE <${process.env.GMAIL_SENDER_EMAIL}>`,
    to: (destinatarios && destinatarios.length ? destinatarios : EQUIPO_NOTIF).join(', '),
    subject: asuntoResumenInscripciones({ filas }),
    html: plantillaResumenInscripciones({ ...payload, destinatarios }),
    text: `Hola${nombresDeCorreos(destinatarios && destinatarios.length ? destinatarios : EQUIPO_NOTIF) ? ', ' + nombresDeCorreos(destinatarios && destinatarios.length ? destinatarios : EQUIPO_NOTIF) : ''}. ¿Cómo están?\n\nLes envío el recordatorio semanal: fichas de inscripción completadas del ${desde} al ${hasta}: ${(filas || []).length}.\n\nVer en el panel: ${APP_URL}/panel?tab=inscripciones`
  }, payload);
}

// ============ 7) Evaluación final: resultado al ESTUDIANTE y aviso al EQUIPO ============
export function asuntoResultadoEvaluacion({ evaluacion }) {
  return `Resultado de tu evaluación final · ${evaluacion}`;
}
export function plantillaResultadoEvaluacion({ nombre, curso, evaluacion, edicion, intento, maxIntentos, puntaje, total, minimo, aprobado, fecha, duracion, linkDiploma, contacto, proximo }) {
  const contactoTxt = contacto ? ` Cualquier consulta, escribinos a ${escHtml(contacto)}.` : '';
  let cierre;
  if (aprobado) {
    cierre = linkDiploma
      ? `<p style="margin:0 0 18px"><b>¡Felicitaciones!</b> Aprobaste la evaluación. Recordá completar el formulario de solicitud de diploma para dar inicio a tu proceso de certificación.</p>${botonAccion(escHtml(linkDiploma), 'Solicitar mi diploma →')}`
      : `<p style="margin:0 0 6px"><b>¡Felicitaciones!</b> Aprobaste la evaluación.${contactoTxt}</p>`;
  } else if (proximo && proximo.permitido) {
    cierre = `<p style="margin:0 0 6px">No alcanzaste el mínimo para aprobar. Te recomendamos repasar los contenidos antes de tu próximo intento, que ya está disponible.${contactoTxt}</p>`;
  } else if (proximo && proximo.motivo === 'esperar_dias') {
    cierre = `<p style="margin:0 0 6px">No alcanzaste el mínimo para aprobar. Podés volver a rendir dentro de ${proximo.diasRestantes} día${proximo.diasRestantes === 1 ? '' : 's'}: aprovechá para repasar los contenidos.${contactoTxt}</p>`;
  } else {
    cierre = `<p style="margin:0 0 6px">No alcanzaste el mínimo para aprobar y ya no te quedan intentos disponibles.${contactoTxt || ' Escribinos para ver cómo continuar.'}</p>`;
  }
  return `${WRAP_OPEN}
    ${encabezado(curso)}
    <tr><td style="padding:28px 30px;color:#e7eef6;font-family:Arial,sans-serif;font-size:15px;line-height:1.55">
      <div style="font-family:'Jost',Arial,sans-serif;font-size:20px;font-weight:700;color:#fff;margin-bottom:6px">Resultado de tu evaluación final</div>
      ${saludo(nombre)}
      <p style="margin:0 0 16px">Gracias por completar <b>${escHtml(evaluacion)}</b>${edicion ? ` (edición ${escHtml(edicion)})` : ''}.</p>
      ${infoBox(null, [
        ['Resultado', `${puntaje} de ${total} puntos`],
        ['Estado', aprobado ? 'Aprobado' : 'No aprobado'],
        ['Mínimo para aprobar', `${minimo} puntos`],
        ['Intento', maxIntentos ? `${intento} de ${maxIntentos}` : String(intento || 1)],
        ['Tiempo utilizado', duracion],
        ['Fecha', fecha]
      ])}
      ${cierre}
    </td></tr>
  ${WRAP_CLOSE('Instituto ILCE · Área académica')}`;
}
export async function enviarResultadoEvaluacion(p) {
  const transporter = getTransporter();
  const payload = { ...p };
  delete payload.email;
  await enviarYlog(transporter, 'Resultado evaluación final', {
    from: `Instituto ILCE <${process.env.GMAIL_SENDER_EMAIL}>`,
    to: p.email,
    subject: asuntoResultadoEvaluacion(p),
    html: plantillaResultadoEvaluacion(p),
    text: `Hola${p.nombre ? `, ${p.nombre}` : ''}:\nResultado de "${p.evaluacion}": ${p.puntaje} de ${p.total} puntos (${p.aprobado ? 'Aprobado' : 'No aprobado'}).\nInstituto ILCE`
  }, { ...payload, email: p.email });
}

export function asuntoAvisoEvaluacionEquipo({ estudiante, estudianteEmail, evaluacion, aprobado }) {
  return `${aprobado ? '✅' : '📝'} ${estudiante || estudianteEmail} · ${evaluacion} · ${aprobado ? 'Aprobó' : 'No aprobó'}`;
}
export function plantillaAvisoEvaluacionEquipo({ estudiante, estudianteEmail, evaluacion, curso, edicion, intento, maxIntentos, puntaje, total, aprobado, duracion, fecha }) {
  return `${WRAP_OPEN}
    ${encabezado(curso)}
    <tr><td style="padding:24px 30px;color:#e7eef6;font-family:Arial,sans-serif;font-size:14px;line-height:1.5">
      <div style="font-family:'Jost',Arial,sans-serif;font-size:18px;font-weight:700;color:#fff;margin-bottom:14px">Se completó una evaluación final</div>
      ${infoBox(null, [
        ['Estudiante', estudiante || estudianteEmail],
        ['Mail', estudianteEmail],
        ['Evaluación', evaluacion],
        ['Edición', edicion],
        ['Intento', maxIntentos ? `${intento} de ${maxIntentos}` : String(intento || 1)],
        ['Resultado', `${puntaje} de ${total} puntos`],
        ['Estado', aprobado ? 'Aprobado' : 'No aprobado'],
        ['Tiempo utilizado', duracion],
        ['Fecha', fecha]
      ])}
      ${botonAccion(`${APP_URL}/panel?tab=respuestas`, 'Ver respuestas en el panel →')}
    </td></tr>
  ${WRAP_CLOSE('Instituto ILCE · Área académica')}`;
}
export async function enviarAvisoEvaluacionEquipo({ destinatario, ...p }) {
  const transporter = getTransporter();
  await enviarYlog(transporter, 'Aviso evaluación final equipo', {
    from: `Instituto ILCE <${process.env.GMAIL_SENDER_EMAIL}>`,
    to: destinatario,
    subject: asuntoAvisoEvaluacionEquipo(p),
    html: plantillaAvisoEvaluacionEquipo(p),
    text: `${p.estudiante || p.estudianteEmail} completó "${p.evaluacion}"${p.edicion ? ` (edición ${p.edicion})` : ''}: ${p.puntaje} de ${p.total} puntos (${p.aprobado ? 'Aprobado' : 'No aprobado'}).`
  }, { ...p, destinatario });
}

// ================= Reintentar un envío fallido =================
// Dispatch por tipo, reconstruyendo el envío desde el Payload guardado en el log. No incluye
// "Credenciales acceso" a propósito (ver enviarMailContrasena).
const REINTENTOS = {
  'Confirmación inscripción': (p) => enviarConfirmacionInscripcion({ ...p, email: p.email }),
  'Confirmación formulario': (p) => enviarConfirmacionFormulario({ ...p, email: p.email }),
  'Aviso equipo': (p) => enviarAvisoEquipo(p),
  'Resultado actividad': (p) => enviarResultadoActividad({ ...p, email: p.email }),
  'Aviso actividad docente': (p) => enviarAvisoActividadDocente({ ...p, docenteEmail: p.docenteEmail }),
  'Resultado evaluación final': (p) => enviarResultadoEvaluacion({ ...p, email: p.email }),
  'Aviso evaluación final equipo': (p) => enviarAvisoEvaluacionEquipo(p),
  // El payload guardado no incluye destinatarios (es siempre la misma lista fija) — se usa
  // EQUIPO_ACADEMICO salvo que el payload traiga una lista explícita.
  'Resumen viernes': (p) => enviarResumenActividades({ ...p, destinatarios: (p.destinatarios && p.destinatarios.length) ? p.destinatarios : EQUIPO_ACADEMICO }),
  'Resumen inscripciones': (p) => enviarResumenInscripciones({ ...p, destinatarios: (p.destinatarios && p.destinatarios.length) ? p.destinatarios : EQUIPO_NOTIF })
};
export function puedeReintentar(tipo) {
  return Object.prototype.hasOwnProperty.call(REINTENTOS, tipo);
}
export async function reintentarEnvio(tipo, payload) {
  const fn = REINTENTOS[tipo];
  if (!fn) throw new Error('Este tipo de correo no se puede reintentar automáticamente.');
  return fn(payload || {});
}

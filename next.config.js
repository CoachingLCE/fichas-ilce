/** @type {import('next').NextConfig} */

// Cabeceras de seguridad (revisión de seguridad de octubre de 2026):
//  - X-Content-Type-Options nosniff: el navegador no "adivina" el tipo de un archivo.
//  - Referrer-Policy: al salir a otro sitio no se manda la dirección completa de esta app.
//  - Permissions-Policy: la app no necesita cámara, micrófono ni ubicación, así que quedan apagados.
//  - Strict-Transport-Security: el navegador usa siempre HTTPS con este dominio.
//  - X-Frame-Options DENY: ningún otro sitio puede mostrar la pantalla INTERNA dentro de un marco (evita engañar con clics sobre una app oculta).
//    Solo en la raíz (login) y en /panel: las fichas, formularios y actividades públicas NO la llevan, por si alguna se embebe en otra página.
// (La Content-Security-Policy se agrega aparte, de a poco, porque exige probar cada pantalla.)
const cabecerasBase = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=()' },
  { key: 'Strict-Transport-Security', value: 'max-age=31536000; includeSubDomains' }
];
const sinMarcos = [{ key: 'X-Frame-Options', value: 'DENY' }];

// Reenviador al Campus (14/11/2026, pedido de Diego): esta aplicación NO se borra ni se apaga (sigue desplegada con su planilla y sus datos), pero quien entre a sus pantallas
// es llevado al Campus: el ingreso y el panel van a Fichas del Campus, y las páginas públicas (ficha de inscripción, formularios, actividades, evaluaciones) van a la misma
// dirección del Campus. Las rutas /api NO se tocan (los envíos, los clics de WhatsApp y los avisos programados siguen funcionando) y /estado tampoco.
// Interruptores en Vercel (después de cambiarlos hay que volver a publicar):
//   CAMPUS_URL = dirección del Campus (por defecto https://nuevo.institutoilce.com)
//   REENVIAR_AL_CAMPUS = todo (por defecto: ingreso, panel y páginas públicas) | panel (solo ingreso y panel) | no (apagado: todo queda como antes)
// Son redirecciones temporales (307): se pueden apagar en cualquier momento sin que los navegadores se acuerden de ellas.
const CAMPUS = (process.env.CAMPUS_URL || 'https://nuevo.institutoilce.com').trim().replace(/\/$/, '');
const MODO = String(process.env.REENVIAR_AL_CAMPUS || 'todo').trim().toLowerCase();
function redireccionesAlCampus() {
  if (MODO === 'no' || MODO === 'apagado') return [];
  const a = (source, destination) => ({ source, destination: `${CAMPUS}${destination}`, permanent: false });
  const panel = [a('/', '/fichas'), a('/login', '/fichas'), a('/panel', '/fichas'), a('/panel/login', '/fichas'), a('/restablecer', '/recuperar')];
  if (MODO === 'panel') return panel;
  return [...panel, a('/inscripcion/:slug', '/inscripcion/:slug'), a('/formulario/:slug', '/formulario/:slug'), a('/actividad/:slug', '/actividad/:slug'), a('/evaluacion/:slug', '/evaluacion/:slug'), a('/vista-final/:tipo', '/vista-final/:tipo')];
}

const nextConfig = {
  async redirects() { return redireccionesAlCampus(); },
  async headers() {
    return [
      {
        // Evita que el navegador quede pegado con una versión vieja tras un deploy nuevo.
        source: '/((?!_next/static|_next/image|favicon.ico).*)',
        headers: [{ key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' }]
      },
      { source: '/(.*)', headers: cabecerasBase },
      { source: '/', headers: sinMarcos },
      { source: '/panel/:path*', headers: sinMarcos }
    ];
  }
};
module.exports = nextConfig;

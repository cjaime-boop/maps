// Temas de época para los mapas (mismas fechas que el tablero): se prenden solos según la fecha.
// Encabezado con colores y luces, fondo con dibujitos, etiqueta con el saludo y, en navidad, nieve.
// Para sumar otra época: una fila en TEMAS [clase, desde mes, día, hasta mes, día, emoji, texto]. Pascua se calcula sola.
(function () {
  var h = new Date(), y = h.getFullYear(), n = (h.getMonth() + 1) * 100 + h.getDate();
  var pascua = (function (Y) {
    var a = Y % 19, b = Math.floor(Y / 100), c = Y % 100, d = Math.floor(b / 4), e = b % 4, f = Math.floor((b + 8) / 25),
        g = Math.floor((b - f + 1) / 3), hh = (19 * a + b - d - g + 15) % 30, i = Math.floor(c / 4), k = c % 4,
        l = (32 + 2 * e + 2 * i - hh - k) % 7, m = Math.floor((a + 11 * hh + 22 * l) / 451), mes = Math.floor((hh + l - 7 * m + 114) / 31);
    return new Date(Y, mes - 1, ((hh + l - 7 * m + 114) % 31) + 1);
  })(y);
  var jue = new Date(pascua); jue.setDate(pascua.getDate() - 3);
  var TEMAS = [
    ['navidad', 12, 30, 1, 2, '🎆', '🥂 Feliz año nuevo'],
    ['navidad', 12, 8, 1, 6, '🎄', '✨ Felices fiestas'],
    ['pascua', jue.getMonth() + 1, jue.getDate(), pascua.getMonth() + 1, pascua.getDate(), '🐣', '🐰 Felices Pascuas'],
    ['patria', 5, 22, 5, 25, '🇦🇷', '25 de Mayo'],
    ['patria', 6, 17, 6, 20, '🇦🇷', 'Día de la Bandera'],
    ['patria', 7, 6, 7, 9, '🇦🇷', 'Día de la Independencia'],
    ['primavera', 9, 19, 9, 21, '🌸', '🌼 Feliz día de la primavera']
  ];
  var t = TEMAS.filter(function (t) { var a = t[1] * 100 + t[2], b = t[3] * 100 + t[4]; return a <= b ? n >= a && n <= b : n >= a || n <= b; })[0];
  if (!t) return;
  var F = {
    navidad: {cab: 'linear-gradient(135deg,#0f3b2e 0%,#1e3a5f 55%,#7a1f2b 100%)', fondo: '#0f3b2e',
              capa: 'radial-gradient(rgba(255,255,255,.55) 1.4px,transparent 2px) 0 0/34px 34px,linear-gradient(160deg,#0b3d2c 0%,#14532d 45%,#7f1d1d 100%)',
              dib: ['❄', '🎄', '⭐', '🎁', '❄', '🔔'], luces: true},
    pascua: {cab: 'linear-gradient(135deg,#1e3a5f 0%,#6d5bd0 60%,#d977a8 100%)', fondo: '#efe7fb',
             capa: 'linear-gradient(160deg,#ede9fe 0%,#fce7f3 50%,#ccfbf1 100%)', dib: ['🥚', '🐣', '🌷', '🐰', '🥚', '🌼']},
    patria: {cab: 'linear-gradient(180deg,#5b9bd5 0%,#74acdf 30%,#3f78b0 100%)', fondo: '#cfe6f7',
             capa: 'linear-gradient(180deg,#74acdf 0 33%,#ffffff 33% 66%,#74acdf 66% 100%)', dib: ['☀️', '🇦🇷', '⭐', '☀️', '🇦🇷', '💙']},
    primavera: {cab: 'linear-gradient(135deg,#1e3a5f 0%,#2f855a 60%,#d69e2e 100%)', fondo: '#eaf7e6',
                capa: 'linear-gradient(160deg,#dcfce7 0%,#fef9c3 50%,#fce7f3 100%)', dib: ['🌸', '🌼', '🌷', '🦋', '🌻', '🌿']}
  }[t[0]];
  var X = [20, 140, 80, 200, 30, 150], Y = [40, 60, 120, 140, 200, 220];
  var sv = '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240">' + F.dib.map(function (e, q) {
    return '<text x="' + X[q] + '" y="' + Y[q] + '" font-size="' + [26, 20, 30, 22, 18, 26][q] + '" opacity=".5" transform="rotate(' + [-15, 10, -5, 20, 12, -10][q] + ' ' + X[q] + ' ' + Y[q] + ')">' + e + '</text>'; }).join('') + '</svg>';
  var luces = 'radial-gradient(circle,#ef4444 0 3px,transparent 4px) 0 100%/48px 12px repeat-x,radial-gradient(circle,#facc15 0 3px,transparent 4px) 12px 100%/48px 12px repeat-x,' +
              'radial-gradient(circle,#22c55e 0 3px,transparent 4px) 24px 100%/48px 12px repeat-x,radial-gradient(circle,#38bdf8 0 3px,transparent 4px) 36px 100%/48px 12px repeat-x,';
  var css =
    'body.fiesta{background:url("data:image/svg+xml,' + encodeURIComponent(sv) + '") 0 0/240px 240px,' + F.capa + ';background-attachment:fixed}' +
    'body.fiesta header{background:' + (F.luces ? luces : '') + F.cab + ';color:#fff;border-bottom:0;position:relative' + (F.luces ? ';padding-bottom:18px' : '') + '}' +
    'body.fiesta header .meta,body.fiesta header .meta span+span::before,body.fiesta header small,body.fiesta header .chip{color:rgba(255,255,255,.88)}' +
    'body.fiesta header .chip.vence{color:#fde68a}body.fiesta header .amenu{color:#fff;border-color:rgba(255,255,255,.45)}' +
    'body.fiesta header h1:before{content:"' + t[5] + ' "}' +
    'body.fiesta header h1:after{content:"' + t[6] + '";display:inline-block;margin-left:8px;font-size:11px;font-weight:600;background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.3);border-radius:999px;padding:1px 8px;vertical-align:2px;white-space:nowrap}' +
    (F.luces ? 'body.fiesta header{animation:titila 1.8s infinite ease-in-out}@keyframes titila{50%{filter:brightness(1.12)}}' : '') +
    '.fnieve{position:fixed;inset:0;pointer-events:none;z-index:1500;overflow:hidden}' +
    '.fnieve i{position:absolute;top:-20px;color:#fff;font-style:normal;opacity:.75;animation:fcae linear infinite;text-shadow:0 0 3px rgba(0,0,0,.25)}' +
    '@keyframes fcae{to{transform:translateY(105vh) translateX(25px) rotate(200deg)}}' +
    '@media (prefers-reduced-motion:reduce){.fnieve{display:none}body.fiesta header{animation:none}}';
  var st = document.createElement('style'); st.textContent = css; document.head.appendChild(st);
  var poner = function () {
    document.body.classList.add('fiesta', t[0]);
    if (t[0] !== 'navidad' || document.querySelector('.fnieve')) return;
    var d = document.createElement('div'), s = ''; d.className = 'fnieve';
    for (var z = 0; z < 22; z++) s += '<i style="left:' + ((z * 53) % 100) + '%;font-size:' + (9 + (z % 4) * 3) + 'px;animation-duration:' + (10 + (z % 6) * 2.5) + 's;animation-delay:-' + ((z * 2.3) % 15).toFixed(1) + 's">❄</i>';
    d.innerHTML = s; document.body.appendChild(d);
  };
  if (document.body) poner(); else document.addEventListener('DOMContentLoaded', poner);
})();

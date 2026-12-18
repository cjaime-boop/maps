// ==UserScript==
// @name         Mobisond · Avisador
// @namespace    mobisond
// @version      3.85
// @description  Avisa los casos nuevos (celular, campana y grupo de Telegram), los Lineales sin notas hace 25 min, los SLA y los aceptados; comandos del bot (/status, /bandeja, /autoasignar…); dispenser de la semana, racha sin vencidos y mensajes en casos pausados.
// @match        https://*.service-now.com/*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_notification
// @grant        GM_openInTab
// @grant        unsafeWindow
// @grant        GM_setClipboard
// @connect      ntfy.sh
// @connect      api.telegram.org
// @connect      supabase.co
// @connect      api.open-meteo.com
// @updateURL    https://cjaime-boop.github.io/maps/scripts/avisador.user.js
// @downloadURL  https://cjaime-boop.github.io/maps/scripts/avisador.user.js
// @run-at       document-idle
// ==/UserScript==
(function () {
  'use strict';
  // Cada persona tiene su propio canal (el nombre que se suscribe en la app ntfy del celular).
  // La primera vez se inventa uno al azar; se ve y se cambia desde el menú "Mi canal del celular".
  function canal() {
    var c = GM_getValue('canal', '');
    if (!c) {
      var r = '', abc = 'abcdefghijkmnpqrstuvwxyz23456789';
      for (var i = 0; i < 10; i++) r += abc[Math.floor(Math.random() * abc.length)];
      c = 'mobisond-casos-' + r;
      GM_setValue('canal', c);
    }
    return c;
  }
  var NTFY = 'https://ntfy.sh/' + canal();

  function aviso(titulo, texto, link, prioridad) {
    var h = {'Tags': 'rotating_light', 'Priority': String(prioridad || 4)};   // el título va en la URL (?t=) para que salgan bien los acentos
    if (link) h['Click'] = link;
    GM_xmlhttpRequest({method: 'POST', url: NTFY + '?t=' + encodeURIComponent(titulo), data: texto, headers: h,
      timeout: 10000, onerror: function () { console.log('[Mobisond] no se pudo mandar el aviso'); }});
    // también en la PC (notificación de Windows); al tocarla abre el caso
    try {
      GM_notification({title: titulo, text: texto, timeout: 0, silent: false,
        onclick: function () { if (link) window.open(link, '_blank'); else window.focus(); }});
    } catch (e) {}
  }

  // ---------------------------------------------------------------- grupo de Telegram
  // Con la contraseña del equipo, los avisos van al grupo "Dispensers Mobisond". Aunque varias PCs detecten lo
  // mismo, sale UNA sola vez: Supabase hace de árbitro (ver unaVezAlGrupo).
  function tg(metodo, datos, ok, mal, intento) {
    GM_xmlhttpRequest({method: 'POST', url: 'https://api.telegram.org/bot' + GM_getValue('tg_token', '') + '/' + metodo,
      headers: {'Content-Type': 'application/json'}, data: JSON.stringify(datos || {}), timeout: 15000,
      onload: function (r) { var j = {}; try { j = JSON.parse(r.responseText); } catch (e) {}
        if (j.ok) { if (ok) ok(j.result); return; }
        // muchos mensajes juntos: Telegram pide esperar unos segundos -> se reintenta solo (hasta 3 veces)
        var espera = j.parameters && j.parameters.retry_after;
        if ((j.error_code === 429 || r.status === 429) && espera && (intento || 0) < 3) {
          setTimeout(function () { tg(metodo, datos, ok, mal, (intento || 0) + 1); }, (espera + 1) * 1000); return;
        }
        // si el grupo pasó a "supergrupo", Telegram le cambia el número: se actualiza solo
        if (j.parameters && j.parameters.migrate_to_chat_id) GM_setValue('tg_chat', String(j.parameters.migrate_to_chat_id));
        console.log('[Mobisond] Telegram ' + metodo + ': ' + (j.description || r.status));
        if (mal) mal(j.description || ('error ' + r.status)); },
      ontimeout: function () { console.log('[Mobisond] Telegram ' + metodo + ': tardó demasiado'); if (mal) mal('tardó demasiado'); },
      onerror: function () { console.log('[Mobisond] Telegram ' + metodo + ': sin conexión'); if (mal) mal('sin conexión'); }});
  }
  // Token del bot del equipo, cerrado con la contraseña del equipo (AES). Sin la contraseña no sirve.
  var TG_CERRADO = 'R76sJdArgJd6X6GlESwFVg==.79LONunnZbdiJjqj.fnQwbbIKSKPKaV2VGj5utV/Wt0x73+pJI/94r+sRFiMgazicfSbOH1NzOUVg4SZiEZa6WuJAKmNPDPAiob8=';
  var TG_CHAT_EQUIPO = '-1003742643629';   // número del grupo "Dispensers Mobisond" (supergrupo desde el 03/11/2026)
  if (GM_getValue('tg_chat', '') === '-5016783082') GM_setValue('tg_chat', TG_CHAT_EQUIPO);   // el número viejo, de antes de ser supergrupo
  function b64(t) { return Uint8Array.from(atob(t), function (ch) { return ch.charCodeAt(0); }); }
  function abrirToken(clave, cerrado) {
    var p = (cerrado || TG_CERRADO).split('.'), sub = crypto.subtle;
    return sub.importKey('raw', new TextEncoder().encode(clave), 'PBKDF2', false, ['deriveKey']).then(function (k) {
      return sub.deriveKey({name: 'PBKDF2', salt: b64(p[0]), iterations: 150000, hash: 'SHA-256'}, k,
                           {name: 'AES-GCM', length: 256}, false, ['decrypt']);
    }).then(function (k) { return sub.decrypt({name: 'AES-GCM', iv: b64(p[1])}, k, b64(p[2])); })
      .then(function (b) { return new TextDecoder().decode(b); });
  }
  function pedirClave(intento, alTerminar) {      // intento: 1, 2, 3 (si se equivoca la vuelve a pedir)
    intento = intento || 1;
    var fin = alTerminar || function () {};
    var c = prompt((intento > 1 ? 'Contraseña incorrecta, probá de nuevo.\n\n' : '') +
                   'Contraseña del equipo Mobisond\n\nCon esto se activan los avisos al grupo de Telegram y el bot. ' +
                   'Se pide una sola vez (si no la sabés, pedísela al Chino).', '');
    if (!c) { fin(false); return; }
    abrirToken(c.trim()).then(function (tok) {
      GM_setValue('tg_token', tok);
      if (TG_CHAT_EQUIPO && !GM_getValue('tg_chat', '')) GM_setValue('tg_chat', TG_CHAT_EQUIPO);
      alert('Listo: los casos nuevos también van al grupo de Telegram.');
      fin(true);
    }, function () {
      if (intento < 3) pedirClave(intento + 1, fin);
      else { alert('Contraseña incorrecta. Probá de nuevo desde ⚙️ Configuración → Contraseña del equipo.'); fin(false); }
    });
  }
  if (!GM_getValue('tg_token', '') && !GM_getValue('clave_pedida', false)) {
    GM_setValue('clave_pedida', true);
    setTimeout(pedirClave, 1500);
  } else if (GM_getValue('tg_token', '') && !GM_getValue('tg_chat', '') && TG_CHAT_EQUIPO) {
    GM_setValue('tg_chat', TG_CHAT_EQUIPO);
  }

  function hayGrupo() { return GM_getValue('tg_token', '') && GM_getValue('tg_chat', ''); }
  function esc(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }
  function colorPrio(p) { return /^1/.test(p) ? '🔴' : /^2/.test(p) ? '🟡' : /^3/.test(p) ? '🟢' : '⚪'; }   // P1 rojo, P2 amarillo, P3 verde, P4/P5 blanco (en todo el bot)
  // bloque común de los avisos: WO en negrita, CI, descripción en cursiva, (extra) y link
  function bloqueCaso(wo, ci, desc, link, extra) {
    return '\n\n<b>' + esc(wo) + '</b>' + (ci ? '\n' + esc(ci) : '') +
      (desc ? '\n\n<i>' + esc(desc) + '</i>' : '') + '\n\n' + (extra ? extra + '\n' : '') +
      '🔗 <a href="' + esc(link) + '">Abrir en ServiceNow</a>';
  }
  var DRAMA = ['Se terminó la paz 😩', 'Nadie lo pidió, pero llegó 🙃', 'Y justo cuando estaba todo tranquilo… 😬',
               'Atención, atención 📢', 'Agarrate que hay movimiento 🎢', 'El mate va a tener que esperar 🧉',
               '¿Alguien dijo fibra? 🧵', 'Otro más para la colección 📦', 'No es simulacro 🚨',
               'Que no cunda el pánico… todavía 😅', 'Café cargado y a la cancha ☕', 'Se cortó algo en algún lado ✂️'];
  function mensajeGrupo(f, prueba, extra) {
    var d = f.datos, prio = d.priority || '';
    var titulo = prueba ? '🧪 <b>Prueba de caso nuevo</b>'
                        : '🚨🚨 <b>¡Entró un caso!</b> 🚨🚨\n\n<i>' + DRAMA[Math.floor(Math.random() * DRAMA.length)] + '</i>';
    var pr = f.proyecto === 'GPON' ? '🟣 <b>GPON</b>' : f.proyecto === 'Lineales' ? '🔵 <b>Lineales</b>' : '';   // pedido de Iván
    var lineaPrio = prio ? '\n\n' + colorPrio(prio) + ' <b>' + esc(prio) + '</b>' + (/^1/.test(prio) && !prueba ? ' 🔥' : '') + (pr ? '  ·  ' + pr : '') : pr ? '\n\n' + pr : '';
    return titulo + lineaPrio + bloqueCaso(f.numero, d.cmdb_ci, d.short_description, f.link, extra);
  }
  // GPON: si el CI del caso nuevo (o las otras CTO de su rama) ya tuvieron casos en los últimos 90 días, se agrega al aviso
  // (con la causa del cierre). La rama es el nombre de la CTO sin el último número: GMRN-R0503-007 -> GMRN-R0503.
  function ramaDe(ci) { var m = /^(.+-[^-]+)-\d{1,4}$/.exec(String(ci || '').trim()); return m ? m[1] : ''; }
  function ctoCorta(ci) { return String(ci || ''); }      // la CTO completa (GMRN-R0503-008): el primer tramo es la zona
  var Q90 = '^opened_at>=javascript:gs.daysAgoStart(90)';
  function linkLista(q) { return location.origin + '/wm_task_list.do?sysparm_query=' + encodeURIComponent(q + '^ORDERBYDESCopened_at'); }
  // casos de una consulta, uno por WO, sin cancelados, del más nuevo al más viejo
  function casosDe(q, sacarWO) {
    return api('wm_task', q + '^ORDERBYDESCopened_at', 'sys_id,number,parent,opened_at,state,cmdb_ci').then(function (otros) {
      var vistos = {}, lista = [];
      if (sacarWO) vistos[sacarWO] = 1;
      otros.forEach(function (o) {
        if (/cancel/i.test(dv(o, 'state'))) return;           // los cancelados no cuentan
        var w = woDe(o); if (vistos[w]) return; vistos[w] = 1; lista.push(o);
      });
      return lista;
    });
  }
  // un renglón por caso: "• WO · dd/mm · (CTO) · causa del cierre". Igual que /caso: el formulario puede estar en las notas
  // de la WO o de la WOT, o en los campos de cierre. Los abiertos dicen "🟢 abierto".
  function renglonesCausa(lista, conCTO) {
    if (!lista.length) return Promise.resolve([]);
    var padres = lista.map(function (o) { return vl(o, 'parent'); }).filter(Boolean);
    return Promise.all([
      padres.length ? api('wm_order', 'sys_idIN' + padres.join(','), '').catch(function () { return []; }) : [],
      api('wm_task', 'sys_idIN' + lista.map(function (o) { return vl(o, 'sys_id'); }).join(','), '').catch(function () { return []; })
    ]).then(function (rr) {
      var porId = {}; rr[0].concat(rr[1]).forEach(function (w) { porId[vl(w, 'sys_id')] = w; });
      return lista.map(function (o) {
        var d = new Date(utc(vl(o, 'opened_at')));
        var regs = [porId[vl(o, 'parent')], porId[vl(o, 'sys_id')]];
        var fc = formularioCierre(regs) || {}, dc = datosCierre(regs);
        var c0 = fc['CAUSA DE LA AFECTACION'] || dc.causa.join(' · ');
        var cerrado = /cerrado|closed|resuelto|resolved|complet/i.test(dv(o, 'state'));
        var causa = c0 ? esc(c0) : cerrado ? 'sin formulario de cierre' : '🟢 abierto';
        return '• ' + esc(woDe(o)) + ' · ' + ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2) +
               (conCTO ? ' · <b>' + esc(ctoCorta(dv(o, 'cmdb_ci'))) + '</b>' : '') + ' · ' + causa;
      });
    });
  }
  var LINEA = '━━━━━━━━━━━━━━';
  function antecedentesGPON(id) {
    var paso = api('wm_task', 'sys_id=' + id, 'sys_id,parent,cmdb_ci,assignment_group').then(function (rs) {
      var r = rs[0];
      if (!r || proyecto(r) !== 'GPON' || !vl(r, 'cmdb_ci')) return '';
      var ci = vl(r, 'cmdb_ci'), rama = ramaDe(dv(r, 'cmdb_ci'));
      var qCI = 'cmdb_ci=' + ci + Q90, qRama = rama ? 'cmdb_ci.nameSTARTSWITH' + rama + '-' + Q90 + '^cmdb_ci!=' + ci : '';
      return Promise.all([casosDe(qCI + '^sys_id!=' + id, woDe(r)), rama ? casosDe(qRama, woDe(r)).catch(function () { return []; }) : []]).then(function (x) {
        var mismo = x[0], deRama = x[1];
        return Promise.all([renglonesCausa(mismo.slice(0, 3), false), renglonesCausa(deRama.slice(0, 3), true)]).then(function (ls) {
          var t = '';
          if (mismo.length) {
            t += LINEA + '\n🔁🚨 <b>¡Posible reincidencia!</b> 🚨🔁\n\n<i>Este CI ya tuvo ' + (mismo.length === 1 ? 'otro caso' : mismo.length + ' casos') +
                 ' en los últimos 90 días 😱</i>\n\n' + ls[0].join('\n') +
                 (mismo.length > 3 ? '\n<i>… y ' + (mismo.length - 3) + ' más</i> · <a href="' + esc(linkLista(qCI)) + '">📋 Ver los ' + mismo.length + ' en ServiceNow</a>' : '') + '\n';
          }
          if (deRama.length) {
            t += LINEA + '\n🌿 <b>Misma rama (' + esc(rama) + ')</b>\n\n<i>Otras CTO de la rama tuvieron ' + (deRama.length === 1 ? '1 caso' : deRama.length + ' casos') +
                 ' en los últimos 90 días</i>\n\n' + ls[1].join('\n') +
                 (deRama.length > 3 ? '\n<i>… y ' + (deRama.length - 3) + ' más</i> · <a href="' + esc(linkLista(qRama)) + '">📋 Ver los ' + deRama.length + ' en ServiceNow</a> · <code>/rama ' + esc(rama) + '</code>' : '') + '\n';
          }
          return t ? t + LINEA + '\n' : '';
        });
      });
    }).catch(function () { return ''; });
    var limite = new Promise(function (ok) { setTimeout(function () { ok(''); }, 8000); });   // si tarda, el aviso sale igual
    return Promise.race([paso, limite]);
  }
  // /rama GMRN-R0503 (o una CTO: GMRN-R0503-007): todos los casos de la rama en los últimos 90 días, agrupados por CTO
  function textoRama(arg) {
    var a = String(arg || '').trim().toUpperCase();
    if (!a) return Promise.resolve('Decime la rama o una CTO: <code>/rama GMRN-R0503</code> o <code>/rama GMRN-R0503-007</code>');
    var rama = ramaDe(a) || a.replace(/-$/, '');
    var q = 'cmdb_ci.nameSTARTSWITH' + rama + '-' + Q90;
    return casosDe(q).then(function (lista) {
      if (!lista.length) return '🌿 <b>Rama ' + esc(rama) + '</b> · últimos 90 días\n\n<i>Ningún caso en esa rama.</i> Fijate que esté bien escrita (ej. <code>/rama GMRN-R0503</code>).';
      var muestra = lista.slice(0, 30);
      return renglonesCausa(muestra, false).then(function (rs) {
        var porCTO = {}, orden = [];
        muestra.forEach(function (o, i) {
          var c = dv(o, 'cmdb_ci') || 'sin CI';
          if (!porCTO[c]) { porCTO[c] = []; orden.push(c); }
          porCTO[c].push(rs[i]);
        });
        var total = {}; lista.forEach(function (o) { var c = dv(o, 'cmdb_ci') || 'sin CI'; total[c] = (total[c] || 0) + 1; });
        orden.sort(function (x, y) { return x < y ? -1 : x > y ? 1 : 0; });
        return '🌿 <b>Rama ' + esc(rama) + '</b> · últimos 90 días\n\n<i>' + lista.length + (lista.length === 1 ? ' caso' : ' casos') + ' en ' +
          Object.keys(total).length + (Object.keys(total).length === 1 ? ' CTO' : ' CTO') + '</i>\n\n' +
          orden.map(function (c) { return '<b>' + esc(ctoCorta(c)) + '</b> (' + total[c] + ')\n' + porCTO[c].join('\n'); }).join('\n\n') +
          (lista.length > 30 ? '\n\n<i>Muestro los 30 más nuevos de ' + lista.length + '.</i>' : '') +
          '\n\n🔗 <a href="' + esc(linkLista(q)) + '">Ver todos en ServiceNow</a>';
      });
    });
  }
  function avisoCasoNuevo(f) {
    // el proyecto (GPON / Lineales) sale del grupo de asignación; si la lista no lo trae, se pregunta (hasta 8 s)
    var proy = f.proyecto ? Promise.resolve(f.proyecto) : Promise.race([
      api('wm_task', 'sys_id=' + f.id, 'sys_id,assignment_group').then(function (rs) { return rs[0] ? proyecto(rs[0]) : ''; }).catch(function () { return ''; }),
      new Promise(function (ok) { setTimeout(function () { ok(''); }, 8000); })]);
    Promise.all([antecedentesGPON(f.id), proy]).then(function (x) {
      f.proyecto = x[1] || '';
      unaVezAlGrupo(f.id, mensajeGrupo(f, false, x[0] || ''));
    });
  }
  // Manda al grupo una sola vez por "clave", aunque varias PCs lo detecten (Supabase decide quién lo manda).
  function unaVezAlGrupo(clave, html, responderA, chatId, alTerminar, reintento, primero) {   // chatId: para contestar por privado (si no, al grupo)
    if (!hayGrupo()) return;
    var gane = false;
    var datos = {chat_id: chatId || GM_getValue('tg_chat'), text: html, parse_mode: 'HTML', disable_web_page_preview: true};
    if (responderA) datos.reply_to_message_id = responderA;
    var fin = alTerminar || function () {};
    var decidido = false;
    var mandar = function (por) {
      if (decidido) return; decidido = true;
      tg('sendMessage', datos, function () {
        botLog('mandado ' + clave.slice(0, 30) + (por ? ' (' + por + ')' : '')); fin(true);
      }, function (e) {
        botLog('Telegram no dejó mandar (' + clave.slice(0, 30) + '): ' + e);
        if (!/^cmd:/.test(clave)) {             // aviso que no salió: se suelta en Supabase y se reintenta en 1 min (hasta 3 veces)
          if (gane) sbRpc('bot_soltar', {p_aviso: clave}).catch(function () {});
          var n = (reintento || 0) + 1;
          if (n <= 3) {
            var cola = GM_getValue('tg_reintentos', []).filter(function (x) { return x.clave !== clave; });
            cola.push({clave: clave, html: html, chat: datos.chat_id, n: n, cuando: Date.now() + 60000, primero: primero || Date.now()});
            GM_setValue('tg_reintentos', cola.slice(-20));
          }
        }
        fin(false);
      });
    };
    // los comandos los lee una sola PC (Supabase o Telegram se los da a una): se contestan directo
    if (/^cmd:/.test(clave)) { mandar(); return; }
    // casos y alertas: Supabase hace de árbitro, solo la primera PC que lo pide lo manda.
    // Si Supabase no responde, se manda igual (mejor repetido que perdido).
    sbRpc('bot_reclamar', {p_aviso: clave, p_pc: pcId()}).then(function (gano) {
      if (gano === false) { decidido = true; botLog('ya lo mandó otra PC: ' + clave.slice(0, 30)); fin(true); return; }
      gane = true;
      mandar();
    }, function (e) { mandar('Supabase no respondió: ' + e.message); });
  }
  // avisos que Telegram no dejó mandar: la pestaña que atiende los reintenta (sobreviven a las recargas)
  function reintentarAvisos() {
    var cola = GM_getValue('tg_reintentos', []);
    if (!cola.length) return;
    // un aviso que no pudo salir en 5 minutos ya quedó viejo (el caso pudo cambiar): se descarta, no se manda tarde
    var ahora = Date.now(), vigente = function (x) { return ahora - (x.primero || 0) < 5 * 60000; };
    var listos = cola.filter(function (x) { return x.cuando <= ahora && vigente(x); });
    var viejos = cola.filter(function (x) { return !vigente(x); });
    GM_setValue('tg_reintentos', cola.filter(function (x) { return x.cuando > ahora && vigente(x); }));
    viejos.forEach(function (x) { botLog('descarto aviso viejo: ' + x.clave.slice(0, 30)); });
    listos.forEach(function (x) { botLog('reintento ' + x.n + ': ' + x.clave.slice(0, 30)); unaVezAlGrupo(x.clave, x.html, null, x.chat, null, x.n, x.primero); });
  }
  function alGrupo(f) { botLog('caso nuevo ' + f.numero); avisoCasoNuevo(f); }
  function configurarGrupo() {
    var tok = prompt('Grupo de Telegram\n\nPegá el token del bot (te lo da @BotFather, es algo como 123456:ABC-xyz).\n' +
                     'Dejalo vacío y Aceptar para desactivar el grupo.', GM_getValue('tg_token', ''));
    if (tok === null) return;
    tok = tok.trim();
    if (!tok) { GM_setValue('tg_token', ''); GM_setValue('tg_chat', ''); alert('Grupo de Telegram desactivado.'); return; }
    GM_setValue('tg_token', tok);
    alert('Ahora, en el grupo de Telegram (con el bot ya agregado), mandá el mensaje:\n\n/avisos\n\nCuando lo mandes, tocá Aceptar.');
    tg('getUpdates', {allowed_updates: ['message']}, function (ups) {
      var chat = null;
      ups.forEach(function (u) { var m = u.message; if (m && m.chat && /group/.test(m.chat.type)) chat = m.chat; });
      if (!chat) { alert('No encontré el /avisos en ningún grupo. Fijate que el bot esté agregado al grupo y probá de nuevo.'); return; }
      GM_setValue('tg_chat', String(chat.id));
      tg('sendMessage', {chat_id: chat.id, text: '✅ Listo: en este grupo van a llegar los casos nuevos de ServiceNow.'});
      alert('Listo: los casos nuevos van al grupo "' + (chat.title || chat.id) + '".\n\nLas otras PCs del equipo pueden hacer lo mismo con el mismo token: el caso llega una sola vez.');
    }, function (e) { alert('Telegram no aceptó el token: ' + e); });
  }

  // ---------------------------------------------------------------- qué lista se vigila
  // Se elige con el menú de Tampermonkey: "Vigilar esta lista". Se reconoce por la tabla y el filtro de la URL.
  function claveLista() {
    var u = new URL(location.href);
    var tabla = (u.pathname.match(/\/([a-z0-9_]+)_list\.do/i) || [])[1];
    if (!tabla) return null;
    var q = u.searchParams.get('sysparm_query') || '';
    return tabla + '|' + q;
  }
  function vigilada() { var k = claveLista(); return k && GM_getValue('lista', '') === k; }

  function filas() {
    var t = document.querySelector('table.list_table[glide_table]') || document.querySelector('table.list_table');
    if (!t) return null;
    var tabla = t.getAttribute('glide_table') || (claveLista() || '').split('|')[0];
    var cols = [];
    t.querySelectorAll('thead th').forEach(function (th) { cols.push(th.getAttribute('name') || ''); });
    var out = [];
    t.querySelectorAll('tbody tr[sys_id], tbody tr.list_row').forEach(function (tr) {
      var id = tr.getAttribute('sys_id');
      if (!id) return;
      var celdas = tr.querySelectorAll('td');
      var datos = {};
      celdas.forEach(function (td, i) {
        var n = cols[i] || '';
        var txt = (td.innerText || td.textContent || '').replace(/\s+/g, ' ').trim();
        if (n && txt) datos[n] = txt;
      });
      var a = tr.querySelector('a.formlink, a.linked');
      // el número que se muestra es el de la WO (columna Parent); si la lista no la tiene, el de la WOT
      var numero = datos.parent || datos.number || (a && a.textContent.trim()) || id.slice(0, 8);
      out.push({id: id, numero: numero, datos: datos,
        link: location.origin + '/' + tabla + '.do?sys_id=' + id});
    });
    return out;
  }

  function texto(f) {
    var d = f.datos, partes = [];
    if (d.short_description) partes.push(d.short_description);
    Object.keys(d).forEach(function (k) {
      if (['number', 'short_description', 'sys_updated_on', 'sys_updated_by'].indexOf(k) >= 0) return;
      if (partes.length < 6 && d[k].length < 120) partes.push(d[k]);
    });
    return partes.join('\n') || 'Caso nuevo en la lista';
  }

  // vistos: sys_id -> última vez que estuvo en la lista. Si un caso sale y vuelve a entrar
  // después de 2 minutos, avisa de nuevo (volvió a Pending Dispatch).
  var OLVIDO_MS = 2 * 60 * 1000;
  function revisar() {
    if (!vigilada()) return;
    var fs = filas();
    if (!fs) return;
    var ahora = Date.now();
    var vistos = GM_getValue('vistos2', {});
    // si la pestaña estuvo cerrada o la PC dormida un rato, se toma lo que hay como punto de partida (sin avisar)
    var base = GM_getValue('base', false) && ahora - GM_getValue('ultima', 0) < OLVIDO_MS;
    Object.keys(vistos).forEach(function (id) { if (ahora - vistos[id] > OLVIDO_MS) delete vistos[id]; });
    var nuevos = fs.filter(function (f) { return !vistos[f.id]; });
    if (base && nuevos.length) {
      nuevos.slice(0, 5).forEach(function (f) { aviso('Entró ' + f.numero, texto(f), f.link, 5); alGrupo(f); });
      if (nuevos.length > 5) aviso('Entraron ' + nuevos.length + ' casos', 'Y ' + (nuevos.length - 5) + ' más en la lista.', location.href, 4);
    }
    fs.forEach(function (f) { vistos[f.id] = ahora; });
    GM_setValue('vistos2', vistos);
    GM_setValue('base', true);
    GM_setValue('ultima', ahora);
  }

  // ---------------------------------------------------------------- campana en la PC
  // Página aparte que escucha el mismo canal y suena fuerte en la PC (hay que tocar "Activar" una vez).
  var CAMPANA = 'https://cjaime-boop.github.io/maps/campana.html';
  function abrirCampana() {   // le pasa el canal y el nombre de la lista vigilada (para el ⓘ de la campana)
    GM_openInTab(CAMPANA + '#c=' + canal() + '&l=' + encodeURIComponent(GM_getValue('lista_titulo', '') || ''), {active: true});
  }

  // ---------------------------------------------------------------- menú de Tampermonkey
  GM_registerMenuCommand('🔔 Vigilar esta lista (Pending Dispatch)', function () {
    var k = claveLista();
    if (!k) { alert('Abrí la lista de ServiceNow (la de Pending Dispatch) y volvé a elegir esta opción.'); return; }
    GM_setValue('lista', k);
    GM_setValue('lista_titulo', (document.title || '').replace(/^(\(\d+ s\)|\(⏸\)|\(sin conexión\))\s*/, '').replace(/^(🔔 |🔊 |🔇 |🤖 Bot · )+/, '').replace(/\s*\|\s*ServiceNow\s*$/i, '').trim());
    GM_setValue('vistos2', {});
    GM_setValue('base', false);
    revisar();                         // los casos que ya están no avisan; solo los que entren desde ahora
    var n = (filas() || []).length;
    alert('Listo: vigilo esta lista (' + n + ' casos ahora). Te aviso cuando entre uno nuevo.\n\nAhora se abre la campana de la PC.');
    // si todavía no cargó la contraseña del equipo, se pide ahora (sin ella no hay grupo de Telegram ni bot)
    if (!GM_getValue('tg_token', '')) pedirClave(1, function () { abrirCampana(); });
    else abrirCampana();
  });
  function cambiarCanal() {
    var nuevo = prompt('Este es tu canal. En la app ntfy del celular tocá "+" y suscribite a este nombre ' +
                       '(si ya tenés uno, podés pegarlo acá y Aceptar):', canal());
    if (nuevo && nuevo.trim() && nuevo.trim() !== canal()) {
      GM_setValue('canal', nuevo.trim().replace(/[^\w-]/g, ''));
      alert('Listo, ahora aviso al canal: ' + GM_getValue('canal') + '\nRecargá la página para que tome el cambio.');
    }
  }
  // Probar todo: celular (ntfy), campana, notificación de la PC y grupo. Devuelve el texto para mostrar.
  function probarTodo() {
    var f = (filas() || [])[0] || {numero: 'WO0000000', datos: {short_description: 'Caso de prueba'}, link: location.href};
    aviso('Entró ' + f.numero + ' (prueba)', texto(f), f.link, 4);
    if (hayGrupo()) tg('sendMessage', {chat_id: GM_getValue('tg_chat'), text: mensajeGrupo(f, true), parse_mode: 'HTML', disable_web_page_preview: true},
                       null, function (e) { alert('El grupo de Telegram no anduvo: ' + e); });
    return 'Prueba mandada. Fijate que llegue al celular (ntfy), a la campana y al grupo de Telegram' +
           (hayGrupo() ? '.' : ' (el grupo NO está configurado en esta PC).') + ' Alexa se prueba desde su propia configuración.';
  }
  // Revisar bot: diagnóstico (versión, pestaña, grupo, webhook y lo último que hizo el bot). Llama a listo(texto).
  function revisarBot(listo) {
    var info = ['Versión ' + (typeof GM_info !== 'undefined' ? GM_info.script.version : '?'), 'Pestaña vigilada: ' + (vigilada() ? 'SÍ' : 'NO'), 'Esta pestaña atiende avisos y bot: ' + (soyLider() ? 'SÍ' : 'NO') + (meRefresca() ? ' (es la que recarga el Refrescador)' : '') + (noAtiende() ? ' (se le sacó con "Dejar de vigilar")' : ''), 'Grupo guardado: ' + (GM_getValue('tg_chat', '') || 'ninguno'),
                'Token: ' + (GM_getValue('tg_token', '') ? 'cargado' : 'falta'), 'Último leído: ' + GM_getValue('tg_offset', 0)];
    var log = function () { info.push('', 'Lo último que hizo el bot:'); GM_getValue('tg_log', []).forEach(function (l) { info.push('  ' + l); }); };
    tg('getWebhookInfo', {}, function (w) {
      info.push('Webhook: ' + (w.url ? w.url : 'no') + (w.last_error_message ? '\nÚltimo error de Telegram: ' + w.last_error_message : '') +
                (w.pending_update_count ? '\nPendientes en Telegram: ' + w.pending_update_count : ''));
      if (w.url) { log(); listo(info.join('\n')); return; }
      tg('getUpdates', {timeout: 0, allowed_updates: ['message']}, function (ups) {
        info.push('Mensajes pendientes: ' + ups.length);
        ups.slice(-3).forEach(function (u) { var m = u.message || {}; info.push('  #' + u.update_id + ' ' + (m.chat ? m.chat.id + ' ' + (m.chat.title || '') : '') + ': ' + (m.text || '(sin texto)')); });
        log(); listo(info.join('\n'));
      }, function (e) { info.push('getUpdates ERROR: ' + e); listo(info.join('\n')); });
    }, function (e) { info.push('Telegram ERROR: ' + e); listo(info.join('\n')); });
  }
  // "Dejar de vigilar" le saca a ESTA pestaña la lista y el bot (queda anotado en la pestaña, sobrevive a las recargas).
  // Vuelve a atender si se elige "Vigilar bot" en ella.
  function noAtiende() { try { return !!sessionStorage.getItem('mbs_no_bot'); } catch (e) { return false; } }
  GM_registerMenuCommand('🤖 Vigilar bot (esta pestaña)', function () {
    if (window.top !== window.self || !token()) { alert('Esta pestaña no puede atender el bot (no tiene la sesión de ServiceNow a mano).'); return; }
    try { sessionStorage.removeItem('mbs_no_bot'); } catch (e) {}
    GM_setValue('bot_elegida', MI_TAB);
    GM_setValue('lider', {id: MI_TAB, t: Date.now(), refresca: meRefresca()});
    soyLider();
    alert('🤖 Listo: esta pestaña atiende el bot y los avisos.' + (meRefresca() ? '\n\nOjo: es la que recarga el Refrescador; las consultas largas se pueden cortar.' : '') +
          '\n\nSi la cerrás, otra pestaña toma la posta sola.');
  });
  GM_registerMenuCommand('🚫 Dejar de vigilar', function () {
    var lista = vigilada(), bot = GM_getValue('bot_elegida', '') === MI_TAB || (GM_getValue('lider', {}) || {}).id === MI_TAB;
    if (lista) GM_setValue('lista', '');
    try { sessionStorage.setItem('mbs_no_bot', '1'); } catch (e) {}
    if (GM_getValue('bot_elegida', '') === MI_TAB) GM_setValue('bot_elegida', '');
    if ((GM_getValue('lider', {}) || {}).id === MI_TAB) GM_setValue('lider', null);   // otra pestaña o PC lo toma enseguida
    marcarTitulo(false);
    alert('🚫 Listo: esta pestaña ya no vigila' + (lista ? ' la lista' : '') + (lista && bot ? ' ni' : '') + (bot ? ' el bot' : '') + (!lista && !bot ? ' nada (no estaba vigilando)' : '') + '.' +
          (bot ? '\n\nEl bot lo toma sola otra pestaña o PC con ServiceNow abierto.' : '') +
          '\n\nPara volver: "Vigilar esta lista" o "🤖 Vigilar bot" en el menú.');
  });
  GM_registerMenuCommand('⚙️ Configuración', configuracion);

  // ---------------------------------------------------------------- controles al grupo de Telegram
  // Cada 2 minutos (desde la pestaña que atiende en cada PC) se consulta ServiceNow por detrás:
  //  1) Lineales (y GPON P1/P2) en curso, sin pausa, sin notas de trabajo DE MOBISOND hace 25 min -> avisa UNA vez (hasta que haya otra nota).
  //  2) Lineales y GPON en curso, con el SLA NETO corriendo y a 1 hora o menos de vencer -> avisa una vez.
  //  3) Lineales y GPON en curso, cuando se les vence el SLA NETO -> avisa una vez.
  //  4) Lineales y GPON, cuando un caso pasa a "Aceptado por el cliente" -> avisa una vez.
  //  5) Lineales y GPON, cuando el cliente NO acepta (sale de Verificación del cliente y vuelve a trabajo) -> avisa una vez.
  var GRUPOS = {lineales: 'C-TL-MOBISOND', gpon: 'C-GZ1-MOBI'};
  var SILENCIO_MIN = 25, SLA_MIN = 60, CADA_MS = 2 * 60 * 1000;

  function token() {
    try { if (unsafeWindow.g_ck) return unsafeWindow.g_ck; } catch (e) {}
    try { var f = document.querySelector('iframe#gsft_main'); if (f && f.contentWindow.g_ck) return f.contentWindow.g_ck; } catch (e) {}
    return '';
  }
  function api(tabla, query, campos) {
    var url = location.origin + '/api/now/table/' + tabla + '?sysparm_display_value=all&sysparm_exclude_reference_link=true' +
      '&sysparm_limit=1000&sysparm_fields=' + campos + '&sysparm_query=' + encodeURIComponent(query);
    var h = {'Accept': 'application/json'}, t = token(); if (t) h['X-UserToken'] = t;
    return fetch(url, {credentials: 'same-origin', headers: h}).then(function (r) {
      if (r.status === 401) sesionPerdida();
      if (!r.ok) throw new Error('ServiceNow ' + r.status);
      sesionOk();
      return r.json();
    }).then(function (j) { return j.result || []; });
  }
  // ---- sesión de ServiceNow vencida: la PC deja de atender. Si hay otra PC con sesión, sigue esa sin avisar nada;
  // si no queda ninguna, a los 10 min Supabase avisa al grupo "Se perdió la conexión a ServiceNow" (y "Volvió" al volver).
  function sesionCaida() { var c = GM_getValue('sn_caida', 0); return !!c; }
  function sesionPerdida() {
    if (GM_getValue('sn_caida', 0)) return;
    GM_setValue('sn_caida', Date.now());
    botLog('se cerró la sesión de ServiceNow (401): esta PC deja de atender');
  }
  function sesionOk() {
    var c = GM_getValue('sn_caida', 0);
    if (!c) return;
    GM_setValue('sn_caida', 0);
    botLog('volvió la sesión de ServiceNow (estuvo caída ' + Math.round((Date.now() - c) / 60000) + ' min)');
  }
  // con la sesión caída, cada 1 min se prueba una consulta chiquita para saber cuándo vuelve
  setInterval(function () {
    if (!sesionCaida() || window.top !== window.self || !token()) return;
    api('sys_user', 'sys_idISNOTEMPTY^ORDERBYsys_id', 'sys_id').catch(function () {});
  }, 60000);
  function dv(r, c) { var v = r[c]; return v ? (v.display_value || '') : ''; }
  function vl(r, c) { var v = r[c]; return v ? (v.value || '') : ''; }
  function utc(t) { return t ? new Date(t.replace(' ', 'T') + 'Z').getTime() : 0; }
  function hhmm(ms) { var d = new Date(ms); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); }
  function enCurso(r) { return /work in progress|en curso/i.test(dv(r, 'state')); }
  function pausado(r) {                // manda el subestado ("Paused"/"En pausa"); si no viene, el motivo de pausa
    var sub = dv(r, 'substate');
    return sub ? /paus/i.test(sub) : !!dv(r, 'u_pause_reason').trim();
  }
  // Estado "Aceptado" / "En camino": el técnico ya tomó el caso (no está sin atender). Ojo: es el ESTADO,
  // distinto del motivo de pausa "Aceptado por el cliente".
  function enCamino(r) { return /^(accepted|aceptad[oa]|on travel|travel|en camino|en viaje|de viaje|viajando|en route|on route|in route|en ruta)\b/i.test(dv(r, 'state').trim()); }   // "Accepted" / "On Travel" (inglés) o "Aceptado" / "En camino" / "En viaje" (español)
  // "Aceptado por el cliente": el caso sigue En curso pero ya está resuelto, esperando el cierre
  function aceptado(r) { var t = dv(r, 'u_pause_reason') + ' ' + dv(r, 'substate'); return /acept/i.test(t) && !/no acept/i.test(t); }   // ojo: "No aceptado por el cliente" es un rechazo
  function proyecto(r) {
    var g = dv(r, 'assignment_group').toUpperCase();
    return g.indexOf(GRUPOS.lineales) === 0 ? 'Lineales' : g.indexOf(GRUPOS.gpon) === 0 ? 'GPON' : '';
  }
  function linkCaso(r) { return location.origin + '/wm_task.do?sys_id=' + vl(r, 'sys_id'); }
  function cuerpo(r, extra) {          // extra: renglón (ya en HTML) antes del link, ej. "📝 Última: …"
    return bloqueCaso(woDe(r), dv(r, 'cmdb_ci'), dv(r, 'short_description'), linkCaso(r), extra);
  }

  // última nota de trabajo de cada caso. Las notas se cargan en la WO (padre), no en la WOT.
  // Primero por la tabla de notas; si no hay permiso, leyendo el campo de notas de la WO. Devuelve {sys_id de la WOT: ms}.
  function fechaJournal(t) {          // "2026-10-24 05:12:33 - Nombre (Notas de trabajo)" o "24/10/2026 05:12:33 - ..."
    var m;
    if ((m = /(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(t))) return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime();
    if ((m = /(\d{2})[\/-](\d{2})[\/-](\d{4}) (\d{2}):(\d{2}):(\d{2})/.exec(t))) return new Date(+m[3], m[2] - 1, +m[1], +m[4], +m[5], +m[6]).getTime();
    return 0;
  }
  // Notas que cuentan para los 25 min: solo las de gente de Mobisond (dispatchers y cuadrillas), no las de ATC.
  // Los nombres van como huella (no en texto) porque esta página es pública. Para sumar a alguien: pasarle el nombre al Chino.
  var MOBISOND = '3a43955d,3ce1b201,67b9421b,6af39483,741191b9,79418083,7ec80380,87ff9936,8d58e69,92e5413a,a1ef4970,b4a2cc16,c0c7e2b3,c49b7506,d43073f7,dfd95c3e,ed70c375,ee876403'.split(',');
  function huella(t) { var x = 0; for (var i = 0; i < t.length; i++) x = (x * 31 + t.charCodeAt(i)) >>> 0; return x.toString(16); }
  function normNom(t) { return String(t || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim(); }
  function esNuestro(nombre) {         // "Juan Pérez" o "Juan Carlos Pérez" (nombre + último apellido)
    var n = normNom(nombre); if (!n) return false;
    var p = n.split(' ');
    return MOBISOND.indexOf(huella(n)) >= 0 || (p.length > 2 && MOBISOND.indexOf(huella(p[0] + ' ' + p[p.length - 1])) >= 0) ||
           (p.length > 2 && MOBISOND.indexOf(huella(p[0] + ' ' + p[p.length - 2])) >= 0);
  }
  // todas las entradas de un campo de notas: "2026-10-24 05:12:33 - Juan Pérez (Notas de trabajo)" / "(Additional comments)"
  function notasDelTexto(t) {
    var re = /(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}|\d{2}[\/-]\d{2}[\/-]\d{4} \d{2}:\d{2}:\d{2}) - (.+?) \((?:Notas de trabajo|Work notes|Comentarios adicionales|Additional comments|Comentarios)\)/gi, m, out = [];
    while ((m = re.exec(t || ''))) out.push({t: fechaJournal(m[1]), quien: m[2].trim(), st: m.index, ini: re.lastIndex});
    out.forEach(function (n, i) {      // el texto de cada nota: desde su encabezado hasta el siguiente
      n.txt = (t || '').slice(n.ini, i + 1 < out.length ? out[i + 1].st : undefined)
        .replace(/\[\/?code\]|<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
    });
    return out;
  }
  // Última actividad de gente de Mobisond en la WO (padre): notas de trabajo, comentarios adicionales y fotos/archivos subidos.
  // Se leen por dos caminos y se toma la más nueva: los campos de la WO (texto) y la tabla de notas
  // (que a veces viene vacía por permisos). Devuelve {sys_id de la WOT: {t, quien}}.
  function ultimasNotas(casos) {
    var dePadre = {};                 // sys_id de la WO -> [sys_id de las WOT]
    casos.forEach(function (r) { var p = vl(r, 'parent'); if (p) (dePadre[p] = dePadre[p] || []).push(vl(r, 'sys_id')); });
    var padres = Object.keys(dePadre);
    if (!padres.length) return Promise.resolve({});
    var mejor = {};                   // sys_id de la WO -> {t, quien}
    var falloWO = null;               // si no se pudieron leer las notas de la WO, no se sabe nada: no se avisa con datos a medias
    var sumar = function (wo, n) { if (n && n.t && esNuestro(n.quien) && (!mejor[wo] || n.t > mejor[wo].t)) mejor[wo] = n; };
    var porTexto = api('wm_order', 'sys_idIN' + padres.join(','), 'sys_id,work_notes,comments').then(function (wos) {
      wos.forEach(function (w) {
        notasDelTexto(dv(w, 'work_notes') + '\n' + dv(w, 'comments')).forEach(function (n) { sumar(vl(w, 'sys_id'), n); });
      });
    }, function (e) { falloWO = e; console.log('[Mobisond] notas (WO): ' + e.message); });
    var porTabla = api('sys_journal_field', 'element=work_notes^ORelement=comments^element_idIN' + padres.join(','), 'element_id,sys_created_on,sys_created_by').then(function (ns) {
      var usuarios = {};
      ns.forEach(function (n) { if (vl(n, 'sys_created_by')) usuarios[vl(n, 'sys_created_by')] = 1; });
      if (!Object.keys(usuarios).length) return;
      // el autor viene como usuario (ej. jperez): se busca el nombre completo para saber si es de Mobisond
      return api('sys_user', 'user_nameIN' + Object.keys(usuarios).join(','), 'user_name,name').then(function (us) {
        var nom = {}; us.forEach(function (x) { nom[vl(x, 'user_name')] = dv(x, 'name'); });
        ns.forEach(function (n) { sumar(vl(n, 'element_id'), {t: utc(vl(n, 'sys_created_on')), quien: nom[vl(n, 'sys_created_by')] || ''}); });
      });
    }).catch(function () {});
    // fotos y archivos subidos (a la WO o a la WOT) también cuentan
    var woDeWot = {}; casos.forEach(function (r) { if (vl(r, 'parent')) woDeWot[vl(r, 'sys_id')] = vl(r, 'parent'); });
    var porAdjuntos = api('sys_attachment', 'table_sys_idIN' + padres.concat(Object.keys(woDeWot)).join(','), 'table_sys_id,sys_created_on,sys_created_by').then(function (as) {
      var usuarios = {};
      as.forEach(function (a) { if (vl(a, 'sys_created_by')) usuarios[vl(a, 'sys_created_by')] = 1; });
      if (!Object.keys(usuarios).length) return;
      return api('sys_user', 'user_nameIN' + Object.keys(usuarios).join(','), 'user_name,name').then(function (us) {
        var nom = {}; us.forEach(function (x) { nom[vl(x, 'user_name')] = dv(x, 'name'); });
        as.forEach(function (a) {
          var dueño = woDeWot[vl(a, 'table_sys_id')] || vl(a, 'table_sys_id');
          sumar(dueño, {t: utc(vl(a, 'sys_created_on')), quien: (nom[vl(a, 'sys_created_by')] || ''), foto: true});
        });
      });
    }).catch(function (e) { console.log('[Mobisond] adjuntos: ' + (e && e.message)); });
    return Promise.all([porTexto, porTabla, porAdjuntos]).then(function () {
      if (falloWO) throw new Error('no pude leer las notas de la WO (' + falloWO.message + ')');
      var u = {};
      Object.keys(mejor).forEach(function (p) { (dePadre[p] || []).forEach(function (id) { u[id] = mejor[p]; }); });
      return u;
    });
  }

  // ---- Casos abiertos para el panel de QGIS: la PC que atiende el bot sube la bandeja a Supabase cada 2 min
  function coordsDeNota(txt) {                 // la ÚLTIMA ubicación escrita en la nota (pases de turno con varias): [lat, lon, tipo]
    var arg = function (a, b) { return a < -21 && a > -56 && b < -53 && b > -74; }, mejor = null, m;
    var probar = function (re, tipo) {
      re.lastIndex = 0;
      while ((m = re.exec(txt))) if (arg(+m[1], +m[2]) && (!mejor || m.index >= mejor.i) &&
               !(mejor && mejor.c[0] === +m[1] && mejor.c[1] === +m[2])) mejor = {i: m.index, c: [+m[1], +m[2], tipo]};   // la misma del link: queda como link
    };
    probar(/!3d(-?\d{1,2}\.\d+)!4d(-?\d{1,3}\.\d+)/g, 'maps');
    probar(/(?:google\.[a-z.]+\/maps|maps\.google\.[a-z.]+)[^\s"']*?(?:[@=]|q=|ll=|query=)(-?\d{1,2}\.\d{3,})(?:,|%2C)\s*(-?\d{1,3}\.\d{3,})/gi, 'maps');
    probar(/(-\d{2}\.\d{4,})\s*[,; ]\s*(-\d{2}\.\d{4,})/g, 'coordenadas');
    return mejor ? mejor.c : null;
  }
  // Campo "Latitud y longitud" del caso: se averigua solo qué campo es (una vez cada 3 días) mirando una WOT completa
  var RE_LATLON = /latitud|latitude|longitud|longitude|coordenad|(^|_)(lat|lon|lng)(_|$)/i;
  function camposLatLon() { var c = GM_getValue('latlon_campos', null); return c && c.campos ? c : null; }
  function averiguarLatLon(r) {
    var c = GM_getValue('latlon_campos', null);
    if (c && Date.now() - c.t < (c.campos.length ? 3 : 1) * 86400000) return;
    GM_setValue('latlon_campos', {t: Date.now(), tabla: 'wm_task', campos: []});
    var mirar = function (tabla, id) {
      return api(tabla, 'sys_id=' + id, '').then(function (x) { return Object.keys(x[0] || {}).filter(function (k) { return RE_LATLON.test(k); }).slice(0, 4); });
    };
    mirar('wm_task', vl(r, 'sys_id')).then(function (ks) {
      if (ks.length || !vl(r, 'parent')) return {tabla: 'wm_task', campos: ks};
      return mirar('wm_order', vl(r, 'parent')).then(function (k2) { return {tabla: 'wm_order', campos: k2}; });
    }).then(function (res) { res.t = Date.now(); GM_setValue('latlon_campos', res); botLog('latitud/longitud del caso: ' + (res.campos.join(', ') || 'no encontré el campo')); },
            function () {});
  }
  function latLonDeTexto(t) {          // "-34.58648, -58.846" / "-34,58648 ; -58,846" -> [lat, lon] en Argentina
    var ns = (String(t || '').match(/-?\d{1,3}[.,]\d{3,}/g) || []).map(function (x) { return +x.replace(',', '.'); });
    var lat = ns.filter(function (n) { return n < -21 && n > -56; })[0], lon = ns.filter(function (n) { return n < -56 && n > -74 || (n < -53 && n > -74 && n !== lat); })[0];
    return lat != null && lon != null ? [lat, lon] : null;
  }
  function subirBandeja(casos) {
    var padres = [], ids = [];
    casos.forEach(function (r) { ids.push(vl(r, 'sys_id')); if (vl(r, 'parent')) { ids.push(vl(r, 'parent')); if (padres.indexOf(vl(r, 'parent')) < 0) padres.push(vl(r, 'parent')); } });
    var avisoNotas = '', deCache = 0;
    var extraLL = (camposLatLon() || {}).tabla === 'wm_order' && camposLatLon().campos.length ? ',' + camposLatLon().campos.join(',') : '';
    // mientras se leen las notas, el refrescador no recarga la pestaña (si recarga en el medio, la lectura se corta)
    var marca = String(Date.now()), marcada = false;
    try { if (!localStorage.getItem('mobisond_ocupado')) { localStorage.setItem('mobisond_ocupado', marca); marcada = true; } } catch (e) {}
    var soltar = function () { try { if (marcada && localStorage.getItem('mobisond_ocupado') === marca) localStorage.removeItem('mobisond_ocupado'); } catch (e) {} };
    var esperar = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
    // las notas de las WO: si falla, se reintenta (sin los campos extra, después de a 5 WO); si igual falla, se usan las
    // últimas notas leídas bien de cada WO (guardadas) y QGIS avisa solo si faltan
    var leerWOs = function () {
      if (!padres.length) return Promise.resolve([]);
      return api('wm_order', 'sys_idIN' + padres.join(','), 'sys_id,work_notes,comments' + extraLL).catch(function (e1) {
        return esperar(3000).then(function () { return api('wm_order', 'sys_idIN' + padres.join(','), 'sys_id,work_notes,comments'); })
          .catch(function () {
            var tandas = [], i;
            for (i = 0; i < padres.length; i += 5) tandas.push(padres.slice(i, i + 5));
            return Promise.all(tandas.map(function (t) { return api('wm_order', 'sys_idIN' + t.join(','), 'sys_id,work_notes,comments'); }))
              .then(function (rs) { return [].concat.apply([], rs); });
          })
          .catch(function (e2) { avisoNotas = 'No pude leer las notas de las WO (' + ((e2 && e2.message) || (e1 && e1.message) || 'error') + ')'; return null; });
      });
    };
    Promise.all([
      leerWOs(),
      ids.length ? api('task_sla', 'active=true^taskIN' + ids.join(','), 'task,sla,stage,has_breached,planned_end_time,business_time_left').catch(function () { return []; }) : [],
      ids.length ? api('task_sla', 'taskIN' + ids.join(',') + '^has_breached=true', 'task,sla,stage,has_breached,original_breach_time,planned_end_time').catch(function () { return null; }) : []
    ]).then(function (res) {
      var vencHoy = res[2] ? vencidosHoySla(res[2]) : null;     // SLA neto vencido hoy (como el /status)
      var notasDe = {}, slaDe = {};
      var woRec = {};
      soltar();
      var cache = GM_getValue('notas_cache', {});
      if (res[0] === null) {                       // no se pudieron leer: las últimas que se leyeron bien
        padres.forEach(function (p) { if (cache[p]) { notasDe[p] = cache[p].n; deCache++; } });
        if (deCache === padres.length) avisoNotas = '';
        res[0] = [];
      }
      res[0].forEach(function (w) { woRec[vl(w, 'sys_id')] = w; notasDe[vl(w, 'sys_id')] = notasDelTexto(dv(w, 'work_notes') + '\n' + dv(w, 'comments')); });
      if (res[0].length) {                          // se guardan (las últimas 6 de cada WO abierta) para la próxima vez
        var nuevo = {};
        padres.forEach(function (p) {
          var ns = notasDe[p] ? notasDe[p].slice().sort(function (a, b) { return b.t - a.t; }).slice(0, 6)
            .map(function (n) { return {t: n.t, quien: n.quien, txt: (n.txt || '').slice(0, 600)}; }) : null;
          if (ns) nuevo[p] = {n: ns, t: Date.now()}; else if (cache[p]) nuevo[p] = cache[p];
        });
        GM_setValue('notas_cache', nuevo);
      }
      if (!avisoNotas && !deCache && padres.length) {
        var conTexto = res[0].filter(function (w) { return (dv(w, 'work_notes') + dv(w, 'comments')).trim(); }).length;
        var leidas = Object.keys(notasDe).filter(function (k) { return notasDe[k].length; }).length;
        if (!res[0].length) avisoNotas = 'ServiceNow no devolvió las WO (' + padres.length + ' pedidas)';
        else if (!conTexto) avisoNotas = 'Las WO llegaron sin notas (¿permisos de la sesión?)';
        else if (!leidas) avisoNotas = 'No entendí el formato de las notas: ' + (dv(res[0][0], 'work_notes') || '').slice(0, 60);
      }
      if (avisoNotas) botLog('casos abiertos: ' + avisoNotas);
      var ll = camposLatLon();
      var latLonCaso = function (r) {                // si las notas no traen coordenadas: el campo del caso
        if (!ll || !ll.campos.length) return null;
        var rec = ll.tabla === 'wm_order' ? woRec[vl(r, 'parent')] : r;
        if (!rec) return null;
        return latLonDeTexto(ll.campos.map(function (k) { return (vl(rec, k) || dv(rec, k) || ''); }).join(' ; '));
      };
      res[1].forEach(function (x) { if (/neto/i.test(dv(x, 'sla')) && !/cancel/i.test(vl(x, 'stage'))) slaDe[vl(x, 'task')] = x; });
      var lista = casos.map(function (r) {
        var ns = (notasDe[vl(r, 'parent')] || []).slice().sort(function (a, b) { return b.t - a.t; });
        var nuestra = ns.filter(function (n) { return esNuestro(n.quien); })[0];
        var ubic = null;
        ns.some(function (n) { var c = coordsDeNota(n.txt || ''); if (c) ubic = {lat: c[0], lon: c[1], fuente: c[2], t: n.t}; return !!c; });
        var lc = ubic ? null : latLonCaso(r);       // el campo del caso va aparte: QGIS lo usa como último recurso
        var sla = slaDe[vl(r, 'sys_id')] || slaDe[vl(r, 'parent')];
        var estado = enCamino(r) ? 'camino' : !enCurso(r) ? 'sin' : aceptado(r) ? 'aceptado' :
                     pausado(r) && /verificaci/i.test(dv(r, 'u_pause_reason')) ? 'verif' : pausado(r) ? 'pausado' : 'curso';
        return {
          wo: woDe(r), wot: dv(r, 'number'), ci: dv(r, 'cmdb_ci'), proyecto: proyecto(r),
          prio: vl(r, 'priority'), prio_txt: dv(r, 'priority'), estado: estado, estado_txt: dv(r, 'state'),
          motivo: dv(r, 'u_pause_reason'), tecnico: dv(r, 'assigned_to'), abierto: utc(vl(r, 'opened_at')) || null,
          cuadrilla: cuadrillaDeUsuario(vl(r, 'assigned_to.user_name') || dv(r, 'assigned_to.user_name')), en_curso_desde: utc(vl(r, 'work_start')) || null,
          link: linkCaso(r), descripcion: dv(r, 'short_description'),
          sla: sla ? {vence: utc(vl(sla, 'planned_end_time')) || null, vencido: vl(sla, 'has_breached') === 'true',
                      pausado: /paus/i.test(vl(sla, 'stage') + dv(sla, 'stage')), resta: dv(sla, 'business_time_left')} : null,
          nota: nuestra ? {t: nuestra.t, quien: nuestra.quien, txt: (nuestra.txt || '').slice(0, 160)} : null,
          ubic: ubic, latlon_caso: lc ? {lat: lc[0], lon: lc[1], fuente: 'caso'} : null,
          venc_hoy: vencHoy ? !!(vencHoy[vl(r, 'sys_id')] || vencHoy[vl(r, 'parent')]) : null,
          aviso_notas: avisoNotas || null, pc: pcId()
        };
      });
      // simultaneidad: si entró un caso nuevo, Supabase guarda cuántos había en mano y en espera en ese momento
      // (solo se llama si en la bandeja hay algún WOT que esta PC no había mandado antes: unas pocas veces por día)
      var yaMandados = GM_getValue('simult_mandados', {}), hayNuevo = lista.some(function (c) { return c.wot && !yaMandados[c.wot]; });
      if (hayNuevo) sbRpc('simult_registrar', {p_pc: pcId(), p_casos: lista.map(function (c) {
        return {wot: c.wot, wo: c.wo, proyecto: c.proyecto, prio: c.prio, estado: c.estado, motivo: c.motivo, abierto: c.abierto};
      })}).then(function () {
        var m = {}; lista.forEach(function (c) { if (c.wot) m[c.wot] = 1; }); GM_setValue('simult_mandados', m);
      }).catch(function () {});             // si la función no existe todavía, no pasa nada (se reintenta en 2 min)
      // tablero "En vivo": los que están en verificación del cliente o aceptados, con la hora del primer pase a verificación
      // (el comentario "Se espera la verificación del cliente" de la WO). Supabase guarda la primera vez que ve cada uno.
      var resu = casos.filter(function (r) { return enCurso(r) && !enCamino(r) && (aceptado(r) || (pausado(r) && /verificaci/i.test(dv(r, 'u_pause_reason')))); })
        .map(function (r) {
          var w = woRec[vl(r, 'parent')], ab = utc(vl(r, 'opened_at')) || 0, t = null;
          if (w) entradasNotas(dv(w, 'work_notes')).concat(entradasNotas(dv(w, 'comments'))).forEach(function (n) {
            if (/espera la verificaci[oó]n del cliente/i.test(n.txt) && !/hijo/i.test(n.txt) && n.t >= ab && (!t || n.t < t)) t = n.t;
          });
          var vt = vencHoy ? (vencHoy[vl(r, 'sys_id')] || vencHoy[vl(r, 'parent')] || null) : null;
          return {wot: dv(r, 'number'), wo: woDe(r), proyecto: proyecto(r), prio: vl(r, 'priority'), ci: dv(r, 'cmdb_ci'), abierto: ab || null, resuelto: t, sinHora: !t && aceptado(r),
                  vencido: vencHoy ? !!vt : null, vence: vt, _sid: vl(r, 'sys_id'), _lle: utc(vl(r, 'work_start')) || null};
        }).filter(function (c) { return !c.sinHora; });
      if (resu.length) conTrabajo(resu).then(function (resu) {
        var firmaR = resu.map(function (c) { return c.wot + (c.resuelto ? '' : '?') + (c.vencido ? 'v' : '') + (c.trabajo !== null ? 't' : ''); }).sort().join(',');
        if (firmaR !== GM_getValue('resueltos_mandados', '')) {
          sbRpc('tab_resueltos_guardar', {p_casos: resu}).then(function () { GM_setValue('resueltos_mandados', firmaR); }).catch(function () {});
        }
      });
      return sbRpc('bot_casos_abiertos', {p_pc: pcId(), p_casos: lista});
    }).catch(function (e) { soltar(); console.log('[Mobisond] casos abiertos (QGIS): ' + (e && e.message)); });   // si la tabla no existe, no pasa nada
  }

  // ---- 💬 ESCRIBIERON EN UN CASO PAUSADO: si en un caso pausado por alguno de estos motivos escribe alguien que no es de
  // Mobisond (ATC, NOC, cliente), avisa al grupo. Espera 10 min: si en ese rato alguien de Mobisond escribió en el caso,
  // no avisa. Mira cada 2 min las notas de entre 10 y 40 min de antigüedad y cada mensaje sale una sola vez (Supabase decide
  // entre las PCs). Para sumar motivos: agregarlos a esta lista.
  var MOTIVOS_MSG_PAUSA = /nodo\/falla red del cliente|trabajo en conjunto/i, ESPERA_MSG_MIN = 10;
  function avisarMensajesPausa(casos) {
    var ps = casos.filter(function (r) { return pausado(r) && MOTIVOS_MSG_PAUSA.test(dv(r, 'u_pause_reason')) && vl(r, 'parent'); });
    if (!ps.length) return;
    var padres = ps.map(function (r) { return vl(r, 'parent'); });
    api('wm_order', 'sys_idIN' + padres.join(','), 'sys_id,work_notes,comments').then(function (wos) {
      var notas = {};
      wos.forEach(function (w) {
        var ns = notasDelTexto(dv(w, 'work_notes')).map(function (n) { n.tipo = 'nota de trabajo'; return n; })
          .concat(notasDelTexto(dv(w, 'comments')).map(function (n) { n.tipo = 'comentario adicional'; return n; }));
        notas[vl(w, 'sys_id')] = ns;
      });
      var ahora = Date.now();
      ps.forEach(function (r) {
        var ns = notas[vl(r, 'parent')] || [];
        var ajenas = ns.filter(function (n) {
          return n.t && ahora - n.t >= ESPERA_MSG_MIN * 60000 && ahora - n.t < (ESPERA_MSG_MIN + 30) * 60000 &&
                 n.quien && !esNuestro(n.quien) &&
                 !/system|sistema|admin|integra/i.test(n.quien) && !/espera la verificaci|caso hijo/i.test(n.txt || '');
        });
        // si alguien de Mobisond escribió después del mensaje, ya lo vieron: no se avisa
        ajenas = ajenas.filter(function (n) { return !ns.some(function (x) { return x.t && x.t >= n.t && esNuestro(x.quien); }); });
        if (!ajenas.length) return;
        var nuestra = ns.filter(function (n) { return n.t && esNuestro(n.quien); }).sort(function (a, b) { return b.t - a.t; })[0];
        // desde cuándo está pausado por ese motivo (historial de cambios; si no hay permiso, no se muestra)
        api('sys_audit', 'fieldname=u_pause_reason^documentkey=' + vl(r, 'sys_id') + '^ORDERBYDESCsys_created_on', 'newvalue,sys_created_on')
          .then(function (as) { var a = as.filter(function (x) { return MOTIVOS_MSG_PAUSA.test(dv(x, 'newvalue') + ' ' + vl(x, 'newvalue')); })[0]; return a ? utc(vl(a, 'sys_created_on')) : null; },
                function () { return null; })
          .then(function (desde) {
            ajenas.forEach(function (n) {
              var prio = dv(r, 'priority'), pr = proyecto(r);
              var txt = (n.txt || '').slice(0, 400) + ((n.txt || '').length > 400 ? '…' : '');
              var html = '💬 <b>Escribieron en un caso pausado</b>' +
                (prio || pr ? '\n\n' + (prio ? colorPrio(prio) + ' <b>' + esc(prio) + '</b>' : '') + (prio && pr ? '  ·  ' : '') +
                  (pr === 'GPON' ? '🟣 <b>GPON</b>' : pr === 'Lineales' ? '🔵 <b>Lineales</b>' : '') : '') +
                '\n\n<b>' + esc(woDe(r)) + '</b>' + (dv(r, 'cmdb_ci') ? '\n' + esc(dv(r, 'cmdb_ci')) : '') +
                '\n⏸️ Pausado por <b>' + esc(dv(r, 'u_pause_reason')) + '</b>' + (desde ? ' hace ' + duracion((ahora - desde) / 60000) : '') +
                '\n👷 ' + esc(dv(r, 'assigned_to') || 'sin asignar') +
                '\n\n✍️ <b>' + esc(n.quien) + '</b> escribió a las ' + hhmm(n.t) + ':' +
                '\n<blockquote>' + esc(txt || '(sin texto)') + '</blockquote>' +
                (nuestra ? '\n<i>Última nota nuestra: hace ' + duracion((ahora - nuestra.t) / 60000) + ' · ' + esc(nuestra.quien) + '</i>' : '') +
                '\n\n🔗 <a href="' + esc(linkCaso(r)) + '">Abrir en ServiceNow</a>';
              unaVezAlGrupo('pmsg:' + vl(r, 'parent') + ':' + n.t + ':' + huella(normNom(n.quien)), html);
            });
          });
      });
    }, function (e) { console.log('[Mobisond] mensajes en pausados: ' + (e && e.message)); });
  }

  // ---- 📌 BANDEJA FIJADA: un mensaje fijado arriba del grupo con Lineales y GPON (total y sin atender) y el detalle por
  // estado. El bot lo edita en silencio cuando cambian los números (y cada 10 min para la hora). Si no hay mensaje fijado
  // del bot, lo crea y lo fija. Todos los días a las 7 lo manda de nuevo y borra el viejo. Para fijar, el bot tiene que ser administrador del grupo.
  // ---- 🌦️ clima para el mensaje fijado (Open-Meteo, gratis y sin clave): emoji + temperatura de CABA, se refresca cada 15 min
  function climaFijado() {
    var c = GM_getValue('clima', null), ahora = Date.now();
    if ((!c || ahora - c.t > 15 * 60000) && !climaFijado.pidiendo) {
      climaFijado.pidiendo = true;
      GM_xmlhttpRequest({method: 'GET', timeout: 10000,
        url: 'https://api.open-meteo.com/v1/forecast?latitude=-34.61&longitude=-58.44&current=temperature_2m,weather_code,is_day&timezone=America%2FArgentina%2FBuenos_Aires',
        onload: function (r) {
          climaFijado.pidiendo = false;
          try {
            var j = JSON.parse(r.responseText).current, w = j.weather_code, dia = j.is_day === 1;
            var e = w === 0 ? (dia ? '☀️' : '🌙') : w <= 2 ? (dia ? '🌤️' : '☁️') : w === 3 ? '☁️' : w === 45 || w === 48 ? '🌫️' :
                    w >= 95 ? '⛈️' : (w >= 51 && w <= 57) ? '🌦️' : (w >= 61 && w <= 67) || (w >= 80 && w <= 82) ? '🌧️' : (w >= 71 && w <= 77) || w === 85 || w === 86 ? '🌨️' : '🌡️';
            GM_setValue('clima', {t: Date.now(), txt: e + ' ' + Math.round(j.temperature_2m) + '°'});
          } catch (x) { botLog('clima: ' + x.message); }
        },
        onerror: function () { climaFijado.pidiendo = false; }, ontimeout: function () { climaFijado.pidiendo = false; }});
    }
    return c && ahora - c.t < 2 * 3600000 ? c.txt : '';     // si hace más de 2 h que no se pudo leer, no se muestra
  }
  function textoFijado(todos, prox) {
    var res = [], det = [];
    ['Lineales', 'GPON'].forEach(function (pr) {
      var cs = todos.filter(function (r) { return proyecto(r) === pr; });
      var c = {sin: 0, curso: 0, camino: 0, pausa: 0, verif: 0, acep: 0};
      cs.forEach(function (r) {
        var motivo = dv(r, 'u_pause_reason');
        if (enCamino(r)) c.camino++;
        else if (!enCurso(r)) c.sin++;
        else if (aceptado(r)) c.acep++;
        else if (pausado(r) && /verificaci/i.test(motivo)) c.verif++;
        else if (pausado(r)) c.pausa++;
        else c.curso++;
      });
      var ico = pr === 'GPON' ? '🟣' : '🔵';
      res.push(ico + ' <b>' + pr + ' ' + cs.length + '</b> · ' + (!cs.length ? '😴' : c.sin ? '⏳ ' + c.sin : '✅'));   // corto: entra en la barrita del celular
      det.push('');
      if (!cs.length) { det.push(ico + ' <b>' + pr + '</b> — sin casos abiertos'); return; }
      det.push(ico + ' <b>' + pr + '</b> — ' + cs.length + (cs.length === 1 ? ' abierto' : ' abiertos'));
      [['sin', '⏳ Sin atender'], ['camino', '🚗 Aceptados / en camino'], ['curso', '▶️ En curso'], ['pausa', '⏸️ Pausados'],
       ['verif', '🔍 En verificación'], ['acep', '✅ Aceptados por el cliente']].forEach(function (x) {
        if (c[x[0]]) det.push('   ' + x[1] + ': ' + (x[0] === 'sin' ? '<b>' + c[x[0]] + '</b>' : c[x[0]]));
      });
    });
    // la línea corta y después un "relleno" invisible (caracteres en blanco): en la barrita del grupo solo entra la línea
    // corta; el detalle queda más abajo, en el mensaje abierto
    var cl = climaFijado();
    return {clave: cl + '|' + res.concat(det).join('\n'), html: (cl ? cl + '  │  ' : '') + res.join('  │  ') + '\n' + new Array(121).join('\u2800') + '\n' + det.join('\n') +
      '\n\n<i>🔄 Actualizado ' + hhmm(Date.now()) + ' · detalle: /bandeja</i>'};
  }
  function actualizarFijado(todos) {
    var chat = GM_getValue('tg_chat'); if (!chat) return;
    var previo = textoFijado(todos, null), ahora = Date.now();
    if (previo.clave === GM_getValue('fijado_clave', '') && ahora - GM_getValue('fijado_t', 0) < 10 * 60000) return;
    if (actualizarFijado.ocupado) return;
    actualizarFijado.ocupado = true;
    var porId = {}; todos.forEach(function (r) { porId[vl(r, 'sys_id')] = r; if (vl(r, 'parent')) porId[vl(r, 'parent')] = r; });
    var ids = Object.keys(porId);
    Promise.resolve([])   // sin consulta de SLA: el mensaje fijado no lo muestra
      .then(function (slas) {
        var prox = null;
        slas.forEach(function (s) {
          if (!/neto/i.test(dv(s, 'sla')) || /paus|cancel/i.test(vl(s, 'stage') + ' ' + dv(s, 'stage'))) return;
          var t = utc(vl(s, 'planned_end_time')), r = porId[vl(s, 'task')];
          if (r && t > ahora && (!prox || t < prox.t)) prox = {t: t, wo: woDe(r)};
        });
        var f = textoFijado(todos, prox);
        var listo = function () { actualizarFijado.ocupado = false; GM_setValue('fijado_clave', f.clave); GM_setValue('fijado_t', Date.now()); };
        var fallo = function (e) { actualizarFijado.ocupado = false; botLog('mensaje fijado: ' + e); };
        var crear = function (viejo) {          // viejo: el fijado anterior, que se saca y se borra después de fijar el nuevo
          tg('sendMessage', {chat_id: chat, text: f.html, parse_mode: 'HTML', disable_notification: true, disable_web_page_preview: true}, function (m) {
            tg('pinChatMessage', {chat_id: chat, message_id: m.message_id, disable_notification: true}, function () {
              listo();
              if (viejo) tg('unpinChatMessage', {chat_id: chat, message_id: viejo}, function () {
                tg('deleteMessage', {chat_id: chat, message_id: viejo}, function () {}, function (e) { botLog('fijado viejo: no lo pude borrar (' + e + ')'); });
              }, function (e) { botLog('fijado viejo: no lo pude desfijar (' + e + ')'); });
            }, function (e) { fallo('no lo pude fijar (' + e + '): ¿el bot es administrador?'); });
          }, fallo);
        };
        tg('getChat', {chat_id: chat}, function (c) {
          var pm = c.pinned_message;
          var siete = new Date(); siete.setHours(7, 0, 0, 0);
          if (pm && pm.from && pm.from.is_bot && /^🔵 Lineales/.test(pm.text || '') &&
              ahora >= siete.getTime() && pm.date * 1000 < siete.getTime()) {
            // 📌 todos los días a las 7 se manda un fijado nuevo (abajo de todo) y se borra el anterior: así, al tocar el
            // fijado, no te lleva a un mensaje de hace días. Una sola PC lo hace.
            sbRpc('bot_reclamar', {p_aviso: 'fijado:' + siete.getFullYear() + '-' + (siete.getMonth() + 1) + '-' + siete.getDate(), p_pc: pcId()}).then(function (gano) {
              if (gano === false) { actualizarFijado.ocupado = false; return; }   // lo está renovando otra PC
              crear(pm.message_id);
            }, function () { crear(pm.message_id); });
          } else if (pm && pm.from && pm.from.is_bot && /^🔵 Lineales/.test(pm.text || '')) {
            tg('editMessageText', {chat_id: chat, message_id: pm.message_id, text: f.html, parse_mode: 'HTML', disable_web_page_preview: true}, listo,
               function (e) { if (/not modified/i.test(e)) listo(); else if (/not found|can't be edited|message to edit/i.test(e)) crear(); else fallo(e); });
          } else crear(null);
        }, fallo);
      });
  }

  function controles() {

    if (!hayGrupo() || !soyLider()) return;
    var ahora = Date.now();
    if (ahora - GM_getValue('ult_control', 0) < CADA_MS) return;      // la pestaña se recarga cada 30 s: se controla cada 2 min
    // PC que vuelve después de más de 10 min sin controlar (apagada, sin sesión): esta vuelta solo anota, no avisa
    // cambios de prioridad / aceptados / no aceptados viejos
    var ausente = ahora - GM_getValue('ult_control', 0) > 10 * 60000;
    GM_setValue('ult_control', ahora);
    var q = 'active=true^assignment_group.nameSTARTSWITH' + GRUPOS.lineales + '^ORassignment_group.nameSTARTSWITH' + GRUPOS.gpon;
    var campos = 'sys_id,number,parent,state,substate,u_pause_reason,priority,assignment_group,assigned_to,assigned_to.user_name,cmdb_ci,short_description,work_start,opened_at';
    var ll = camposLatLon();
    if (ll && ll.tabla === 'wm_task' && ll.campos.length) campos += ',' + ll.campos.join(',');
    api('wm_task', q, campos).then(function (casos) {
      if (casos.length) averiguarLatLon(casos[0]);
      subirBandeja(casos);
      // CAMBIO DE PRIORIDAD (todos los abiertos, también los que todavía no están en curso). La primera vez solo se anotan.
      var prios = GM_getValue('prio_vistos', {}), prioIni = GM_getValue('prio_iniciado', false), priosNuevo = {};
      casos.forEach(function (r) {
        var id = vl(r, 'sys_id'), p = vl(r, 'priority'), txt = dv(r, 'priority');
        priosNuevo[id] = {v: p, t: txt};
        var antes = prios[id];
        if (prioIni && !ausente && antes && antes.v && p && antes.v !== p) {
          var sube = +p < +antes.v;
          unaVezAlGrupo('prio:' + id + ':' + antes.v + '>' + p,
            '🔀 <b>Cambió la prioridad</b> ' + (sube ? '⬆️' : '⬇️') + '\n\n' +
            colorPrio(antes.t || antes.v) + ' ' + esc(antes.t || antes.v) + ' → ' + colorPrio(txt || p) + ' ' + esc(txt || p) +
            (/^1/.test(txt || p) ? ' 🔥' : '') + cuerpo(r));
        }
      });
      GM_setValue('prio_vistos', priosNuevo);
      GM_setValue('prio_iniciado', true);
      var todos = casos;                 // los avisos de SLA miran todos los abiertos, no solo los "en curso"
      avisarMensajesPausa(todos);
      actualizarFijado(todos);
      casos = casos.filter(enCurso);
      // pausas y entrada a "en curso" vistas desde esta PC (para empezar a contar los 25 min desde que se retoma)
      var visto = GM_getValue('ctl_visto', {}), nuevoVisto = {};
      var enVerif = function (r) { return /verificaci/i.test(dv(r, 'u_pause_reason')) && pausado(r); };
      casos.forEach(function (r) {
        var id = vl(r, 'sys_id'), antes = visto[id], v = antes ? {desde: antes.desde, pausa: antes.pausa, verif: antes.verif} : {desde: ahora, pausa: 0};
        if (pausado(r)) v.pausa = ahora;
        // NO ACEPTADO: estaba en Verificación del cliente y ahora volvió a trabajo (sin pausa) o dice "No aceptado"
        var noAcept = /no acept/i.test(dv(r, 'u_pause_reason'));
        if (!ausente && ((antes && antes.verif && !enVerif(r) && !aceptado(r) && (!pausado(r) || noAcept)) || (noAcept && antes && !antes.noAcept))) {
          unaVezAlGrupo('rech:' + id + ':' + Math.floor(ahora / 1800000),
            '❌ <b>El cliente no aceptó el caso</b>\n\n<i>Vuelve a estar en curso</i>' + cuerpo(r, '👷 ' + esc(dv(r, 'assigned_to') || 'sin asignar')));
        }
        v.verif = enVerif(r); v.noAcept = noAcept;
        nuevoVisto[id] = v;
      });
      GM_setValue('ctl_visto', nuevoVisto);

      // 0) casos que pasaron a "Aceptado por el cliente" (Lineales y GPON). La primera vez solo se anotan los que ya estaban.
      var acept = GM_getValue('acept_vistos', {}), primeraVez = !GM_getValue('acept_iniciado', false) || ausente, aceptNuevo = {};
      casos.filter(aceptado).forEach(function (r) {
        var id = vl(r, 'sys_id');
        aceptNuevo[id] = acept[id] || ahora;
        if (!acept[id] && !primeraVez) {
          unaVezAlGrupo('acept:' + id, '✅ <b>¡Caso aceptado por el cliente!</b> 🎉' + cuerpo(r, '👷 ' + esc(dv(r, 'assigned_to') || 'sin asignar')));
        }
      });
      GM_setValue('acept_vistos', aceptNuevo);
      GM_setValue('acept_iniciado', true);

      // 1) sin notas de trabajo: P1 y P2 de Lineales y GPON, sin pausa ni aceptados
      var p12 = function (r) { return /^[12]$/.test(vl(r, 'priority')) || /^[12]\b/.test(dv(r, 'priority')); };
      var lin = casos.filter(function (r) {
        return (proyecto(r) === 'Lineales' || proyecto(r) === 'GPON') && p12(r) && !pausado(r) && !aceptado(r);   // solo P1 y P2
      });
      if (lin.length) ultimasNotas(lin).then(function (notas) {
        lin.forEach(function (r) {
          var id = vl(r, 'sys_id'), v = nuevoVisto[id];
          var nota = notas[id] || {t: 0, quien: ''};
          var base = Math.max(nota.t, utc(vl(r, 'work_start')), v.pausa || 0, nota.t || utc(vl(r, 'work_start')) ? 0 : v.desde);
          var min = (ahora - base) / 60000;
          if (min >= SILENCIO_MIN && min < SILENCIO_MIN + 20) {     // recién cruzó los 25 min (no avisa de golpe los viejos)
            // la hora de la última nota puede venir con unos segundos de diferencia según de dónde se lea: va redondeada al minuto
            // (si no, el mismo aviso salía dos veces: "25 min" y "27 min"). Además, esta PC no repite el aviso del mismo caso en 30 min.
            var refNota = Math.round((nota.t || utc(vl(r, 'work_start')) || 0) / 60000);
            var yaAvisados = GM_getValue('nota_avisados', {});
            if (yaAvisados[id] && ahora - yaAvisados[id].t < 30 * 60000 && Math.abs(yaAvisados[id].ref - refNota) <= 2) return;
            yaAvisados[id] = {t: ahora, ref: refNota};
            Object.keys(yaAvisados).forEach(function (k) { if (ahora - yaAvisados[k].t > 3 * 3600000) delete yaAvisados[k]; });
            GM_setValue('nota_avisados', yaAvisados);
            // la clave tiene que ser IGUAL en todas las PCs (así Supabase deja salir el aviso una sola vez): solo el caso y la
            // hora de la última nota. Antes llevaba también la última pausa que vio CADA PC, y con 3 PCs salía 3 veces.
            var claveNota = 'nota:' + id + ':' + refNota;
            unaVezAlGrupo(claveNota, '⏱️ <b>' + Math.floor(min) + ' min sin notas de Mobisond</b>' +
                          cuerpo(r, '📝 ' + (nota.t ? 'Última: ' + esc(nota.quien || 'sin nombre') + (nota.foto ? ' (foto)' : '') + ' · ' + hhmm(nota.t) : 'Todavía sin notas')));
          }
        });
      }, function (e) { botLog('25 min: no avisé, ' + e.message + ' (reintento en la próxima vuelta)'); });

      // 2) SLA neto a 1 hora de vencer y vencido (Lineales y GPON): cualquier estado del caso, solo P1 a P3, solo con el SLA corriendo
      var p123 = function (r) { return /^[123]$/.test(vl(r, 'priority')) || /^[123]\b/.test(dv(r, 'priority')); };
      var porId = {};
      todos.filter(p123).forEach(function (r) { porId[vl(r, 'sys_id')] = r; if (vl(r, 'parent')) porId[vl(r, 'parent')] = r; });
      if (!Object.keys(porId).length) return;
      api('task_sla', 'active=true^taskIN' + Object.keys(porId).join(','), 'sys_id,task,sla,stage,has_breached,planned_end_time,original_breach_time')
        .then(function (slas) {
          slas.forEach(function (s) {
            if (!/neto/i.test(dv(s, 'sla'))) return;                         // solo el SLA NETO
            var r = porId[vl(s, 'task')]; if (!r) return;
            if (/paus/i.test(vl(s, 'stage') + dv(s, 'stage'))) return;       // SLA pausado: no avisa
            // se venció: aviso una vez (solo si se venció hace menos de 30 min, para no avisar de golpe los viejos)
            if (vl(s, 'has_breached') === 'true') {
              var cuando = utc(vl(s, 'original_breach_time') || vl(s, 'planned_end_time'));
              if (cuando && ahora - cuando < 30 * 60000) {
                unaVezAlGrupo('venc:' + vl(s, 'sys_id'), '🔴 <b>SLA neto vencido</b> · ' + hhmm(cuando) + cuerpo(r));
              }
              return;
            }
            var vence = utc(vl(s, 'planned_end_time')), falta = (vence - ahora) / 60000;
            if (falta > 0 && falta <= SLA_MIN) {
              unaVezAlGrupo('sla:' + vl(s, 'sys_id'), '⚠️ <b>SLA neto vence en ' + Math.round(falta) + ' min</b> · ' + hhmm(vence) + cuerpo(r));
            }
          });
        }, function () {});
    }, function (e) { console.log('[Mobisond] controles: ' + e.message); });
  }

  // ---------------------------------------------------------------- comandos del grupo (/bandeja)
  // La pestaña que atiende en cada PC toma los pedidos cada 5 s (de Supabase, o de Telegram si no hay Supabase).
  // Si varias PCs están prendidas, cada pedido lo contesta una sola.
  function woDe(r) { return dv(r, 'parent') || dv(r, 'number').replace(/^WOT/i, 'WO'); }
  // "/bandeja gpon" o "/bandeja lineales" (también tl / lin): solo ese proyecto. Sin nada: los dos.
  function filtroBandeja(texto) {
    var a = String(texto || '').toLowerCase().split(/\s+/).slice(1).join(' ');
    return /gpon/.test(a) ? 'GPON' : /lin|^tl\b|\btl\b/.test(a) ? 'Lineales' : '';
  }
  // cliente y zona de Lineales (y zona de GPON): salen del Service offering (TSO_C_TL_<cliente>_<zona>_BA / TSO_C_G10_<zona>_BA)
  var CLI_NOMBRE = {CL: 'Claro', CLR: 'Claro', EDNR: 'Edenor', EDN: 'Edenor', MUNI: 'Municipal', TP: 'Telecom', MVS: 'Movistar', MV: 'Movistar'};
  var ZONAS = {BRAG: 'Bragado', CAPA: 'Campana', CHIV: 'Chivilcoy', ESCO: 'Escobar', HURG: 'Hurlingham', ITUZ: 'Ituzaingó',
    JOCP: 'José C. Paz', JUNI: 'Junín', LAMA: 'La Matanza', LINC: 'Lincoln', LOBO: 'Lobos', MAAR: 'Malvinas Argentinas',
    MERL: 'Merlo', MORE: 'Moreno', MORO: 'Morón', PILR: 'Pilar', PROV: 'Provincia', SFER: 'San Fernando', SISI: 'San Isidro',
    SMAR: 'San Martín', SMIG: 'San Miguel', TEFE: 'Tres de Febrero', TIGE: 'Tigre', VILO: 'Vicente López'};   // = planilla de casos (AE:AF)
  function cliZona(r) {
    var so = dv(r, 'service_offering').trim().toUpperCase(), out = [];
    var c = /^TSO_C_TL_([A-Z0-9]+)_/.exec(so), z = /_([A-Z0-9]+)_BA\b/.exec(so);
    if (c) out.push(CLI_NOMBRE[c[1]] || c[1]);
    if (z) out.push(ZONAS[z[1]] || z[1]);
    return out.join(' · ');
  }
  function haceCorto(ms) {
    var m = Math.max(0, Math.round(ms / 60000));
    return m < 60 ? m + ' min' : m < 1440 ? Math.round(m / 60) + ' h' : Math.round(m / 1440) + (Math.round(m / 1440) === 1 ? ' día' : ' días');
  }
  function enTxt(ms) {                               // 25 min · 3 h 40 min
    var m = Math.round(Math.abs(ms) / 60000), h = Math.floor(m / 60);
    return h ? h + ' h' + (m % 60 ? ' ' + (m % 60) + ' min' : '') : m + ' min';
  }
  function textoBandeja(solo) {
    var q = 'active=true^assignment_group.nameSTARTSWITH' + GRUPOS.lineales + '^ORassignment_group.nameSTARTSWITH' + GRUPOS.gpon;
    var campos = 'sys_id,number,parent,state,substate,u_pause_reason,assignment_group,assigned_to,cmdb_ci,priority,service_offering,sys_updated_on';
    return api('wm_task', q, campos).then(function (casos) {
      // SLA neto de cada caso (una sola consulta): cuándo vence o cuándo venció
      var porId = {};
      casos.forEach(function (r) { porId[vl(r, 'sys_id')] = r; if (vl(r, 'parent')) porId[vl(r, 'parent')] = r; });
      var ids = Object.keys(porId);
      var slas = ids.length ? api('task_sla', 'active=true^taskIN' + ids.join(','), 'task,sla,stage,has_breached,planned_end_time,original_breach_time')
        .catch(function () { return []; }) : Promise.resolve([]);
      // "últ. mov." = última actualización de la WO (el padre), que incluye sus notas
      var padres = casos.map(function (r) { return vl(r, 'parent'); }).filter(Boolean);
      var movPadre = padres.length ? api('wm_order', 'sys_idIN' + padres.join(','), 'sys_id,sys_updated_on').catch(function () { return []; }) : Promise.resolve([]);
      return Promise.all([slas, movPadre]).then(function (res) {
        var ss = res[0], mp = {};
        res[1].forEach(function (w) { mp[vl(w, 'sys_id')] = utc(vl(w, 'sys_updated_on')); });
        casos.forEach(function (r) { r._mov = mp[vl(r, 'parent')] || utc(vl(r, 'sys_updated_on')); });   // siempre la WO
        var sla = {};                                // sys_id del caso -> {t, vencido}
        ss.forEach(function (s) {
          if (!/neto/i.test(dv(s, 'sla')) || /paus|cancel/i.test(vl(s, 'stage') + dv(s, 'stage'))) return;
          var r = porId[vl(s, 'task')]; if (!r) return;
          var v = vl(s, 'has_breached') === 'true', t = utc(v ? (vl(s, 'original_breach_time') || vl(s, 'planned_end_time')) : vl(s, 'planned_end_time'));
          if (t) sla[vl(r, 'sys_id')] = {t: t, vencido: v};
        });
        return armarBandeja(casos, sla, solo);
      });
    });
  }
  function armarBandeja(casos, sla, solo) {
    var ahora = Date.now();
    var out = ['📋 <b>Bandeja' + (solo ? ' ' + solo : '') + '</b> · ' + hhmm(ahora)];
    (solo ? [solo] : ['Lineales', 'GPON']).forEach(function (pr) {
      var cs = casos.filter(function (r) { return proyecto(r) === pr; });
      var curso = [], verif = [], pausa = [], sin = [], acep = [], camino = [];
      cs.forEach(function (r) {
        var motivo = dv(r, 'u_pause_reason').trim();
        if (enCamino(r)) camino.push(r);
        else if (!enCurso(r)) sin.push(r);
        else if (aceptado(r)) acep.push(r);
        else if (pausado(r) && /verificaci/i.test(motivo)) verif.push(r);
        else if (pausado(r)) pausa.push(r);
        else curso.push(r);
      });
      // cada caso: WO (y técnico) · último movimiento / CI / cliente · zona / vencimiento o motivo
      var fila = function (r, conTecnico, conSla, motivo) {
        var mov = r._mov || utc(vl(r, 'sys_updated_on'));
        var t = colorPrio(dv(r, 'priority') || vl(r, 'priority')) + ' <b>' + esc(woDe(r)) + '</b>' +
                (conTecnico ? ' · ' + esc(dv(r, 'assigned_to') || 'sin asignar') : '') +
                (mov ? ' · últ. mov. hace ' + haceCorto(ahora - mov) : '');
        t += '\n      ' + esc(dv(r, 'cmdb_ci') || 'sin CI');
        var cz = cliZona(r); if (cz) t += '\n      ' + esc(cz);
        var s = conSla && sla[vl(r, 'sys_id')];
        if (s) {
          var falta = s.t - ahora;
          if (s.vencido || falta <= 0) t += '\n      🔴 <b>venció ' + hhmm(s.t) + ' (hace ' + enTxt(falta) + ')</b>';
          else if (falta <= 30 * 60000) t += '\n      ⚠️ <b>vence ' + hhmm(s.t) + ' (en ' + enTxt(falta) + ')</b>';
          else t += '\n      ⏱ vence ' + hhmm(s.t) + ' (en ' + enTxt(falta) + ')';
        }
        if (motivo && dv(r, 'u_pause_reason')) t += '\n      <i>' + esc(dv(r, 'u_pause_reason')) + '</i>';
        return t;
      };
      var pn = function (r) { return parseInt(vl(r, 'priority') || dv(r, 'priority'), 10) || 9; };   // los más urgentes arriba
      var grupo = function (titulo, lista, conTecnico, conSla, motivo) {
        if (!lista.length) return;
        out.push('', '', '<b>' + titulo + ' (' + lista.length + ')</b>');
        lista.slice().sort(function (a, b) { return pn(a) - pn(b); }).forEach(function (r) { out.push('', fila(r, conTecnico, conSla, motivo)); });
      };
      if (pr === 'GPON' && !solo) out.push('', '━━━━━━━━━━━━━━━━━━━━');      // separador entre Lineales y GPON
      var ico = pr === 'Lineales' ? '🔧' : '📡';
      out.push('', ico + ' <b>' + pr + ' · ' + cs.length + (cs.length === 1 ? ' abierto' : ' abiertos') + '</b>' + (cs.length ? '' : ' 😴'));
      if (!cs.length) return;
      var cont = ['⏳ ' + sin.length + (sin.length ? '' : ' ✅')];
      [['▶️', curso], ['🚗', camino], ['⏸️', pausa], ['🔍', verif], ['✅', acep]].forEach(function (x) { if (x[1].length) cont.push(x[0] + ' ' + x[1].length); });
      out.push(cont.join('   '));
      grupo('⏳ Sin atender', sin, false, true, false);                 // lo que hay que resolver ya, arriba
      grupo('▶️ En curso', curso, true, true, false);
      grupo('🚗 Aceptados / En camino', camino, true, true, false);
      grupo('⏸️ Pausados', pausa, false, false, true);
      grupo('🔍 Verificación del cliente', verif, false, false, false);
      grupo('✅ Aceptados por el cliente', acep, false, false, false);
    });
    return out.join('\n');
  }
  // ---------------------------------------------------------------- /seguir: notas de afuera de Mobisond en una WO
  // "/seguir WO0097674" prende o apaga el seguimiento; "/seguir" solo muestra los seguidos. La lista vive en Supabase
  // (bot_seguidos), así sigue aunque cambie la PC que atiende. La PC que atiende el bot mira las WO cada 2 min y manda
  // cada nota nueva escrita por alguien que no es de Mobisond (ni comentario automático). Si la WO se cierra, deja de seguirla.
  var AUTOMATICA = /^(en pausa por|se espera la verificaci|reanudad|estado cambiado|state changed|caso (pausado|reanudado))/i;
  function ciDeWo(woId) {                            // CI, cliente y zona (de la WOT de esa WO)
    return api('wm_task', 'parent=' + woId, 'cmdb_ci,service_offering').then(function (ts) {
      var t = ts[0]; if (!t) return '';
      var cz = cliZona(t);
      return '\n      ' + esc(dv(t, 'cmdb_ci') || 'sin CI') + (cz ? '\n      ' + esc(cz) : '');
    }).catch(function () { return ''; });
  }
  function seguirCmd(p, listo) {
    var contestar = function (t) { unaVezAlGrupo('cmd:' + p.id, t, p.msg, p.chat, function (ok) { listo(ok ? 'contestado' : 'no se pudo contestar'); }); };
    var m = /\bWO\s*0*(\d{5,})/i.exec(p.texto || '');
    if (!m) {                                        // /seguir solo: la lista
      sbRpc('bot_seguidos', {}).then(function (fs) {
        fs = fs || [];
        if (!fs.length) return contestar('👀 <b>No estoy siguiendo ninguna WO</b>\n\nPara seguir una: /seguir WO0097674');
        var out = ['👀 <b>Seguidos (' + fs.length + ')</b>'];
        fs.forEach(function (f) {
          var d = new Date(f.desde), hoy = new Date();
          var desde = d.toDateString() === hoy.toDateString() ? hhmm(+d)
            : d.toDateString() === new Date(hoy - 864e5).toDateString() ? 'ayer ' + hhmm(+d) : ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2) + ' ' + hhmm(+d);
          out.push('', '<b>' + esc(f.wo) + '</b> · desde ' + desde,
                   '      ' + (f.ult_externa ? 'últ. nota externa hace ' + haceCorto(Date.now() - new Date(f.ult_externa)) : 'sin notas nuevas'));
        });
        out.push('', 'Para dejar de seguir uno: /seguir WO…');
        contestar(out.join('\n'));
      }, function (e) { contestar('No pude leer los seguidos (' + esc(e.message) + ').'); });
      return;
    }
    var wo = 'WO' + ('0000000' + m[1]).slice(-7);
    api('wm_order', 'number=' + wo, 'sys_id,number,active').then(function (ws) {
      var w = ws[0];
      if (!w) return contestar('No encontré la ' + esc(wo) + ' en ServiceNow.');
      return sbRpc('bot_seguir', {p_wo: wo, p_wo_id: vl(w, 'sys_id'), p_chat: String(p.chat || GM_getValue('tg_chat'))}).then(function (est) {
        if (est === 'off') return contestar('🙈 Dejé de seguir <b>' + esc(wo) + '</b>');
        return ciDeWo(vl(w, 'sys_id')).then(function (ci) {
          contestar('👀 <b>Siguiendo ' + esc(wo) + '</b>\n' + ci + '\n\nTe aviso acá cuando alguien que no es de Mobisond escriba una nota.\n\n' +
                    'Para dejar de seguirlo: /seguir ' + esc(wo));
        });
      });
    }).catch(function (e) { contestar('No pude seguir la ' + esc(wo) + ' (' + esc(e.message) + ').'); });
  }
  var ultSeguir = 0;
  function seguimiento() {
    if (Date.now() - ultSeguir < 2 * 60000) return;
    ultSeguir = Date.now();
    sbRpc('bot_seguidos', {}).then(function (fs) {
      fs = fs || [];
      if (!fs.length) return;
      var porId = {}; fs.forEach(function (f) { porId[f.wo_id] = f; });
      return api('wm_order', 'sys_idIN' + Object.keys(porId).join(','), 'sys_id,number,active,state,work_notes,comments').then(function (ws) {
        ws.forEach(function (w) {
          var f = porId[vl(w, 'sys_id')]; if (!f) return;
          if (vl(w, 'active') === 'false') {             // se cerró: deja de seguirla
            sbRpc('bot_seguido_listo', {p_wo: f.wo}).then(function () {
              unaVezAlGrupo('seg-fin:' + f.wo, '✅ <b>' + esc(f.wo) + ' se cerró</b>\n\nDejé de seguirla.', null, f.chat);
            }).catch(function () {});
            return;
          }
          var visto = new Date(f.visto).getTime(), max = visto, ultExt = f.ult_externa ? new Date(f.ult_externa).getTime() : 0, vistas = {};
          var nuevas = notasDelTexto(dv(w, 'work_notes') + '\n' + dv(w, 'comments')).filter(function (n) {
            if (!n.t || n.t <= visto) return false;
            if (n.t > max) max = n.t;
            var k = n.t + '|' + n.quien; if (vistas[k]) return false; vistas[k] = 1;
            return !esNuestro(n.quien) && !/^(system|sistema|admin)/i.test(n.quien) && !AUTOMATICA.test(n.txt || '');
          }).sort(function (a, b) { return a.t - b.t; });
          if (max === visto) return;
          var mandar = nuevas.length ? ciDeWo(f.wo_id) : Promise.resolve('');
          mandar.then(function (ci) {
            nuevas.forEach(function (n) {
              var txt = (n.txt || '').length > 400 ? n.txt.slice(0, 400) + '…' : (n.txt || '');
              unaVezAlGrupo('seg:' + f.wo + ':' + n.t + ':' + n.quien.slice(0, 20),
                '👀 <b>' + esc(f.wo) + ' · nota nueva</b>\n\n✍️ ' + esc(n.quien) + ' · ' + hhmm(n.t) +
                '\n<blockquote>' + esc(txt) + '</blockquote>\n' + ci, null, f.chat);
              ultExt = Math.max(ultExt, n.t);
            });
            sbRpc('bot_seguido_visto', {p_wo: f.wo, p_visto: new Date(max).toISOString(), p_ult_externa: ultExt ? new Date(ultExt).toISOString() : null}).catch(function () {});
          });
        });
      });
    }).catch(function (e) { botLog('seguir: ' + e.message); });
  }
  // registro corto de lo que hace el bot (se ve en "🔧 Revisar bot")
  function botLog(t) {
    var l = GM_getValue('tg_log', []); l.push(hhmm(Date.now()) + ' ' + t); GM_setValue('tg_log', l.slice(-8));
    console.log('[Mobisond] ' + t);
  }
  // Los comandos se anotan como pendientes ANTES de confirmarle a Telegram que se leyeron, así si la pestaña
  // se recarga (refrescador) en el medio, se contestan igual en la próxima carga.
  function atenderPendientes() {
    var pend = GM_getValue('tg_pend', []);
    if (!pend.length) return;
    var p = pend[0];
    if (Date.now() - p.cuando > 10 * 60 * 1000) { GM_setValue('tg_pend', pend.slice(1)); botLog('descarto ' + p.cmd + ' viejo'); return; }
    if (atenderPendientes.ocupado) return;
    atenderPendientes.ocupado = true;
    var latido = null;
    var listo = function (que) {
      atenderPendientes.ocupado = false;
      if (latido) clearInterval(latido);
      try { localStorage.removeItem('mobisond_ocupado'); } catch (e) {}
      GM_setValue('tg_pend', GM_getValue('tg_pend', []).filter(function (x) { return x.id !== p.id; }));
      botLog(p.cmd + ': ' + que);
      if (p.sb) sbRpc('bot_listo', {p_id: p.id}).catch(function () {});   // Supabase: avisar que ya se contestó
    };
    if (p.chat && !p.verificado) {           // privado: ¿es del grupo del equipo?
      tg('getChatMember', {chat_id: GM_getValue('tg_chat'), user_id: p.quien}, function (mb) {
        atenderPendientes.ocupado = false;
        if (/creator|administrator|member/.test(mb.status)) {
          GM_setValue('tg_pend', GM_getValue('tg_pend', []).map(function (x) { if (x.id === p.id) x.verificado = true; return x; }));
          atenderPendientes();
        } else {
          tg('sendMessage', {chat_id: p.chat, text: 'Este bot es solo para el equipo de Mobisond.'});
          listo('privado de alguien de afuera, rechazado');
        }
      }, function (e) { listo('no pude verificar al usuario: ' + e); });
      return;
    }
    // árbitro, igual que los avisos: si el pedido tarda y Chrome frena el "sigo" de esta pestaña, Supabase se lo
    // puede dar a otra PC. La primera que lo reclama lo contesta; las demás lo sueltan sin contestar.
    if (p.sb && !p.reclamado) {
      var seguir = function () {
        atenderPendientes.ocupado = false;
        GM_setValue('tg_pend', GM_getValue('tg_pend', []).map(function (x) { if (x.id === p.id) x.reclamado = true; return x; }));
        atenderPendientes();
      };
      sbRpc('bot_reclamar', {p_aviso: 'pedido:' + p.id, p_pc: pcId()}).then(function (gano) {
        if (gano === false) { listo('ya lo contesta otra PC'); return; }
        seguir();
      }, seguir);                              // Supabase no responde: se contesta igual (mejor repetido que perdido)
      return;
    }
    // pedido largo en curso: Supabase no se lo da a otra PC y el refrescador no recarga la pestaña en el medio
    try { localStorage.setItem('mobisond_ocupado', String(Date.now())); } catch (e) {}
    if (p.sb) latido = setInterval(function () { sbRpc('bot_sigo', {p_id: p.id, p_pc: pcId()}).catch(function () {}); }, 20000);
    if (p.cmd === '/rama') {
      textoRama((p.texto || '').trim().split(/\s+/).slice(1).join(' ')).then(function (t) {
        unaVezAlGrupo('cmd:' + p.id, t, p.msg, p.chat, function (ok) { listo(ok ? 'contestado' : 'no se pudo contestar'); });
      }, function (e) { unaVezAlGrupo('cmd:' + p.id, 'No pude leer la rama de ServiceNow (' + esc(e.message) + ').', p.msg, p.chat); listo('error ServiceNow ' + e.message); });
      return;
    }
    if (p.cmd === '/caso') {
      textoCaso((p.texto || '').trim().split(/\s+/)[1]).then(function (t) {
        unaVezAlGrupo('cmd:' + p.id, t, p.msg, p.chat, function (ok) { listo(ok ? 'contestado' : 'no se pudo contestar'); });
      }, function (e) { unaVezAlGrupo('cmd:' + p.id, 'No pude leer el caso de ServiceNow (' + esc(e.message) + ').', p.msg, p.chat); listo('error ServiceNow ' + e.message); });
      return;
    }
    if (p.cmd === '/semana') {
      var fs = fechaDeTexto((p.texto || '').trim().split(/\s+/).slice(1).join(' '));
      // /semana a mano = semana en curso; el automático de los lunes (pedido sin mensaje) = semana pasada
      var automatico = p.id < 0 && !p.msg;
      var hoySem = new Date(); hoySem.setHours(0, 0, 0, 0);
      var semanaTxt = fs === 'mal' ? Promise.resolve('No entendí la fecha. Usalo así: <code>/semana 13-10-2026</code>')
        : fs && fs > hoySem ? Promise.resolve('Esa fecha todavía no llegó 🙂')
        : (RESUMEN.limpiarGraf(), RESUMEN.semana(fs || (automatico ? undefined : hoySem)));
      semanaTxt.then(function (t) {
        conGraficos(p, t, function (ok) { listo(ok ? 'contestado' : 'no se pudo contestar'); });
      }, function (e) { unaVezAlGrupo('cmd:' + p.id, 'No pude armar el resumen semanal (' + esc(e.message) + ').', p.msg, p.chat); listo('error ServiceNow ' + e.message); });
      return;
    }
    if (p.cmd === '/rango') {
      // "/rango 01-11 10-11" (sin año = este año) o "/rango 25-10-2026 al 05-11-2026": resumen entre esas dos fechas
      var ms = ((p.texto || '').split(/\s+/).slice(1).join(' ').match(/\d{1,2}[\/.-]\d{1,2}(?:[\/.-]\d{2,4})?/g)) || [];
      var hoyR = new Date(); hoyR.setHours(0, 0, 0, 0);
      var r1 = ms[0] ? fechaDeTexto(ms[0]) : null, r2 = ms[1] ? fechaDeTexto(ms[1]) : null;
      var usoR = 'Usalo así: <code>/rango 01-11 10-11</code> (o con año: <code>/rango 25-10-2026 05-11-2026</code>)';
      var errR = !r1 || !r2 ? 'Faltan las dos fechas. ' + usoR : (r1 === 'mal' || r2 === 'mal') ? 'No entendí la fecha. ' + usoR : null;
      if (!errR && r1 > r2 && !/[\/.-]\d{2,4}$/.test(ms[0])) r1.setFullYear(r1.getFullYear() - 1);   // "25-12 05-01": del año pasado
      if (!errR && r1 > r2) { var tr = r1; r1 = r2; r2 = tr; }
      if (!errR && r1 > hoyR) errR = 'Esa fecha todavía no llegó 🙂';
      if (!errR && (r2 - r1) / 864e5 > 92) errR = 'El rango puede ser de hasta 3 meses.';
      var rangoTxt = errR ? Promise.resolve(errR) : (RESUMEN.limpiarGraf(), RESUMEN.rango(r1, r2 > hoyR ? hoyR : r2));
      rangoTxt.then(function (t) {
        conGraficos(p, t, function (ok) { listo(ok ? 'contestado' : 'no se pudo contestar'); });
      }, function (e) { unaVezAlGrupo('cmd:' + p.id, 'No pude armar el resumen (' + esc(e.message) + ').', p.msg, p.chat); listo('error ServiceNow ' + e.message); });
      return;
    }
    if (p.cmd === '/dia' || p.cmd === '/día') {
      // "/dia" = hoy (en curso); "/dia 15-11" = ese día. Compara con el día anterior.
      var fd = fechaDeTexto((p.texto || '').trim().split(/\s+/).slice(1).join(' '));
      var hoyD = new Date(); hoyD.setHours(0, 0, 0, 0);
      var diaTxt = fd === 'mal' ? Promise.resolve('No entendí la fecha. Usalo así: <code>/dia 15-11</code>')
        : fd && fd > hoyD ? Promise.resolve('Ese día todavía no llegó 🙂') : (RESUMEN.limpiarGraf(), RESUMEN.dia(fd || hoyD));
      diaTxt.then(function (t) {
        conGraficos(p, t, function (ok) { listo(ok ? 'contestado' : 'no se pudo contestar'); });
      }, function (e) { unaVezAlGrupo('cmd:' + p.id, 'No pude armar el resumen del día (' + esc(e.message) + ').', p.msg, p.chat); listo('error ServiceNow ' + e.message); });
      return;
    }
    if (p.cmd === '/mes') {
      // "/mes" = mes en curso; "/mes 09-2026" o "/mes 9/2026" = ese mes; el automático del 1° (pedido sin mensaje) = mes pasado
      var am = /(\d{1,2})[\/.-](\d{4})/.exec((p.texto || '').split(/\s+/).slice(1).join(' ')), autoMes = p.id < 0 && !p.msg;
      var hoyM = new Date(); hoyM.setHours(0, 0, 0, 0);
      var fm = am ? new Date(+am[2], +am[1] - 1, 1) : (autoMes ? undefined : hoyM);
      var mesTxt = (am && (+am[1] < 1 || +am[1] > 12)) ? Promise.resolve('No entendí el mes. Usalo así: <code>/mes 09-2026</code>')
        : fm && fm > hoyM ? Promise.resolve('Ese mes todavía no llegó 🙂') : (RESUMEN.limpiarGraf(), RESUMEN.mes(fm));
      mesTxt.then(function (t) {
        conGraficos(p, t, function (ok) { listo(ok ? 'contestado' : 'no se pudo contestar'); });
      }, function (e) { unaVezAlGrupo('cmd:' + p.id, 'No pude armar el resumen mensual (' + esc(e.message) + ').', p.msg, p.chat); listo('error ServiceNow ' + e.message); });
      return;
    }
    if (p.cmd === '/dispenser') {
      // período: desde el viernes 19:00 anterior. El automático de los viernes (pedido sin mensaje) cierra la semana a las 19:00
      // y guarda el ganador en Supabase (para el "bicampeón")
      var autoD = p.id < 0 && !p.msg, finD = new Date();
      // "/dispenser 19-10": la semana (viernes 19:00 a viernes 19:00) que contiene ese día, como el mensaje del viernes, sin guardar nada
      var cierreD = !autoD && /cierre/i.test(p.texto || '');      // "/dispenser cierre": la última semana cerrada, como el viernes, sin guardar (para probar)
      var fD = autoD || cierreD ? null : fechaDeTexto((p.texto || '').trim().split(/\s+/).slice(1).join(' '));
      var hoyD = new Date(); hoyD.setHours(0, 0, 0, 0);
      if (fD === 'mal' || (fD && fD > hoyD) || (fD && fD < new Date(2026, 3, 4))) {
        unaVezAlGrupo('cmd:' + p.id, fD === 'mal' ? 'No entendí la fecha. Usalo así: <code>/dispenser 19-10</code>'
                     : fD > hoyD ? 'Esa fecha todavía no llegó 🙂' : 'Tengo el dispenser desde el 04/04/2026 (antes cambiaban los usuarios de ServiceNow).',
                     p.msg, p.chat, function (ok) { listo(ok ? 'contestado' : 'no se pudo contestar'); });
        return;
      }
      var pruebaD = false;
      var iniD;
      if (fD) {
        var medio = new Date(fD.getTime()); medio.setHours(12, 0, 0, 0);
        iniD = RESUMEN.inicioSemanaDisp(medio);
        var finSemD = new Date(iniD.getTime()); finSemD.setDate(finSemD.getDate() + 7);
        if (finSemD <= finD) { finD = finSemD; pruebaD = true; }          // semana cerrada: mensaje del viernes; si no, "cómo va"
      } else {
        iniD = new Date(finD.getTime()); iniD.setHours(19, 0, 0, 0);
        while (iniD.getDay() !== 5 || iniD > finD) iniD.setDate(iniD.getDate() - 1);
        if (autoD || cierreD) { finD = new Date(iniD.getTime()); iniD = new Date(finD.getTime()); iniD.setDate(iniD.getDate() - 7); }
        pruebaD = cierreD;
      }
      var semD = finD.getFullYear() + '-' + ('0' + (finD.getMonth() + 1)).slice(-2) + '-' + ('0' + finD.getDate()).slice(-2);
      // devuelve los apodos y, en el automático, el ganador de la semana anterior (para el "bicampeón")
      sbRpc('bot_dispenser', {p_semana: autoD ? semD : null, p_ganador: null}).then(function (antes) {
        if (pruebaD && antes) { delete antes.ganador; delete antes.seguidas; }   // semana vieja: el campeón anterior sale del historial
        return RESUMEN.textoDispenser(iniD, finD, autoD || pruebaD, antes);
      }).then(function (r) {
        if (autoD && r.ganador) sbRpc('bot_dispenser', {p_semana: semD, p_ganador: r.ganador}).catch(function () {});
        if (autoD && r.filas && r.filas.length) sbRpc('bot_disp_guardar', {p_semana: iniD.getFullYear() + '-' + ('0' + (iniD.getMonth() + 1)).slice(-2) + '-' + ('0' + iniD.getDate()).slice(-2), p_filas: r.filas}).catch(function () {});
        unaVezAlGrupo('cmd:' + p.id, r.texto, p.msg, p.chat, function (ok) { listo(ok ? 'contestado' : 'no se pudo contestar'); });
      }, function (e) { unaVezAlGrupo('cmd:' + p.id, 'No pude armar el ranking del dispenser (' + esc(e.message) + ').', p.msg, p.chat); listo('error ' + e.message); });
      return;
    }
    if (p.cmd === '/racha') {
      // el automático de las 20:00 (pedido sin mensaje) guarda el estado en Supabase; a mano solo muestra
      var autoR = p.id < 0 && !p.msg;
      RESUMEN.textoRacha(autoR).then(function (r) {
        unaVezAlGrupo('cmd:' + p.id, r.texto, p.msg, p.chat, function (ok) {
          if (ok && r.estado) sbRpc('bot_racha', {p_estado: r.estado}).catch(function () {});
          listo(ok ? 'contestado' : 'no se pudo contestar');
        });
      }, function (e) { unaVezAlGrupo('cmd:' + p.id, 'No pude armar la racha sin vencidos (' + esc(e.message) + ').', p.msg, p.chat); listo('error ' + e.message); });
      return;
    }
    if (p.cmd === '/status') {
      resumenTelegram((p.texto || '').trim().split(/\s+/).slice(1).join(' ')).then(function (t) {
        unaVezAlGrupo('cmd:' + p.id, t, p.msg, p.chat, function (ok) { listo(ok ? 'contestado' : 'no se pudo contestar'); });
      }, function (e) { unaVezAlGrupo('cmd:' + p.id, 'No pude armar el resumen (' + esc(e.message) + ').', p.msg, p.chat); listo('error ServiceNow ' + e.message); });
      return;
    }
    if (p.cmd === '/seguir') { seguirCmd(p, listo); return; }
    if (p.cmd === '/bandeja') {
      textoBandeja(filtroBandeja(p.texto)).then(function (t) {
        unaVezAlGrupo('cmd:' + p.id, t, p.msg, p.chat, function (ok) { listo(ok ? 'contestado' + (p.chat && String(p.chat) !== String(GM_getValue('tg_chat')) ? ' por privado' : '') : 'no se pudo contestar'); });
      }, function (e) { unaVezAlGrupo('cmd:' + p.id, 'No pude leer la bandeja de ServiceNow (' + esc(e.message) + ').', p.msg, p.chat); listo('error ServiceNow ' + e.message); });
    } else listo('comando desconocido');
  }
  function duracion(min) {
    min = Math.round(Math.abs(min));
    return min >= 60 ? Math.floor(min / 60) + ' h' + (min % 60 ? ' ' + (min % 60) + ' min' : '') : min + ' min';
  }
  function textoCaso(arg) {
    var n = (arg || '').trim().toUpperCase();
    if (!n) return Promise.resolve('Decime qué caso: <code>/caso WO0096818</code> (también sirve el WOT o el CS).');
    var q = /^WOT/.test(n) ? 'number=' + n : /^WO/.test(n) ? 'parent.number=' + n : /^CS/.test(n) ? 'short_descriptionSTARTSWITH' + n : 'number=' + n;
    var campos = 'sys_id,number,parent,state,substate,u_pause_reason,priority,assigned_to,cmdb_ci,short_description,opened_at,closed_at,assignment_group,active';
    return api('wm_task', q + '^ORDERBYDESCopened_at', campos).then(function (rs) {
      if (!rs.length) return 'No encontré el caso ' + esc(n) + '.';
      var r = rs[0], ahora = Date.now();
      if (vl(r, 'active') === 'false') return textoCerrado(r);
      var ids = [vl(r, 'sys_id')]; if (vl(r, 'parent')) ids.push(vl(r, 'parent'));
      return Promise.all([
        ultimasNotas([r]).catch(function (e) { return {_error: e.message}; }),
        api('task_sla', 'active=true^taskIN' + ids.join(','), 'sla,stage,has_breached,planned_end_time,business_time_left').catch(function () { return null; })
      ]).then(function (res) {
        var nota = res[0][vl(r, 'sys_id')], slas = res[1];
        var prio = dv(r, 'priority'), color = colorPrio(prio);
        var out = ['🔎 <b>' + esc(woDe(r)) + '</b>', esc(dv(r, 'cmdb_ci') || 'sin CI')];
        if (dv(r, 'short_description')) out.push('<i>' + esc(dv(r, 'short_description')) + '</i>');
        out.push('', '📌 <b>Estado</b>',
                 esc(dv(r, 'state')) + (aceptado(r) ? ' · ✅ ' + esc(dv(r, 'u_pause_reason') || 'aceptado') : pausado(r) ? ' · ⏸️ ' + esc(dv(r, 'u_pause_reason') || 'en pausa') : ''),
                 color + ' Prioridad ' + esc(prio || '—'),
                 '👷 ' + esc(dv(r, 'assigned_to') || 'sin asignar'));
        out.push('', '📝 <b>Última actividad Mobisond</b>');
        if (nota && nota.t) out.push(esc(nota.quien || 'sin nombre') + (nota.foto ? ' (foto)' : ''), 'hace ' + duracion((ahora - nota.t) / 60000) + ' · ' + hhmm(nota.t));
        else if (res[0]._error) out.push('⚠️ no pude leer las notas (' + esc(res[0]._error) + ')');
        else out.push('ninguna todavía');
        out.push('', '⏱️ <b>SLA neto</b>');
        var neto = (slas || []).filter(function (x) { return /neto/i.test(dv(x, 'sla')); })[0];
        if (slas === null) out.push('no lo pude leer');
        else if (!neto) out.push(vl(r, 'active') === 'false' ? 'caso cerrado' : 'sin SLA activo');
        else {
          var vence = utc(vl(neto, 'planned_end_time')), falta = (vence - ahora) / 60000;
          var enPausa = /paus/i.test(vl(neto, 'stage') + dv(neto, 'stage'));
          if (vl(neto, 'has_breached') === 'true') out.push('🔴 Vencido' + (enPausa ? ' (ahora pausado)' : ''));
          else if (enPausa) {                                       // pausado: la fecha de vencimiento no sirve; "3 Hours 4 Minutes" -> "3 h 4 min"
            var resta = dv(neto, 'business_time_left').replace(/\s*(Hours?|Horas?)/i, ' h').replace(/\s*(Minutes?|Minutos?)/i, ' min')
              .replace(/\s*(Seconds?|Segundos?)/i, ' s').replace(/\s*(Days?|D[ií]as?)/i, ' d');   // SN en inglés o en español
            out.push('⏸️ Pausado' + (resta ? ' · le quedan ' + esc(resta) : ''));
          }
          else if (falta <= 0) out.push('🔴 Vencido');
          else out.push((falta <= 60 ? '⚠️ ' : '🟢 ') + 'Quedan ' + duracion(falta) + ' · vence ' + hhmm(vence));
        }
        out.push('', '🔗 <a href="' + esc(linkCaso(r)) + '">Abrir en ServiceNow</a>');
        return out.join('\n');
      });
    });
  }
  // ---- /caso de un caso cerrado: tiempos, si cumplió el SLA neto y datos del cierre
  var SEM_C = ['dom', 'lun', 'mar', 'mié', 'jue', 'vie', 'sáb'];
  function fechaC(ms) { var d = new Date(ms); return SEM_C[d.getDay()] + ' ' + ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2) + '/' + d.getFullYear() + ' ' + hhmm(ms); }
  function msDur(v) { return v ? utc(v) : 0; }            // duración de SN: "1970-01-02 03:04:00" = 1 d 3 h 4 min
  // formulario de cierre que el dispatcher pega en las notas de la WO ("CAUSA DE LA AFECTACION: …", "ID de CIERRE: …", etc.)
  function formularioCierre(regs) {
    var txt = regs.map(function (x) { return x ? dv(x, 'work_notes') + '\n' + dv(x, 'comments') : ''; }).join('\n');
    var i = txt.search(/CAUSA DE LA AFECTACI/i);              // el journal viene de lo más nuevo a lo más viejo: el primero es el último cierre
    if (i < 0) return null;
    var ini = txt.lastIndexOf('\n\n', i); ini = ini < 0 ? 0 : ini;
    var f = {};
    txt.slice(ini).split('\n').some(function (l, k) {
      if (k > 2 && /^\s*\d{2}[-\/]\d{2}[-\/]\d{4} \d{2}:\d{2}(:\d{2})? - /.test(l)) return true;   // empieza otra nota
      var m = /^\s*([^:]{2,70}?)\s*:\s*(.*)$/.exec(l);
      if (m) { var k2 = m[1].toUpperCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/\s+/g, ' ').trim(); if (!(k2 in f)) f[k2] = m[2].trim(); }
      return false;
    });
    return f;
  }
  function datosCierre(regs) {
    var causa = [], idc = [], bt = [], notas = '';
    function suma(lista, v) { v = String(v || '').trim(); if (v && lista.indexOf(v) < 0) lista.push(v); }
    regs.forEach(function (x) {
      if (!x) return;
      Object.keys(x).forEach(function (k) {                // campos del formulario de cierre (los nombres cambian según la tabla)
        var v = dv(x, k);
        if (!v || typeof v !== 'string' || v.length > 120 || /^(sys_|closed_|close_notes|comments|work_notes|description|short_desc)/.test(k)) return;
        if (/caus/i.test(k)) suma(causa, v);
        else if (/cierre|close_code|closure/i.test(k)) suma(idc, v);
        else if (/botella|(^|_)bt(_|$)/i.test(k)) suma(bt, v);
      });
      if (!notas && dv(x, 'close_notes')) notas = dv(x, 'close_notes');
      var txt = dv(x, 'comments') + '\n' + dv(x, 'work_notes');   // formulario de cierre copiado en la WO (lo más nuevo primero)
      var m;
      if (!causa.length && (m = /causa(?: de (?:la )?(?:afectaci[oó]n|falla))?\s*[:=]\s*([^\n]{2,80})/i.exec(txt))) suma(causa, m[1]);
      if (!idc.length && (m = /id\s*(?:de\s*)?cierre\s*[:=]\s*([^\n]{2,80})/i.exec(txt))) suma(idc, m[1]);
      if (!bt.length && (m = /\b(?:BT|botella)\s*[:=]\s*([A-Z0-9][A-Z0-9_\-]{5,40})/i.exec(txt))) suma(bt, m[1].toUpperCase());
    });
    return {causa: causa, idc: idc, bt: bt, notas: notas};
  }
  function textoCerrado(r) {
    var padre = vl(r, 'parent');
    var ids = [vl(r, 'sys_id')]; if (padre) ids.push(padre);
    return Promise.all([
      api('wm_task', 'sys_id=' + vl(r, 'sys_id'), '').then(function (x) { return x[0]; }).catch(function () { return null; }),
      padre ? api('wm_order', 'sys_id=' + padre, '').then(function (x) { return x[0]; }).catch(function () { return null; }) : null,
      api('task_sla', 'taskIN' + ids.join(','), 'sla,stage,has_breached,start_time,end_time,planned_end_time,duration,pause_duration').catch(function () { return null; })
    ]).then(function (res) {
      var wot = res[0] || r, wo = res[1], slas = res[2];
      var prio = dv(r, 'priority'), color = colorPrio(prio);
      var cancel = /cancel/i.test(dv(r, 'state'));
      var out = ['🔎 <b>' + esc(woDe(r)) + '</b> · ' + (cancel ? '🚫 Cancelado' : '✅ Cerrado'), esc(dv(r, 'cmdb_ci') || 'sin CI')];
      if (dv(r, 'short_description')) out.push('<i>' + esc(dv(r, 'short_description')) + '</i>');
      out.push('', '📌 <b>Estado</b>',
               esc(dv(r, 'state')) + (aceptado(r) ? ' · ✅ ' + esc(dv(r, 'u_pause_reason') || 'aceptado') : ''),
               color + ' Prioridad ' + esc(prio || '—'),
               '👷 ' + esc(dv(r, 'assigned_to') || 'sin asignar'));
      // tiempos
      var ab = utc(vl(r, 'opened_at')), ce = utc(vl(wot, 'closed_at') || vl(r, 'closed_at'));
      var neto = (slas || []).filter(function (x) { return /neto/i.test(dv(x, 'sla')) && !/cancel/i.test(vl(x, 'stage') + dv(x, 'stage')); })
                             .sort(function (a, b) { return utc(vl(b, 'start_time')) - utc(vl(a, 'start_time')); })[0];
      var pausa = neto ? msDur(vl(neto, 'pause_duration')) : 0;
      out.push('', '🕐 <b>Tiempos</b>');
      if (ab) out.push('Abierto: ' + fechaC(ab));
      if (ce) out.push('Cerrado: ' + fechaC(ce));
      if (ab && ce) out.push('Total ' + duracion((ce - ab) / 60000) + (pausa ? ' · en pausa ' + duracion(pausa / 60000) : ''));
      // SLA neto: lo que tardó descontando pausas, contra el objetivo (vencimiento planificado − inicio − pausas)
      out.push('', '⏱️ <b>SLA neto</b>');
      if (cancel) out.push('caso cancelado');
      else if (slas === null) out.push('no lo pude leer');
      else if (!neto) out.push('sin SLA neto');
      else {
        var ini = utc(vl(neto, 'start_time')), fin = utc(vl(neto, 'end_time')) || ce;
        var tardo = fin && ini ? fin - ini - pausa : 0;
        var obj = utc(vl(neto, 'planned_end_time')) && ini ? utc(vl(neto, 'planned_end_time')) - ini - pausa : 0;
        var de = obj > 0 ? ' de ' + duracion(obj / 60000) : '';
        if (vl(neto, 'has_breached') === 'true') out.push('🔴 Vencido' + (tardo && obj && tardo > obj ? ' por ' + duracion((tardo - obj) / 60000) : '') + (tardo ? ' · ' + duracion(tardo / 60000) + de : ''));
        else out.push('🟢 Cumplido' + (tardo ? ' · ' + duracion(tardo / 60000) + de : ''));
      }
      // cierre
      var fc = formularioCierre([wo, wot]) || {}, dc = datosCierre([wo, wot]);
      var si = function (v) { return /^s[ií]/i.test(v || ''); };
      var lineas = [];
      var causa = fc['CAUSA DE LA AFECTACION'] || dc.causa.join(' · '), idc = fc['ID DE CIERRE'] || dc.idc.join(' · ');
      if (causa) lineas.push('Causa: ' + esc(causa));
      if (idc) lineas.push('ID de cierre: ' + esc(idc));
      var cable = fc['NOMBRE DEL CABLE'], elem = fc['ELEMENTO AFECTADO'];
      if (cable || elem) lineas.push('Cable: ' + esc([cable, elem].filter(Boolean).join(' · ')));
      if (si(fc['REASIGNACIONES'])) lineas.push('Reasignación: ' + esc((fc['DESDE'] || '?') + ' → ' + (fc['HASTA'] || '?')));
      if (fc['BAJA BUFFER Y FO'] || fc['ALTA BUFFER Y FO']) lineas.push('Buffers: ' + esc([fc['BAJA BUFFER Y FO'] ? 'baja ' + fc['BAJA BUFFER Y FO'] : '', fc['ALTA BUFFER Y FO'] ? 'alta ' + fc['ALTA BUFFER Y FO'] : ''].filter(Boolean).join(' · ')));
      if (si(fc['NUEVA BOTELLA'])) lineas.push('🆕 Botella nueva' + (fc['CANTIDAD DE BOTELLAS'] ? ': ' + esc(fc['CANTIDAD DE BOTELLAS']) : ''));
      if (si(fc['COLOCACION POSTES'])) lineas.push('Colocación de postes: sí');
      if (!fc['DESDE'] && dc.bt.length) lineas.push('BT: ' + esc(dc.bt.join(', ')));
      var tareas = fc['TAREAS REALIZADAS'] || ((dc.notas.match(/[a-záéíóúñ]/gi) || []).length >= 10 ? dc.notas : '');   // close notes con "." no sirven
      if (tareas) { var nt = tareas.replace(/\s+/g, ' ').trim(); lineas.push('<i>"' + esc(nt.length > 180 ? nt.slice(0, 177) + '…' : nt) + '"</i>'); }
      if (lineas.length) out.push.apply(out, ['', '🛠️ <b>Cierre</b>'].concat(lineas));
      out.push('', '🔗 <a href="' + esc(linkCaso(r)) + '">Abrir en ServiceNow</a>');
      return out.join('\n');
    });
  }
  // ---- modo Supabase: el bot vive en una Edge Function (siempre prendida) que anota en Supabase los pedidos
  // que necesitan ServiceNow; esta PC los toma de ahí. Se usa si el bot tiene el "webhook" apuntando a Supabase.
  var SB_URL = 'https://gnqvhlpknxtdnzuxfybc.supabase.co', SB_PUBLICA = 'sb_publishable_dUhjyCfRfNtLVLfOYnJ1WA_hfPD3kk9';
  var SB_CLAVE_CERRADA = 'bJrezExAXJxoyFvb0o308Q==.ZboOXClNC9Ip+ElA.W16qHZOZc4b+j9Hh2sXBpphx4IDVonNvZwAhN85Fr2uV4530JZFIgoc/QytC6qN8';
  var sbClave = null, modoBot = null;           // modoBot: 'supabase' | 'telegram' (se averigua al cargar)
  function sbRpc(fn, args) {
    var ir = sbClave ? Promise.resolve(sbClave) : abrirToken(GM_getValue('tg_token', ''), SB_CLAVE_CERRADA).then(function (c) { sbClave = c; return c; });
    return ir.then(function (clave) {
      args.p_clave = clave;
      return new Promise(function (ok, mal) {
        GM_xmlhttpRequest({method: 'POST', url: SB_URL + '/rest/v1/rpc/' + fn, timeout: 10000,
          headers: {'apikey': SB_PUBLICA, 'Content-Type': 'application/json'}, data: JSON.stringify(args),
          onload: function (r) { if (r.status < 300) { try { ok(JSON.parse(r.responseText || 'null')); } catch (e) { ok(null); } } else mal(new Error('Supabase ' + r.status)); },
          onerror: function () { mal(new Error('sin conexión con Supabase')); }, ontimeout: function () { mal(new Error('Supabase tardó')); }});
      });
    });
  }
  function pcId() {
    var id = GM_getValue('pc_id', '');
    if (!id) { id = 'pc-' + Math.random().toString(36).slice(2, 10); GM_setValue('pc_id', id); }
    return id;
  }
  var tomando = false, ultTomar = 0;
  var CADA_TOMAR_MS = 20000;          // cada cuánto se le pregunta a Supabase por pedidos del bot (y se avisa "estoy viva"; /pcs la da por viva hasta 2 min)
  function tomarDeSupabase() {
    if (tomando || Date.now() - ultTomar < CADA_TOMAR_MS - 500) return;
    tomando = true; ultTomar = Date.now();
    sbRpc('bot_tomar', {p_pc: pcId()}).then(function (filas) {
      tomando = false;
      if (!filas || !filas.length) return;
      var pend = GM_getValue('tg_pend', []);
      filas.forEach(function (f) {
        if (pend.some(function (x) { return x.id === f.id; })) return;
        botLog('recibí ' + f.cmd + ' (Supabase)');
        pend.push({id: f.id, msg: f.msg_id, cmd: f.cmd, texto: f.texto, cuando: Date.now(), chat: f.chat_id, verificado: true, sb: true});
      });
      GM_setValue('tg_pend', pend);
      atenderPendientes();
    }, function (e) { tomando = false; botLog('Supabase: ' + e.message); });
  }

  var leyendo = false;
  function comandos() {
    if (!hayGrupo() || !soyLider()) return;
    reintentarAvisos();
    atenderPendientes();
    seguimiento();
    if (GM_getValue('tg_cmds', 0) < 24) {     // menú de comandos del bot (aparece al escribir "/" en el grupo)
      tg('setMyCommands', {commands: [{command: 'bandeja', description: 'Casos abiertos (o /bandeja gpon, /bandeja lineales)'},
                                      {command: 'caso', description: 'Detalle de un caso: /caso WO0096818'},
                                      {command: 'seguir', description: 'Avisar notas de afuera de Mobisond en una WO: /seguir WO0097674'},
                                      {command: 'activos', description: 'Quién está activo ahora y quién entra'},
                                      {command: 'status', description: 'Resumen del día (o /status gpon, /status lineales)'},
                                      {command: 'dia', description: 'Resumen de hoy vs ayer (o /dia 15-11)'},
                                      {command: 'semana', description: 'Resumen de esta semana (o /semana 13-10-2026)'},
                                      {command: 'mes', description: 'Resumen de este mes (o /mes 09-2026)'},
                                      {command: 'rango', description: 'Resumen entre dos fechas: /rango 01-11 10-11'},
                                      {command: 'historial', description: 'Qué pasó cerca de una botella, coordenadas o link'},
                                      {command: 'autoasignar', description: 'Asignación automática: ver, on u off'},
                                      {command: 'rama', description: 'Casos de una rama GPON en 90 días: /rama GMRN-R0503'},
                                      {command: 'pcs', description: 'PCs conectadas y su versión del Avisador'},
                                      {command: 'dispenser', description: 'Ranking del dispenser (o /dispenser 19-10 para otra semana)'},
                                      {command: 'racha', description: 'Racha sin vencidos de Lineales y GPON'},
                                      {command: 'motivacion', description: 'Una imagen para levantar el ánimo ✨'}]}, function () { GM_setValue('tg_cmds', 24); });
    }
    if (modoBot === null) {                    // ¿el bot está conectado a Supabase?
      modoBot = 'esperando';
      tg('getWebhookInfo', {}, function (w) { modoBot = /supabase/.test(w.url || '') ? 'supabase' : 'telegram';
        if (GM_getValue('modo_bot', '') !== modoBot) { GM_setValue('modo_bot', modoBot); botLog('modo del bot: ' + modoBot); } },   // se anota solo si cambia
         function () { modoBot = null; });
      return;
    }
    if (modoBot === 'supabase') { tomarDeSupabase(); return; }
    if (modoBot !== 'telegram' || leyendo) return;

    leyendo = true;
    tg('getUpdates', {offset: GM_getValue('tg_offset', 0), timeout: 0, allowed_updates: ['message']}, function (ups) {
      leyendo = false;
      if (!ups.length) return;
      var pend = GM_getValue('tg_pend', []);
      ups.forEach(function (u) {
        var m = u.message;
        if (!m || !m.chat) return;
        if (m.migrate_to_chat_id) { GM_setValue('tg_chat', String(m.migrate_to_chat_id)); botLog('el grupo cambió de número'); return; }
        if (!m.text || m.text.charAt(0) !== '/') return;
        var cmd = m.text.trim().split(/[\s@]/)[0].toLowerCase();
        var privado = m.chat.type === 'private';
        if (!privado && String(m.chat.id) !== String(GM_getValue('tg_chat'))) {
          GM_setValue('tg_chat', String(m.chat.id));          // el bot está en un solo grupo: si cambió el número, se toma el nuevo
          botLog('grupo nuevo: ' + m.chat.id);
        }
        botLog('recibí ' + cmd + (privado ? ' por privado de ' + (m.from && m.from.first_name || '?') : ''));
        // por privado solo se contesta a quien esté en el grupo del equipo (se revisa al atenderlo)
        pend.push({id: u.update_id, msg: m.message_id, cmd: cmd, texto: m.text, cuando: Date.now(), chat: privado ? m.chat.id : null, quien: privado && m.from ? m.from.id : null});
      });
      GM_setValue('tg_pend', pend);
      GM_setValue('tg_offset', ups[ups.length - 1].update_id + 1);
      atenderPendientes();
    }, function (e) { leyendo = false; botLog('no pude leer el grupo: ' + e); });
  }

  // ---------------------------------------------------------------- panel de configuración
  function configuracion() {
    var viejo = document.getElementById('mobisond-avisador'); if (viejo) viejo.remove();
    var host = document.createElement('div'); host.id = 'mobisond-avisador';
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483646;';
    var sh = host.attachShadow({mode: 'open'});
    var e2 = function (t) { return esc(t == null ? '' : t).replace(/"/g, '&quot;'); };
    var ok = function (t) { return '<span class="ok">' + t + '</span>'; }, av = function (t) { return '<span class="av">' + t + '</span>'; };
    var k = GM_getValue('lista', ''), tit = GM_getValue('lista_titulo', '');
    var lider = GM_getValue('lider', null), atiendo = !!(lider && lider.id === MI_TAB && Date.now() - lider.t < 15000);
    var ver = typeof GM_info !== 'undefined' && GM_info.script ? GM_info.script.version : '';
    var estado = function () {
      var aa = autoAsig ? (autoAsig.estado === 'on' ? '<b>prendida</b>' : '<b>apagada</b>') : 'sin dato todavía';
      return '🔔 ' + (!k ? av('No vigila ninguna lista') + ' · abrí Pending Dispatch y elegí "🔔 Vigilar esta lista"' :
                      'Vigila <b>' + e2(tit || k.split('|')[0]) + '</b> · ' + (vigilada() ? ok('esta pestaña (' + (filas() || []).length + ' casos)') : 'en otra pestaña')) + '<br>' +
             '🤖 Bot: ' + (noAtiende() ? av('esta pestaña no lo atiende (Dejar de vigilar)') : atiendo ? ok('lo atiende esta pestaña') : 'lo atiende otra pestaña o PC') + '<br>' +
             '🤖 Asignación automática: ' + aa + ' <span class="gr">(se cambia con /autoasignar)</span><br>' +
             '🔐 Sesión de ServiceNow: ' + (sesionCaida() ? av('cerrada, recargá la página') : ok('OK')) + ' · PC <code>' + e2(pcId()) + '</code>';
    };
    sh.innerHTML = '<style>' +
      '*{box-sizing:border-box;font-family:"Segoe UI",Roboto,Arial,sans-serif}' +
      '.fondo{position:absolute;inset:0;background:rgba(15,23,42,.35)}' +
      '.p{position:absolute;top:70px;right:40px;width:430px;max-height:calc(100vh - 90px);overflow:auto;background:#fff;border-radius:12px;box-shadow:0 12px 32px rgba(0,0,0,.25);font-size:13.5px;color:#111827}' +
      '.h{background:#1e3a5f;color:#fff;padding:12px 16px;display:flex;align-items:center;gap:8px;font-weight:700;font-size:15px}' +
      '.h small{margin-left:auto;font-weight:400;opacity:.8}.x{cursor:pointer;margin-left:10px;font-size:18px;opacity:.85}' +
      '.b{padding:12px 16px;display:flex;flex-direction:column;gap:9px}' +
      '.e{border-radius:8px;padding:8px 10px;line-height:1.6;background:#f1f5f9}.ok{color:#15803d}.av{color:#b45309}.gr{color:#6b7280}' +
      'code{font-family:Consolas,monospace;font-size:12.5px}' +
      '.sec{font-size:11.5px;color:#6b7280;text-transform:uppercase;letter-spacing:.04em;margin-top:2px}' +
      '.row{display:flex;align-items:center;padding:8px 10px;border:1px solid #eef0f3;border-radius:8px;cursor:pointer}.row:hover{border-color:#2563eb}' +
      '.row .v{margin-left:auto;color:#2563eb;font-size:12.5px}' +
      '.bs{display:flex;gap:8px;flex-wrap:wrap}' +
      'button{border:1px solid #d1d5db;border-radius:7px;padding:6px 10px;background:#f9fafb;font-size:13px;cursor:pointer}button:hover{border-color:#2563eb}' +
      '.msg{color:#374151;font-size:12.5px;line-height:1.45}' +
      'pre{margin:0;white-space:pre-wrap;word-break:break-word;font:12px Consolas,monospace;background:#f8fafc;border:1px solid #eef0f3;border-radius:8px;padding:8px;max-height:260px;overflow:auto}' +
      '</style><div class="fondo"></div><div class="p">' +
      '<div class="h">🔔 Avisador · Mobisond<small>v' + e2(ver) + '</small><span class="x" title="Cerrar">✕</span></div>' +
      '<div class="b"><div class="e" id="est">' + estado() + '</div>' +
      '<div class="sec">Ajustes de esta PC</div>' +
      [['canal', '📱 Mi canal del celular', canal()],
       ['clave', '🔑 Contraseña del equipo', GM_getValue('tg_token', '') ? 'cargada' : 'falta cargar'],
       ['grupo', '💬 Grupo de Telegram', hayGrupo() ? 'activo' : 'sin configurar'],
       ['campana', '🔔 Abrir la campana de la PC', '']].map(function (o) {
        return '<div class="row" data-a="' + o[0] + '">' + o[1] + '<span class="v">' + e2(o[2]) + ' ›</span></div>';
      }).join('') +
      '<div class="sec">Herramientas</div>' +
      '<div class="bs"><button id="pro">🧪 Probar todo</button><button id="rev">🔧 Revisar bot</button></div>' +
      '<div class="msg" id="msg"></div></div></div>';
    var $ = function (id) { return sh.getElementById(id); };
    var cerrar = function () { host.remove(); };
    sh.querySelector('.fondo').onclick = cerrar; sh.querySelector('.x').onclick = cerrar;
    sh.querySelectorAll('.row').forEach(function (r) {
      r.onclick = function () {
        cerrar();   // los ajustes usan las ventanitas de siempre (prompt / alert)
        ({canal: cambiarCanal, clave: function () { pedirClave(1); }, grupo: configurarGrupo, campana: abrirCampana})[r.dataset.a]();
      };
    });
    $('pro').onclick = function () { $('msg').textContent = probarTodo(); };
    $('rev').onclick = function () {
      $('msg').textContent = 'Revisando…';
      revisarBot(function (t) { if (!host.isConnected) return; $('msg').innerHTML = '<pre>' + esc(t) + '</pre>'; });
    };
    // el estado de la asignación automática se lee de Supabase al abrir
    sbRpc('bot_autoasignar', {p_on: null, p_quien: null}).then(function (e) { autoAsig = e; autoAsigT = Date.now(); if (host.isConnected) $('est').innerHTML = estado(); }, function () {});
    document.body.appendChild(host);
  }

  // ---------------------------------------------------------------- casos nuevos "por detrás" (respaldo)
  // Si nadie tiene la lista vigilada, igual se avisan al grupo los casos que entran: la pestaña que atiende
  // le pregunta a ServiceNow cada 30 s por los WOT de Mobisond abiertos en los últimos 15 min.
  // Usa la misma clave que el aviso de la lista (el sys_id), así Supabase no deja que salga dos veces.
  // En la misma consulta se ve si alguno lleva 7 min en Pending Dispatch sin asignar.
  var PENDIENTE_MIN = 7;               // minutos en Pending Dispatch sin asignar antes de avisar
  // ---- ASIGNACIÓN AUTOMÁTICA (/autoasignar on|off en Telegram; el estado vive en Supabase). Arranca apagada.
  // A los 7 min sin asignar: la cuadrilla activa del proyecto (cuadro ACTIVOS de la planilla de horarios, que Supabase
  // guarda cada 5 min) con menos casos abiertos. Cuadrilla de la planilla -> cuenta de ServiceNow (la pasa el Chino).
  // la tabla cuadrilla -> cuenta de ServiceNow vive en Supabase (no en este repo público): viene con el estado
  // tablero "Cuadrillas ahora": la cuadrilla del usuario asignado (cc1l.mobi -> Diego D'Olivo), según la tabla de la asignación automática
  function cuadrillaDeUsuario(u) {
    var k = String(u || '').toLowerCase().trim(); if (!k) return null;
    var c = cuentas().filter(function (x) { return String(x.usuario || '').toLowerCase().trim() === k; })[0];
    return c ? c.quien : null;
  }
  function cuentas() { try { return JSON.parse((autoAsig && autoAsig.cuentas) || '[]'); } catch (e) { return []; } }
  var autoAsig = null, autoAsigT = 0;
  // ojo: no llamarla normNom (esa es la de las notas de Mobisond; con el mismo nombre una pisaba a la otra)
  function normCuenta(t) { return String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z]/g, ''); }
  function cuentaDe(nombrePlanilla, proy) {           // "Hugo - Dylan" -> la cuenta de Hugo (solo la parte antes del guion)
    var k = normCuenta(String(nombrePlanilla).split(' - ')[0]);
    return cuentas().filter(function (c) { return c.proyecto === proy && normCuenta(c.clave) === k; })[0] || null;
  }
  // cuadrillas de GPON según la tabla "Semana …" de la planilla: las que ENTRAN a las 7 (inicio) o TERMINAN a las 19 (fin) ese día
  function turnoGPON(semanas, dia, fin) {
    var nombreDia = ['domingo', 'lunes', 'martes', 'miercoles', 'jueves', 'viernes', 'sabado'][dia.getDay()];
    var dd = ('0' + dia.getDate()).slice(-2) + '/' + ('0' + (dia.getMonth() + 1)).slice(-2);
    var tabla = null;
    semanas.forEach(function (t) {                       // la semana que incluye ese día ("Semana 26/10 al 01/11"); si no, la primera con ese día
      var m = /(\d{1,2})\/(\d{1,2})\D+(\d{1,2})\/(\d{1,2})/.exec(t.titulo || '');
      if (m) {
        var y = dia.getFullYear(), ini = new Date(y, m[2] - 1, +m[1], 0, 0), finS = new Date(y, m[4] - 1, +m[3], 23, 59);
        if (finS < ini) finS.setFullYear(y + 1);
        if (dia >= ini && dia <= finS) tabla = t;
      }
    });
    if (!tabla) tabla = semanas.filter(function (t) { return (t.dias || []).indexOf(nombreDia) >= 0; })[0] || null;
    if (!tabla) return {error: 'no encontré la semana del ' + dd + ' en la planilla'};
    var col = tabla.dias.indexOf(nombreDia);
    if (col < 0) return {error: 'no encontré el ' + nombreDia + ' en la planilla'};
    var nombres = [];
    tabla.filas.forEach(function (f) {
      if (!cuentaDe(f.nombre, 'GPON')) return;
      var rangos = [], m, re = /(\d{1,2})\s*a\s*(\d{1,2})/gi, txt = f.horas[col] || '';
      while ((m = re.exec(txt))) rangos.push([+m[1], +m[2]]);
      if (rangos.some(function (x) { return fin ? x[1] === 19 : x[0] === 7; })) nombres.push(f.nombre);
    });
    return {nombres: nombres, dia: nombreDia.replace('miercoles', 'miércoles').replace('sabado', 'sábado') + ' ' + dd};
  }
  function apiPatch(tabla, id, datos) {
    var h = {'Accept': 'application/json', 'Content-Type': 'application/json'}, t = token(); if (t) h['X-UserToken'] = t;
    return fetch(location.origin + '/api/now/table/' + tabla + '/' + id + '?sysparm_fields=assigned_to&sysparm_display_value=all',
                 {method: 'PATCH', credentials: 'same-origin', headers: h, body: JSON.stringify(datos)}).then(function (r) {
      if (r.status === 401) sesionPerdida();
      if (!r.ok) throw new Error('ServiceNow ' + r.status);
      return r.json();
    }).then(function (j) { return j.result || {}; });
  }
  function autoAsignar(r, min, avisoSin) {
    var id = vl(r, 'sys_id'), proy = proyecto(r) || 'Lineales';
    var act = null;
    try { act = JSON.parse(autoAsig.activos || 'null'); } catch (e) {}
    var viejo = !autoAsig.activos_t || Date.now() - new Date(autoAsig.activos_t).getTime() > 30 * 60000;
    if (!act || viejo) return avisoSin('No lo asigné: no tengo la planilla de horarios al día');
    var nombres = (proy === 'GPON' ? act.gpon : act.tl) || [], porque = 'activo en ' + proy;
    // GPON fuera de horario (19 a 07): P3 o más baja -> las que arrancan a las 7; P1/P2 -> las que terminaron a las 19
    var hora = new Date().getHours();
    if (proy === 'GPON' && (hora >= 19 || hora < 7)) {
      var alta = /^[12]\b/.test(dv(r, 'priority')) || /^[12]$/.test(vl(r, 'priority'));
      var dia = new Date(); dia.setHours(12, 0, 0, 0);
      if (alta && hora < 7) dia.setDate(dia.getDate() - 1);            // P1/P2 de madrugada: las de la tarde anterior
      if (!alta && hora >= 19) dia.setDate(dia.getDate() + 1);          // P3+ a la noche: las de mañana a la mañana
      var turno = turnoGPON(act.semanas || [], dia, alta);
      if (turno.error) return avisoSin('No lo asigné: ' + turno.error);
      nombres = turno.nombres;
      porque = 'fuera de horario · ' + (alta ? 'P1/P2 → la que terminó a las 19' : 'P3 o menor → la que entra a las 7') + ' (' + turno.dia + ')';
      if (!nombres.length) return avisoSin('No lo asigné: ' + (alta ? 'en la planilla no hay nadie de GPON que termine a las 19' : 'en la planilla no hay nadie de GPON que entre a las 7') + ' el ' + turno.dia);
    }
    if (!nombres.length) return avisoSin('No lo asigné: no hay nadie activo en ' + proy);
    var cand = [], raros = [];
    nombres.forEach(function (n) { var c = cuentaDe(n, proy); if (c) { if (cand.indexOf(c) < 0) cand.push(c); } else raros.push(String(n).split(' - ')[0]); });
    if (!cand.length) return avisoSin('No lo asigné: no reconozco a ' + raros.join(', ') + ' en la tabla de cuentas');
    // árbitro: con varias PCs, asigna una sola
    sbRpc('bot_reclamar', {p_aviso: 'asig:' + id, p_pc: pcId()}).then(function (gano) {
      if (gano === false) return;
      var usuarios = cand.map(function (c) { return c.usuario; });
      return Promise.all([
        api('wm_task', 'active=true^assigned_to.user_nameIN' + usuarios.join(','), 'assigned_to.user_name'),
        api('sys_user', 'user_nameIN' + usuarios.join(','), 'sys_id,user_name'),
        api('wm_task', 'sys_id=' + id, 'assigned_to,state')
      ]).then(function (res) {
        var ahora = res[2][0];
        if (!ahora || vl(ahora, 'assigned_to') || !/pending dispatch|pendiente/i.test(dv(ahora, 'state'))) { botLog('autoasignar: ' + woDe(r) + ' ya no está sin asignar'); return; }
        var cuenta = {}; res[0].forEach(function (t) { var u = vl(t, 'assigned_to.user_name'); cuenta[u] = (cuenta[u] || 0) + 1; });
        var sysDe = {}; res[1].forEach(function (u) { sysDe[vl(u, 'user_name')] = vl(u, 'sys_id'); });
        var elegible = cand.filter(function (c) { return sysDe[c.usuario]; });
        if (!elegible.length) return avisoSin('No lo asigné: no encontré las cuentas ' + usuarios.join(', ') + ' en ServiceNow');
        elegible.sort(function (a, b) { return (cuenta[a.usuario] || 0) - (cuenta[b.usuario] || 0); });   // empate: el orden de la planilla
        var c = elegible[0], n = cuenta[c.usuario] || 0;
        return apiPatch('wm_task', id, {assigned_to: sysDe[c.usuario]}).then(function (x) {
          if (vl(x, 'assigned_to') !== sysDe[c.usuario]) throw new Error('ServiceNow no tomó el cambio');
          botLog('autoasignar: ' + woDe(r) + ' -> ' + c.quien + ' (' + c.usuario + ')');
          var prio = dv(r, 'priority');
          unaVezAlGrupo('asigok:' + id, '🤖 <b>Asignado automáticamente</b>\n\n<i>Estuvo ' + Math.floor(min) + ' min sin asignar</i>' +
            (prio ? '\n\n' + colorPrio(prio) + ' <b>' + esc(prio) + '</b>' : '') +
            cuerpo(r, '👉 <b>Asignado automáticamente a:</b>\n\n👷 <b>' + esc(c.quien) + '</b> (<code>' + esc(c.usuario) + '</code>)\n'));
        }, function (e) {
          botLog('autoasignar: no pude asignar ' + woDe(r) + ': ' + e.message);
          avisoSin('No lo pude asignar (' + e.message + '): asignalo a mano');
        });
      });
    }).catch(function (e) { botLog('autoasignar: ' + e.message); avisoSin(''); });
  }

  var AUTOASIG_MS = 3 * 60000;        // cada cuánto se vuelve a leer si la asignación automática está prendida (antes 1 min)
  function casosPorDetras() {
    if (!hayGrupo() || !soyLider()) return;
    var ahora = Date.now();
    if (ahora - GM_getValue('ult_nuevos', 0) < 25000) return;
    GM_setValue('ult_nuevos', ahora);
    if (ahora - autoAsigT > AUTOASIG_MS) {
      sbRpc('bot_autoasignar', {p_on: null, p_quien: null}).then(function (e) { autoAsig = e; autoAsigT = Date.now(); }, function () {});
    }
    var grupos = '^assignment_group.nameSTARTSWITH' + GRUPOS.lineales + '^ORassignment_group.nameSTARTSWITH' + GRUPOS.gpon;
    // SIN ASIGNAR: se miran los de las últimas 2 horas (no solo 15 min), así si ninguna PC estuvo atendiendo un rato,
    // apenas vuelve una asigna lo que quedó pendiente. Más viejos no: esos los dejaron sin asignar a propósito.
    api('wm_task', 'active=true^assigned_toISEMPTY^opened_at>javascript:gs.minutesAgoStart(120)' + grupos,
        'sys_id,number,parent,priority,cmdb_ci,short_description,opened_at,state,assigned_to,assignment_group').then(function (rs) {
      // sigue en Pending Dispatch, sin nadie asignado, 7 min (o más) después de entrar -> asigna o avisa una vez
      rs.forEach(function (r) {
        var min = (ahora - utc(vl(r, 'opened_at'))) / 60000;
        if (min >= PENDIENTE_MIN && /pending dispatch|pendiente/i.test(dv(r, 'state')) && !vl(r, 'assigned_to')) {
          var prio = dv(r, 'priority');
          var avisoSin = function (motivo) {
            unaVezAlGrupo('pend:' + vl(r, 'sys_id'), '⏰ <b>Caso sin asignar hace ' + Math.floor(min) + ' min</b>\n\n<i>' +
              (motivo ? esc(motivo) : 'Sigue en Pending Dispatch') + '</i>' +
              (prio ? '\n\n' + colorPrio(prio) + ' <b>' + esc(prio) + '</b>' : '') + cuerpo(r));
          };
          // prendida / apagada: manda lo que diga Supabase. Si el dato de esta pestaña tiene más de 1 min (o recién recargó), se lee antes de decidir.
          var decidir = function () { if (autoAsig && autoAsig.estado === 'on') autoAsignar(r, min, avisoSin); else avisoSin(''); };
          if (autoAsig && Date.now() - autoAsigT < AUTOASIG_MS) decidir();
          else sbRpc('bot_autoasignar', {p_on: null, p_quien: null}).then(function (e) { autoAsig = e; autoAsigT = Date.now(); decidir(); },
                     function (e) { avisoSin('No pude leer de Supabase si la asignación automática está prendida (' + e.message + ')'); });
        }
      });
    }, function (e) { console.log('[Mobisond] sin asignar: ' + e.message); });
    var q = 'active=true^opened_at>javascript:gs.minutesAgoStart(15)' + grupos;
    api('wm_task', q, 'sys_id,number,parent,priority,cmdb_ci,short_description,opened_at,state,assigned_to,assignment_group').then(function (rs) {
      var avisados = GM_getValue('nuevos_avisados', {});
      Object.keys(avisados).forEach(function (k) { if (ahora - avisados[k] > 60 * 60000) delete avisados[k]; });
      rs.forEach(function (r) {
        var id = vl(r, 'sys_id');
        if (avisados[id]) return;
        avisados[id] = ahora;
        var f = {id: id, numero: woDe(r), link: linkCaso(r), proyecto: proyecto(r),
                 datos: {priority: dv(r, 'priority'), cmdb_ci: dv(r, 'cmdb_ci'), short_description: dv(r, 'short_description')}};
        botLog('caso nuevo (por detrás) ' + f.numero);
        avisoCasoNuevo(f);
      });
      GM_setValue('nuevos_avisados', avisados);
    }, function (e) { console.log('[Mobisond] casos por detrás: ' + e.message); });
  }

  // ---------------------------------------------------------------- resumen de turno (botón 📋 y /status)
  // Arma el mensaje de fin de turno (Lineales y GPON) con los números del día. Antes era un script aparte.
  var RESUMEN = (function () {
    var GRUPOS = {lineales: 'C-TL-MOBISOND', gpon: 'C-GZ1-MOBI'};
    // Cliente: sale del Service offering (TSO_C_TL_<cliente>_<zona>_BA)
    var CLIENTES = {CL: 'CLR', EDNR: 'EDN', MUNI: 'MUNI', TP: 'TP'};   // cómo se escribe cada cliente en "Casos en mano"
    var VERIFICACION = /verificaci[oó]n del cliente/i;

    // DÍA del resumen (medianoche local). Por defecto hoy; se cambia con armar(fecha).
    // "hoy" siempre en hora de Buenos Aires, aunque la PC tenga otra zona horaria configurada
    function hoyAR() { var p = new Date().toLocaleDateString('en-CA', {timeZone: 'America/Argentina/Buenos_Aires'}).split('-'); return new Date(+p[0], p[1] - 1, +p[2]); }
    function isoAR(utcMs) { return new Date(utcMs).toLocaleDateString('en-CA', {timeZone: 'America/Argentina/Buenos_Aires'}); }
    var DIA = hoyAR();
    function iso(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2); }
    function esDiaHoy() { return DIA.getTime() === hoyAR().getTime(); }
    function ini() { return "javascript:gs.dateGenerate('" + iso(DIA) + "','start')"; }
    function fin() { return "javascript:gs.dateGenerate('" + iso(DIA) + "','end')"; }
    function rangoDia() { return iso(DIA) + '@' + ini() + '@' + fin(); }      // para los "ON" de ServiceNow

    function token() {
      var w = unsafeWindow;
      if (w.g_ck) return w.g_ck;
      try { var f = document.querySelector('iframe#gsft_main'); if (f && f.contentWindow.g_ck) return f.contentWindow.g_ck; } catch (e) {}
      return '';
    }

    function api(tabla, query, campos) {
      var url = location.origin + '/api/now/table/' + tabla + '?sysparm_display_value=all&sysparm_exclude_reference_link=true' +
        '&sysparm_limit=2000&sysparm_fields=' + campos + '&sysparm_query=' + encodeURIComponent(query);
      var h = {'Accept': 'application/json'};
      var t = token(); if (t) h['X-UserToken'] = t;
      return fetch(url, {credentials: 'same-origin', headers: h}).then(function (r) {
        if (!r.ok) throw new Error('ServiceNow respondió ' + r.status + (r.status === 401 ? ' (¿se cerró la sesión?)' : ''));
        return r.json();
      }).then(function (j) { return j.result || []; });
    }

    function dv(reg, campo) { var v = reg[campo]; return v ? (v.display_value || '') : ''; }
    function val(reg, campo) { var v = reg[campo]; return v ? (v.value || '') : ''; }
    // Consultas con muchos sys_id: se parten en tandas (una URL con cientos de ids es demasiado larga y ServiceNow
    // la rechaza). armar(ids) devuelve la consulta de cada tanda; se juntan todos los resultados.
    // prioridad baja (4 - Baja / Low, o 5): sus vencidos no cuentan en el contador
    function prioBaja(c) { return /^[45]$/.test(val(c, 'priority')) || /^[45]\b|baja|low|planning/i.test(dv(c, 'priority')); }
    function apiIN(tabla, ids, armar, campos, tam) {
      tam = tam || 80;
      var tandas = [];
      for (var i = 0; i < ids.length; i += tam) tandas.push(ids.slice(i, i + tam));
      return tandas.reduce(function (prom, t) {
        return prom.then(function (acum) { return api(tabla, armar(t), campos).then(function (r) { return acum.concat(r); }); });
      }, Promise.resolve([]));
    }

    function cliente(reg) {
      var so = dv(reg, 'service_offering');
      var m = /^TSO_C_TL_([A-Z0-9]+)_/i.exec(so);
      if (!m) return '';
      return CLIENTES[m[1].toUpperCase()] || m[1].toUpperCase();
    }

    function proyecto(reg) {
      var g = dv(reg, 'assignment_group').toUpperCase();
      if (g.indexOf(GRUPOS.lineales) === 0) return 'lineales';
      if (g.indexOf(GRUPOS.gpon) === 0) return 'gpon';
      return '';
    }

    function grupoQ() {
      return 'assignment_group.nameSTARTSWITH' + GRUPOS.lineales + '^ORassignment_group.nameSTARTSWITH' + GRUPOS.gpon;
    }

    function cerrado(reg) {
      return val(reg, 'active') === 'false';
    }

    function contar(lista) {                         // ['a','b','a'] -> [['a',2],['b',1]]
      var c = {}, orden = [];
      lista.forEach(function (x) { if (!(x in c)) { c[x] = 0; orden.push(x); } c[x]++; });
      return orden.map(function (k) { return [k, c[k]]; });
    }

    function armar(fecha, solo) {          // solo: 'Lineales' o 'GPON' (/status gpon); sin nada, los dos
      if (fecha) { DIA = new Date(fecha.getTime()); DIA.setHours(0, 0, 0, 0); } else DIA = hoyAR();
      var g = grupoQ();
      // casos "vivos" ese día: abiertos antes de que termine el día y (todavía abiertos o cerrados desde ese día)
      var q = g + '^opened_at<=' + fin() + '^active=true^ORclosed_at>=' + ini();
      var campos = 'sys_id,number,parent,active,state,substate,u_pause_reason,priority,opened_at,closed_at,assignment_group,service_offering,cmdb_ci';
      return api('wm_task', q, campos).then(function (casos) {
        var vistos = {};
        casos = casos.filter(function (r) { var n = dv(r, 'number'); if (vistos[n]) return false; vistos[n] = 1; return true; });
        if (!casos.length) return {casos: casos, vencidos: {}};
        // SLA vencido hoy: puede estar en la WOT o en su WO padre
        var ids = [], dePadre = {};
        casos.forEach(function (r) {
          ids.push(val(r, 'sys_id'));
          var p = val(r, 'parent'); if (p) { ids.push(p); dePadre[p] = dv(r, 'number'); }
        });
        if (!ids.length) return {casos: casos, vencidos: {}};
        // el NETO se filtra abajo, por nombre
        return apiIN('task_sla', ids, function (t) { return 'taskIN' + t.join(',') + '^has_breached=true'; },
                     'task,sla,stage,has_breached,planned_end_time,original_breach_time').then(function (slas) {
          var porId = {};
          casos.forEach(function (r) { porId[val(r, 'sys_id')] = dv(r, 'number'); });
          var venc = {};
          var ahora = Date.now();
          slas.forEach(function (s) {
            // vencido = el SLA se venció HOY (no importa qué día entró el caso).
            // Se usa el momento original del vencimiento: si el caso estuvo pausado, el otro campo se corre y daba falsos vencidos.
            if (!/neto/i.test(dv(s, 'sla'))) return;
            if (/cancel/i.test(val(s, 'stage') + ' ' + dv(s, 'stage'))) return;   // SLA cancelado (lo reemplazó otro): no cuenta
            var cuando = val(s, 'original_breach_time') || val(s, 'planned_end_time');
            if (!cuando || !esHoy(cuando) || new Date(cuando.replace(' ', 'T') + 'Z').getTime() > ahora) return;
            var t = val(s, 'task'); var n = porId[t] || dePadre[t]; if (n) venc[n] = 1;
          });
          return {casos: casos, vencidos: venc};
        }, function () { return {casos: casos, vencidos: null}; });   // si no deja leer los SLA, se completa a mano
      }).then(function (d) {
        return verificadosHoy(d.casos).then(function (vh) { return texto(d.casos, d.vencidos, vh, solo); });
      });
    }

    // RESUELTOS = casos que hoy pasaron a "Verificación del cliente" (aunque después se hayan cerrado o pasado a
    // "Aceptado"). Se busca por dos caminos y se juntan:
    //  a) el historial de cambios (sys_audit) del motivo de pausa, si el usuario tiene permiso para verlo;
    //  b) el comentario automático que deja ServiceNow en la WO ("Se espera la verificación del cliente").
    // Devuelve {número de WOT: true} o null si no se pudo leer nada.
    function fechaEntrada(t) {           // "2026-10-24 05:12:33" o "24/10/2026 05:12:33" (hora local de la PC)
      var m;
      if ((m = /(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})/.exec(t))) return new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
      if ((m = /(\d{2})[\/-](\d{2})[\/-](\d{4}) (\d{2}):(\d{2}):(\d{2})/.exec(t))) return new Date(+m[3], m[2] - 1, +m[1], +m[4], +m[5], +m[6]);
      return null;
    }
    function hoyLocal(d) { var h = DIA; return d && d.getFullYear() === h.getFullYear() && d.getMonth() === h.getMonth() && d.getDate() === h.getDate(); }
    // RESUELTO = el PRIMER pase a verificación de cada caso ("Se espera la verificación del cliente" o el motivo
    // de pausa que cambia a Verificación). Cuenta una sola vez, ese día, aunque después lo rechacen y se vuelva a
    // verificar, o aparezcan duplicados por casos hijos.
    function primerasVerif(casos) {      // {número de WOT: {d: fecha del primer pase, de}} o null si no se pudo leer
      var porId = {}, padres = [];
      casos.forEach(function (c) {
        porId[val(c, 'sys_id')] = dv(c, 'number');
        var p = val(c, 'parent'); if (p) { porId[p] = dv(c, 'number'); padres.push(p); }
      });
      var ids = Object.keys(porId);
      if (!ids.length) return Promise.resolve({});
      var hist = {}, leido = false; verificadosHoy.historial = false;              // número de WOT -> [{d, t: 'V'|'R', de}]
      var anotar = function (n, d, t, de) { if (n && d && !isNaN(d)) (hist[n] = hist[n] || []).push({d: d, t: t, de: de}); };
      var porAudit = apiIN('sys_audit', ids, function (t) { return 'fieldname=u_pause_reason^documentkeyIN' + t.join(','); },
                         'documentkey,oldvalue,newvalue,sys_created_on').then(function (as) {
        leido = true; verificadosHoy.historial = true;
        as.forEach(function (a) {
          var nuevo = val(a, 'newvalue') + ' ' + dv(a, 'newvalue'), viejo = val(a, 'oldvalue') + ' ' + dv(a, 'oldvalue');
          var d = new Date(val(a, 'sys_created_on').replace(' ', 'T') + 'Z'), n = porId[val(a, 'documentkey')];
          if (/verific/i.test(nuevo)) anotar(n, d, 'V', 'historial');
          else if (/rechaz|no acept/i.test(nuevo) || (/verific/i.test(viejo) && !nuevo.trim())) anotar(n, d, 'R', 'historial');
        });
      }, function () {});
      var porComentario = padres.length ? apiIN('wm_order', padres, function (t) { return 'sys_idIN' + t.join(','); }, 'sys_id,comments,work_notes', 40).then(function (wos) {
        leido = true;
        wos.forEach(function (w) {
          // cada entrada empieza con "fecha hora - Autor (Comentarios adicionales)".
          // "Caso hijo … cerrado, verifique…" no es un pase a verificación: se descarta.
          var txt = dv(w, 'comments') + '\n' + dv(w, 'work_notes');
          var re = /(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}|\d{2}[\/-]\d{2}[\/-]\d{4} \d{2}:\d{2}:\d{2}) - [^\n]*\n([\s\S]*?)(?=\n\s*(?:\d{4}-\d{2}-\d{2}|\d{2}[\/-]\d{2}[\/-]\d{4}) \d{2}:\d{2}:\d{2} - |$)/g, m;
          while ((m = re.exec(txt))) {
            var n = porId[val(w, 'sys_id')];
            if (/(rechazad[oa]|no aceptad[oa]) por el cliente/i.test(m[2])) anotar(n, fechaEntrada(m[1]), 'R', 'comentario');
            else if (/espera la verificaci[oó]n del cliente/i.test(m[2]) && !/hijo/i.test(m[2])) anotar(n, fechaEntrada(m[1]), 'V', 'comentario');
          }
        });
      }, function () {}) : Promise.resolve();
      return Promise.all([porAudit, porComentario]).then(function () {
        if (!leido) return null;
        var primeros = {};
        Object.keys(hist).forEach(function (n) {
          var ev = hist[n].sort(function (a, b) { return a.d - b.d; }), valido = null;
          ev.forEach(function (e) { if (e.t === 'V' && !valido) valido = e; });   // el primero; los rechazos no cambian nada
          if (valido) primeros[n] = valido;
        });
        return primeros;
      });
    }
    // {número de WOT: "comentario 14:05"} de los que tuvieron su primer pase a verificación el DÍA del resumen
    function verificadosHoy(casos) {
      return primerasVerif(casos).then(function (primeros) {
        if (!primeros) return null;
        var hoy = {};
        Object.keys(primeros).forEach(function (n) {
          var valido = primeros[n];
          if (hoyLocal(valido.d)) {
            hoy[n] = valido.de + ' ' + ('0' + valido.d.getHours()).slice(-2) + ':' + ('0' + valido.d.getMinutes()).slice(-2);
          }
        });
        return hoy;
      });
    }

    function calcular(casos, venc, proy, vh) {
      var r = {resueltosDet: [], ingresados: 0, resueltos: 0, acumulados: 0, verificacion: 0, pausas: [], sinAtender: 0, claroSin: 0, sinNoche: 0,
               enMano: [], vencidos: 0, vencidosWO: [], emergencia: false};
      casos.forEach(function (c) {
        if (proyecto(c) !== proy) return;
        if (/cancel/i.test(dv(c, 'state'))) return;   // los cancelados no cuentan para nada
        var n = dv(c, 'number');
        var abierto = !cerrado(c);
        if (val(c, 'opened_at') && esHoy(val(c, 'opened_at'))) {
          r.ingresados++;
          if (/^[12]\b/.test(dv(c, 'priority')) || /^[12]$/.test(val(c, 'priority'))) r.emergencia = true;
        }
        // resueltos: los que hoy pasaron a "Verificación del cliente" (si no se pudo leer, los cerrados hoy)
        if (vh ? vh[n] : (!abierto && val(c, 'closed_at') && esHoy(val(c, 'closed_at')))) {
          r.resueltos++;
          r.resueltosDet.push((dv(c, 'parent') || n) + (vh && typeof vh[n] === 'string' ? ' (' + vh[n] + ')' : ' (cerrado hoy)'));
        }
        if (venc && venc[n] && !prioBaja(c)) {      // los de prioridad baja no cuentan como vencidos
          r.vencidos++;
          var wo = dv(c, 'parent') || n.replace(/^WOT/i, 'WO');
          if (r.vencidosWO.indexOf(wo) < 0) r.vencidosWO.push(wo);
        }
        if (!abierto) return;
        r.acumulados++;
        var pausa = dv(c, 'u_pause_reason').trim();
        var estado = dv(c, 'state');
        if (pausa && VERIFICACION.test(pausa)) r.verificacion++;
        else if (pausa) r.pausas.push(pausa);
        else if (/work in progress|en curso/i.test(estado) || enCamino(c)) r.enMano.push(cliente(c));   // aceptado / en camino = en mano
        else {
          r.sinAtender++;
          if (cliente(c) === 'CLR') r.claroSin++;
          var p12 = /^[12]$/.test(val(c, 'priority')) || /^[12]\b/.test(dv(c, 'priority'));
          if (!p12 && fueraDeVentana(val(c, 'opened_at'))) r.sinNoche++;   // GPON: de P3 para abajo se trabaja de 7 a 19 (P1/P2 siempre)
        }
      });
      if (!venc) r.vencidos = '?';
      return r;
    }

    // ingresó después de las 19 (o antes de las 7): fuera de la ventana de trabajo de GPON
    function fueraDeVentana(utc) {
      if (!utc) return false;
      var h = new Date(utc.replace(' ', 'T') + 'Z').getHours();
      return h >= 19 || h < 7;
    }

    // opened_at / closed_at vienen en UTC ("2026-10-24 13:05:00"); se comparan con el día de hoy en la hora de la PC
    function esHoy(utc) {                              // ¿cae en el día del resumen (hoy, o el elegido), en hora de Buenos Aires?
      return isoAR(new Date(utc.replace(' ', 'T') + 'Z').getTime()) === iso(DIA);
    }

    function enManoTxt(lista, conCliente) {
      if (lista === null) return '—';
      if (!lista.length) return '0';
      if (!conCliente) return String(lista.length);
      var partes = contar(lista.map(function (x) { return x || 'sin cliente'; }));
      return lista.length + ' / ' + partes.map(function (p) { return p[1] + ' - ' + p[0]; }).join(' / ');
    }

    function saludo() {                              // 6 a 12 días · 12 a 20 tardes · 20 a 6 noches
      var h = new Date().getHours();
      return h >= 6 && h < 12 ? 'Buenos días' : h >= 12 && h < 20 ? 'Buenas tardes' : 'Buenas noches';
    }

    function vencTxt(r) {               // "2 / WO0096818 / WO0096820"
      if (r.vencidos === '?' || !r.vencidos) return String(r.vencidos);
      return r.vencidos + ' / ' + r.vencidosWO.join(' / ');
    }

    function texto(casos, venc, vh, solo) {
      var L = calcular(casos, venc, 'lineales', vh);
      var G = calcular(casos, venc, 'gpon', vh);
      if (!esDiaHoy()) {
        // acumulados, verificación, pausados, sin atender y en mano son "cómo está la bandeja ahora":
        // de un día anterior no se pueden saber, quedan con —
        [L, G].forEach(function (r) {
          r.acumulados = r.verificacion = r.sinAtender = r.claroSin = '—'; r.sinNoche = 0;
          r.pausas = []; r.pausasTxt = '—'; r.enMano = null;
        });
      }
      var t = [];
      t.push(esDiaHoy() ? saludo() + ';' : 'Resumen del ' + ('0' + DIA.getDate()).slice(-2) + '/' + ('0' + (DIA.getMonth() + 1)).slice(-2) + '/' + DIA.getFullYear());
      if (solo !== 'GPON') {
      t.push('', '*Lineales*', '');
      t.push('Casos ingresados: ' + L.ingresados);
      t.push('Casos resueltos: ' + L.resueltos);
      t.push('Casos totales acumulados: ' + L.acumulados);
      t.push('Casos en verificación: ' + L.verificacion);
      t.push('Casos pausados: ' + (L.pausasTxt || L.pausas.length));
      contar(L.pausas).forEach(function (p) { t.push('- ' + p[1] + ' ' + p[0]); });
      t.push('');
      t.push('Casos vencidos: ' + vencTxt(L));
      t.push('Casos totales sin atender: ' + L.sinAtender);
      t.push('Casos de Claro sin atender: ' + L.claroSin);
      t.push('Casos en mano: ' + enManoTxt(L.enMano, true));
      }
      if (solo !== 'Lineales') {
      t.push.apply(t, (solo ? [''] : ['', '']).concat(['*GPON*', '']));   // con los dos, doble renglón antes de GPON
      t.push('Casos ingresados: ' + G.ingresados);
      t.push('Casos resueltos : ' + G.resueltos);
      t.push('Casos acumulados: ' + G.acumulados);
      t.push('Casos en verificacion: ' + G.verificacion);
      t.push('Casos pausados: ' + (G.pausasTxt || G.pausas.length));
      contar(G.pausas).forEach(function (p) { t.push('* ' + (p[1] > 1 ? p[1] + ' ' : '') + p[0]); });
      t.push('');
      t.push('Casos vencidos: ' + vencTxt(G));
      t.push('Casos sin atender: ' + G.sinAtender + (G.sinNoche ? ' (' + G.sinNoche + ' post 19:00 hs)' : ''));
      t.push('Alguna emergencia: ' + (G.emergencia ? 'sí' : 'no'));
      t.push('Casos en mano: ' + enManoTxt(G.enMano, false));
      }
      var num = function (r) {             // los números del /status, para guardar el cierre del día
        return {ingresados: r.ingresados, resueltos: r.resueltos, acumulados: r.acumulados, verificacion: r.verificacion,
                pausados: Array.isArray(r.pausas) ? r.pausas.length : r.pausas, pausas: Array.isArray(r.pausas) ? contar(r.pausas) : [],
                vencidos: r.vencidos, vencidosWO: r.vencidosWO || [], sinAtender: r.sinAtender, claroSin: r.claroSin, sinNoche: r.sinNoche || 0,
                enMano: Array.isArray(r.enMano) ? r.enMano.length : null, enManoTxt: r.enMano ? enManoTxt(r.enMano, true) : '—', emergencia: !!r.emergencia};
      };
      return {dia: new Date(DIA.getTime()), hoy: esDiaHoy(), texto: t.join('\n'), sinSla: !venc, sinVerif: !vh, datos: {lineales: num(L), gpon: num(G)},
              detalle: 'Resueltos Lineales: ' + (L.resueltosDet.join(', ') || 'ninguno') + ' · GPON: ' + (G.resueltosDet.join(', ') || 'ninguno')};
    }

    // ---------- pantalla ----------
    function montar() {
    var css = document.createElement('style');
    css.textContent =
      '#mbs-res-btn{position:fixed;right:18px;bottom:18px;z-index:2147483000;background:#1b5b8b;color:#fff;font:700 13px "Segoe UI",Arial;' +
      'border:0;border-radius:22px;padding:9px 15px;box-shadow:0 3px 10px rgba(0,0,0,.25);cursor:pointer;opacity:.9}' +
      '#mbs-res-btn:hover{opacity:1}' +
      '#mbs-res{position:fixed;right:18px;bottom:18px;z-index:2147483001;width:380px;max-height:calc(100vh - 40px);display:flex;flex-direction:column;' +
      'background:#fff;color:#1f2937;border:1px solid #cfd6de;border-radius:10px;box-shadow:0 8px 28px rgba(0,0,0,.18);font:13px "Segoe UI",Arial}' +
      '#mbs-res .h{display:flex;align-items:center;padding:10px 12px;border-bottom:1px solid #eef0f2}' +
      '#mbs-res .h b{font-size:14px}#mbs-res .h span{margin-left:auto;color:#9ca3af;cursor:pointer;font-size:16px}' +
      '#mbs-res .sub{padding:6px 12px;color:#6b7280;font-size:11.5px;background:#f8fafc;border-bottom:1px solid #eef0f2}' +
      '#mbs-res .sub.av{color:#b45309}' +
      '#mbs-res textarea{flex:1;min-height:420px;border:0;outline:0;resize:none;padding:10px 14px;font:12.5px/1.45 "Segoe UI",Arial;color:#1f2937}' +
      '#mbs-res .ft{display:flex;gap:8px;padding:10px 12px;border-top:1px solid #eef0f2}' +
      '#mbs-res .ft button{border-radius:7px;padding:8px 12px;font:600 13px "Segoe UI",Arial;cursor:pointer}' +
      '#mbs-res .b1{flex:1;background:#1b5b8b;color:#fff;border:0}#mbs-res .b2{background:#fff;border:1px solid #cfd6de;color:#1f2937}';
    document.head.appendChild(css);

    // el resumen de turno ya no está en el menú: se pide por Telegram con /status (usa armar())
    }

    function abrir(fechaElegida) {
      var p = document.getElementById('mbs-res');
      if (p) p.remove();
      p = document.createElement('div');
      p.id = 'mbs-res';
      var hoy = new Date(); hoy.setHours(0, 0, 0, 0);
      var dia = fechaElegida instanceof Date ? fechaElegida : hoy;
      var esHoyElegido = dia.getTime() === hoy.getTime();
      p.innerHTML = '<div class="h"><b>Resumen de turno</b>' +
        '<input type="date" class="fecha" style="margin-left:10px;font:12px \'Segoe UI\',Arial;border:1px solid #cfd6de;border-radius:6px;padding:2px 4px" max="' + iso(hoy) + '" value="' + iso(dia) + '">' +
        '<span title="Cerrar">✕</span></div>' +
        '<div class="sub">' + (esHoyElegido ? 'Hoy · desde las 00:00' : 'Día anterior: acumulados, pausados y en mano no se pueden saber (—)') + ' · podés corregir el texto antes de copiar</div>' +
        '<textarea spellcheck="false">Buscando los casos del día…</textarea>' +
        '<div class="ft"><button class="b1">Copiar para WhatsApp</button><button class="b2">Actualizar</button></div>';
      document.body.appendChild(p);
      var ta = p.querySelector('textarea'), sub = p.querySelector('.sub'), b1 = p.querySelector('.b1');
      p.querySelector('.h span').onclick = function () { p.remove(); };
      p.querySelector('.b2').onclick = function () { abrir(dia); };
      p.querySelector('.fecha').onchange = function () {
        var v = this.value; if (!v) return;
        var x = v.split('-'); abrir(new Date(+x[0], x[1] - 1, +x[2]));
      };
      b1.onclick = function () {
        GM_setClipboard(ta.value, 'text');
        b1.textContent = '✓ Copiado';
        setTimeout(function () { b1.textContent = 'Copiar para WhatsApp'; }, 1800);
      };
      armar(dia).then(function (r) {
        ta.value = r.texto;
        var avisos = [];
        if (r.sinSla) avisos.push('No pude leer los SLA: completá "Casos vencidos" a mano (está con ?)');
        if (r.sinVerif) avisos.push('No pude ver qué casos pasaron hoy a verificación: "resueltos" son los cerrados hoy');
        if (avisos.length) { sub.textContent = avisos.join(' · '); sub.className = 'sub av'; }
        var det = document.createElement('div'); det.className = 'sub'; det.textContent = r.detalle; sub.after(det);   // para revisar qué contó
      }, function (e) {
        ta.value = 'No pude traer los casos.\n\n' + e.message;
      });
    }
    // ---------- resúmenes de período: /semana (y automático los lunes) y /mes (y automático el 1°) ----------
    var DIAS_SEM = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
    var MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    function dm(d) { return ('0' + d.getDate()).slice(-2) + '/' + ('0' + (d.getMonth() + 1)).slice(-2); }
    function deUtc(t) { return t ? new Date(t.replace(' ', 'T') + 'Z') : null; }
    function lunesDe(d) { var l = new Date(d.getTime()); l.setHours(0, 0, 0, 0); l.setDate(l.getDate() - ((l.getDay() + 6) % 7)); return l; }

    // Junta los números de un período [desde, hasta] (fechas locales, días completos)
    function periodo(desde, hasta) {
      var finP = new Date(hasta.getTime()); finP.setHours(23, 59, 59, 999);
      var dentro = function (d) { return d && d >= desde && d <= finP; };
      var ini = "javascript:gs.dateGenerate('" + iso(desde) + "','start')", fin = "javascript:gs.dateGenerate('" + iso(hasta) + "','end')";
      var q = grupoQ() + '^opened_at<=' + fin + '^active=true^ORclosed_at>=' + ini;
      var campos = 'sys_id,number,parent,active,state,priority,opened_at,closed_at,assignment_group,service_offering,cmdb_ci,work_start';
      return api('wm_task', q, campos).then(function (casos) {
        var vistos = {};
        casos = casos.filter(function (r) {
          var n = dv(r, 'number'); if (vistos[n] || /cancel/i.test(dv(r, 'state'))) return false; vistos[n] = 1; return true;
        });
        var ids = [], dePadre = {}, porId = {};
        casos.forEach(function (r) {
          ids.push(val(r, 'sys_id')); porId[val(r, 'sys_id')] = dv(r, 'number');
          var p = val(r, 'parent'); if (p) { ids.push(p); dePadre[p] = dv(r, 'number'); }
        });
        var slas = ids.length ? apiIN('task_sla', ids, function (t) { return 'taskIN' + t.join(',') + '^has_breached=true'; }, 'task,sla,stage,planned_end_time,original_breach_time')
          .catch(function () { return null; }) : Promise.resolve([]);
        return Promise.all([Promise.resolve({}), slas]).then(function (res) {   // "Resueltos" ya no va: se muestran los cerrados
          var prim = res[0] || {}, venc = {}, vencAlguna = {};
          (res[1] || []).forEach(function (sv) {
            if (!/neto/i.test(dv(sv, 'sla'))) return;
            if (/cancel/i.test(val(sv, 'stage') + ' ' + dv(sv, 'stage'))) return;   // SLA cancelado: no cuenta
            var d = deUtc(val(sv, 'original_breach_time') || val(sv, 'planned_end_time'));
            var n = porId[val(sv, 'task')] || dePadre[val(sv, 'task')];
            if (n) vencAlguna[n] = 1;                                      // se venció alguna vez (para "en término")
            if (n && dentro(d) && d.getTime() <= Date.now()) venc[n] = 1;
          });
          var calc = function (proy) {
            var r = {ing: 0, res: 0, venc: [], vencBaja: [], vencCli: [], emerg: 0, clientes: [], porDia: {}, vDia: {}, cliIng: {}, cliVen: {}, cliDia: {}, cerr: 0, cerrVenc: 0, cerrTodos: 0};
            casos.forEach(function (c) {
              if (proyecto(c) !== proy) return;
              var n = dv(c, 'number'), ab = deUtc(val(c, 'opened_at'));
              if (dentro(ab)) {
                r.ing++;
                if (/^[12]$/.test(val(c, 'priority')) || /^[12]\b/.test(dv(c, 'priority'))) r.emerg++;
                if (proy === 'lineales') r.clientes.push(cliente(c) || 'otro');
                var k = iso(ab); r.porDia[k] = (r.porDia[k] || 0) + 1;
                if (vencAlguna[n] && !prioBaja(c)) r.vDia[k] = (r.vDia[k] || 0) + 1;   // gráficos: vencidos por día de ingreso
                if (proy === 'lineales') {                                             // gráfico por cliente
                  var cl = cliente(c) || 'Otros'; r.cliIng[cl] = (r.cliIng[cl] || 0) + 1;
                  if (vencAlguna[n] && !prioBaja(c)) r.cliVen[cl] = (r.cliVen[cl] || 0) + 1;
                  var cd = r.cliDia[k] = r.cliDia[k] || {}; cd[cl] = cd[cl] || [0, 0]; cd[cl][0]++;   // tablero: por cliente y día
                  if (vencAlguna[n] && !prioBaja(c)) cd[cl][1]++;
                }
              }
              if (prim[n] && dentro(prim[n].d)) r.res++;
              if (venc[n]) (prioBaja(c) ? r.vencBaja : r.venc).push(dv(c, 'parent') || n);   // baja: aparte, no afecta el % en término
              if (venc[n] && !prioBaja(c) && proy === 'lineales') r.vencCli.push(cliente(c) || 'otro');
              // en término: de los CERRADOS en el período (sin cancelados ni prioridad baja), cuántos sin SLA neto vencido
              if (val(c, 'active') === 'false' && dentro(deUtc(val(c, 'closed_at')))) r.cerrTodos++;   // cerrados en el período (todas las prioridades)
              if (val(c, 'active') === 'false' && dentro(deUtc(val(c, 'closed_at'))) && !prioBaja(c)) {
                r.cerr++;
                if (vencAlguna[n]) r.cerrVenc++;
              }
            });
            // en término = ingresados del período que no se vencieron (igual que el gráfico). Cada vencido cuenta
            // en la semana en que se venció, así no se cuenta dos veces ni se pierde
            r.enTerm = Math.max(r.ing - r.venc.length, 0);
            r.pct = r.ing ? Math.round(r.enTerm * 100 / r.ing) : null;
            return r;
          };
          var cis = contar(casos.filter(function (c) { return dentro(deUtc(val(c, 'opened_at'))) && dv(c, 'cmdb_ci'); })
                                .map(function (c) { return dv(c, 'cmdb_ci'); }))
                    .filter(function (p) { return p[1] > 1; }).sort(function (a, b) { return b[1] - a[1]; });
          // tablero, vista Día: el detalle de cada caso del período (incluye los que venían de antes y seguían abiertos)
          var lista = casos.map(function (c) {
            var pr = proyecto(c); if (pr !== 'lineales' && pr !== 'gpon') return null;
            var n = dv(c, 'number'), ci = dv(c, 'cmdb_ci'), ab = deUtc(val(c, 'opened_at'));
            var ce = val(c, 'active') === 'false' && val(c, 'closed_at') ? deUtc(val(c, 'closed_at')) : null;
            if (!ab) return null;
            return {wot: n, wo: dv(c, 'parent') || n, proyecto: pr, abierto: ab.toISOString(), cerrado: ce ? ce.toISOString() : '',
                    prio: String(val(c, 'priority') || '').replace(/\D/g, '').slice(0, 1),
                    cli: pr === 'lineales' ? (cliente(c) || 'Otros') : (ramaDe(ci) ? ci.split('-')[0].toUpperCase() : 'Otros'),
                    vencido: !!vencAlguna[n] && !prioBaja(c), baja: prioBaja(c)};
          }).filter(Boolean);
          return {L: calc('lineales'), G: calc('gpon'), cis: cis, sinVerif: false, sinSla: res[1] === null, casos: casos, lista: lista};
        });
      });
    }
    // textos comunes
    function vencTxtP(r) { return r.venc.length ? r.venc.length + ' / ' + r.venc.join(' / ') : '0'; }
    function vencBajaTxt(r) { return r.vencBaja.length ? ['Vencidos (prioridad baja): ' + esc(r.vencBaja.length + ' / ' + r.vencBaja.join(' / '))] : []; }
    function cumplTxt(r) {
      if (r.pct === null) return 'En término: — (sin ingresados)';
      return 'En término: ' + r.pct + '% (' + r.enTerm + ' de ' + r.ing + (r.ing === 1 ? ' ingresado)' : ' ingresados)');
    }
    function diaCargado(r) {
      var top = Object.keys(r.porDia).sort(function (a, b) { return r.porDia[b] - r.porDia[a]; })[0];
      if (!top) return null;
      var x = top.split('-'), dd = new Date(+x[0], x[1] - 1, +x[2]);
      return 'Día más cargado: ' + DIAS_SEM[dd.getDay()] + ' ' + dm(dd) + ' (' + r.porDia[top] + (r.porDia[top] === 1 ? ' caso)' : ' casos)');
    }
    function semanaCargada(r) {
      var porSem = {};
      Object.keys(r.porDia).forEach(function (k) { var x = k.split('-'), l = iso(lunesDe(new Date(+x[0], x[1] - 1, +x[2]))); porSem[l] = (porSem[l] || 0) + r.porDia[k]; });
      var top = Object.keys(porSem).sort(function (a, b) { return porSem[b] - porSem[a]; })[0];
      if (!top) return null;
      var x = top.split('-'), l = new Date(+x[0], x[1] - 1, +x[2]), d = new Date(l.getTime()); d.setDate(d.getDate() + 6);
      return 'Semana más cargada: ' + dm(l) + ' al ' + dm(d) + ' (' + porSem[top] + (porSem[top] === 1 ? ' caso)' : ' casos)');
    }
    function vencCliTxt(r) {             // "Vencidos por cliente: 2 CLR · 1 EDN" (solo Lineales, sin prioridad baja)
      return r.vencCli && r.vencCli.length ? ['Vencidos por cliente: ' + esc(contar(r.vencCli).sort(function (a, b) { return b[1] - a[1]; })
                                                 .map(function (p) { return p[1] + ' ' + p[0]; }).join(' · '))] : [];
    }
    function porCliente(r) {
      return r.clientes.length ? 'Por cliente: ' + esc(contar(r.clientes).sort(function (a, b) { return b[1] - a[1]; })
                                                   .map(function (p) { return p[1] + ' ' + p[0]; }).join(' · ')) : null;
    }
    function avisosDatos(d) {
      var o = [];
      if (d.sinVerif) o.push('⚠️ <i>No pude ver los pases a verificación: "Resueltos" puede estar incompleto</i>');
      if (d.sinSla) o.push('⚠️ <i>No pude leer los SLA: "Vencidos" queda incompleto</i>');
      return o.length ? ['', o.join('\n')] : [];
    }
    var SEP = ['', '━━━━━━━━━━━━━━━━━━━━', ''];

    // Semana de lunes a domingo. Sin fecha: la semana pasada (el automático de los lunes). Con fecha: la semana que
    // la contiene (/semana a mano pasa hoy = semana en curso, del lunes hasta hoy).
    function semana(fechaRef) {
      var ref = fechaRef ? new Date(fechaRef.getTime()) : new Date(Date.now() - 7 * 864e5);
      var lunes = lunesDe(ref), domingo = new Date(lunes.getTime()); domingo.setDate(domingo.getDate() + 6);
      return periodo(lunes, domingo).then(function (d) {
        var L = d.L, G = d.G, hoy0 = new Date(); hoy0.setHours(0, 0, 0, 0);
        var encurso = domingo >= hoy0;           // semana en curso: va del lunes hasta hoy
        ultimo = {tipo: 'semana', desde: lunes, hasta: encurso ? hoy0 : domingo, hastaTitulo: domingo, L: L, G: G};
        var out = ['📅 <b>Resumen semanal</b> · ' + dm(lunes) + ' al ' + (encurso ? dm(hoy0) + ' <i>(semana en curso)</i>' : dm(domingo)), '', '🔧 <b>Lineales</b>', '',
                   'Ingresados: ' + L.ing, 'Cerrados: ' + L.cerrTodos, 'Vencidos: ' + esc(vencTxtP(L))].concat(vencCliTxt(L), vencBajaTxt(L), [cumplTxt(L)]);
        if (porCliente(L)) out.push(porCliente(L));
        if (diaCargado(L)) out.push(diaCargado(L));
        out = out.concat(SEP, ['📡 <b>GPON</b>', '', 'Ingresados: ' + G.ing, 'Cerrados: ' + G.cerrTodos, 'Vencidos: ' + esc(vencTxtP(G))], vencBajaTxt(G), [cumplTxt(G),
                               'Emergencias (P1/P2): ' + G.emerg]);
        if (diaCargado(G)) out.push(diaCargado(G));
        var cis = d.cis.slice(0, 5);
        if (cis.length) { out = out.concat(SEP, ['🔁 <b>CIs que más se repitieron</b>']); cis.forEach(function (p) { out.push('• ' + esc(p[0]) + ' · ' + p[1] + ' casos'); }); }
        return out.concat(avisosDatos(d)).join('\n');
      });
    }

    // /rango: entre dos fechas cualquiera (hasta 3 meses). Mismo formato que /semana; gráficos si son hasta 31 días.
    function rango(desde, hasta) {
      return periodo(desde, hasta).then(function (d) {
        var L = d.L, G = d.G, dias = Math.round((hasta - desde) / 864e5) + 1;
        ultimo = dias <= 31 ? {tipo: dias <= 10 ? 'semana' : 'mes', desde: desde, hasta: hasta, L: L, G: G,
                               cuando: 'Del ' + dm(desde) + ' al ' + dm(hasta), pieTxt: 'el período'} : null;
        var extra = function (r) { var o = []; if (dias > 13 && semanaCargada(r)) o.push(semanaCargada(r)); if (diaCargado(r)) o.push(diaCargado(r)); return o; };
        var out = ['📆 <b>Resumen</b> · ' + dm(desde) + (desde.getFullYear() !== hasta.getFullYear() ? '/' + desde.getFullYear() : '') + ' al ' + dm(hasta) +
                   ' <i>(' + dias + (dias === 1 ? ' día)' : ' días)') + '</i>', '', '🔧 <b>Lineales</b>', '',
                   'Ingresados: ' + L.ing, 'Cerrados: ' + L.cerrTodos, 'Vencidos: ' + esc(vencTxtP(L))].concat(vencCliTxt(L), vencBajaTxt(L), [cumplTxt(L)]);
        if (porCliente(L)) out.push(porCliente(L));
        out = out.concat(extra(L), SEP, ['📡 <b>GPON</b>', '', 'Ingresados: ' + G.ing, 'Cerrados: ' + G.cerrTodos, 'Vencidos: ' + esc(vencTxtP(G))], vencBajaTxt(G),
                         [cumplTxt(G), 'Emergencias (P1/P2): ' + G.emerg], extra(G));
        var cis = d.cis.slice(0, 5);
        if (cis.length) { out = out.concat(SEP, ['🔁 <b>CIs que más se repitieron</b>']); cis.forEach(function (p) { out.push('• ' + esc(p[0]) + ' · ' + p[1] + ' casos'); }); }
        return out.concat(avisosDatos(d)).join('\n');
      });
    }

    // /dia: un día (hoy en curso, o el que se pida), comparado con el día anterior y con el promedio de ese día de la
    // semana (las 4 anteriores). Suma: turnos, zonas, cerrados el mismo día, demora en arrancar,
    // tiempo de resolución, pases a verificación y pausas por Nodo.
    var TURNOS = [['Mañana', 6, 14], ['Tarde', 14, 22], ['Noche', 22, 6]];   // horas de ingreso (la noche cruza las 00)
    function dia(f) {
      var d0 = new Date(f.getTime()); d0.setHours(0, 0, 0, 0);
      var fin = new Date(d0.getTime()); fin.setHours(23, 59, 59, 999);
      var ant = new Date(d0.getTime()); ant.setDate(ant.getDate() - 1);
      var hoy0 = new Date(); hoy0.setHours(0, 0, 0, 0);
      var encurso = d0.getTime() === hoy0.getTime();
      // mismo día de la semana, las 4 anteriores: una sola consulta de ingresos (sin SLA)
      var ini4 = new Date(d0.getTime()); ini4.setDate(ini4.getDate() - 28);
      var q4 = grupoQ() + "^opened_at>=javascript:gs.dateGenerate('" + iso(ini4) + "','start')^opened_at<=javascript:gs.dateGenerate('" + iso(ant) + "','end')";
      var habitual = api('wm_task', q4, 'number,state,opened_at,assignment_group').then(function (rs) {
        var vistos = {}, cuenta = {lineales: 0, gpon: 0};
        rs.forEach(function (c) {
          var n = dv(c, 'number'), ab = deUtc(val(c, 'opened_at'));
          if (vistos[n] || /cancel/i.test(dv(c, 'state')) || !ab || ab.getDay() !== d0.getDay()) return; vistos[n] = 1;
          var pr = proyecto(c); if (cuenta[pr] !== undefined) cuenta[pr]++;
        });
        return {lineales: cuenta.lineales / 4, gpon: cuenta.gpon / 4};
      }).catch(function () { return null; });
      var pases = sbRpc('bot_dispenser', {p_semana: null, p_ganador: null}).then(function (antes) {
        return dispenser(d0, encurso ? new Date() : fin, antes && antes.nombres);
      }).catch(function () { return null; });
      // simultaneidad al ingresar (tabla simult_ingresos de Supabase; si no existe o no hay datos, no se muestra)
      var finMas = new Date(fin.getTime() + 1);
      var simul = sbRpc('simult_rango', {p_desde: d0.toISOString(), p_hasta: finMas.toISOString()}).catch(function () { return null; });
      return Promise.all([periodo(d0, d0), periodo(ant, ant).catch(function () { return null; }), habitual, pases, simul]).then(function (r) {
        var d = r[0], a = r[1], hab = r[2], ps = r[3], sim = r[4];
        ultimo = null;                                    // un solo día: sin gráficos
        var nomAnt = encurso ? 'ayer' : DIAS_SEM[ant.getDay()] + ' ' + dm(ant);
        var vs = function (y) { return y === null || y === undefined ? '' : ' <i>(' + nomAnt + ' ' + y + ')</i>'; };
        var uno = function (n) { return String(Math.round(n * 10) / 10).replace('.', ','); };
        var hoyDe = function (proy) {                     // ingresados del día de ese proyecto
          return d.casos.filter(function (c) { var ab = deUtc(val(c, 'opened_at')); return proyecto(c) === proy && ab && ab >= d0 && ab <= fin; });
        };
        var turnos = function (cs) {
          if (!cs.length) return [];
          var t = TURNOS.map(function (x) {
            return cs.filter(function (c) { var h = deUtc(val(c, 'opened_at')).getHours(); return x[1] < x[2] ? h >= x[1] && h < x[2] : h >= x[1] || h < x[2]; }).length;
          });
          var porHora = {}; cs.forEach(function (c) { var h = deUtc(val(c, 'opened_at')).getHours(); porHora[h] = (porHora[h] || 0) + 1; });
          var pico = Object.keys(porHora).sort(function (x, y) { return porHora[y] - porHora[x] || x - y; })[0];
          var o = ['Por turno: ' + TURNOS.map(function (x, i) { return x[0] + ' ' + t[i]; }).join(' · ')];
          if (porHora[pico] > 1) o.push('Hora pico: ' + ('0' + pico).slice(-2) + ' a ' + ('0' + ((+pico + 1) % 24)).slice(-2) + ' h (' + porHora[pico] + ' casos)');
          return o;
        };
        var destino = function (cs) {                     // de los ingresados del día: cuántos se cerraron ese mismo día (vale para días viejos)
          if (!cs.length) return [];
          var cerr = cs.filter(function (c) { var ce = deUtc(val(c, 'closed_at')); return val(c, 'active') === 'false' && ce && ce <= fin; }).length;
          var quedan = cs.length - cerr;
          return ['Cerrados el mismo día: ' + cerr + ' de ' + cs.length + ' · ' + (encurso ? 'siguen abiertos: ' : 'quedaron abiertos: ') + quedan];
        };
        var durTxt = function (ms) {
          var m = Math.round(ms / 60000), dd = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mi = m % 60;
          return dd ? dd + ' d ' + h + ' h' : h ? h + ' h' + (mi ? ' ' + mi + ' min' : '') : mi + ' min';
        };
        var woDe = function (c) { return dv(c, 'parent') || dv(c, 'number'); };
        var resolucion = function (proy) {                // casos cerrados en el día: desde que entraron hasta que se cerraron
          var cs = d.casos.filter(function (c) { var ce = deUtc(val(c, 'closed_at')); return proyecto(c) === proy && val(c, 'active') === 'false' && ce && ce >= d0 && ce <= fin && deUtc(val(c, 'opened_at')); })
                          .map(function (c) { return {c: c, t: deUtc(val(c, 'closed_at')) - deUtc(val(c, 'opened_at'))}; }).filter(function (x) { return x.t > 0; })
                          .sort(function (x, y) { return x.t - y.t; });
          if (!cs.length) return [];
          var prom = cs.reduce(function (s0, x) { return s0 + x.t; }, 0) / cs.length;
          var o = ['Tiempo de resolución (cerrados en el día): promedio ' + durTxt(prom)];
          if (cs.length > 1) o.push('Más rápido: ' + esc(woDe(cs[0].c)) + ' en ' + durTxt(cs[0].t) + ' · más lento: ' + esc(woDe(cs[cs.length - 1].c)) + ' en ' + durTxt(cs[cs.length - 1].t));
          return o;
        };
        var llegada = function (cs) {                     // ingresados del día: desde que entraron hasta que se arrancó a trabajar
          var xs = cs.map(function (c) { var ws = deUtc(val(c, 'work_start')), ab = deUtc(val(c, 'opened_at')); return ws && ab && ws > ab ? {c: c, t: ws - ab} : null; })
                     .filter(Boolean);
          if (!xs.length) return [];
          var prom = xs.reduce(function (s0, x) { return s0 + x.t; }, 0) / xs.length;
          var lentos = xs.filter(function (x) { return x.t > 2 * 36e5; }).sort(function (x, y) { return y.t - x.t; });
          var o = ['Demora en arrancar (ingreso → en curso): promedio ' + durTxt(prom) + (xs.length < cs.length ? ' <i>(' + xs.length + ' de ' + cs.length + ' arrancados)</i>' : '')];
          if (lentos.length) o.push('Más de 2 h: ' + lentos.length + ' · ' + lentos.slice(0, 3).map(function (x) { return esc(woDe(x.c)) + ' (' + durTxt(x.t) + ')'; }).join(' · '));
          return o;
        };
        var zonas = function (cs) {
          var z = {}; cs.forEach(function (c) { var m = /_([A-Z]{4})_BA$/i.exec(dv(c, 'service_offering')); var k = m ? m[1].toUpperCase() : 'otra'; z[k] = (z[k] || 0) + 1; });
          var ks = Object.keys(z).sort(function (x, y) { return z[y] - z[x]; });
          return ks.length ? ['Por zona: ' + ks.map(function (k) { return z[k] + ' ' + k; }).join(' · ')] : [];
        };
        var habTxt = function (proy, ing) {
          if (!hab) return [];
          var h = hab[proy], dif = ing - h;
          var como = Math.abs(dif) < 1 ? 'normal' : dif > 0 ? 'más que lo habitual' : 'menos que lo habitual';
          return ['Un ' + DIAS_SEM[d0.getDay()] + ' promedio: ' + uno(h) + ' ingresados → ' + (encurso ? 'por ahora ' : '') + como];
        };
        var simTxt = function (proy) {                   // 🧮 cuántos había en mano y en espera cuando entró cada caso
          var xs = (sim || []).filter(function (x) { return String(x.proyecto || '').toLowerCase() === proy; });
          if (!xs.length) return [];
          var pr = function (k) { return uno(xs.reduce(function (s0, x) { return s0 + (x[k] || 0); }, 0) / xs.length); };
          var cargados = xs.filter(function (x) { return (x.en_mano || 0) + (x.en_espera || 0) >= 4; });
          var peor = xs.slice().sort(function (x, y) { return (y.en_mano + y.en_espera) - (x.en_mano + x.en_espera); })[0];
          var hh = function (t) { var z = new Date(t); return ('0' + z.getHours()).slice(-2) + ':' + ('0' + z.getMinutes()).slice(-2); };
          var o = ['🧮 Al ingresar (' + xs.length + ' registrados): promedio ' + pr('en_mano') + ' en mano · ' + pr('en_espera') + ' en espera · ' + pr('en_pausa') + ' en pausa',
                   'Entraron con 4 o más en mano + espera: ' + cargados.length + ' de ' + xs.length];
          if (peor && peor.en_mano + peor.en_espera > 0)
            o.push('Más cargado: ' + esc(peor.wo || peor.wot) + ' a las ' + hh(peor.abierto || peor.detectado) + ' con ' + peor.en_mano + ' en mano y ' + peor.en_espera + ' en espera');
          return o;
        };
        var bloque = function (p, pa, proy) {
          var cs = hoyDe(proy);
          var o = ['Ingresados: ' + p.ing + vs(pa && pa.ing)].concat(habTxt(proy, p.ing), turnos(cs), zonas(cs), destino(cs), llegada(cs), simTxt(proy), ['',
                   'Cerrados en el día: ' + p.cerrTodos + vs(pa && pa.cerrTodos)], resolucion(proy), ['Vencidos: ' + esc(vencTxtP(p))],
                   proy === 'gpon' ? [] : vencCliTxt(p), vencBajaTxt(p), [cumplTxt(p)]);
          if (proy === 'gpon') o.push('Emergencias (P1/P2): ' + p.emerg);
          else if (porCliente(p)) o.push(porCliente(p));
          return o;
        };
        var out = ['📌 <b>Resumen del día</b> · ' + DIAS_SEM[d0.getDay()] + ' ' + dm(d0) + (encurso ? ' <i>(en curso)</i>' : ''), '', '🔧 <b>Lineales</b>', '']
          .concat(bloque(d.L, a && a.L, 'lineales'));
        if (ps) {                                         // pases a verificación de Lineales en el día, por dispatcher
          var cuenta = {}, sin = 0;
          ps.casos.forEach(function (c) { if (c.quien) cuenta[c.quien] = (cuenta[c.quien] || 0) + 1; else sin++; });
          var quienes = Object.keys(cuenta).sort(function (x, y) { return cuenta[y] - cuenta[x]; });
          out.push('', '✅ Pasados a verificación: ' + ps.casos.length + (quienes.length ? ' · ' + quienes.map(function (q) { return esc(q) + ' ' + cuenta[q]; }).join(' · ') : '') +
                   (sin ? ' · sin dueño ' + sin : ''));
          var pat = ps.pateos || {}, pq = Object.keys(pat).sort(function (x, y) { return pat[y] - pat[x]; });
          var totPat = pq.reduce(function (s0, q) { return s0 + pat[q]; }, 0);
          out.push('🦵 Pausados por Nodo/Falla Red del Cliente: ' + totPat + (pq.length ? ' · ' + pq.map(function (q) { return esc(q) + ' ' + pat[q]; }).join(' · ') : ''));
        }
        out = out.concat(SEP, ['📡 <b>GPON</b>', ''], bloque(d.G, a && a.G, 'gpon'));
        var cis = d.cis.slice(0, 5);
        if (cis.length) { out = out.concat(SEP, ['🔁 <b>CIs repetidos en el día</b>']); cis.forEach(function (p) { out.push('• ' + esc(p[0]) + ' · ' + p[1] + ' casos'); }); }
        out.push('', '<i>Turnos por hora de ingreso: mañana 06–14 · tarde 14–22 · noche 22–06. Tiempos brutos (con pausas).</i>');
        return out.concat(avisosDatos(d)).join('\n');
      });
    }

    // Mes calendario. Sin fecha: el mes pasado (el automático del 1°). Con fecha: ese mes (/mes a mano = mes en curso).
    // Compara con el mes anterior.
    function mes(fechaRef) {
      var hoy0 = new Date(); hoy0.setHours(0, 0, 0, 0);
      var ref = fechaRef ? new Date(fechaRef.getTime()) : new Date(hoy0.getFullYear(), hoy0.getMonth() - 1, 1);
      var ini = new Date(ref.getFullYear(), ref.getMonth(), 1), fin = new Date(ref.getFullYear(), ref.getMonth() + 1, 0);
      var encurso = fin >= hoy0;
      var iniAnt = new Date(ini.getFullYear(), ini.getMonth() - 1, 1), finAnt = new Date(ini.getFullYear(), ini.getMonth(), 0);
      return Promise.all([periodo(ini, encurso ? hoy0 : fin), periodo(iniAnt, finAnt).catch(function () { return null; })]).then(function (r) {
        var d = r[0], a = r[1], L = d.L, G = d.G, mesAnt = MESES[iniAnt.getMonth()];
        ultimo = {tipo: 'mes', desde: ini, hasta: encurso ? hoy0 : fin, L: L, G: G};
        var cmp = function (x, y, pts) {             // ▲ / ▼ / = contra el mes anterior
          if (y === null || y === undefined || x === null) return '';
          var dif = x - y;
          return ' <i>(' + (dif > 0 ? '▲ ' + dif : dif < 0 ? '▼ ' + (-dif) : '=') + (pts && dif ? ' pts' : '') + ' vs ' + mesAnt + ')</i>';
        };
        var bloque = function (p, pa, gpon) {
          var o = ['Ingresados: ' + p.ing + cmp(p.ing, pa && pa.ing), 'Cerrados: ' + p.cerrTodos + cmp(p.cerrTodos, pa && pa.cerrTodos), 'Vencidos: ' + esc(vencTxtP(p))]
                  .concat(vencCliTxt(p), vencBajaTxt(p), [cumplTxt(p) + cmp(p.pct, pa && pa.pct, true)]);
          if (gpon) o.push('Emergencias (P1/P2): ' + p.emerg);
          else if (porCliente(p)) o.push(porCliente(p));
          if (semanaCargada(p)) o.push(semanaCargada(p));
          if (diaCargado(p)) o.push(diaCargado(p));
          return o;
        };
        var out = ['🗓️ <b>Resumen mensual</b> · ' + MESES[ini.getMonth()] + ' ' + ini.getFullYear() + (encurso ? ' <i>(hasta hoy ' + dm(hoy0) + ')</i>' : ''),
                   '', '🔧 <b>Lineales</b>', ''].concat(bloque(L, a && a.L), SEP, ['📡 <b>GPON</b>', ''], bloque(G, a && a.G, true));
        var cis = d.cis.slice(0, 5);
        if (cis.length) { out = out.concat(SEP, ['🔁 <b>CIs que más se repitieron</b>']); cis.forEach(function (p) { out.push('• ' + esc(p[0]) + ' · ' + p[1] + ' casos'); }); }
        return out.concat(avisosDatos(d)).join('\n');
      });
    }
    function esc(t) { return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'); }

    // ---------- 🏆 DISPENSER DE LA SEMANA (/dispenser y automático los viernes 19:00) ----------
    // Casos de Lineales que pasaron a "Verificación del cliente" en el período. Si un caso pasó varias veces, vale el
    // ÚLTIMO pase del período. El caso es del dispatcher que dejó la última nota (en la WO) antes de ese pase.
    // Los dispatchers (usuario de ServiceNow -> apodo) vienen de Supabase, no de este repo público.
    var FRASES_DISP = [
      ['La máquina de pasar a verificación. ATC ya le manda flores.', 'Imparable. Dicen que verifica casos hasta dormido.',
       'Se le cae una lágrima al Excel de tanto caso.', 'Primer puesto y sin despeinarse.'],
      ['Pisándole los talones. Un par de mates menos y era primero.', 'Plata, pero de la buena.',
       'Medalla de plata y la frente en alto.', 'A un sprint del oro.'],
      ['Bronce honorable. Mmm… bronce.', 'Podio es podio.', 'Tercero, pero con onda.', 'Se coló en el podio a último momento.']
    ];
    function azar(a) { return a[Math.floor(Math.random() * a.length)]; }
    // nombres: {"usuario de ServiceNow normalizado": "apodo"} (vive en Supabase, no en este repo público).
    // El usuario que comparten Hugo y Santi ya viene como "Hugo".
    function quienEs(autor, nombres) {
      var a = normNom(autor); if (!a) return '';
      if (nombres[a]) return nombres[a];
      var p = a.split(' ');                                    // "Carlos Ezequiel Jaime" -> "carlos jaime"
      return p.length > 2 ? (nombres[p[0] + ' ' + p[p.length - 1]] || nombres[p[0] + ' ' + p[p.length - 2]] || '') : '';
    }
    // viernes 19:00 en que arranca la semana del dispenser que contiene a d
    function inicioSemanaDisp(d) {
      var x = new Date(d.getTime()); x.setHours(19, 0, 0, 0);
      while (x.getDay() !== 5 || x > d) x.setDate(x.getDate() - 1);
      return x;
    }
    // porSemana: devuelve {semanas: {'aaaa-mm-dd' (viernes de inicio): [{n, d, quien}]}}, con el último pase de cada semana
    function dispenser(desde, hasta, nombres, porSemana) {
      var lista = {}; Object.keys(nombres || {}).forEach(function (k) { lista[normNom(k)] = nombres[k]; });
      if (!Object.keys(lista).length) return Promise.reject(new Error('no tengo la lista de dispatchers (Supabase)'));
      var lin = 'assignment_group.nameSTARTSWITH' + GRUPOS.lineales;
      var desdeQ = "javascript:gs.dateGenerate('" + iso(desde) + "','" + ('0' + desde.getHours()).slice(-2) + ':' + ('0' + desde.getMinutes()).slice(-2) + ":00')";
      var CAMPOS_D = 'sys_id,number,parent,state,sys_created_on';
      var gdD = function (x) { return "javascript:gs.dateGenerate('" + iso(x) + "','00:00:00')"; };
      // semana vieja (/dispenser 16-05): "modificados desde" trae casi todos los casos desde esa fecha (y se corta en 2000).
      // Se acota a los creados hasta 90 días antes de la semana y hasta su cierre.
      var vieja = hasta < new Date(Date.now() - 6 * 3600000);
      var acotar = vieja ? '^sys_created_on>=' + gdD(new Date(desde.getFullYear(), desde.getMonth(), desde.getDate() - 90)) +
                           '^sys_created_on<=' + "javascript:gs.dateGenerate('" + iso(hasta) + "','23:59:59')" : '';
      var leer = !porSemana ? api('wm_task', lin + '^sys_updated_on>=' + desdeQ + acotar, CAMPOS_D) : (function () {
        // carga inicial: muchos meses, de a un mes por fecha de creación (ServiceNow devuelve hasta 2000 por consulta)
        var tramos = [], d = new Date(desde.getFullYear(), desde.getMonth() - 1, 1);
        while (d <= hasta) { var h = new Date(d.getFullYear(), d.getMonth() + 1, 1); tramos.push([d, h]); d = h; }
        return tramos.reduce(function (prom, t) {
          return prom.then(function (acum) {
            return api('wm_task', lin + '^sys_created_on>=' + gdD(t[0]) + '^sys_created_on<' + gdD(t[1]), CAMPOS_D).then(function (r) { return acum.concat(r); });
          });
        }, Promise.resolve([]));
      })();
      return leer.then(function (casos) {
        var vistos = {};
        casos = casos.filter(function (r) { var n = dv(r, 'number'); if (vistos[n] || /cancel/i.test(dv(r, 'state'))) return false; vistos[n] = 1; return true; });
        var porId = {}, padres = [], woDe = {}, ingreso = {}, idDe = {}, woNum = {};
        casos.forEach(function (c) {
          porId[val(c, 'sys_id')] = dv(c, 'number'); idDe[dv(c, 'number')] = val(c, 'sys_id');
          woNum[dv(c, 'number')] = dv(c, 'parent') || dv(c, 'number').replace(/^WOT/i, 'WO');
          var ci = val(c, 'sys_created_on'); if (ci) ingreso[dv(c, 'number')] = new Date(ci.replace(' ', 'T') + 'Z');
          var p = val(c, 'parent'); if (p) { porId[p] = dv(c, 'number'); padres.push(p); woDe[dv(c, 'number')] = p; }
        });
        var ids = Object.keys(porId);
        if (!ids.length) return {casos: []};
        var pases = {}, notas = {}, leido = false, pausasNodo = {};   // pausasNodo: número -> [fechas] (para el Pateador)     // número -> [fechas de pase]; sys_id WO -> [{t, quien}]
        var pase = function (n, d) { if (n && d && !isNaN(d) && d >= desde && d <= hasta) (pases[n] = pases[n] || []).push(d); };
        var porAudit = apiIN('sys_audit', ids, function (t) { return 'fieldname=u_pause_reason^documentkeyIN' + t.join(','); },
                             'documentkey,newvalue,sys_created_on').then(function (as) {
          leido = true;
          as.forEach(function (a) {
            var nv = val(a, 'newvalue') + ' ' + dv(a, 'newvalue'), fa = new Date(val(a, 'sys_created_on').replace(' ', 'T') + 'Z');
            if (/verific/i.test(nv)) pase(porId[val(a, 'documentkey')], fa);
            var nn = porId[val(a, 'documentkey')];
            if (nn && /nodo|falla red del cliente/i.test(nv) && fa >= desde && fa <= hasta) (pausasNodo[nn] = pausasNodo[nn] || []).push({d: fa, q: ''});
          });
        }, function () {});
        var tandasWO = [];
        for (var iw = 0; iw < padres.length; iw += 20) tandasWO.push(padres.slice(iw, iw + 20));
        var leerWOs = tandasWO.reduce(function (prom, t) {          // de a 20; si una tanda falla, sigue con las demás
          return prom.then(function (acum) {
            return api('wm_order', 'sys_idIN' + t.join(','), 'sys_id,comments,work_notes').then(function (r) { return acum.concat(r); }, function () { acum.fallas = (acum.fallas || 0) + 1; return acum; });
          });
        }, Promise.resolve([]));
        var porWO = padres.length ? leerWOs.then(function (wos) {
          if (!wos.length && wos.fallas) throw new Error('no pude leer las WO');
          leido = true;
          wos.forEach(function (w) {
            var txt = dv(w, 'comments') + '\n' + dv(w, 'work_notes'), n = porId[val(w, 'sys_id')];
            notas[val(w, 'sys_id')] = notasDelTexto(txt);
            var re = /(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}|\d{2}[\/-]\d{2}[\/-]\d{4} \d{2}:\d{2}:\d{2}) - [^\n]*\n([\s\S]*?)(?=\n\s*(?:\d{4}-\d{2}-\d{2}|\d{2}[\/-]\d{2}[\/-]\d{4}) \d{2}:\d{2}:\d{2} - |$)/g, m;
            while ((m = re.exec(txt))) {
              if (/hijo/i.test(m[2])) continue;
              if (/espera la verificaci[oó]n del cliente/i.test(m[2])) pase(n, fechaEntrada(m[1]));
              // 🦵 pausa por Nodo/Falla Red del Cliente: comentario automático "En pausa por nodo/falla red del cliente"
              // (igual que el de verificación); el caso es de quien dejó la última nota antes
              if (/en pausa por nodo\s*\/\s*falla (de )?red del cliente/i.test(m[2])) {
                var fn = fechaEntrada(m[1]);
                if (n && fn && !isNaN(fn) && fn >= desde && fn <= hasta) (pausasNodo[n] = pausasNodo[n] || []).push({d: fn, q: ''});
              }
            }
          });
        }, function () {}) : Promise.resolve();
        return Promise.all([porAudit, porWO]).then(function () {
          if (!leido) throw new Error('no pude leer los pases a verificación');
          var dueño = function (n, d) {                                         // quien dejó la última nota antes del pase
            var ns = (notas[woDe[n]] || []).filter(function (x) { return x.t && x.t <= d.getTime() + 60000 && quienEs(x.quien, lista); })
                                             .sort(function (a, b) { return b.t - a.t; });
            return ns.length ? quienEs(ns[0].quien, lista) : '';
          };
          if (porSemana) {
            var sem = {};
            Object.keys(pases).forEach(function (n) {
              var ult = {};                                                      // último pase de cada semana
              pases[n].forEach(function (d) { var k = iso(inicioSemanaDisp(d)); if (!ult[k] || d > ult[k]) ult[k] = d; });
              Object.keys(ult).forEach(function (k) { (sem[k] = sem[k] || []).push({n: n, d: ult[k], quien: dueño(n, ult[k])}); });
            });
            return {semanas: sem};
          }
          var out = [];
          Object.keys(pases).forEach(function (n) {
            var d = pases[n].sort(function (a, b) { return b - a; })[0];          // el último pase del período
            out.push({n: n, d: d, quien: dueño(n, d), ing: ingreso[n], wo: woDe[n], id: idDe[n], wn: woNum[n]});
          });
          // notas de dispatchers escritas en el período, una vez por WO (para el Novelista y la Enciclopedia)
          var escritas = [], wosVistas = {};
          out.forEach(function (c) {
            if (!c.wo || wosVistas[c.wo]) return; wosVistas[c.wo] = 1;
            (notas[c.wo] || []).forEach(function (x) {
              var q = x.t && x.t >= desde.getTime() && x.t <= hasta.getTime() ? quienEs(x.quien, lista) : '';
              // no cuentan (no son algo escrito): la planilla de cierre (TIPO DE CUADRILLA / ID de CIERRE, también la copia
              // con "Código de resolución"), y las notas que ServiceNow copia solo del caso a nombre de quien hizo el cambio
              if (q && (/ID DE CIERRE\s*:/i.test(x.txt || '') || /^\s*Nota de trabajo copiada del Caso/i.test(x.txt || ''))) q = '';
              if (q) escritas.push({quien: q, letras: (x.txt || '').replace(/\s/g, '').length, wn: c.wn});
            });
          });
          // 🦵 Pateador: casos pausados por Nodo/Falla Red del Cliente en el período, a nombre de quien dejó la última nota antes de la pausa
          var pateos = {};
          Object.keys(pausasNodo).forEach(function (n) {
            var u = pausasNodo[n].sort(function (a, b) { return b.d - a.d; })[0];   // la última de la semana
            var q = u.q || dueño(n, u.d); if (q) pateos[q] = (pateos[q] || 0) + 1;
          });
          return {casos: out, escritas: escritas, pateos: pateos};
        });
      });
    }
    // texto del ranking. final = el del viernes 19:00 (con frases y premios); si no, "cómo va la carrera"
    var MESES_D = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
    var DISP_DESDE = new Date(2026, 3, 3, 19, 0, 0);     // historial desde acá (en abril cambiaron los usuarios de ServiceNow)
    // SLA neto de cada caso pasado: lo que le faltaba para vencer en el momento del pase (para el Salvavidas)
    function margenesSLA(casos) {
      var ids = [];
      casos.forEach(function (c) { if (c.id) ids.push(c.id); if (c.wo) ids.push(c.wo); });
      if (!ids.length) return Promise.resolve({});
      return apiIN('task_sla', ids, function (t) { return 'taskIN' + t.join(','); }, 'task,sla,stage,has_breached,planned_end_time').then(function (rs) {
        var m = {};
        rs.forEach(function (x) {
          if (!/neto/i.test(dv(x, 'sla')) || /cancel/i.test(val(x, 'stage') + dv(x, 'stage')) || val(x, 'has_breached') === 'true') return;
          var v = val(x, 'planned_end_time'); if (v) m[val(x, 'task')] = new Date(v.replace(' ', 'T') + 'Z');
        });
        return m;
      }, function () { return {}; });
    }
    function textoDispenser(desde, hasta, final, antes) {
      var extras = final ? Promise.all([
        sbRpc('bot_disp_historial', {}).catch(function () { return null; }),
        Promise.resolve()
      ]) : Promise.resolve([null]);
      var hist = null;
      return extras.then(function (x) { hist = x[0]; return dispenser(desde, hasta, antes && antes.nombres); }).then(function (r) {
        return (final ? margenesSLA(r.casos) : Promise.resolve({})).then(function (marg) { r.marg = marg; return r; });
      }).then(function (r) {
        var cuenta = {}, porDia = {}, rayo = null, total = r.casos.length, sinDueño = 0;
        r.casos.forEach(function (c) {
          if (!c.quien) { sinDueño++; return; }
          cuenta[c.quien] = (cuenta[c.quien] || 0) + 1;
          var k = c.quien + '|' + iso(c.d); porDia[k] = (porDia[k] || 0) + 1;
          var dur = c.ing && !isNaN(c.ing) ? c.d - c.ing : NaN;                 // desde que ingresó hasta el pase (bruto)
          if (dur > 0 && (!rayo || dur < rayo.dur)) rayo = {dur: dur, quien: c.quien, n: c.wn || c.n};
        });
        var ultimoPase = {};                                                   // empate: gana el que llegó primero a esa cantidad
        r.casos.forEach(function (c) { if (c.quien && (!ultimoPase[c.quien] || c.d > ultimoPase[c.quien])) ultimoPase[c.quien] = c.d; });
        var rank = Object.keys(cuenta).sort(function (a, b) { return cuenta[b] - cuenta[a] || ultimoPase[a] - ultimoPase[b]; });
        var hh = function (d) { return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); };
        var nom = function (x) { return esc(x); };
        var MED = ['🥇', '🥈', '🥉'];
        var rango = DIAS_SEM[desde.getDay()] + ' ' + dm(desde) + ' ' + hh(desde) + ' → ' + (final ? DIAS_SEM[hasta.getDay()] + ' ' + dm(hasta) + ' ' + hh(hasta) : 'ahora');
        var out = [final ? '🏆 <b>DISPENSER DE LA SEMANA</b>' : '🏁 <b>Cómo va la carrera</b>', '<i>' + rango + '</i>', ''];
        if (!rank.length) return out.concat(['Nadie pasó casos a verificación todavía. Arranca la carrera 🏁']).join('\n');
        rank.forEach(function (q, i) {
          var cant = cuenta[q] + (cuenta[q] === 1 ? ' caso' : ' casos');
          if (i < 3) {
            out.push(MED[i] + ' <b>' + nom(q) + '</b> · ' + cant);
            if (final) out.push('<i>' + esc(azar(FRASES_DISP[i])) + '</i>', '');
          } else out.push((i + 1) + '. ' + nom(q) + ' · ' + cuenta[q]);
        });
        if (!final && rank.length > 1) {
          var dif = cuenta[rank[0]] - cuenta[rank[1]];
          out.push('', '<i>' + (dif === 0 ? nom(rank[0]) + ' y ' + nom(rank[1]) + ' van empatados. Se pone picante 🌶️'
                                : dif <= 2 ? nom(rank[1]) + ' viene a ' + dif + (dif === 1 ? ' caso' : ' casos') + '. Se pone picante 🌶️'
                                : nom(rank[0]) + ' se está escapando 🏃') + '</i>');
        }
        while (out[out.length - 1] === '') out.pop();
        if (final) {
          var rec = null;
          Object.keys(porDia).forEach(function (k) { if (!rec || porDia[k] > rec.n) rec = {n: porDia[k], k: k}; });
          out.push('', '📊 Total: ' + total + (total === 1 ? ' caso pasado' : ' casos pasados') + ' a verificación');
          if (hist && hist.length) {                                              // campeón anterior y racha, desde el historial
            var oroDe = {}, semAtras = function (n) { var d = new Date(desde.getTime()); d.setDate(d.getDate() - 7 * n); return iso(d); };
            hist.forEach(function (h) { if (h.puesto === 1) oroDe[h.semana] = h.quien; });
            var gAnt = oroDe[semAtras(1)];
            if (gAnt) { var k = 1; while (oroDe[semAtras(k + 1)] === gAnt) k++; antes = Object.assign({}, antes, {ganador: gAnt, seguidas: k}); }
          }
          if (antes && antes.ganador === rank[0] && antes.seguidas >= 1) {
            var veces = antes.seguidas + 1;
            out.push('👑 <b>' + (veces === 2 ? 'Bicampeonato' : veces === 3 ? 'Tricampeonato' : veces + ' semanas seguidas') + ' de ' + nom(rank[0]) + '</b>',
                     '<i>' + (veces === 2 ? 'Segunda semana seguida arriba. Ya pide aumento.' : 'Esto ya es una dinastía.') + '</i>');
          } else if (antes && antes.ganador && antes.ganador !== rank[0]) {          // 🥊 defensa del título
            var pos = rank.indexOf(antes.ganador);
            out.push('🥊 ' + nom(antes.ganador) + ' defendía el título y ' + (pos >= 0 ? 'quedó ' + (pos + 1) + '.º' : 'no sumó casos') + '. Lo destronó <b>' + nom(rank[0]) + '</b>');
          }
          // 🏅 premios de la semana
          var premios = [];
          if (rayo) {
            var mins = Math.round(rayo.dur / 60000), hs = Math.floor(mins / 60);
            premios.push('🏎️ Rayo McQueen: <b>' + nom(rayo.quien) + '</b>, ' + esc(rayo.n) + ' en ' + (hs ? hs + ' h ' + (mins % 60) + ' min' : mins + ' min'));
          }
          if (rec && rec.n > 1) {
            var p = rec.k.split('|'), dd = new Date(p[1] + 'T12:00:00');
            premios.push('⚡ Récord del día: <b>' + nom(p[0]) + '</b>, ' + rec.n + ' el ' + DIAS_SEM[dd.getDay()]);
          }
          var salva = null;
          r.casos.forEach(function (c) {
            var v = c.quien && (r.marg[c.id] || r.marg[c.wo]); if (!v) return;
            var falta = v - c.d;
            if (falta > 0 && (!salva || falta < salva.falta)) salva = {falta: falta, quien: c.quien, wn: c.wn || c.n};
          });
          if (salva && salva.falta < 6 * 3600000) {
            var fm = Math.round(salva.falta / 60000);
            premios.push('🛟 Salvavidas: <b>' + nom(salva.quien) + '</b>, ' + esc(salva.wn) + ' a ' + (fm >= 60 ? Math.floor(fm / 60) + ' h ' + (fm % 60) + ' min' : fm + ' min') + ' de vencer');
          }
          var nov = null, letras = {}, enCasos = {};
          (r.escritas || []).forEach(function (x) {
            letras[x.quien] = (letras[x.quien] || 0) + x.letras;
            (enCasos[x.quien] = enCasos[x.quien] || {})[x.wn] = 1;
            if (!nov || x.letras > nov.letras) nov = x;
          });
          var miles = function (n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, '.'); };
          if (nov && nov.letras > 0) premios.push('✍️ El novelista: <b>' + nom(nov.quien) + '</b>, una nota de ' + miles(nov.letras) + ' letras en ' + esc(nov.wn || ''));
          var enc = Object.keys(letras).sort(function (a, b) { return letras[b] - letras[a]; })[0];
          if (enc) { var nc = Object.keys(enCasos[enc] || {}).length; premios.push('📚 Enciclopedia: <b>' + nom(enc) + '</b>, ' + miles(letras[enc]) + ' letras en ' + nc + (nc === 1 ? ' caso' : ' casos')); }
          // historial (Supabase): semanas anteriores, sin esta
          var semK = iso(desde), previas = (hist || []).filter(function (h) { return h.semana < semK; });
          if (hist) {
            // 🎉 hitos: del año (cada 100, se reinicia cada año) e histórico (cada 500, desde abril de 2026)
            var anioH = hasta.getFullYear();
            var finSemH = function (k) { var d = new Date(k + 'T12:00:00'); d.setDate(d.getDate() + 7); return d; };
            rank.forEach(function (q) {
              var antesA = 0, antesT = 0;
              previas.forEach(function (h) { if (h.quien !== q) return; antesT += h.casos; if (finSemH(h.semana).getFullYear() === anioH) antesA += h.casos; });
              var ahoraA = antesA + cuenta[q], ahoraT = antesT + cuenta[q];
              if (Math.floor(ahoraA / 100) > Math.floor(antesA / 100)) premios.push('🎉 Hito: <b>' + nom(q) + '</b> llegó a sus ' + Math.floor(ahoraA / 100) * 100 + ' casos en ' + anioH);
              // el histórico solo cuando ya hay años anteriores (en 2026 es igual al del año)
              if (ahoraT > ahoraA && Math.floor(ahoraT / 500) > Math.floor(antesT / 500)) premios.push('🎉 Hito histórico: <b>' + nom(q) + '</b> llegó a ' + Math.floor(ahoraT / 500) * 500 + ' casos en total');
            });
            var marca = null;                                                      // 💪 mejor semana de alguien
            rank.forEach(function (q) {
              var suyas = previas.filter(function (h) { return h.quien === q; });
              if (suyas.length < 4 || cuenta[q] < 5) return;
              var max = Math.max.apply(null, suyas.map(function (h) { return h.casos; }));
              if (cuenta[q] > max && (!marca || cuenta[q] > marca.n)) marca = {q: q, n: cuenta[q]};
            });
            if (marca) premios.push('💪 Mejor marca: <b>' + nom(marca.q) + '</b> hizo su mejor semana, ' + marca.n + ' casos');
          }
          var pat = Object.keys(r.pateos || {}).sort(function (a, b) { return r.pateos[b] - r.pateos[a]; })[0];
          if (pat) premios.push('🦵 El Pateador: <b>' + nom(pat) + '</b>, pausó ' + r.pateos[pat] + (r.pateos[pat] === 1 ? ' caso' : ' casos') + ' por Nodo/Falla Red del Cliente');
          var ORDEN_P = ['⚡', '📚', '✍️', '🛟', '🏎️', '🦵', '🎉', '💪'];                // orden que eligió el Chino
          var lugar = function (t) { for (var i = 0; i < ORDEN_P.length; i++) if (t.indexOf(ORDEN_P[i]) === 0) return i; return 99; };
          premios.sort(function (x, y) { return lugar(x) - lugar(y); });
          if (premios.length) out.push('', '🏅 <b>PREMIOS DE LA SEMANA</b>'); out.push.apply(out, premios);
          if (hist) {
            // 📅 tabla del mes: semanas que terminan en el mismo mes que esta
            var finSem = function (k) { var d = new Date(k + 'T12:00:00'); d.setDate(d.getDate() + 7); return d; };
            var mesK = hasta.getFullYear() * 12 + hasta.getMonth(), tabla = {};
            previas.forEach(function (h) { var f = finSem(h.semana); if (f.getFullYear() * 12 + f.getMonth() === mesK) tabla[h.quien] = (tabla[h.quien] || 0) + h.casos; });
            rank.forEach(function (q) { tabla[q] = (tabla[q] || 0) + cuenta[q]; });
            var tq = Object.keys(tabla).sort(function (a, b) { return tabla[b] - tabla[a]; });
            var mesN = MESES_D[hasta.getMonth()];
            out.push('', '📅 <b>TABLA DE ' + mesN.toUpperCase() + '</b>', tq.slice(0, 6).map(function (q) { return nom(q) + ' ' + tabla[q]; }).join(' · '));
            var prox = new Date(hasta.getTime()); prox.setDate(prox.getDate() + 7);
            if (prox.getMonth() !== hasta.getMonth()) out.push('🏁 ¡Campeón de ' + mesN + ': <b>' + nom(tq[0]) + '</b>!');
            // 🏛️ casos del año (cada semana cuenta para el año en que termina; en 2027 arranca de cero)
            var delAnio = {}, anio = hasta.getFullYear(), totAnio = 0;
            previas.forEach(function (h) { if (finSem(h.semana).getFullYear() === anio) delAnio[h.quien] = (delAnio[h.quien] || 0) + h.casos; });
            rank.forEach(function (q) { delAnio[q] = (delAnio[q] || 0) + cuenta[q]; });
            var aq = Object.keys(delAnio).sort(function (a, b) { return delAnio[b] - delAnio[a]; });
            aq.forEach(function (q) { totAnio += delAnio[q]; });
            out.push('', '🏛️ <b>CASOS ' + anio + '</b>', aq.slice(0, 8).map(function (q) { return nom(q) + ' ' + miles(delAnio[q]); }).join(' · '), 'Total: ' + miles(totAnio));
          }
        }
        if (sinDueño) out.push('', '<i>' + sinDueño + (sinDueño === 1 ? ' caso sin' : ' casos sin') + ' nota de un dispatcher antes del pase (no cuentan).</i>');
        out.push('', '<i>Cuenta el último pase a verificación de cada caso de Lineales, a nombre de quien dejó la última nota antes del pase.</i>');
        return {texto: out.join('\n'), ganador: rank[0], filas: rank.map(function (q, i) { return {quien: q, casos: cuenta[q], puesto: i + 1}; })};
      }).then(function (x) { return typeof x === 'string' ? {texto: x, ganador: ''} : x; });
    }

    // ---------- 🔥 RACHA SIN VENCIDOS (todos los días a las 20:00, y /racha a mano) ----------
    // Por proyecto: días desde el último SLA neto vencido (por la hora en que se venció). No cuentan P4, P5 ni cancelados.
    // El estado (último vencido y récord) vive en Supabase. La primera vez se arma con los vencidos desde el 1 de enero.
    var DIA_MS = 86400000, RACHA_DESDE = new Date(2026, 0, 1);
    // Primero los casos (abiertos, o cerrados desde esa fecha, de a un mes) y después sus SLA vencidos por sys_id:
    // ServiceNow no deja (403) buscar en task_sla por el grupo del caso.
    function vencidosDesde(desde) {       // [{p: 'L'|'G', t: ms, n: 'WO…'}] ordenados por hora
      var gd = function (x) { return "javascript:gs.dateGenerate('" + iso(x) + "','" + ('0' + x.getHours()).slice(-2) + ':' + ('0' + x.getMinutes()).slice(-2) + ":00')"; };
      var consultas = [grupoQ() + '^active=true'], d = new Date(desde.getTime()), ahora = new Date();
      while (d < ahora) {
        var h = new Date(d.getFullYear(), d.getMonth() + 1, 1);
        consultas.push(grupoQ() + '^closed_at>=' + gd(d) + (h < ahora ? '^closed_at<' + gd(h) : ''));
        d = h;
      }
      var caso = {};                       // sys_id (WOT o WO) -> {p, n}
      return consultas.reduce(function (prom, q) {
        return prom.then(function () {
          return api('wm_task', q, 'sys_id,number,parent,priority,state,assignment_group').then(function (rs) {
            rs.forEach(function (r) {
              if (/cancel/i.test(dv(r, 'state'))) return;                                    // cancelados no
              if (prioBaja(r)) return;                                                        // P4 y P5 no
              var g = dv(r, 'assignment_group').toUpperCase();
              var p = g.indexOf(GRUPOS.lineales) === 0 ? 'L' : g.indexOf(GRUPOS.gpon) === 0 ? 'G' : '';
              if (!p) return;
              var c = {p: p, n: dv(r, 'parent') || dv(r, 'number').replace(/^WOT/i, 'WO')};
              caso[val(r, 'sys_id')] = c; if (val(r, 'parent')) caso[val(r, 'parent')] = c;
            });
          });
        });
      }, Promise.resolve()).then(function () {
        var ids = Object.keys(caso);
        if (!ids.length) return [];
        return apiIN('task_sla', ids, function (t) { return 'taskIN' + t.join(',') + '^has_breached=true'; }, 'task,sla,stage,original_breach_time,planned_end_time');
      }).then(function (rs) {
        var vistos = {}, out = [];
        rs.forEach(function (s) {
          if (!/neto/i.test(dv(s, 'sla'))) return;
          if (/cancel/i.test(val(s, 'stage') + ' ' + dv(s, 'stage'))) return;                 // SLA cancelado no
          var c = caso[val(s, 'task')], t = deUtc(val(s, 'original_breach_time') || val(s, 'planned_end_time'));
          if (!c || !t || t < desde || t.getTime() > Date.now()) return;
          if (vistos[c.p + c.n]) return; vistos[c.p + c.n] = 1;
          out.push({p: c.p, t: t.getTime(), n: c.n});
        });
        return out.sort(function (a, b) { return a.t - b.t; });
      });
    }
    // estado inicial desde el 1 de enero: último vencido y la racha más larga de cada proyecto
    function rachaInicial() {
      return vencidosDesde(RACHA_DESDE).then(function (vs) {
        var e = {revisado: Date.now()};
        ['L', 'G'].forEach(function (p) {
          // el récord se mide entre vencidos (el tramo del 1/1 al primer vencido no cuenta: no se sabe desde cuándo venía)
          var ant = null, rec = 0, ult = null;
          vs.filter(function (v) { return v.p === p; }).forEach(function (v) {
            if (ant !== null) rec = Math.max(rec, Math.floor((v.t - ant) / DIA_MS));
            ant = v.t; ult = v;
          });
          e[p] = {ult: ult, rec: rec, enRec: false};
        });
        return e;
      });
    }
    var FRASES_RACHA = {
      corte: ['Mañana arrancamos de nuevo 🔄', 'Se cayó la torre de Jenga. A armarla otra vez 🧱', 'Duele, pero se vuelve más fuerte 💪'],
      record: ['Historia pura. Que alguien le avise a ATC 🏆', 'Récord nuevo. Esto va para el cuadro 🖼️', 'Nunca visto. Champagne virtual 🍾'],
      bien: ['Vamos que se puede 💪', 'Que no se corte 🔥', 'Así, tranquilos y sin vencidos 😎']
    };
    // final = el de las 20:00 (guarda el estado); a mano no guarda nada
    function textoRacha(final) {
      var hoy = new Date(), D = DIAS_SEM[hoy.getDay()] + ' ' + dm(hoy);
      return sbRpc('bot_racha', {p_estado: null}).then(function (txt) {
        var e = null; try { e = txt ? JSON.parse(txt) : null; } catch (x) {}
        return e && e.L && e.G ? e : rachaInicial().then(function (ini) { ini.nuevo = true; return ini; });
      }).then(function (e) {
        var desdeQ = new Date((e.revisado || Date.now()) - 2 * DIA_MS);     // con margen: lo ya visto se descarta por hora
        return (e.nuevo ? Promise.resolve([]) : vencidosDesde(desdeQ)).then(function (vs) {
          var hh = function (t) { var d = new Date(t); return ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2); };
          var fecha = function (t) { return dm(new Date(t)) + ' ' + hh(t); };
          var out = ['🔥 <b>Racha sin vencidos</b> · ' + D, ''], hubo = {corte: 0, record: 0};
          [['L', '🔧 <b>Lineales</b>'], ['G', '📡 <b>GPON</b>']].forEach(function (pp, i) {
            var p = pp[0], s = e[p], ult = s.ult;
            var nuevos = vs.filter(function (v) { return v.p === p && (!ult || v.t > ult.t); });
            if (i) out.push('');
            if (nuevos.length) {
              var llevaba = Math.floor((nuevos[0].t - (ult ? ult.t : RACHA_DESDE.getTime())) / DIA_MS);
              if (llevaba > s.rec) s.rec = llevaba;
              s.ult = nuevos[nuevos.length - 1]; s.enRec = false; hubo.corte++;
              out.push(pp[1] + ': 💔 se cortó', 'Llevaba ' + llevaba + (llevaba === 1 ? ' día' : ' días') + '. Se venció ' + esc(nuevos[0].n) + ' el ' + fecha(nuevos[0].t) +
                       (nuevos.length > 1 ? ' (y ' + (nuevos.length - 1) + ' más)' : ''), '<i>Récord: ' + s.rec + ' días</i>');
              return;
            }
            var dias = Math.floor((Date.now() - (ult ? ult.t : RACHA_DESDE.getTime())) / DIA_MS), linea = pp[1] + ': ' + dias + (dias === 1 ? ' día' : ' días');
            if (dias > s.rec) {
              if (!s.enRec) { out.push(linea + ' 🎉 <b>¡NUEVO RÉCORD!</b>', '<i>El anterior era ' + s.rec + ' días</i>'); hubo.record++; }
              else out.push(linea + ' 🏆 <i>(récord, sigue sumando)</i>');
              s.rec = dias; s.enRec = true;
            } else out.push(linea, '<i>Récord: ' + s.rec + ' días</i>');
            if (ult) out.push('<i>Último vencido: ' + esc(ult.n) + ' · ' + fecha(ult.t) + '</i>');
          });
          out.push('', '<i>' + azar(hubo.record ? FRASES_RACHA.record : hubo.corte ? FRASES_RACHA.corte : FRASES_RACHA.bien) + '</i>');
          e.revisado = Date.now(); delete e.nuevo;
          return {texto: out.join('\n'), estado: final ? JSON.stringify(e) : null};
        });
      });
    }

    if (window.top === window.self) montar();
    var ultimo = null;                     // datos del último /semana o /mes (para los gráficos)
    return {armar: armar, semana: semana, mes: mes, rango: rango, dia: dia, textoDispenser: textoDispenser, inicioSemanaDisp: inicioSemanaDisp, textoRacha: textoRacha, ultimoGraf: function () { return ultimo; }, limpiarGraf: function () { ultimo = null; }, periodo: periodo};
  })();
  // ---------------------------------------------------------------- gráficos de /semana y /mes (una foto por proyecto)
  // Barras por día con los casos INGRESADOS ese día; la parte roja son los de esos que se vencieron (SLA neto, sin prioridad baja).
  // Se dibujan en un canvas en la misma pestaña y van a Telegram como foto, antes del texto.
  var GRAF = (function () {
    var TX = '#1f2937', MU = '#6b7280', GR = '#e5e7eb', RED = '#dc2626', FUENTE = '"Segoe UI", Roboto, Arial, sans-serif';
    var DSEM = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    function dd(d) { return ('0' + d.getDate()).slice(-2); }
    function ddmm(d) { return dd(d) + '/' + ('0' + (d.getMonth() + 1)).slice(-2); }
    function isoD(d) { return d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + dd(d); }
    function pct(a, b) { return a ? Math.round(100 * b / a) : 0; }
    function lienzo(w, h) {
      var c = document.createElement('canvas'); c.width = w * 2; c.height = h * 2;
      var x = c.getContext('2d'); x.scale(2, 2); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.textBaseline = 'alphabetic';
      return {c: c, x: x};
    }
    function texto(x, t, px, py, tam, color, peso, alin) {
      x.font = (peso || '400') + ' ' + tam + 'px ' + FUENTE; x.fillStyle = color; x.textAlign = alin || 'left'; x.fillText(t, px, py);
      return x.measureText(t).width;
    }
    function rect(x, px, py, w, h, color, r) {
      if (h <= 0 || w <= 0) return;
      x.fillStyle = color; r = Math.min(r || 0, w / 2, h / 2); x.beginPath();
      if (x.roundRect) x.roundRect(px, py, w, h, r); else x.rect(px, py, w, h);
      x.fill();
    }
    function chip(x, cx, cy, ing, ven) {   // % EN TÉRMINO (ingresados que no se vencieron): verde 100, amarilla de 75 a 99, roja menos de 75
      if (!ing) { texto(x, '—', cx, cy, 12, MU, '400', 'center'); return; }
      var p = 100 - pct(ing, ven);
      var bg = p < 75 ? '#fee2e2' : p < 100 ? '#fef3c7' : '#dcfce7', fg = p < 75 ? '#991b1b' : p < 100 ? '#92400e' : '#166534';
      rect(x, cx - 23, cy - 14, 46, 20, bg, 10); texto(x, p + '%', cx, cy, 11.5, fg, '700', 'center');
    }
    function leyenda(x, color, conFinde) {
      var px = 24, items = [[color, 'En término'], [RED, 'Vencidos']].concat(conFinde ? [['#f1f5f9', 'Fin de semana']] : []);
      items.forEach(function (it) {
        rect(x, px, 72, 12, 12, it[0], 2); if (it[0] === '#f1f5f9') { x.strokeStyle = '#cbd5e1'; x.strokeRect(px + 0.5, 72.5, 11, 11); }
        px += 18 + texto(x, it[1], px + 18, 83, 12.5, TX) + 20;
      });
      if (!conFinde) texto(x, '% = en término sobre ingresados', px, 83, 12.5, MU);
    }
    // datos: {proy, color, dias: [Date], ing: [n], ven: [n], titulo}
    function barras(x, dt, x0, y0, x1, y1, mes) {
      var vmax = Math.max(4, Math.ceil((Math.max.apply(null, dt.ing.concat([0])) + 1) / 4) * 4), n = dt.dias.length, cw = (x1 - x0) / n, bw = cw * (mes ? 0.66 : 0.5);
      if (mes) dt.dias.forEach(function (d, i) { if (d.getDay() === 0 || d.getDay() === 6) rect(x, x0 + cw * i, y0 - 6, cw, y1 - y0 + 6, '#f1f5f9'); });
      for (var v = 0; v <= vmax; v += vmax / 4) {
        var y = y1 - (y1 - y0) * v / vmax; x.fillStyle = GR; x.fillRect(x0, Math.round(y), x1 - x0, 1);
        texto(x, String(v), x0 - 8, y + 4, 11, MU, '400', 'right');
      }
      dt.dias.forEach(function (d, i) {
        var cx = x0 + cw * i + cw / 2, ht = (y1 - y0) * dt.ing[i] / vmax, hv = (y1 - y0) * dt.ven[i] / vmax;
        rect(x, cx - bw / 2, y1 - ht, bw, ht, dt.color, mes ? 2 : 4);
        if (dt.ven[i]) { rect(x, cx - bw / 2, y1 - hv, bw, hv, RED, 0); if (!mes && hv >= 14) texto(x, String(dt.ven[i]), cx, y1 - hv / 2 + 4, 11.5, '#fff', '700', 'center'); }
        if (dt.ing[i]) texto(x, String(dt.ing[i]), cx, y1 - ht - (mes ? 4 : 6), mes ? 9.5 : 12, TX, mes ? '400' : '700', 'center');
        if (mes) { if (i === 0 || (d.getDate()) % 5 === 0) texto(x, String(d.getDate()), cx, y1 + 16, 11, MU, '400', 'center'); }
        else { texto(x, DSEM[d.getDay()] + ' ' + dd(d), cx, y1 + 20, 12, MU, '400', 'center'); if (dt.falta && dt.falta[i]) texto(x, '—', cx, y1 + 42, 12, MU, '400', 'center'); else chip(x, cx, y1 + 42, dt.ing[i], dt.ven[i]); }
      });
    }
    function pie(x, dt, y, cuando) {
      var ti = dt.ing.reduce(function (a, b) { return a + b; }, 0), tv = dt.ven.reduce(function (a, b) { return a + b; }, 0), px = 24;
      px += texto(x, 'Ingresados ' + ti, px, y, 14, TX, '700'); px += texto(x, '  ·  ', px, y, 14, TX);
      px += texto(x, 'Vencidos ' + tv, px, y, 14, RED, '700'); px += texto(x, '  ·  ', px, y, 14, TX);
      texto(x, (ti ? 100 - pct(ti, tv) : 100) + '% en término en ' + cuando, px, y, 14, TX, '700');
    }
    function fotoSemana(dt) {
      var L = lienzo(640, 440), x = L.x;
      texto(x, dt.titulo, 24, 36, 20, TX, '700');
      texto(x, 'Casos ingresados por día: la parte roja son los que se vencieron', 24, 58, 13, MU);
      leyenda(x, dt.color, false);
      barras(x, dt, 50, 110, 620, 350, false);
      pie(x, dt, 425, dt.pieTxt || 'la semana');
      return L.c;
    }
    function fotoMes(dt) {
      // fines de semana del período: pares sábado + domingo (o el que caiga dentro)
      var findes = [], hab = {d: 0, i: 0, v: 0}, fin = {d: 0, i: 0, v: 0};
      dt.dias.forEach(function (d, i) {
        var f = d.getDay() === 0 || d.getDay() === 6, t = f ? fin : hab; t.d++; t.i += dt.ing[i]; t.v += dt.ven[i];
        if (!f) return;
        var ult = findes[findes.length - 1];
        if (d.getDay() === 0 && ult && ult.sab && (d - ult.sab) < 2 * 864e5) { ult.dom = d; ult.i += dt.ing[i]; ult.v += dt.ven[i]; }
        else findes.push({sab: d.getDay() === 6 ? d : null, dom: d.getDay() === 0 ? d : null, i: dt.ing[i], v: dt.ven[i]});
      });
      var h = 534 + findes.length * 22, L = lienzo(640, h), x = L.x;
      texto(x, dt.titulo, 24, 36, 20, TX, '700');
      texto(x, 'Casos ingresados por día: la parte roja son los que se vencieron', 24, 58, 13, MU);
      leyenda(x, dt.color, true);
      barras(x, dt, 50, 100, 620, 330, true);
      pie(x, dt, 368, dt.pieTxt || 'el mes');
      x.fillStyle = GR; x.fillRect(24, 388, 592, 1);
      texto(x, 'Fines de semana', 24, 414, 15, TX, '700');
      [[hab, 'Días hábiles (prom. por día)', 24], [fin, 'Fines de semana (prom. por día)', 326]].forEach(function (t) {
        rect(x, t[2], 428, 290, 58, '#f8fafc', 10); x.strokeStyle = GR; x.strokeRect(t[2] + 0.5, 428.5, 289, 57);
        texto(x, t[1], t[2] + 14, 450, 12, MU);
        texto(x, (t[0].d ? (t[0].i / t[0].d).toFixed(1).replace('.', ',') : '0') + ' ingresados', t[2] + 14, 476, 15, TX, '700');
        chip(x, t[2] + 249, 474, t[0].i, t[0].v);
      });
      var y = 514;
      texto(x, 'Fin de semana', 24, y, 11.5, MU); texto(x, 'Ingresados', 250, y, 11.5, MU); texto(x, 'Vencidos', 360, y, 11.5, MU); texto(x, 'En término', 446, y, 11.5, MU);
      findes.forEach(function (f) {
        y += 22;
        var lab = f.sab && f.dom ? 'Sáb ' + dd(f.sab) + ' y Dom ' + ddmm(f.dom) : f.sab ? 'Sáb ' + ddmm(f.sab) : 'Dom ' + ddmm(f.dom);
        texto(x, lab, 24, y, 13, TX); texto(x, String(f.i), 250, y, 13, TX, '700'); texto(x, String(f.v), 360, y, 13, RED, '700');
        chip(x, 469, y + 1, f.i, f.v);
      });
      return L.c;
    }
    var NOMBRE_CLI = {CLR: 'Claro', EDN: 'Edenor', MUNI: 'Municipal', TP: 'Telecom', MVS: 'Movistar'};
    // Lineales por cliente: barras horizontales (ingresados, con la parte roja de vencidos) y % en término
    function fotoClientes(titulo, ing, ven) {
      var cls = Object.keys(ing).sort(function (a, b) { return a === 'Otros' ? 1 : b === 'Otros' ? -1 : ing[b] - ing[a]; });
      var h = 150 + cls.length * 52 + 26, L = lienzo(640, h), x = L.x, color = '#2563eb';
      texto(x, titulo, 24, 36, 20, TX, '700');
      texto(x, 'Casos ingresados por cliente: la parte roja son los que se vencieron', 24, 58, 13, MU);
      leyenda(x, color, false);
      var x0 = 130, x1 = 520, vmax = Math.max.apply(null, cls.map(function (c) { return ing[c]; }).concat([1])), y = 112, ti = 0, tv = 0;
      cls.forEach(function (c) {
        var i = ing[c] || 0, v = ven[c] || 0, wi = (x1 - x0) * i / vmax, wv = (x1 - x0) * v / vmax; ti += i; tv += v;
        texto(x, c, 24, y + 17, 14, TX, '700');
        texto(x, NOMBRE_CLI[c] || (c === 'Otros' ? 'sin cliente' : ''), 24, y + 33, 11, MU);
        rect(x, x0, y + 4, wi, 30, color, 4);
        if (v) { rect(x, x0, y + 4, wv, 30, RED, 0); if (wv > 16) texto(x, String(v), x0 + wv / 2, y + 24, 11.5, '#fff', '700', 'center'); }
        texto(x, String(i), x0 + wi + 8, y + 24, 13, TX, '700');
        chip(x, 593, y + 23, i, v);
        y += 52;
      });
      x.fillStyle = GR; x.fillRect(24, y + 6, 592, 1);
      var px = 24;
      px += texto(x, 'Ingresados ' + ti, px, y + 32, 14, TX, '700'); px += texto(x, '  ·  ', px, y + 32, 14, TX);
      px += texto(x, 'Vencidos ' + tv, px, y + 32, 14, RED, '700'); px += texto(x, '  ·  ', px, y + 32, 14, TX);
      texto(x, (ti ? 100 - pct(ti, tv) : 100) + '% en término', px, y + 32, 14, TX, '700');
      return L.c;
    }
    // g: {tipo: 'semana'|'mes', desde, hasta, L, G} (L y G con porDia y vDia por fecha ISO). Devuelve [{blob, nombre}]
    function armar(g) {
      var dias = [];
      var hastaDib = g.tipo === 'semana' && g.hastaTitulo ? g.hastaTitulo : g.hasta;     // semana en curso: los 7 días igual (los que faltan, vacíos)
      for (var d = new Date(g.desde.getTime()); d <= hastaDib; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1)) dias.push(d);
      var MES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
      var cuando = g.cuando ? g.cuando : g.tipo === 'mes' ? MES[g.desde.getMonth()].replace(/^./, function (c) { return c.toUpperCase(); }) + ' ' + g.desde.getFullYear()
                                    : 'Semana ' + ddmm(g.desde) + ' al ' + (g.hastaTitulo && g.hastaTitulo > g.hasta ? ddmm(g.hasta) + ' (en curso)' : ddmm(g.hastaTitulo || g.hasta));
      var fotos = [['Lineales', '#2563eb', g.L], ['GPON', '#8b5cf6', g.G]].map(function (p) {
        var dt = {proy: p[0], color: p[1], dias: dias, titulo: p[0] + ' · ' + cuando, pieTxt: g.pieTxt, falta: dias.map(function (d) { return d > g.hasta; }),
                  ing: dias.map(function (d) { return p[2].porDia[isoD(d)] || 0; }), ven: dias.map(function (d) { return p[2].vDia[isoD(d)] || 0; })};
        return {nombre: p[0], canvas: g.tipo === 'mes' ? fotoMes(dt) : fotoSemana(dt), cuando: cuando};
      });
      if (g.L.cliIng && Object.keys(g.L.cliIng).length)              // Lineales por cliente: entre Lineales y GPON
        fotos.splice(1, 0, {nombre: 'Lineales por cliente', canvas: fotoClientes('Lineales por cliente · ' + cuando, g.L.cliIng, g.L.cliVen || {}), cuando: cuando});
      return Promise.all(fotos.map(function (f) {
        return new Promise(function (ok, mal) { f.canvas.toBlob(function (b) { if (b) ok({blob: b, nombre: f.nombre, cuando: f.cuando}); else mal(new Error('no pude dibujar el gráfico')); }, 'image/png'); });
      }));
    }
    return {armar: armar};
  })();
  // manda una foto (blob PNG) al grupo o al chat del pedido
  function tgFoto(chat, blob, caption, responderA) {
    return new Promise(function (ok, mal) {
      var fd = new FormData();
      fd.append('chat_id', String(chat)); fd.append('photo', blob, 'grafico.png');
      if (caption) { fd.append('caption', caption); fd.append('parse_mode', 'HTML'); }
      if (responderA) { fd.append('reply_to_message_id', String(responderA)); fd.append('allow_sending_without_reply', 'true'); }
      GM_xmlhttpRequest({method: 'POST', url: 'https://api.telegram.org/bot' + GM_getValue('tg_token', '') + '/sendPhoto', data: fd, timeout: 30000,
        onload: function (r) { var j = {}; try { j = JSON.parse(r.responseText); } catch (e) {} if (j.ok) ok(j.result); else mal(new Error(j.description || ('error ' + r.status))); },
        ontimeout: function () { mal(new Error('Telegram tardó demasiado')); }, onerror: function () { mal(new Error('sin conexión con Telegram')); }});
    });
  }
  // primero los gráficos (si se pudieron armar), después el texto de siempre. Si los gráficos fallan, el texto sale igual.
  function conGraficos(p, texto, alTerminar) {
    var g = RESUMEN.ultimoGraf(), chat = p.chat || GM_getValue('tg_chat');
    var fotos = g ? GRAF.armar(g).then(function (fs) {
      return fs.reduce(function (cad, f) {
        return cad.then(function () { return tgFoto(chat, f.blob, '📊 <b>' + f.nombre + '</b> · ' + esc(f.cuando.replace(/^Semana/, 'semana')), p.msg); });
      }, Promise.resolve());
    }).catch(function (e) { botLog('gráficos: ' + e.message); }) : Promise.resolve();
    fotos.then(function () { unaVezAlGrupo('cmd:' + p.id, texto, p.msg, p.chat, alTerminar); });
  }
  // el resumen para Telegram: va en un recuadro que se copia con un toque, tal cual (con los * de WhatsApp)
  // "/status", "/status 09-04-2026", "/status 9/4" (sin año = este año)
  function fechaDeTexto(t) {
    var m = /(\d{1,2})[\/.-](\d{1,2})(?:[\/.-](\d{2,4}))?/.exec(t || '');
    if (!m) return null;
    var a = m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : new Date().getFullYear();
    var d = new Date(a, +m[2] - 1, +m[1]);
    return d.getDate() === +m[1] && d.getMonth() === +m[2] - 1 ? d : 'mal';
  }
  function resumenTelegram(arg) {
    var f = fechaDeTexto(arg);
    var hoy = new Date(); hoy.setHours(0, 0, 0, 0);
    if (f === 'mal') return Promise.resolve('No entendí la fecha. Usalo así: <code>/status 09-04-2026</code>');
    if (f && f > hoy) return Promise.resolve('Esa fecha todavía no llegó 🙂');
    var solo = filtroBandeja('/status ' + arg);     // /status gpon · /status lineales (se puede combinar con la fecha)
    return RESUMEN.armar(f || undefined, solo).then(function (r) {
      var t = '<pre>' + esc(r.texto) + '</pre>';
      var notas = [];
      if (r.sinSla) notas.push('No pude leer los SLA: "Casos vencidos" queda con ?');
      if (r.sinVerif) notas.push('No pude ver los pases a verificación: "resueltos" son los cerrados hoy');
      var titulo = r.hoy ? '📊 <b>Resumen del día' + (solo ? ' · ' + solo : '') + '</b>' : '📊 <b>Resumen del ' + ('0' + r.dia.getDate()).slice(-2) + '/' + ('0' + (r.dia.getMonth() + 1)).slice(-2) + '/' + r.dia.getFullYear() + (solo ? ' · ' + solo : '') + '</b>\n<i>(acumulados, pausados y en mano no se pueden saber de días anteriores)</i>';
      return titulo + '\n\n<i>Tocá el recuadro para copiarlo y pegalo en WhatsApp</i>\n⚠️ <b>Reporte creado por BOT, revisar antes de enviar</b>\n\n' + t +
             (notas.length ? '\n\n⚠️ <i>' + esc(notas.join(' · ')) + '</i>' : '');
    });
  }

  // ---------------------------------------------------------------- una pestaña "atiende" por PC
  // Los controles (25 min, SLA) y los comandos del bot no necesitan la lista vigilada: alcanza con cualquier
  // pestaña de ServiceNow abierta. Para no repetir, en cada PC los atiende una sola pestaña (la "líder");
  // si se cierra, otra toma la posta a los 15 s.
  function idPestaña() {
    var id = null;
    try { id = sessionStorage.getItem('mbs_tab'); } catch (e) {}
    if (!id) { id = 't' + Math.random().toString(36).slice(2, 9); try { sessionStorage.setItem('mbs_tab', id); } catch (e) {} }
    return id;
  }
  var MI_TAB = idPestaña();
  // La pestaña que recarga el Refrescador (Pending Dispatch) no trabaja si hay otra de ServiceNow abierta en la PC:
  // una recarga en el medio corta las consultas largas (notas, /semana, /mes).
  function meRefresca() { try { return !!sessionStorage.getItem('mobisond_refresca'); } catch (e) { return false; } }
  function anotarPestaña() {
    var ahora = Date.now(), ps = GM_getValue('pestanas', {}), nuevo = {};
    Object.keys(ps).forEach(function (k) { if (ahora - ps[k].t < 15000) nuevo[k] = ps[k]; });
    if (window.top === window.self && token()) nuevo[MI_TAB] = {t: ahora, refresca: meRefresca()};
    else delete nuevo[MI_TAB];
    GM_setValue('pestanas', nuevo);
    return nuevo;
  }
  function hayOtraQuieta(ps) {
    return Object.keys(ps).some(function (k) { return k !== MI_TAB && !ps[k].refresca; });
  }
  // Marcas en el título (después del segundero del Refrescador): 🔔 = vigila la lista de casos nuevos, 🤖 Bot = atiende el bot
  // Marcas compartidas con el script de Alexa, siempre en este orden después del segundero del Refrescador:
  // 🔔 (casos nuevos al grupo) · 🔊/🔇 (Alexa) · 🤖 Bot · (atiende el bot). Cada script toca solo la suya.
  var MARCAS = ['🔔 ', '🔊 ', '🔇 ', '🤖 Bot · '];
  function marcarTitulo(lider) {
    if (window.top !== window.self) return;
    var t = document.title || '';
    var m = t.match(/^(\(\d+ s\)|\(⏸\)|\(sin conexión\)|⚠ SESIÓN CERRADA ·)\s*/), pre = m ? m[0] : '', resto = t.slice(pre.length), hay = {}, seguir = true;
    while (seguir) { seguir = false; MARCAS.forEach(function (k) { if (resto.indexOf(k) === 0) { hay[k] = 1; resto = resto.slice(k.length); seguir = true; } }); }
    delete hay['🔔 ']; delete hay['🤖 Bot · '];
    if (vigilada()) hay['🔔 '] = 1;
    if (lider) hay['🤖 Bot · '] = 1;
    var nuevo = pre + MARCAS.filter(function (k) { return hay[k]; }).join('') + resto;
    if (nuevo !== t) document.title = nuevo;
  }
  function soyLider() {
    var r = soyLider2();
    marcarTitulo(r);
    return r;
  }
  function soyLider2() {
    if (window.top !== window.self) return false;      // solo la ventana principal (no los marcos de adentro)
    if (!token()) return false;                         // y que tenga la sesión de ServiceNow a mano para consultar
    if (sesionCaida()) return false;                    // sesión vencida (401): no atiende hasta que vuelva
    if (noAtiende()) return false;                      // se le sacó con "Dejar de vigilar"
    var ps = anotarPestaña(), yoRefresco = meRefresca();
    var elegida = GM_getValue('bot_elegida', '');          // la que se eligió desde el menú (mientras siga abierta)
    if (elegida && elegida !== MI_TAB && ps[elegida]) return false;
    var mia = elegida === MI_TAB;
    if (!mia && yoRefresco && hayOtraQuieta(ps)) return false;  // hay otra pestaña que no se recarga: que trabaje ella
    var l = GM_getValue('lider', null), ahora = Date.now();
    if (mia || !l || l.id === MI_TAB || ahora - l.t > 15000 || (l.refresca && !yoRefresco)) {
      GM_setValue('lider', {id: MI_TAB, t: ahora, refresca: yoRefresco}); return true;
    }
    return false;
  }

  // ---------------------------------------------------------------- /pcs: cada pestaña le cuenta a Supabase su versión y usuario
  function infoPC() {
    if (window.top !== window.self || !token() || sesionCaida() || !hayGrupo()) return;
    var u = GM_getValue('sn_usuario', null);
    // Una sola vez cada 5 minutos por PC (/pcs la da por conectada hasta 6 min) (antes lo mandaba cada pestaña: con varias abiertas se multiplicaban los registros
    // de Supabase). Si cambia algo (versión, usuario, lista vigilada) sale enseguida.
    if (vigilada()) GM_setValue('pcinfo_lista_t', Date.now());
    var lista = Date.now() - GM_getValue('pcinfo_lista_t', 0) < 3 * 60000;     // alguna pestaña de esta PC vigila la lista
    var mandar = function (nombre) {
      var version = typeof GM_info !== 'undefined' ? GM_info.script.version : '';
      var firma = [version, nombre || '', lista].join('|'), ult = GM_getValue('pcinfo_ult', {t: 0, firma: ''});
      if (ult.firma === firma && Date.now() - ult.t < 295000) return;          // ya se mandó hace menos de 5 min (esta u otra pestaña)
      GM_setValue('pcinfo_ult', {t: Date.now(), firma: firma});
      sbRpc('bot_pc_info_guardar', {p_pc: pcId(), p_version: version, p_usuario: nombre || '', p_lista: lista}).catch(function () {});
    };
    if (u && Date.now() - u.t < 6 * 3600000) return mandar(u.nombre);    // el usuario se vuelve a mirar cada 6 h
    api('sys_user', 'sys_id=javascript:gs.getUserID()', 'name,user_name').then(function (rs) {
      var nombre = rs[0] ? (dv(rs[0], 'name') || dv(rs[0], 'user_name')) : '';
      GM_setValue('sn_usuario', {nombre: nombre, t: Date.now()}); mandar(nombre);
    }, function () { mandar(u && u.nombre); });
  }
  setTimeout(infoPC, 8000);
  setInterval(infoPC, 60000);

  // ---------------------------------------------------------------- tablero web (cjaime-boop.github.io/maps/tablero)
  // Una vez por día (la primera PC que esté atendiendo después de medianoche; Supabase decide cuál) recalcula los últimos 21 días por día de ingreso (ingresados,
  // vencidos y Lineales por cliente) y las ramas GPON con más casos en 90 días, y los sube a Supabase. Solo números.
  var TAB_DIAS = 21;
  function subirTablero() {
    if (!hayGrupo() || !soyLider() || sesionCaida()) return;
    var ahora = new Date(), hora = ahora.getFullYear() + '-' + (ahora.getMonth() + 1) + '-' + ahora.getDate();   // una vez por día
    if (GM_getValue('tab_hora', '') === hora) return;
    GM_setValue('tab_hora', hora);
    sbRpc('bot_reclamar', {p_aviso: 'tab:' + hora, p_pc: pcId()}).then(function (gano) {
      if (gano === false) return;
      var hasta = new Date(); hasta.setHours(0, 0, 0, 0);
      var desde = new Date(hasta.getTime()); desde.setDate(desde.getDate() - (TAB_DIAS - 1));
      var marca = String(Date.now());                     // el Refrescador espera hasta 3 min mientras esté esta marca
      try { if (!localStorage.getItem('mobisond_ocupado')) localStorage.setItem('mobisond_ocupado', marca); } catch (e) {}
      var soltar = function () { try { if (localStorage.getItem('mobisond_ocupado') === marca) localStorage.removeItem('mobisond_ocupado'); } catch (e) {} };
      var ramas = api('wm_task', 'assignment_group.nameSTARTSWITH' + GRUPOS.gpon + Q90, 'sys_id,number,parent,opened_at,state,cmdb_ci').then(function (rs) {
        var por = {};
        rs.forEach(function (r) {
          if (/cancel/i.test(dv(r, 'state'))) return;
          var ci = dv(r, 'cmdb_ci'), rama = ramaDe(ci); if (!rama) return;
          var x = por[rama] = por[rama] || {wo: {}, cto: {}, ult: 0};
          x.wo[woDe(r)] = 1; x.cto[ci] = 1; x.ult = Math.max(x.ult, utc(vl(r, 'opened_at')));
        });
        return Object.keys(por).map(function (k) { return {rama: k, casos: Object.keys(por[k].wo).length, cto: Object.keys(por[k].cto).length, ult: new Date(por[k].ult).toISOString().slice(0, 10)}; })
          .sort(function (a, b) { return b.casos - a.casos || (a.ult < b.ult ? 1 : -1); }).slice(0, 10);
      }).catch(function () { return null; });
      var causasDesde = new Date(hasta.getTime()); causasDesde.setDate(causasDesde.getDate() - 2);   // causas: solo los últimos 3 días
      return Promise.all([tablaDias(desde, hasta, causasDesde), ramas]).then(function (x) {
        return sbRpc('tab_guardar', {p_dias: x[0], p_ramas: x[1]}).then(function () {
          // detalle de cada caso para la vista Día (si la tabla todavía no existe en Supabase, no frena lo demás)
          return sbRpc('tab_casos_guardar', {p_casos: x[0].lista || []}).catch(function (e) { botLog('tablero, casos del día: ' + e.message); });
        });
      }).then(function () { soltar(); botLog('tablero actualizado'); }, function (e) {   // falló: se suelta en Supabase para reintentar en 15 min (esta PC u otra)
        soltar(); GM_setValue('tab_hora', ''); sbRpc('bot_soltar', {p_aviso: 'tab:' + hora}).catch(function () {}); botLog('tablero: ' + e.message);
      });
    }, function () { GM_setValue('tab_hora', ''); });
  }
  // los días de un rango, listos para Supabase. En "cli" van: Lineales por cliente / GPON por zona ({"CLR": [ing, ven]}),
  // y en "_c" las causas de cierre de los casos CERRADOS ese día ({"Corte de fibra": 3}).
  function diaISO(f) { return f.getFullYear() + '-' + ('0' + (f.getMonth() + 1)).slice(-2) + '-' + ('0' + f.getDate()).slice(-2); }
  function causaLinda(t) {             // "VANDALISMO / SABOTAJE" -> "Vandalismo / sabotaje" (así se agrupan igual aunque estén escritas distinto)
    t = String(t || '').replace(/\s+/g, ' ').trim().replace(/[.;,]+$/, '');
    if (!t) return '';
    t = t.toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1);
  }
  function enTandas(tabla, ids) {      // registros completos de a 25 (el formulario de cierre puede estar en cualquier campo o en las notas)
    var tandas = [];
    for (var i = 0; i < ids.length; i += 25) tandas.push(ids.slice(i, i + 25));
    return tandas.reduce(function (cad, t) {
      return cad.then(function (acc) { return api(tabla, 'sys_idIN' + t.join(','), '').then(function (rs) { return acc.concat(rs); }, function () { return acc; }); });
    }, Promise.resolve([]));
  }
  function causasDeCerrados(casos, desde, hasta) {   // {iso del día de cierre: {lineales: {causa: n}, gpon: {...}}}
    var fin = new Date(hasta.getTime()); fin.setHours(23, 59, 59, 999);
    var cerr = casos.filter(function (c) {
      var t = vl(c, 'closed_at') ? new Date(utc(vl(c, 'closed_at'))) : null;
      return vl(c, 'active') === 'false' && t && t >= desde && t <= fin && (proyecto(c) === 'Lineales' || proyecto(c) === 'GPON');
    });
    if (!cerr.length) return Promise.resolve({});
    var padres = cerr.map(function (c) { return vl(c, 'parent'); }).filter(Boolean);
    return Promise.all([enTandas('wm_order', padres), enTandas('wm_task', cerr.map(function (c) { return vl(c, 'sys_id'); }))]).then(function (rr) {
      var porId = {}; rr[0].concat(rr[1]).forEach(function (w) { porId[vl(w, 'sys_id')] = w; });
      var out = {};
      cerr.forEach(function (c) {
        var regs = [porId[vl(c, 'parent')], porId[vl(c, 'sys_id')]];
        var fc = formularioCierre(regs) || {}, dc = datosCierre(regs);
        var causa = causaLinda(fc['CAUSA DE LA AFECTACION'] || dc.causa[0]) || 'Sin formulario de cierre';
        var k = diaISO(new Date(utc(vl(c, 'closed_at')))), p = proyecto(c) === 'GPON' ? 'gpon' : 'lineales';
        var o = (out[k] = out[k] || {})[p] = out[k][p] || {};
        o[causa] = (o[causa] || 0) + 1;
      });
      return out;
    });
  }
  // causasDesde: desde qué día leer los formularios de cierre (los días anteriores conservan en Supabase las causas ya guardadas)
  function tablaDias(desde, hasta, causasDesde) {
    var dc = causasDesde && causasDesde > desde ? causasDesde : desde;
    return RESUMEN.periodo(desde, hasta).then(function (d) {
      if (d.sinSla) throw new Error('no pude leer los SLA');               // sin SLA no se pisan los vencidos guardados
      // GPON por zona (primer tramo de la CTO: GMRN-R0503-007 -> GMRN), por día de ingreso
      var zonas = {};
      (d.casos || []).forEach(function (c) {
        if (proyecto(c) !== 'GPON') return;
        var ab = new Date(utc(vl(c, 'opened_at'))); if (ab < desde) return;
        var ci = dv(c, 'cmdb_ci'), z = ramaDe(ci) ? ci.split('-')[0].toUpperCase() : 'Otros', k = diaISO(ab);
        var zd = zonas[k] = zonas[k] || {}; zd[z] = zd[z] || [0, 0]; zd[z][0]++;
      });
      return causasDeCerrados(d.casos || [], dc, hasta).catch(function () { return null; }).then(function (causas) {
        var conCausas = function (f) { return causas !== null && f >= dc; };   // solo esos días mandan "_c" (si no, Supabase deja las que tenía)
        causas = causas || {};
        var dias = [];
        for (var f = new Date(desde.getTime()); f <= hasta; f = new Date(f.getFullYear(), f.getMonth(), f.getDate() + 1)) {
          var k = diaISO(f), cl = JSON.parse(JSON.stringify(d.L.cliDia[k] || {})), zg = zonas[k] || {};
          if (conCausas(f)) { cl._c = (causas[k] && causas[k].lineales) || {}; zg._c = (causas[k] && causas[k].gpon) || {}; }
          cl._v = 2; zg._v = 2;                                             // versión de los datos (con zonas y causas)
          dias.push({proyecto: 'lineales', dia: k, ing: d.L.porDia[k] || 0, ven: d.L.vDia[k] || 0, cli: cl});
          dias.push({proyecto: 'gpon', dia: k, ing: d.G.porDia[k] || 0, ven: d.G.vDia[k] || 0, cli: zg});
        }
        dias.lista = d.lista || [];                                         // vista Día del tablero (va aparte, a tab_casos)
        return dias;
      });
    });
  }
  setTimeout(subirTablero, 60000);
  setInterval(subirTablero, 15 * 60000);

  // ---------------------------------------------------------------- materiales por WO
  // Cada 30 min (una sola PC, Supabase decide cuál) lee las descargas de materiales de las WOT de Lineales y GPON
  // (la misma tabla del reporte "Materiales Mobisond") y las sube a Supabase con la cuadrilla asignada a la WOT como sugerencia.
  // La primera vez carga desde el 1/9/2026; después, los últimos 10 días. La cuadrilla la confirman los dispatchers en la página.
  var MAT_Q = 'asset_service_order_task.dispatch_group=ab15665beb7822141c6ff905cad0cdd7^ORasset_service_order_task.dispatch_group=9884b4e59716c610ea7a70300153af98^asset_modelISNOTEMPTY';
  var MAT_DESDE_WO = '2026-09-01 03:00:00';           // 1/9/2026 00:00 de Buenos Aires, en UTC (como lo guarda ServiceNow)
  function subirMateriales() {
    if (!hayGrupo() || !soyLider() || sesionCaida()) return;
    var t = new Date(), turno = t.getFullYear() + '-' + (t.getMonth() + 1) + '-' + t.getDate() + '-' + t.getHours() + '-' + (t.getMinutes() < 30 ? 0 : 1);
    if (GM_getValue('mat_turno', '') === turno) return;
    GM_setValue('mat_turno', turno);
    sbRpc('bot_reclamar', {p_aviso: 'mat:' + turno, p_pc: pcId()}).then(function (gano) {
      if (gano === false) return;
      var inicial = !GM_getValue('mat_inicial_ok', false), desde = new Date();
      desde.setDate(desde.getDate() - 10);
      var dq = inicial ? '2026-09-01' : desde.getFullYear() + '-' + ('0' + (desde.getMonth() + 1)).slice(-2) + '-' + ('0' + desde.getDate()).slice(-2);
      var campos = 'asset_sys_id,wot_parent,asset_service_order_task,wot_assignment_group,asset_model,asset_quantity,asset_sys_created_on,asset_status';
      var todas = [], pagina = function (off) {
        var h = {'Accept': 'application/json'}, tk = token(); if (tk) h['X-UserToken'] = tk;
        return fetch(location.origin + '/api/now/table/u_tabla_materialesprev?sysparm_display_value=all&sysparm_exclude_reference_link=true&sysparm_limit=1000&sysparm_offset=' + off +
                     '&sysparm_fields=' + campos + '&sysparm_query=' + encodeURIComponent(MAT_Q + '^asset_sys_created_on>=' + dq + '^ORDERBYasset_sys_created_on'),
                     {credentials: 'same-origin', headers: h}).then(function (r) {
          if (r.status === 401) sesionPerdida();
          if (!r.ok) throw new Error('ServiceNow ' + r.status);
          return r.json();
        }).then(function (j) { var rs = j.result || []; todas = todas.concat(rs); return rs.length === 1000 ? pagina(off + 1000) : todas; });
      };
      return pagina(0).then(function (rs) {
        var filas = rs.map(function (r) {
          var g = dv(r, 'wot_assignment_group'), pr = /^C-TL/i.test(g) ? 'lineales' : /^C-GZ1/i.test(g) ? 'gpon' : '';
          var ms = utc(vl(r, 'asset_sys_created_on')), f = ms ? new Date(ms) : null;
          if (!pr || !f) return null;
          return {id: vl(r, 'asset_sys_id'), wo: dv(r, 'wot_parent'), wot: dv(r, 'asset_service_order_task'), proyecto: pr,
                  item: dv(r, 'asset_model'), cant: vl(r, 'asset_quantity'), fecha: f.toISOString(), estado: dv(r, 'asset_status')};
        }).filter(Boolean);
        // solo WO abiertas desde el 1/9/2026: si cargan material hoy en una WO vieja, no entra
        var wos = filas.map(function (f) { return f.wo; }).filter(function (w, i, a) { return w && a.indexOf(w) === i; });
        var lw = []; for (var j = 0; j < wos.length; j += 100) lw.push(wos.slice(j, j + 100));
        return Promise.all(lw.map(function (l) { return api('wm_order', 'numberIN' + l.join(','), 'number,opened_at'); })).then(function (rw) {
          var ok = {}; [].concat.apply([], rw).forEach(function (w) { if (vl(w, 'opened_at') >= MAT_DESDE_WO) ok[dv(w, 'number')] = 1; });
          filas = filas.filter(function (f) { return ok[f.wo]; });
        var wots = filas.map(function (f) { return f.wot; }).filter(function (w, i, a) { return w && a.indexOf(w) === i; });
        var lotes = []; for (var i = 0; i < wots.length; i += 100) lotes.push(wots.slice(i, i + 100));
        return Promise.all(lotes.map(function (l) { return api('wm_task', 'numberIN' + l.join(','), 'number,assigned_to'); })).then(function (rr) {
          var asig = {}; [].concat.apply([], rr).forEach(function (w) { asig[dv(w, 'number')] = dv(w, 'assigned_to'); });
          filas.forEach(function (f) { f.sugerida = asig[f.wot] || ''; });
          var envios = []; for (var k = 0; k < filas.length; k += 300) envios.push(filas.slice(k, k + 300));
          return envios.reduce(function (p, lote) { return p.then(function () { return sbRpc('mat_guardar', {p_filas: lote}); }); }, Promise.resolve());
        });
        }).then(function () { if (inicial) GM_setValue('mat_inicial_ok', true); });
      });
    }).catch(function (e) { GM_setValue('mat_turno', ''); botLog('materiales: ' + e.message); });
  }
  setTimeout(subirMateriales, 90000);
  setInterval(subirMateriales, 5 * 60000);

  // ---------------------------------------------------------------- tablero: tiempos y simultaneidad contra cuadrillas
  // Una vez por día (una sola PC), por cada tarea de Lineales y GPON: cuándo entró, cuándo salió la cuadrilla (la patente en
  // las notas de la WO), cuándo llegó (pasó a En curso), cuándo se resolvió (pasó a verificación del cliente), cuándo se cerró
  // y las pausas en las que la cuadrilla queda libre. La primera vez sube desde el 1/8/2026; después, los últimos 21 días y
  // las abiertas. También guarda la planilla de turnos de la semana (para comparar casos contra cuadrillas trabajando).
  var TIEMPOS_DESDE = '2026-08-01';
  var PAUSA_OCUPADA = /bofo|tr[aá]fico|lluvia|seguridad|zona peligrosa|custodia/i;     // en estas pausas la cuadrilla sigue en el caso
  var PATENTE = /(patente|dominio|veh[ií]culo|m[oó]vil)\s*:?\s*[A-Z]{2,3}\s?\d{3}\s?[A-Z]{0,2}|\b[A-Z]{2}\s?\d{3}\s?[A-Z]{2}\b/i;
  function entradasNotas(t) {          // [{t, quien, txt}] de un campo de notas o comentarios (incluye "Observaciones adicionales")
    var re = /(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}|\d{2}[\/-]\d{2}[\/-]\d{4} \d{2}:\d{2}:\d{2}) - (.+?) \((?:Notas de trabajo|Work notes|Observaciones adicionales|Comentarios adicionales|Additional comments|Comentarios)\)/g, m, out = [];
    t = t || '';
    while ((m = re.exec(t))) out.push({t: fechaJournal(m[1]), quien: m[2].trim(), st: m.index, ini: re.lastIndex});
    out.forEach(function (n, i) { n.txt = t.slice(n.ini, i + 1 < out.length ? out[i + 1].st : undefined).trim(); });
    return out;
  }
  function apiTodo(tabla, query, campos) {       // como api(), pero trae más de 1000 (de a páginas)
    var todas = [], pagina = function (off) {
      var h = {'Accept': 'application/json'}, tk = token(); if (tk) h['X-UserToken'] = tk;
      return fetch(location.origin + '/api/now/table/' + tabla + '?sysparm_display_value=all&sysparm_exclude_reference_link=true&sysparm_limit=1000&sysparm_offset=' + off +
                   '&sysparm_fields=' + campos + '&sysparm_query=' + encodeURIComponent(query), {credentials: 'same-origin', headers: h}).then(function (r) {
        if (r.status === 401) sesionPerdida();
        if (!r.ok) throw new Error('ServiceNow ' + r.status);
        return r.json();
      }).then(function (j) { var rs = j.result || []; todas = todas.concat(rs); return rs.length === 1000 ? pagina(off + 1000) : todas; });
    };
    return pagina(0);
  }
  function deA50(ids, fn) {            // consulta de a 50 ids, una tanda después de la otra
    var tandas = []; for (var i = 0; i < ids.length; i += 50) tandas.push(ids.slice(i, i + 50));
    var todo = [];
    return tandas.reduce(function (p, t) { return p.then(function () { return fn(t).then(function (r) { todo = todo.concat(r); }); }); }, Promise.resolve()).then(function () { return todo; });
  }
  function subirTiempos() {
    if (!hayGrupo() || !soyLider() || sesionCaida()) return;
    var hoy = new Date(), dia = hoy.getFullYear() + '-' + (hoy.getMonth() + 1) + '-' + hoy.getDate();
    if (GM_getValue('tiempos_dia', '') === dia) return;
    GM_setValue('tiempos_dia', dia);
    sbRpc('bot_reclamar', {p_aviso: 'tiempos:' + dia, p_pc: pcId()}).then(function (gano) {
      if (gano === false) return;
      var inicial = !GM_getValue('tiempos_inicial_ok', false), d = new Date(); d.setDate(d.getDate() - 21);
      var desde = inicial ? TIEMPOS_DESDE : d.getFullYear() + '-' + ('0' + (d.getMonth() + 1)).slice(-2) + '-' + ('0' + d.getDate()).slice(-2);
      var q = 'assignment_group.nameSTARTSWITH' + GRUPOS.lineales + '^ORassignment_group.nameSTARTSWITH' + GRUPOS.gpon +
              '^opened_at>=' + desde + ' 03:00:00' + (inicial ? '' : '^ORactive=true');
      var marca = String(Date.now());
      try { if (!localStorage.getItem('mobisond_ocupado')) localStorage.setItem('mobisond_ocupado', marca); } catch (e) {}
      var soltar = function () { try { if (localStorage.getItem('mobisond_ocupado') === marca) localStorage.removeItem('mobisond_ocupado'); } catch (e) {} };
      return apiTodo('wm_task', q, 'sys_id,number,parent,opened_at,work_start,closed_at,state,priority,assignment_group').then(function (ts) {
        ts = ts.filter(function (t) { return !/cancel/i.test(dv(t, 'state')) && proyecto(t); });
        var padres = ts.map(function (t) { return vl(t, 'parent'); }).filter(function (x, i, a) { return x && a.indexOf(x) === i; });
        return Promise.all([
          deA50(ts.map(function (t) { return vl(t, 'sys_id'); }), function (l) { return api('wm_task', 'sys_idIN' + l.join(','), 'sys_id,work_notes,comments'); }),
          deA50(padres, function (l) { return api('wm_order', 'sys_idIN' + l.join(','), 'sys_id,work_notes,comments'); })
        ]).then(function (x) {
          var notasT = {}, patentes = {};
          x[0].forEach(function (w) { notasT[vl(w, 'sys_id')] = entradasNotas(dv(w, 'work_notes')).concat(entradasNotas(dv(w, 'comments'))).sort(function (a, b) { return a.t - b.t; }); });
          x[1].forEach(function (w) {
            patentes[vl(w, 'sys_id')] = entradasNotas(dv(w, 'work_notes')).concat(entradasNotas(dv(w, 'comments')))
              .filter(function (n) { return n.quien !== 'System' && PATENTE.test(n.txt); }).map(function (n) { return n.t; }).sort(function (a, b) { return a - b; });
          });
          var casos = ts.map(function (t) {
            var ab = utc(vl(t, 'opened_at')), lle = utc(vl(t, 'work_start')) || null, ce = utc(vl(t, 'closed_at')) || null;
            var ev = notasT[vl(t, 'sys_id')] || [], pz = [], cur = null;
            ev.forEach(function (e) {        // "Tarea paused en …" / "Tarea resumed en …" (notas de System) y el motivo al lado
              if (/^(tarea|task) paused/i.test(e.txt)) {
                if (cur) return;
                cur = {a: e.t, b: null, m: ''};
                var cerca = ev.filter(function (o) { return o !== e && Math.abs(o.t - e.t) < 6 * 60000; });
                cerca.some(function (o) { var mm = /En pausa por ([^\n]+)/i.exec(o.txt); if (mm) cur.m = mm[1].trim(); return !!mm; });
                if (!cur.m && cerca.some(function (o) { return /verificaci[oó]n del cliente/i.test(o.txt); })) cur.m = 'verificación del cliente';
              } else if (/^(tarea|task) resumed/i.test(e.txt) && cur) { cur.b = e.t; pz.push(cur); cur = null; }
            });
            if (cur) pz.push(cur);
            var ver = pz.filter(function (z) { return /verificaci/i.test(z.m) && z.a >= ab; }).map(function (z) { return z.a; })[0] || null;
            var pts = patentes[vl(t, 'parent')] || [], sal = lle ? pts.filter(function (p) { return p <= lle + 5 * 60000; }).pop() || null : null;
            return {wot: dv(t, 'number'), wo: dv(t, 'parent') || dv(t, 'number'), proyecto: proyecto(t).toLowerCase(), prio: vl(t, 'priority'),
              abierto: ab, salida: sal, llegada: lle, resuelto: ver, cerrado: /cerrad|closed|complet|resuel/i.test(dv(t, 'state')) ? ce : null,
              libres: pz.filter(function (z) { return !/verificaci/i.test(z.m) && !PAUSA_OCUPADA.test(z.m); }).map(function (z) { return [z.a, z.b]; }),
              pausas: pz.filter(function (z) { return !/verificaci/i.test(z.m) && (!ver || z.a < ver); }).map(function (z) { return z.m || 'otro'; })};
          }).filter(function (c) { return c.abierto; });
          var envios = []; for (var k = 0; k < casos.length; k += 200) envios.push(casos.slice(k, k + 200));
          return envios.reduce(function (p, lote) { return p.then(function () { return sbRpc('tab_tiempos_guardar', {p_casos: lote}); }); }, Promise.resolve())
            .then(function () { return casos.length; });
        });
      }).then(function (n) {
        soltar(); if (inicial) GM_setValue('tiempos_inicial_ok', true); botLog('tablero, tiempos: ' + n + ' tareas');
        return guardarTurnos();
      }, function (e) { soltar(); throw e; });
    }).catch(function (e) { GM_setValue('tiempos_dia', ''); botLog('tablero, tiempos: ' + e.message); });
  }
  function guardarTurnos() {           // la planilla de turnos de la semana (la que lee /activos), para el tablero
    return sbRpc('bot_autoasignar', {p_on: null, p_quien: null}).then(function (e) {
      var a = null; try { a = JSON.parse((e && e.activos) || 'null'); } catch (x) {}
      var hoy = new Date();
      return ((a && a.semanas) || []).reduce(function (p, s) {
        var m = /(\d{1,2})\/(\d{1,2})/.exec(s.titulo || ''); if (!m || !s.filas || !s.filas.length) return p;
        var l = new Date(hoy.getFullYear(), +m[2] - 1, +m[1]);
        if (l - hoy > 180 * 864e5) l.setFullYear(l.getFullYear() - 1); else if (hoy - l > 180 * 864e5) l.setFullYear(l.getFullYear() + 1);
        var filas = {}; s.filas.forEach(function (f) { if (f.nombre) filas[f.nombre] = f.horas || []; });
        var lunes = l.getFullYear() + '-' + ('0' + (l.getMonth() + 1)).slice(-2) + '-' + ('0' + l.getDate()).slice(-2);
        return p.then(function () { return sbRpc('tab_turnos_guardar', {p_lunes: lunes, p_filas: filas}); });
      }, Promise.resolve());
    }).catch(function (e) { botLog('tablero, turnos: ' + e.message); });
  }
  // Resueltos del día que ya se cerraron (en GPON a veces se cierran a los pocos minutos de pasar a verificación y la
  // bandeja no llega a verlos): cada 10 min busca los cerrados hoy y manda los que pasaron a verificación hoy.
  // SLA vencido HOY, igual que el /status: solo el SLA neto, sin los cancelados, con el momento original del vencimiento
  // (ya pasado). Devuelve {sys_id de la tarea: ms del vencimiento}.
  function vencidosHoySla(slas) {
    var hoyIso = new Date().toLocaleDateString('en-CA', {timeZone: 'America/Argentina/Buenos_Aires'}), out = {};
    var hoy0 = new Date(hoyIso + 'T00:00:00-03:00').getTime();   // medianoche de Buenos Aires
    slas.forEach(function (s) {
      if (!/neto/i.test(dv(s, 'sla')) || vl(s, 'has_breached') !== 'true') return;
      if (/cancel/i.test(vl(s, 'stage') + ' ' + dv(s, 'stage'))) return;
      var t = utc(vl(s, 'original_breach_time') || vl(s, 'planned_end_time'));
      if (t && t >= hoy0 && t <= Date.now()) out[vl(s, 'task')] = t;
    });
    return out;
  }
  // Tiempo real de trabajo (minutos): desde que la cuadrilla pasó a En curso hasta que pasó a verificación del cliente,
  // sin las pausas del medio ("Tarea paused/resumed" de las notas de la tarea).
  function minutosTrabajo(lle, res, notas) {
    if (!lle || !res || res <= lle) return null;
    var pz = [], cur = null;
    notas.slice().sort(function (a, b) { return a.t - b.t; }).forEach(function (e) {
      if (/^(tarea|task) paused/i.test(e.txt)) { if (!cur) cur = {a: e.t, b: null}; }
      else if (/^(tarea|task) resumed/i.test(e.txt) && cur) { cur.b = e.t; pz.push(cur); cur = null; }
    });
    if (cur) pz.push(cur);
    var fuera = 0;
    pz.forEach(function (z) { var a = Math.max(z.a, lle), b = Math.min(z.b || res, res); if (b > a) fuera += b - a; });
    return Math.max(0, Math.round((res - lle - fuera) / 60000));
  }
  // a cada resuelto ({_sid, _lle, resuelto}) le pone "trabajo"; las notas de la tarea se leen una sola vez por caso y día
  function conTrabajo(lista) {
    var d = new Date(), dia = d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
    var cache = GM_getValue('trabajo_cache', {}); if (cache.dia !== dia) cache = {dia: dia, m: {}};
    var falta = lista.filter(function (c) { return c.resuelto && c._lle && c._sid && !(c.wot in cache.m); });
    var leer = falta.length ? api('wm_task', 'sys_idIN' + falta.map(function (c) { return c._sid; }).join(','), 'sys_id,work_notes,comments').catch(function () { return null; }) : Promise.resolve([]);
    return leer.then(function (ws) {
      if (ws) {
        var notas = {};
        ws.forEach(function (w) { notas[vl(w, 'sys_id')] = entradasNotas(dv(w, 'work_notes')).concat(entradasNotas(dv(w, 'comments'))); });
        falta.forEach(function (c) { if (notas[c._sid]) cache.m[c.wot] = minutosTrabajo(c._lle, c.resuelto, notas[c._sid]); });
        if (falta.length) GM_setValue('trabajo_cache', cache);
      }
      return lista.map(function (c) {
        var x = {}; Object.keys(c).forEach(function (k) { if (k.charAt(0) !== '_') x[k] = c[k]; });
        x.trabajo = cache.m[c.wot] !== undefined ? cache.m[c.wot] : null;
        return x;
      });
    });
  }
  function barrerResueltos() {
    if (!hayGrupo() || !soyLider() || sesionCaida()) return;
    var d = new Date(), hoy0 = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
    var desde = new Date(hoy0).toISOString().replace('T', ' ').slice(0, 19);
    var q = 'assignment_group.nameSTARTSWITH' + GRUPOS.lineales + '^ORassignment_group.nameSTARTSWITH' + GRUPOS.gpon + '^closed_at>=' + desde;
    api('wm_task', q, 'sys_id,number,parent,opened_at,closed_at,work_start,state,priority,assignment_group,cmdb_ci').then(function (ts) {
      var ya = GM_getValue('resueltos_cerr4', {}), dia = String(hoy0);
      if (ya.dia !== dia) ya = {dia: dia};
      ts = ts.filter(function (t) { return !/cancel/i.test(dv(t, 'state')) && proyecto(t) && vl(t, 'parent') && !ya[dv(t, 'number')]; });
      if (!ts.length) return;
      var ids = ts.map(function (t) { return vl(t, 'sys_id'); }).concat(ts.map(function (t) { return vl(t, 'parent'); }));
      return Promise.all([api('wm_order', 'sys_idIN' + ts.map(function (t) { return vl(t, 'parent'); }).join(','), 'sys_id,work_notes,comments'),
                          api('task_sla', 'taskIN' + ids.join(',') + '^has_breached=true', 'task,sla,stage,has_breached,original_breach_time,planned_end_time').catch(function () { return null; })]).then(function (rr) {
        var wos = rr[0], porId = {}, vh = rr[1] ? vencidosHoySla(rr[1]) : null; wos.forEach(function (w) { porId[vl(w, 'sys_id')] = w; });
        var lote = [];
        ts.forEach(function (t) {
          var w = porId[vl(t, 'parent')], ab = utc(vl(t, 'opened_at')) || 0, v = null;
          if (w) entradasNotas(dv(w, 'work_notes')).concat(entradasNotas(dv(w, 'comments'))).forEach(function (n) {
            if (/espera la verificaci[oó]n del cliente/i.test(n.txt) && !/hijo/i.test(n.txt) && n.t >= ab && (!v || n.t < v)) v = n.t;
          });
          ya[dv(t, 'number')] = 1;
          var vt = vh ? (vh[vl(t, 'sys_id')] || vh[vl(t, 'parent')] || null) : null;
          if (v && v >= hoy0) lote.push({wot: dv(t, 'number'), wo: woDe(t), proyecto: proyecto(t), prio: vl(t, 'priority'), ci: dv(t, 'cmdb_ci'), abierto: ab || null, resuelto: v,
                                         vencido: vh ? !!vt : null, vence: vt, _sid: vl(t, 'sys_id'), _lle: utc(vl(t, 'work_start')) || null});
        });
        return (lote.length ? conTrabajo(lote).then(function (l) { return sbRpc('tab_resueltos_guardar', {p_casos: l}); }) : Promise.resolve()).then(function () { GM_setValue('resueltos_cerr4', ya); });
      });
    }).catch(function (e) { console.log('[Mobisond] resueltos cerrados: ' + (e && e.message)); });
  }
  // Cierre del día: a las 23:55 (una sola PC) se guardan los números del /status de hoy para el tablero.
  // Si a esa hora no había ninguna PC, al prenderse guarda el día anterior (sin acumulados ni pausados, que ya no se saben).
  function guardarCierre() {
    if (!hayGrupo() || !soyLider() || sesionCaida()) return;
    var d = new Date(), clave = function (x) { return x.getFullYear() + '-' + ('0' + (x.getMonth() + 1)).slice(-2) + '-' + ('0' + x.getDate()).slice(-2); };
    var ayer = new Date(d.getFullYear(), d.getMonth(), d.getDate() - 1), dia = null, tarde = false;
    if (d.getHours() === 23 && d.getMinutes() >= 55) dia = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    else if (GM_getValue('cierre_ok', '') < clave(ayer) && GM_getValue('cierre_desde', '') && GM_getValue('cierre_desde', '') <= clave(ayer)) { dia = ayer; tarde = true; }
    if (!GM_getValue('cierre_desde', '')) GM_setValue('cierre_desde', clave(d));   // recién instalado: no reclama días viejos
    if (!dia || GM_getValue('cierre_ok', '') >= clave(dia)) return;
    sbRpc('bot_reclamar', {p_aviso: 'cierre:' + clave(dia), p_pc: pcId()}).then(function (gano) {
      if (gano === false) { GM_setValue('cierre_ok', clave(dia)); return; }
      return RESUMEN.armar(tarde ? dia : undefined).then(function (res) {
        return sbRpc('tab_cierre_guardar', {p_dia: clave(dia), p_datos: res.datos, p_tarde: tarde});
      }).then(function () { GM_setValue('cierre_ok', clave(dia)); botLog('tablero, cierre del día ' + clave(dia) + (tarde ? ' (tarde)' : '')); });
    }).catch(function (e) { botLog('tablero, cierre: ' + (e && e.message)); });
  }
  setTimeout(guardarCierre, 120000);
  setInterval(guardarCierre, 60000);
  setTimeout(barrerResueltos, 60000);
  setInterval(barrerResueltos, 10 * 60000);
  setTimeout(subirTiempos, 150000);
  setInterval(subirTiempos, 15 * 60000);

  // ---------------------------------------------------------------- cuándo revisar
  setTimeout(controles, 4000);
  setInterval(controles, 30000);
  setTimeout(comandos, 2000);
  setInterval(comandos, 5000);
  setInterval(soyLider, 5000);            // mantiene el turno de esta pestaña mientras esté abierta
  setTimeout(casosPorDetras, 6000);
  setInterval(casosPorDetras, 30000);
  if (!claveLista()) return;              // casos nuevos: solo en la lista vigilada
  revisar();
  var espera = null;
  new MutationObserver(function () {
    clearTimeout(espera);
    espera = setTimeout(revisar, 1500);
  }).observe(document.body, {childList: true, subtree: true});
  setInterval(revisar, 5000);
})();

// Add a playlist by MAC address (elitestreamplayer.com/add/). The TV's public key is fetched with its
// MAC address and device key, checked against both (they are derived from it), and the playlist is
// encrypted to it here. Only the sealed message is sent. No storage, cookies or third-party code.
(function () {
  'use strict';
  var RELAY = 'https://pair.elitestreamplayer.com';
  var nacl = window.nacl;
  var ALPHABET = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  var B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  var LINK_RE = /^https?:\/\/[^\s\/?#]+[^\s]*$/i;
  var SERVER_RE = /^https?:\/\/[^\s\/?#@]+(?::\d{1,5})?(?:\/[^\s?#]*)?$/i;
  var $ = function (id) { return document.getElementById(id); };
  if (!$('addForm') || !nacl) { return; }
  var kind = 'xtream';
  var busy = false;

  function b64url(bytes) {
    var out = '', acc = 0, bits = 0;
    for (var i = 0; i < bytes.length; i++) {
      acc = (acc << 8) | bytes[i]; bits += 8;
      while (bits >= 6) { bits -= 6; out += B64[(acc >> bits) & 63]; }
      acc &= (1 << bits) - 1;
    }
    return bits ? out + B64[(acc << (6 - bits)) & 63] : out;
  }
  function fromB64url(s) {
    var out = new Uint8Array(Math.floor(s.length * 3 / 4)), o = 0, acc = 0, bits = 0;
    for (var i = 0; i < s.length; i++) {
      acc = (acc << 6) | B64.indexOf(s[i]); bits += 6;
      if (bits >= 8) { bits -= 8; out[o++] = (acc >> bits) & 255; }
      acc &= (1 << bits) - 1;
    }
    return out;
  }
  function tagged(tag, pk) {
    var m = new Uint8Array(tag.length + pk.length);
    for (var i = 0; i < tag.length; i++) { m[i] = tag.charCodeAt(i); }
    m.set(pk, tag.length);
    return nacl.hash(m);
  }
  function macOf(pk) {
    var d = tagged('ES-DEV-MAC', pk), s = '02';
    for (var i = 0; i < 5; i++) { s += ':' + ('0' + d[i].toString(16)).slice(-2).toUpperCase(); }
    return s;
  }
  function keyOf(pk) {
    var d = tagged('ES-DEV-KEY', pk), s = '';
    for (var i = 0; i < 8; i++) { s += ALPHABET[d[i] & 31]; }
    return s;
  }
  function trim(v) { return String(v || '').replace(/[​-‍⁠﻿]/g, '').replace(/^\s+|\s+$/g, ''); }
  function say(text, cls) { $('addMsg').textContent = text; $('addMsg').className = 'add-msg' + (cls ? ' ' + cls : ''); }
  function cleanMac(v) {
    var x = String(v || '').toUpperCase().replace(/[^0-9A-F]/g, '');
    return x.length === 12 ? x.replace(/(..)(?=.)/g, '$1:') : '';
  }
  function cleanKey(v) { return String(v || '').toUpperCase().replace(/[^0-9A-Z]/g, ''); }

  function choose(k) {
    kind = k;
    $('boxXtream').hidden = k !== 'xtream';
    $('boxM3u').hidden = k !== 'm3u';
    $('kindXtream').setAttribute('aria-pressed', k === 'xtream' ? 'true' : 'false');
    $('kindM3u').setAttribute('aria-pressed', k === 'm3u' ? 'true' : 'false');
  }
  $('kindXtream').onclick = function () { choose('xtream'); };
  $('kindM3u').onclick = function () { choose('m3u'); };
  $('showPass').onclick = function () {
    var p = $('xtPass');
    p.type = p.type === 'password' ? 'text' : 'password';
    this.textContent = p.type === 'password' ? 'Show' : 'Hide';
  };

  /** A whole provider link pasted as server (…/get.php?username=U&password=P) is split. */
  function login(link) {
    var mm = /^(https?:\/\/[^\s\/?#]+)(\/[^\s?#]*)?\?(.*)$/i.exec(trim(link));
    if (!mm) { return null; }
    var q = {}, parts = mm[3].split('&');
    for (var i = 0; i < parts.length; i++) {
      var kv = parts[i].split('=');
      try { q[decodeURIComponent(kv[0])] = decodeURIComponent((kv[1] || '').replace(/\+/g, ' ')); } catch (e) { /* skip */ }
    }
    if (!q.username || !q.password) { return null; }
    return { s: mm[1] + (mm[2] || '').replace(/\/(?:get|player_api|xmltv)\.php$/i, ''), u: q.username, w: q.password };
  }
  function split() {
    var x = login($('xtServer').value);
    if (!x) { return; }
    $('xtServer').value = x.s;
    $('xtUser').value = x.u;
    $('xtPass').value = x.w;
  }
  $('xtServer').onchange = split;

  function payload() {
    var n = trim($('plName').value);
    if (kind === 'm3u') {
      var l = trim($('m3uLink').value), e = trim($('m3uEpg').value);
      if (!LINK_RE.test(l)) { return { error: 'The playlist link must start with http:// or https:// and contain no spaces.' }; }
      if (e && !LINK_RE.test(e)) { return { error: 'The guide (EPG) address must start with http:// or https:// and contain no spaces.' }; }
      // Really an Xtream login: many providers refuse the download (HTTP 884). With an own guide the TV asks.
      var x = !e && /\/(?:get|player_api)\.php\?/i.test(l) ? login(l) : null;
      if (x && SERVER_RE.test(x.s)) { return { v: 1, p: 'xtream', x: { s: x.s, u: x.u, w: x.w, n: n }, converted: true }; }
      return { v: 1, p: 'm3u', x: { l: l, e: e, n: n } };
    }
    split();
    var s = trim($('xtServer').value).replace(/\/+$/, ''), u = trim($('xtUser').value), w = $('xtPass').value || '';
    if (s && !/^https?:\/\//i.test(s)) { s = 'http://' + s; }
    if (!SERVER_RE.test(s)) { return { error: 'The server address does not look right. Example: http://example.com:8080' }; }
    if (!u || !w) { return { error: 'Enter the username and the password.' }; }
    return { v: 1, p: 'xtream', x: { s: s, u: u, w: w, n: n } };
  }
  function post(path, body) {
    return fetch(RELAY + '/v1/d/' + path, {
      method: 'POST', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j || {} }; }); });
  }
  var ERR = {
    'not-found': 'This MAC address and device key do not belong together, or the TV has not been online yet. Open "Add playlist" in the app and compare both.',
    full: 'Five playlists are already waiting for this TV. Open the app to receive them first.'
  };

  $('addSend').onclick = function () {
    if (busy) { return; }
    var mac = cleanMac($('devMac').value), key = cleanKey($('devKey').value);
    if (!mac) { say('Enter the MAC address shown on your TV (12 characters).', 'err'); return; }
    if (key.length !== 8) { say('Enter the device key shown on your TV (8 characters).', 'err'); return; }
    var p = payload();
    if (p.error) { say(p.error, 'err'); return; }
    var converted = !!p.converted;
    delete p.converted;
    var msg = new TextEncoder().encode(JSON.stringify(p));
    if (msg.length > 1100) { say('The details are too long to send.', 'err'); return; }
    busy = true;
    $('addSend').disabled = true;
    say('Sending…');
    function fin() { busy = false; $('addSend').disabled = false; }
    post(mac + '/key', { key: key }).then(function (r) {
      if (!r.ok) { throw new Error(ERR[r.j.error] || 'It could not be sent (' + (r.j.error || 'error') + ').'); }
      var pk = fromB64url(String(r.j.pk || ''));
      // Address and key are derived from the TV's public key: another key is refused.
      if (pk.length !== 32 || macOf(pk) !== mac || keyOf(pk) !== key) { throw new Error('The TV could not be verified. Nothing was sent.'); }
      var kp = nacl.box.keyPair(), nonce = nacl.randomBytes(24);
      var box = nacl.box(msg, nonce, pk, kp.secretKey);
      return post(mac, { key: key, env: { v: 1, epk: b64url(kp.publicKey), n: b64url(nonce), c: b64url(box) } });
    }).then(function (r) {
      if (!r.ok) { throw new Error(ERR[r.j.error] || 'It could not be sent (' + (r.j.error || 'error') + ').'); }
      $('xtPass').value = '';
      $('xtUser').value = '';
      $('m3uLink').value = '';
      say((converted ? 'Sent as an Xtream login, because this link contains one: more reliable, and it also gives you movies and series. ' : 'Sent. ') + 'Open EliteStream on your TV and choose Add.', 'ok');
      fin();
    }).catch(function (e) {
      say(e instanceof TypeError ? 'No connection. Try again.' : e.message, 'err');
      fin();
    });
  };

  // The QR code on the TV fills in both: #<mac without colons>.<device key>.
  var m = /^#([0-9A-Fa-f]{12})\.([0-9A-Za-z]{8})$/.exec(location.hash || '');
  if (m) {
    $('devMac').value = cleanMac(m[1]);
    $('devKey').value = m[2].toUpperCase().replace(/^(....)/, '$1-');
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* ignore */ }
  }
})();

// Regál – sonda (beží vo vnútri stránky Balíkova): odchytí údaje, ktoré stránka načíta zo servera (JSON),
// a pošle ich rozšíreniu na stránke „Príjem od kuriéra“. Nič neposiela von, nič na stránke nemení.
(() => {
  if (window.__regalSonda) return;
  window.__regalSonda = true;
  // posledné odpovede si pamätá, aby ich rozšírenie dostalo aj vtedy, keď sa načítalo neskôr ako stránka
  const buf = [];
  let seq = 0;
  const send = (r) => {
    try { window.postMessage({ __regalSonda: true, id: r.id, url: r.url, data: r.data }, location.origin); } catch { /* nevadí */ }
  };
  const post = (url, data) => {
    const r = { id: ++seq, url: String(url || ''), data };
    buf.push(r);
    if (buf.length > 20) buf.shift();
    send(r);
  };
  window.addEventListener('message', (e) => {
    if (e.data?.__regalSondaReplay === true && e.origin === location.origin) buf.forEach(send);
  });
  const postText = (url, text) => {
    if (!text || text.length > 3e6) return;
    const c = text.trim()[0];
    if (c !== '{' && c !== '[') return;
    try { post(url, JSON.parse(text)); } catch { /* nie je JSON */ }
  };
  const origFetch = window.fetch;
  if (origFetch) {
    window.fetch = function (...args) {
      const p = origFetch.apply(this, args);
      p.then((res) => {
        try {
          const u = (args[0] && args[0].url) || args[0];
          if (res && res.type !== 'opaque' && /json/i.test(res.headers.get('content-type') || '')) res.clone().text().then((t) => postText(u, t)).catch(() => {});
        } catch { /* nevadí */ }
      }).catch(() => {});
      return p;
    };
  }
  const XO = XMLHttpRequest.prototype.open, XS = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function (m, u, ...rest) { this.__regalUrl = u; return XO.call(this, m, u, ...rest); };
  XMLHttpRequest.prototype.send = function (...a) {
    this.addEventListener('load', () => {
      try {
        if ((this.responseType === '' || this.responseType === 'text') && /json/i.test(this.getResponseHeader('content-type') || '')) postText(this.__regalUrl, this.responseText);
        else if (this.responseType === 'json') post(this.__regalUrl, this.response);
      } catch { /* nevadí */ }
    });
    return XS.apply(this, a);
  };
})();

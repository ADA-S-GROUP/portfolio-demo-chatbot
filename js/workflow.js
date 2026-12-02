/* =========================================================================
   Schéma du workflow (fidèle au workflow n8n de production, simplifié)
   et animation de chaque exécution.
   ========================================================================= */
window.WF = (() => {
  const W = 960, H = 572;
  const NODES = [
    // rangée 1 : entrée et identification
    { id: 'trigger', x: 16, y: 20, w: 196, h: 62, icon: '▶', kind: 'trigger', t: 'Message reçu', s: 'Widget chat · webhook' },
    { id: 'journal', x: 264, y: 20, w: 196, h: 62, icon: '▦', kind: 'sheet', t: 'Journal de session', s: 'Sheets · lignes de la session', auth: { t: 'Session plateforme', s: 'Jeton signé transmis' } },
    { id: 'extract', x: 512, y: 20, w: 196, h: 62, icon: '{}', kind: 'code', t: 'Extraction email', s: 'Code · regex sur l’historique', auth: { t: 'Identité vérifiée', s: 'Côté serveur, non modifiable' } },
    { id: 'cond', x: 760, y: 20, w: 184, h: 62, icon: '◆', kind: 'if', t: 'Email trouvé ?', s: 'Condition', auth: { t: 'Membre connecté ?', s: 'Condition' } },
    // rangée 2 : chargement du contexte (branche Oui) + portier (branche Non)
    { id: 'logQ', x: 16, y: 142, w: 136, h: 58, icon: '▦', kind: 'sheet', t: 'Log question', s: 'Sheets · append' },
    { id: 'experts', x: 166, y: 142, w: 136, h: 58, icon: '▦', kind: 'sheet', t: 'Table experts', s: 'Sheets · lecture' },
    { id: 'comp', x: 316, y: 142, w: 136, h: 58, icon: '▤', kind: 'doc', t: 'Comportement', s: 'Google Doc' },
    { id: 'faq', x: 466, y: 142, w: 136, h: 58, icon: '▤', kind: 'doc', t: 'FAQ', s: 'Google Doc' },
    { id: 'source', x: 616, y: 142, w: 136, h: 58, icon: '▤', kind: 'doc', t: 'Source', s: 'Google Doc' },
    { id: 'portier', x: 784, y: 142, w: 160, h: 74, icon: '✦', kind: 'agent2', t: 'Agent « email »', s: 'Modèle léger · réclame l’email', auth: { t: 'Accès refusé', s: 'Widget masqué si déconnecté' } },
    // rangée 3
    { id: 'merge', x: 284, y: 250, w: 200, h: 52, icon: '⇉', kind: 'merge', t: 'Fusion du contexte', s: '4 documents + email' },
    { id: 'reply', x: 784, y: 272, w: 160, h: 58, icon: '◀', kind: 'reply', t: 'Réponse streamée', s: 'Vers le widget' },
    // rangée 4 : agent principal
    { id: 'memory', x: 16, y: 344, w: 186, h: 58, icon: '⟲', kind: 'memory', t: 'Mémoire de session', s: '3 derniers échanges' },
    { id: 'agent', x: 254, y: 330, w: 260, h: 90, icon: '✦', kind: 'agent', t: 'Agent principal', s: 'Modèle intermédiaire · outils' },
    { id: 'logA', x: 590, y: 344, w: 160, h: 58, icon: '▦', kind: 'sheet', t: 'Log réponse', s: 'Sheets · append' },
    // rangée 5 : outils
    { id: 't_crm', x: 16, y: 478, w: 145, h: 62, icon: '◎', kind: 'tool', t: 'get_investor', s: 'CRM · fiche membre' },
    { id: 't_mail', x: 173, y: 478, w: 145, h: 62, icon: '✉', kind: 'tool', t: 'escalate_to_human', s: 'Mail · ticket support' },
    { id: 't_slack', x: 330, y: 478, w: 145, h: 62, icon: '#', kind: 'tool', t: 'notify_slack', s: 'Slack · signal de vente' },
    { id: 't_faqadd', x: 487, y: 478, w: 145, h: 62, icon: '+', kind: 'tool', t: 'add_faq_question', s: 'Doc · backlog FAQ' },
    { id: 't_faqnotify', x: 644, y: 478, w: 145, h: 62, icon: '#', kind: 'tool', t: 'notify_faq_backlog', s: 'Slack · #faq-backlog' },
    { id: 't_rating', x: 801, y: 478, w: 145, h: 62, icon: '★', kind: 'tool', t: 'log_session_rating', s: 'Sheets · note 1 à 5' },
  ];
  const byId = Object.fromEntries(NODES.map((n) => [n.id, n]));

  // [from, to, type, label]
  const EDGES = [
    ['trigger', 'journal', 'h'], ['journal', 'extract', 'h'], ['extract', 'cond', 'h'],
    ['cond', 'portier', 'v', 'Non'],
    ['cond', 'logQ', 'fan', 'Oui'], ['cond', 'experts', 'fan'], ['cond', 'comp', 'fan'], ['cond', 'faq', 'fan'], ['cond', 'source', 'fan'],
    ['experts', 'merge', 'v'], ['comp', 'merge', 'v'], ['faq', 'merge', 'v'], ['source', 'merge', 'v'],
    ['merge', 'agent', 'v'],
    ['portier', 'reply', 'v'],
    ['agent', 'reply', 'out'], ['agent', 'logA', 'h'],
    ['memory', 'agent', 'mem'],
    ['agent', 't_crm', 'tool'], ['agent', 't_mail', 'tool'], ['agent', 't_slack', 'tool'], ['agent', 't_faqadd', 'tool'], ['agent', 't_faqnotify', 'tool'], ['agent', 't_rating', 'tool'],
  ];

  const svgNS = 'http://www.w3.org/2000/svg';
  let svg, nodeEls = {}, edgeEls = {}, mode = 'email', zNoLabel = null;
  const el = (tag, attrs = {}, parent) => {
    const e = document.createElementNS(svgNS, tag);
    for (const k in attrs) e.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(e);
    return e;
  };

  function path(a, b, type) {
    const A = byId[a], Bn = byId[b];
    let x1, y1, x2, y2;
    if (type === 'h') { x1 = A.x + A.w; y1 = A.y + A.h / 2; x2 = Bn.x; y2 = Bn.y + Bn.h / 2; const dx = (x2 - x1) / 2; return `M${x1},${y1} C${x1 + dx},${y1} ${x2 - dx},${y2} ${x2},${y2}`; }
    if (type === 'fan') { x1 = A.x + 40; y1 = A.y + A.h; x2 = Bn.x + Bn.w / 2; y2 = Bn.y; return `M${x1},${y1} C${x1},${y1 + 44} ${x2},${y2 - 44} ${x2},${y2}`; }
    if (type === 'out') { x1 = A.x + A.w; y1 = A.y + 22; x2 = Bn.x; y2 = Bn.y + Bn.h / 2; return `M${x1},${y1} C${x1 + 150},${y1} ${x2 - 110},${y2} ${x2},${y2}`; }
    if (type === 'mem') { x1 = A.x + A.w; y1 = A.y + A.h / 2; x2 = Bn.x; y2 = Bn.y + Bn.h / 2; return `M${x1},${y1} L${x2},${y2}`; }
    if (type === 'tool') { x1 = A.x + A.w / 2; y1 = A.y + A.h; x2 = Bn.x + Bn.w / 2; y2 = Bn.y; return `M${x1},${y1} C${x1},${y1 + 46} ${x2},${y2 - 40} ${x2},${y2}`; }
    // v
    x1 = A.x + A.w / 2; y1 = A.y + A.h; x2 = Bn.x + Bn.w / 2; y2 = Bn.y;
    if (a === 'cond') x1 = A.x + A.w / 2 + 30;
    const dy = (y2 - y1) / 2;
    return `M${x1},${y1} C${x1},${y1 + dy} ${x2},${y2 - dy} ${x2},${y2}`;
  }

  function render(container) {
    container.innerHTML = '';
    svg = el('svg', { viewBox: `0 0 ${W} ${H}`, class: 'wf-svg', role: 'img', 'aria-label': 'Schéma du workflow du chatbot' }, container);
    const defs = el('defs', {}, svg);
    const mk = el('marker', { id: 'arr', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' }, defs);
    el('path', { d: 'M0,0 L10,5 L0,10 z', class: 'wf-arrow' }, mk);
    const mk2 = el('marker', { id: 'arr-on', viewBox: '0 0 10 10', refX: '9', refY: '5', markerWidth: '7', markerHeight: '7', orient: 'auto-start-reverse' }, defs);
    el('path', { d: 'M0,0 L10,5 L0,10 z', class: 'wf-arrow on' }, mk2);

    // zones
    const zone = (x, y, w, h, label, cls) => { const g = el('g', { class: 'wf-zone ' + (cls || '') }, svg); el('rect', { x, y, width: w, height: h, rx: 14 }, g); const tx = el('text', { x: x + 12, y: y + 16 }, g); tx.textContent = label; return g; };
    zone(6, 116, 756, 210, 'Branche « identifié » : chargement du contexte, à chaque message', 'z-yes');
    const zNo = zone(772, 116, 182, 136, 'Branche « pas d’email »', 'z-no'); zNoLabel = zNo.querySelector('text');
    zone(6, 448, 948, 118, 'Outils appelables par l’agent principal', 'z-tools');

    const gE = el('g', { class: 'wf-edges' }, svg);
    for (const [a, b, type, label] of EDGES) {
      const g = el('g', { class: 'wf-edge' + (type === 'tool' || type === 'mem' ? ' dashed' : '') }, gE);
      const p = el('path', { d: path(a, b, type), 'marker-end': type === 'mem' ? '' : 'url(#arr)' }, g);
      if (label) {
        const A = byId[a];
        const lx = type === 'v' ? A.x + A.w / 2 + 40 : A.x + 4;
        const ly = A.y + A.h + 18;
        const t = el('text', { x: lx, y: ly, class: 'wf-elabel' }, g); t.textContent = label;
      }
      edgeEls[a + '>' + b] = { g, p, marker: type === 'mem' ? '' : 'url(#arr)' };
    }
    const gN = el('g', { class: 'wf-nodes' }, svg);
    for (const n of NODES) {
      const g = el('g', { class: `wf-node k-${n.kind}`, transform: `translate(${n.x},${n.y})`, 'data-id': n.id }, gN);
      el('rect', { class: 'wf-box', width: n.w, height: n.h, rx: 10 }, g);
      el('rect', { class: 'wf-ic-bg', x: 10, y: n.h / 2 - 14, width: 28, height: 28, rx: 7 }, g);
      const ic = el('text', { class: 'wf-ic', x: 24, y: n.h / 2 + 5, 'text-anchor': 'middle' }, g); ic.textContent = n.icon;
      const t = el('text', { class: 'wf-t', x: 46, y: n.h / 2 - 3 }, g); t.textContent = n.t;
      const s = el('text', { class: 'wf-s', x: 46, y: n.h / 2 + 13 }, g); s.textContent = n.s;
      const st = el('g', { class: 'wf-status', transform: `translate(${n.w - 12},12)` }, g);
      el('circle', { r: 6.5, class: 'wf-st-c' }, st);
      el('path', { d: 'M-3,0 L-1,2.4 L3.2,-2.4', class: 'wf-st-check' }, st);
      el('path', { d: 'M0,-6.5 A6.5,6.5 0 0,1 6.5,0', class: 'wf-st-spin' }, st);
      const pill = el('g', { class: 'wf-pill', transform: `translate(0,${n.h + 6})` }, g);
      el('rect', { height: 18, rx: 9, x: 0, y: 0, width: 10 }, pill);
      el('text', { x: 8, y: 12.5 }, pill);
      const title = el('title', {}, g); title.textContent = `${n.t} — ${n.s}`;
      nodeEls[n.id] = { g, t, s, pill, n };
    }
    setMode(mode);
  }

  function setMode(m) {
    mode = m;
    if (zNoLabel) zNoLabel.textContent = m === 'auth' ? 'Branche « non connecté »' : 'Branche « pas d’email »';
    for (const n of NODES) {
      const E = nodeEls[n.id]; if (!E) continue;
      const lab = m === 'auth' && n.auth ? n.auth : n;
      E.t.textContent = lab.t; E.s.textContent = lab.s;
    }
  }

  function reset() {
    for (const id in nodeEls) { nodeEls[id].g.classList.remove('run', 'done', 'skip', 'err'); setPill(id, null); }
    for (const k in edgeEls) { const E = edgeEls[k]; E.g.classList.remove('flow', 'on'); E.p.setAttribute('marker-end', E.marker); }
    svg && svg.classList.add('running');
  }
  function run(id) { const E = nodeEls[id]; if (E) { E.g.classList.remove('done', 'skip'); E.g.classList.add('run'); } }
  function done(id) { const E = nodeEls[id]; if (E) { E.g.classList.remove('run'); E.g.classList.add('done'); } }
  function setPill(id, text) {
    const E = nodeEls[id]; if (!E) return;
    const [rect, tx] = E.pill.children;
    if (!text) { E.pill.classList.remove('show'); return; }
    const t = text.length > 30 ? text.slice(0, 29) + '…' : text;
    tx.textContent = t;
    const w = Math.min(E.n.w + 20, Math.max(40, t.length * 6.1 + 16));
    rect.setAttribute('width', w);
    E.pill.classList.add('show');
  }
  function flow(a, b) {
    const E = edgeEls[a + '>' + b]; if (!E) return;
    E.g.classList.add('flow', 'on');
    if (E.marker) E.p.setAttribute('marker-end', 'url(#arr-on)');
  }
  function settle(a, b) { const E = edgeEls[a + '>' + b]; if (E) E.g.classList.remove('flow'); }
  function finish() {
    for (const id in nodeEls) { const g = nodeEls[id].g; if (!g.classList.contains('done') && !g.classList.contains('run')) g.classList.add('skip'); }
    for (const k in edgeEls) edgeEls[k].g.classList.remove('flow');
    svg && svg.classList.remove('running');
  }

  return { render, reset, run, done, setPill, flow, settle, finish, setMode, NODES };
})();

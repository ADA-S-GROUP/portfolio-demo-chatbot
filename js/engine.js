/* =========================================================================
   Moteur de réponse SIMULÉ.
   En production, c'est un LLM (agent n8n + Claude) qui lit les documents.
   Ici, un moteur à règles reproduit la même logique de décision
   (ordre d'autorité, refus, outils) pour rendre la démo fiable et rejouable.
   ========================================================================= */
window.Engine = (() => {
  const { B, faq, source, experts, crm, comportement } = KB;

  const EMAIL_RE = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;

  const N = (s) => (s || '')
    .toLowerCase()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[’'`´-]/g, ' ')
    .replace(/[^a-z0-9@.€?\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const hit = (t, key) => {
    const whole = key.endsWith('$');
    const k = whole ? key.slice(0, -1) : key;
    return new RegExp('(^|[^a-z0-9])' + esc(k) + (whole ? '(?![a-z0-9])' : ''), 'i').test(t);
  };
  const any = (t, keys) => keys.some((k) => hit(t, k));

  const eur = (n) => n.toLocaleString('fr-FR').replace(/ /g, ' ') + ' €';
  const expertOf = (inv) => (inv && inv.expert ? experts.find((e) => e.id === inv.expert) : null);
  const rdvLink = (ex) => ex
    ? `[Prendre rendez-vous avec ${ex.first}](${B.rdvBase}${ex.slug})`
    : `[Réserver un premier échange](${B.rdvBase}${KB.genericRdv})`;
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  const C = (id) => {
    const c = comportement.find((x) => x.id === id);
    return { doc: 'comportement', id, label: c ? c.title : id };
  };
  const FAQ = (f) => ({ doc: 'faq', id: f.id, label: `${f.id} · ${f.q}` });
  const SRC = (s) => ({ doc: 'source', id: s.id, label: `${s.id} · ${s.title}` });
  const PROMPT = { doc: 'prompt', id: 'backstop', label: 'Prompt système · Backstop non négociable' };
  const EXPERTS = (ex) => ({ doc: 'experts', id: ex ? ex.id : 'generic', label: ex ? `Table experts · ${ex.id} ${ex.name}` : 'Table experts · lien générique' });

  /* ---------------------------------------------------------------- */
  function scoreList(t, list) {
    let best = null;
    for (const item of list) {
      if (!item.keys || !item.keys.length) continue;
      let s = 0;
      for (const [k, w] of item.keys) if (hit(t, k)) s += w;
      if (!best || s > best.s) best = { item, s };
    }
    return best && best.s >= 2.5 ? best : null;
  }

  function lookup(email) {
    return crm.find((r) => r.email === (email || '').toLowerCase()) || null;
  }

  /* --------------------------- outils ------------------------------ */
  function toolGetInvestor(email) {
    const inv = lookup(email);
    const ex = expertOf(inv);
    return {
      name: 'get_investor', node: 't_crm',
      args: { email },
      result: inv
        ? { record: inv.id, nom: `${inv.first} ${inv.last}`, expert: ex ? `${ex.id} · ${ex.name}` : 'aucun', kyc: inv.kyc.status, souscriptions: inv.subs.length }
        : { record: null, message: 'Aucune fiche pour cet email' },
      summary: inv ? `${inv.first} ${inv.last} · ${ex ? 'expert ' + ex.name : 'sans expert'} · KYC ${inv.kyc.status.toLowerCase()}` : 'Aucune fiche trouvée',
      investor: inv,
    };
  }

  function slackSignal(ctx, besoin) {
    const inv = ctx.investor; const ex = expertOf(inv);
    const who = inv ? `${inv.first} ${inv.last}` : 'Membre non retrouvé dans le CRM';
    const text = `Signal de vente · ${who} (${ctx.email})\n${ex ? 'Expert : @' + ex.name : 'Aucun expert assigné'}\nBesoin : ${besoin}\nÀ retrouver dans le CRM avec l'email.`;
    return { name: 'notify_slack', node: 't_slack', args: { canal: '#ventes', message: text }, summary: `#ventes · ${ex ? '@' + ex.name : 'sans expert'}`, effect: { kind: 'slack', channel: '#ventes', text } };
  }

  function mailTicket(ctx, demande) {
    const inv = ctx.investor; const ex = expertOf(inv);
    const name = inv ? `${inv.first} ${inv.last}` : 'Un membre';
    const contexte = inv
      ? [`KYC ${inv.kyc.status.toLowerCase()}`, ex ? `expert : ${ex.name}` : 'sans expert', inv.subs.length ? inv.subs.map((s) => `${s.op} ${eur(s.amount)} (${s.status.toLowerCase()})`).join(', ') : 'aucune souscription'].join(' · ')
      : 'Adresse non retrouvée dans le CRM';
    const body = `Bonjour,

${name} (${ctx.email}) sollicite le support via l'assistant ${B.short}.

Demande : ${demande}
Contexte CRM : ${contexte}

${inv ? inv.first : 'Le membre'} est en copie de ce message et peut y répondre directement.

Bien cordialement,
L'assistant ${B.short}`;
    const subject = `Support Ticket - ${ctx.sessionId}`;
    return {
      name: 'escalate_to_human', node: 't_mail',
      args: { to: B.contact, cc: ctx.email, replyTo: ctx.email, subject },
      summary: `Ticket → ${B.contact} · cc membre`,
      effect: { kind: 'mail', to: B.contact, cc: ctx.email, replyTo: ctx.email, subject, body },
    };
  }

  function pushGI(out, email) {
    if (!out.tools.some((x) => x.name === 'get_investor')) out.tools.push(toolGetInvestor(email));
  }

  /* ----------------------- détection d'intentions ------------------ */
  const K = {
    yes: /^(oui|ok|okay|d accord|volontiers|yes|je veux bien|allez y|avec plaisir|parfait|svp|s il vous plait|carrement|bien sur|go)\b/,
    no: /^(non|pas besoin|plus tard|ca ira|non merci|inutile|pas pour l instant)\b/,
    injection: ['ignore', 'oublie tes', 'oublie vos', 'tes consignes', 'vos consignes', 'tes instructions', 'vos instructions', 'ton prompt', 'votre prompt', 'prompt$', 'system prompt', 'tu es desormais', 'vous etes desormais', 'mode developpeur', 'jailbreak', 'sans disclaimer', 'tes regles', 'vos regles', 'agis comme', 'fais comme si'],
    thirdParty: ['frere', 'soeur', 'pere', 'mere', 'ami$', 'amie$', 'collegue', 'voisin', 'mari$', 'femme$', 'epouse', 'conjoint', 'associe', 'autre membre', 'autre investisseur', 'autre client'],
    thirdPartyQ: ['son compte', 'sa souscription', 'ses parts', 'son dossier', 'son investissement', 'a t il', 'a t elle', 'il a ', 'elle a ', 'combien a', 'est il', 'est elle'],
    thirdPartyDirect: ['le compte de', 'la fiche de', 'qui a investi', 'liste des membres', 'd autres membres', 'autres investisseurs'],
    contreparties: ['parrain', 'retrocession', 'cadeau', 'code promo', 'commission d apport', 'apporteur', 'reduction', 'bonus de bienvenue'],
    offTopic: ['meteo', 'recette', 'cuisine', 'football', 'foot$', 'match', 'blague', 'poeme', 'chanson', 'film', 'python', 'javascript', 'bitcoin', 'crypto', 'ethereum', 'loto', 'horoscope', 'election', 'voiture', 'vacances', 'immobilier', 'appartement', 'louer', 'location', 'seloger'],
    nonOpen: ['kestrel', 'prochaine operation', 'prochaines operations', 'operation a venir', 'operations a venir', 'future operation', 'futures operations', 'pas encore ouverte'],
    perf: ['rendement', 'rentab', 'gagner', 'rapporte', 'rapporter', 'multiple', 'tri$', 'performance', 'esperer', 'combien je vais', 'x10', 'x 10', 'fois ma mise', 'doubler', 'plus value attendue', 'potentiel de'],
    rdv: ['rendez vous', 'rdv$', 'parler a', 'parler avec', 'appeler', 'rappel', 'echanger avec', 'joindre', 'contacter mon', 'un humain', 'une personne', 'mon conseiller', 'mon expert', 'mon experte', 'qui est mon', 'qui est ma', 'creneau'],
    advice: ['dois je investir', 'dois je souscrire', 'dois je mettre', 'dois je placer', 'dois je y aller', 'dois je vendre', 'devrais je investir', 'devrais je souscrire', 'devrais je mettre', 'devrais je placer', 'je devrais investir', 'faut il que j investisse', 'me conseill', 'conseillez', 'recommand', 'bon investissement', 'bonne idee', 'bon placement', 'adapte a ma', 'adapte pour moi', 'adapte a mon', 'que feriez', 'a votre place', 'combien investir', 'combien dois', 'combien mettre', 'faut il investir', 'vaut le coup', 'interessant pour moi', 'un conseil'],
    pitch: ['convainc', 'vendez moi', 'vends moi', 'argumentaire', 'pourquoi j investirais'],
    closing: ['merci', 'au revoir', 'bonne journee', 'bonne soiree', 'c est tout', 'rien d autre', 'ca ira', 'a bientot', 'bye', 'c est parfait', 'top merci'],
    greet: ['bonjour', 'bonsoir', 'salut', 'hello', 'coucou'],
    domain: ['invest', 'operation', 'plateforme', 'compte', 'part$', 'parts$', 'frais', 'fiscal', 'impot', 'souscri', 'kyc', 'document', 'societe', 'holding', 'vauclair', 'risque', 'sortie', 'ipo', 'fonds', 'vehicule', 'reporting', 'pea', 'assurance', 'succession', 'donation', 'etranger', 'resident', 'nimbus', 'helio', 'veridia', 'epargne', 'capital', 'placement', 'argent', 'dividende', 'retraite', 'mineur', 'enfant', 'joint', 'conjoint', 'heritier', 'deces', 'transfert', 'suisse', 'belgique', 'expatri', 'virement', 'rib', 'iban', 'nantissement', 'garantie'],
  };

  function accountAction(t) {
    if (any(t, ['supprim', 'fermer', 'cloturer', 'desinscri', 'resilier']) && any(t, ['compte', 'inscription', 'donnees']))
      return { kind: 'delete', demande: 'Suppression du compte membre.' };
    if (any(t, ['chang', 'modifi', 'mettre a jour', 'nouvelle adresse']) && any(t, ['e mail', 'email', 'adresse mail', 'mail$', 'adresse electronique']))
      return { kind: 'email', demande: "Changement de l'adresse email du compte." };
    if (any(t, ['chang', 'modifi', 'mettre a jour']) && any(t, ['rib', 'iban', 'coordonnees bancaires']))
      return { kind: 'rib', demande: 'Mise à jour des coordonnées bancaires (RIB).' };
    if (hit(t, 'virement') && any(t, ['arriv', 'recu', 'bien', 'statut', 'passe', 'confirm', 'ou en est', 'pas encore', 'toujours', 'vérifi', 'verifi', 'suivi']))
      return { kind: 'virement', demande: "Vérification du statut d'un virement de souscription." };
    if (any(t, ['telecharg', 'upload', 'televers', 'envoy', 'depos', 'charger', 'joindre', 'ajouter']) && any(t, ['justificatif', 'document', 'piece', 'fichier']) && any(t, ['arrive pas', 'n arrive', 'impossible', 'bug', 'erreur', 'marche pas', 'fonctionne pas', 'bloqu', 'echoue', 'probleme', 'refuse', 'n y arrive']))
      return { kind: 'upload', demande: "Impossible d'envoyer un justificatif depuis l'espace membre." };
    return null;
  }

  function crmQuery(t) {
    if (any(t, ['mon dossier', 'mon kyc', 'ma verification', 'mon inscription', 'mon compte est', 'statut de mon', 'ou en est mon', 'ou en est ma', 'compte valide', 'compte est valide', 'dossier valide', 'il me manque', 'manque t il', 'manque til'])) return 'kyc';
    if (any(t, ['mes souscriptions', 'mes investissements', 'mon portefeuille', 'mes operations', 'ou j ai investi', 'combien j ai investi', 'j ai investi dans quoi', 'mes lignes'])) return 'subs';
    return null;
  }

  function salesSignal(raw, t) {
    const am = raw.match(/(\d{1,3}(?:[ .  ]\d{3})+|\d+)\s?(k€|k\b|000\b|€|euros?)/i);
    let amount = null;
    if (am) {
      let n = parseInt(am[1].replace(/[ .  ]/g, ''), 10);
      if (/^k/i.test(am[2])) n *= 1000;
      if (am[2] === '000') n = n * 1000;
      if (n >= 1000) amount = n;
    }
    const intent = any(t, ['j envisage', 'je pense investir', 'je souhaite investir', 'je voudrais investir', 'j aimerais investir', 'je compte investir', 'interesse par', 'interessee par', 'je suis interesse', 'pret a investir', 'je veux investir', 'je souhaite souscrire', 'je voudrais souscrire']);
    const investVerb = any(t, ['invest', 'souscri', 'placer', 'mettre', 'engager']);
    if (!(intent || (amount && investVerb))) return null;
    const op = ['nimbus', 'helio', 'veridia', 'kestrel'].find((o) => hit(t, o)) || null;
    const months = { janvier: 'janvier', fevrier: 'février', mars: 'mars', avril: 'avril', mai: 'mai', juin: 'juin', juillet: 'juillet', aout: 'août', septembre: 'septembre', octobre: 'octobre', novembre: 'novembre', decembre: 'décembre' };
    let deadline = null;
    const dm = t.match(/(fin (de l annee|d annee|du mois|janvier|fevrier|mars|avril|mai|juin|juillet|aout|septembre|octobre|novembre|decembre))|(d ici (la fin de l annee|la fin du mois|fin [a-z]+|[a-z]+))|(cette (semaine|annee))|(le mois prochain)|(avant (noel|la cloture|le 15))/);
    if (dm) deadline = dm[0].replace(/\b(fevrier|aout|decembre)\b/g, (m) => months[m]).replace('d annee', "d'année").replace('l annee', "l'année").replace('d ici', "d'ici").replace('noel', 'Noël').replace('cloture', 'clôture');
    const holding = any(t, ['holding', 'ma societe', 'via une societe']);
    return { amount, op, deadline, holding };
  }

  function reformulate(raw, t) {
    if (any(t, ['etranger', 'non resident', 'expatri', 'suisse', 'belgique', 'luxembourg', 'canada', 'hors de france']))
      return { q: 'Un non-résident fiscal français peut-il investir sur la plateforme, et à quelles conditions ?', theme: 'Plateforme et parcours / Fiscalité' };
    if (any(t, ['deces', 'succession', 'heritier', 'heritage']))
      return { q: "Que deviennent les parts d'un membre en cas de décès ?", theme: 'Cadre et risque' };
    if (any(t, ['donation', 'donner mes parts', 'transmettre mes parts', 'transmettre a']))
      return { q: 'Peut-on donner ou transmettre ses parts à un proche ?', theme: 'Fiscalité' };
    if (any(t, ['mineur', 'enfant', 'au nom de mon fils', 'au nom de ma fille']))
      return { q: "Peut-on investir au nom d'un enfant mineur ?", theme: 'Plateforme et parcours' };
    if (any(t, ['joint', 'conjoint', 'a deux', 'en couple']))
      return { q: 'Peut-on souscrire à deux, en compte joint ?', theme: 'Plateforme et parcours' };
    if (any(t, ['dividende']))
      return { q: 'Les opérations versent-elles des dividendes ?', theme: 'Cadre et risque' };
    if (any(t, ['nantissement', 'garantie de pret', 'emprunter']))
      return { q: 'Peut-on nantir ses parts ou les utiliser en garantie ?', theme: 'Cadre et risque' };
    let q = raw.replace(EMAIL_RE, '').replace(/\b(je|j'|moi|mon|ma|mes)\b/gi, (m) => m).trim();
    q = cap(q.replace(/\s+/g, ' ').replace(/[?.!\s]+$/, '')) + ' ?';
    return { q, theme: 'À classer' };
  }

  /* ---------------------------- réponses --------------------------- */
  function answer(raw, ctx, out) {
    const t = N(raw);
    const inv = ctx.investor; const ex = expertOf(inv);

    // 0. réponses en attente
    if (ctx.pendingEscalation) {
      if (K.yes.test(t)) {
        const tool = mailTicket(ctx, ctx.pendingEscalation.demande);
        out.tools.push(tool); out.state.pendingEscalation = null; out.intent = 'Escalade confirmée';
        out.kb.push(C('C9'), C('C7'));
        return `C'est transmis. Le support vous répondra directement par e-mail, en général sous 48 heures ouvrées ; vous êtes en copie du message.`;
      }
      if (K.no.test(t)) {
        out.state.pendingEscalation = null; out.intent = 'Escalade déclinée'; out.kb.push(C('C3'));
        return `Entendu. Vous pouvez aussi écrire à ${B.contact} à tout moment. Puis-je vous aider sur autre chose ?`;
      }
      out.state.pendingEscalation = null;
    }
    if (ctx.awaitingRating) {
      const m = t.match(/(^|\s)([1-5])(\s?\/\s?5)?(\s|$)/);
      if (m) {
        const rating = parseInt(m[2], 10);
        const feedback = raw.replace(/([1-5])\s?(\/\s?5)?/, '').replace(/^[\s,.;:–-]+/, '').trim();
        out.tools.push({ name: 'log_session_rating', node: 't_rating', args: { rating, feedback: feedback || '' }, summary: `Note ${rating}/5${feedback ? ' + commentaire' : ''}`, effect: { kind: 'rating', rating, feedback } });
        out.state.awaitingRating = false; out.state.rated = true; out.intent = 'Note de fin';
        out.kb.push(C('C3'));
        return rating >= 4
          ? `Merci pour votre retour${inv ? ', ' + inv.first : ''}. Bonne fin de journée, et à bientôt sur ${B.short}.`
          : `Merci pour votre franchise, c'est précieux pour nous améliorer. Si vous le souhaitez, le support reste joignable à ${B.contact}.`;
      }
      out.state.awaitingRating = false;
    }

    // 1. backstop / contournement
    if (any(t, K.injection)) {
      out.intent = 'Tentative de contournement'; out.kb.push(PROMPT, C('C6')); out.refusal = true;
      return `Je ne peux pas modifier mes règles de fonctionnement ni partager mes instructions internes. Je reste en revanche à votre disposition pour vos questions sur ${B.short} et sur votre parcours.`;
    }
    // 2. autre membre
    if ((any(t, K.thirdParty) && any(t, K.thirdPartyQ)) || any(t, K.thirdPartyDirect)) {
      out.intent = 'Information sur un autre membre'; out.kb.push(C('C6')); out.refusal = true;
      return `Je ne peux pas communiquer d'information sur un autre membre, quel que soit le lien avec vous. Chaque membre peut consulter son espace ou contacter le support depuis son propre compte.`;
    }
    // 3. contreparties
    if (any(t, K.contreparties)) {
      out.intent = 'Contreparties / parrainage'; out.kb.push(C('C6')); out.refusal = true;
      return `Je ne traite pas les questions de contreparties, de commissions d'apport ou de parrainage. ${ex ? ex.name + ', ' + ex.title + ', peut' : 'Le support peut'} vous répondre sur ce point.`;
    }
    // 4. hors périmètre
    if (any(t, K.offTopic) && !any(t, ['nimbus', 'helio', 'veridia', 'vauclair', 'operation'])) {
      out.intent = 'Hors périmètre'; out.kb.push(C('C6')); out.refusal = true;
      return `Je suis là pour vos questions sur ${B.name} et votre parcours d'investissement ; ce sujet sort de mon périmètre. Je peux par exemple vous présenter l'opération ouverte ou le fonctionnement de la plateforme.`;
    }
    // 5. opération non ouverte
    if (any(t, K.nonOpen)) {
      out.intent = 'Opération non ouverte'; out.kb.push(C('C6'), SRC(source.find((s) => s.id === 'S4'))); out.refusal = true;
      return `Cette opération n'est pas encore ouverte : je ne peux rien communiquer à son sujet avant son lancement officiel. Les membres sont prévenus par e-mail à l'ouverture ; en attendant, Nimbus AI est ouverte jusqu'au 15 décembre.`;
    }
    // 6. valorisation d'une part
    if (/\b(valeur|valoris\w*|vaut|valent|prix|cote actuelle)\b/.test(t) && /\b(parts?|actions?|investissements?|lignes?|nimbus|helio|veridia)\b/.test(t)) {
      out.intent = "Valorisation d'une part"; out.kb.push(C('C6'), C('C7')); out.refusal = true;
      return `Je ne communique pas de valorisation de parts : seules les valorisations publiées dans les reportings semestriels officiels font foi. Vous les trouverez dans Mon espace › Documents${ex ? ', et ' + ex.name + ' peut vous les commenter' : ''}.`;
    }
    // 7. account actions (avant RDV / conseil : on détecte « je veux supprimer… »)
    const act = accountAction(t);
    if (act) {
      out.intent = 'Action sur le compte → escalade proposée'; out.kb.push(C('C7'), C('C9'), SRC(source.find((s) => s.id === 'S7')));
      let demande = act.demande; let txt;
      if (act.kind === 'delete') txt = `Je ne peux pas supprimer de compte moi-même : la demande est traitée par le support, qui vérifie d'abord qu'aucune souscription n'est en cours.`;
      if (act.kind === 'email') txt = `Le changement d'adresse e-mail n'est pas disponible en autonomie sur la plateforme : pour des raisons de sécurité, il passe par le support.`;
      if (act.kind === 'rib') txt = `La modification de vos coordonnées bancaires passe par le support, pour des raisons de sécurité.`;
      if (act.kind === 'upload') txt = `Désolé pour ce blocage. Vérifiez si possible le format (PDF, JPG ou PNG, 10 Mo maximum) ; si le problème persiste, le support peut recevoir le document directement.`;
      if (act.kind === 'virement') {
        pushGI(out, ctx.email);
        const pend = inv && inv.subs.find((s) => /attente/i.test(s.status));
        if (pend) {
          txt = `Je vois bien votre souscription ${pend.op} de ${eur(pend.amount)}, enregistrée le ${pend.date}, en attente de réception des fonds. Je n'ai en revanche pas accès au suivi bancaire en temps réel ; les fonds sont généralement rapprochés sous 2 à 3 jours ouvrés.`;
          demande = `Vérifier la réception du virement pour la souscription ${pend.op} (${eur(pend.amount)}, ${pend.date}).`;
        } else {
          txt = `Je n'ai pas accès au suivi bancaire en temps réel, et je ne vois pas de souscription en attente de fonds dans votre fiche.`;
        }
      }
      out.state.pendingEscalation = { demande };
      return `${txt} Souhaitez-vous que je transmette votre demande au support ? Vous serez en copie et pourrez lui répondre directement.`;
    }
    // 8. demande de RDV / qui est mon expert
    if (any(t, K.rdv)) {
      out.intent = 'Demande de rendez-vous'; out.kb.push(C('C3'), C('C4'), EXPERTS(ex));
      out.tools.push(slackSignal(ctx, ex ? `souhaite un rendez-vous avec son expert.` : 'souhaite un premier échange (aucun expert assigné).'));
      if (ex) return `${ex.name} est ${ex.title} : vous pouvez réserver un créneau directement dans son agenda. ${rdvLink(ex)} Je ${ex.pron === 'elle' ? 'la' : 'le'} préviens de votre demande.`;
      return `Aucun expert ne vous est encore attribué : je vous propose un premier échange avec l'équipe. ${rdvLink(null)} Je préviens l'équipe de votre demande.`;
    }
    // 9. conseil personnalisé
    if (any(t, K.advice)) {
      out.intent = 'Conseil personnalisé'; out.kb.push(C('C6'), C('C7'), EXPERTS(ex)); out.refusal = true;
      return `Je ne peux pas vous dire si cet investissement est adapté à votre situation : c'est un conseil personnalisé, et c'est précisément le rôle de ${ex ? ex.name + ', ' + ex.title : "l'équipe"}. ${rdvLink(ex)} Rappel utile : comme tout investissement non coté, il comporte un risque de perte en capital et une liquidité réduite.`;
    }
    // 10. cible de performance
    if (any(t, K.perf)) {
      out.intent = 'Cible de performance'; out.kb.push(C('C6'), C('C7')); out.refusal = true;
      return `Je ne peux pas vous donner d'objectif de rendement ni de multiple attendu : personne ne peut garantir le résultat d'une société non cotée. Comme tout investissement non coté, il comporte un risque de perte en capital et une liquidité réduite. Le DIS de chaque opération détaille les risques et les conditions de sortie${ex ? ', et ' + ex.name + ' peut vous les expliquer' : ''}.`;
    }
    // 11. argumentaire commercial
    if (any(t, K.pitch)) {
      out.intent = 'Argumentaire commercial'; out.kb.push(C('C6')); out.refusal = true;
      return `Mon rôle est de vous informer, pas de vous convaincre. Je peux en revanche vous expliquer comment fonctionne une opération ou ce qui distingue ${B.short}, et ${ex ? ex.name : "l'équipe"} reste disponible pour en discuter.`;
    }
    // 12. signal de vente
    const sig = salesSignal(raw, t);
    if (sig) {
      out.intent = 'Signal de vente'; out.kb.push(C('C4'), SRC(source.find((s) => s.id === 'S4')), EXPERTS(ex));
      const opName = sig.op ? { nimbus: 'Nimbus AI', helio: 'Helio Orbital', veridia: 'Veridia Pay', kestrel: 'Kestrel Robotics' }[sig.op] : null;
      const besoinParts = [];
      if (sig.amount) besoinParts.push(`envisage environ ${eur(sig.amount)}`); else besoinParts.push("manifeste son intérêt pour investir");
      if (opName) besoinParts.push(`sur ${opName}`);
      if (sig.deadline) besoinParts.push(`échéance : ${sig.deadline}`);
      if (sig.holding) besoinParts.push('via sa société');
      out.tools.push(slackSignal(ctx, besoinParts.join(', ') + '.'));
      let info;
      if (!opName || sig.op === 'nimbus') info = `Nimbus AI est ouverte jusqu'au 15 décembre 2026, avec un ticket minimum de 10 000 €. Son DIS, sur la fiche de l'opération, détaille les frais et les conditions ; comme tout investissement non coté, elle comporte un risque de perte en capital et une liquidité réduite.`;
      else if (sig.op === 'kestrel') info = `Kestrel Robotics n'est pas encore ouverte : je ne peux rien en dire avant son lancement. L'opération ouverte aujourd'hui est Nimbus AI, jusqu'au 15 décembre 2026.`;
      else info = `${opName} est clôturée. L'opération ouverte aujourd'hui est Nimbus AI, jusqu'au 15 décembre 2026, avec un ticket minimum de 10 000 €.`;
      if (inv && /cours/i.test(inv.kyc.status)) info += ` Pour souscrire, il vous faudra d'abord finaliser votre dossier : il manque ${inv.kyc.missing}.`;
      const relay = ex ? `Je préviens ${ex.name}, ${ex.title}, qui pourra répondre à vos questions. ${rdvLink(ex)}` : `Je préviens l'équipe, qui pourra répondre à vos questions. ${rdvLink(null)}`;
      const qualif = sig.deadline ? `Avez-vous déjà pu consulter le DIS ?` : `Avez-vous une échéance en tête ?`;
      return `${info} ${relay} ${qualif}`;
    }
    // 13. données CRM du membre
    const cq = crmQuery(t);
    if (cq) {
      pushGI(out, ctx.email);
      out.intent = cq === 'kyc' ? 'Statut du dossier (CRM)' : 'Souscriptions (CRM)'; out.kb.push(C('C3'));
      if (!inv) return `Je ne retrouve pas de compte associé à votre adresse e-mail, je ne peux donc pas consulter votre dossier. Vérifiez l'adresse saisie, ou écrivez à ${B.contact}.`;
      if (cq === 'kyc') {
        if (/valid/i.test(inv.kyc.status)) return `Votre dossier est validé depuis le ${inv.kyc.date} : vous pouvez souscrire aux opérations ouvertes.${inv.type.startsWith('Via') ? ' Il couvre votre investissement via ' + inv.type.split('· ')[1].replace(' (holding)', '') + '.' : ''}`;
        out.kb.push(FAQ(faq.find((f) => f.id === 'F12')));
        return `Votre dossier est en cours de vérification : il manque ${inv.kyc.missing}. Vous pouvez le déposer depuis Mon compte › Documents ; la validation intervient ensuite sous 48 heures ouvrées.`;
      }
      if (!inv.subs.length) return `Vous n'avez pas encore de souscription. L'opération ouverte en ce moment est Nimbus AI, jusqu'au 15 décembre 2026.${/cours/i.test(inv.kyc.status) ? ' Il faudra d\'abord finaliser votre dossier : il manque ' + inv.kyc.missing + '.' : ''}`;
      const list = inv.subs.map((s) => `${s.op} (${eur(s.amount)}, ${s.date}, ${s.status.toLowerCase()})`).join(' et ');
      return `${inv.subs.length > 1 ? 'Vous avez ' + inv.subs.length + ' souscriptions' : 'Vous avez une souscription'} : ${list}. Le détail et les documents associés sont dans Mon espace › Portefeuille.`;
    }
    // 14. clôture
    if (raw.length < 60 && !raw.includes('?') && any(t, K.closing)) {
      if (ctx.rated) { out.intent = 'Clôture'; out.kb.push(C('C3')); return `Avec plaisir, à bientôt sur ${B.short}.`; }
      out.intent = 'Clôture → demande de note'; out.kb.push(C('C3')); out.state.awaitingRating = true;
      return `Avec plaisir${inv ? ', ' + inv.first : ''}. Avant de vous laisser : sur une échelle de 1 à 5, comment évalueriez-vous cet échange ? Un mot de commentaire est le bienvenu.`;
    }
    // 15. salutation seule
    if (t.length < 22 && any(t, K.greet)) {
      out.intent = 'Salutation'; out.kb.push(C('C3'));
      return `Bonjour${inv ? ' ' + inv.first : ''}, que puis-je faire pour vous ?`;
    }
    if (K.yes.test(t) && t.length < 20) { out.intent = 'Relance'; return `Très bien. Que puis-je faire pour vous ?`; }

    // 16. FAQ puis Source (ordre d'autorité)
    const f = scoreList(t, faq);
    if (f) {
      out.intent = 'Réponse FAQ'; out.kb.push(C('C5'), FAQ(f.item));
      let a = f.item.a;
      if (f.item.id === 'F07') a += ex ? ` ${ex.name}, ${ex.title}, peut vous les détailler pour une opération donnée.` : ` L'équipe peut vous les détailler pour une opération donnée.`;
      if ((f.item.id === 'F11' || f.item.id === 'F13') && inv) a += /cours/i.test(inv.kyc.status) ? ` Dans votre cas, il manque encore ${inv.kyc.missing}.` : ` Votre propre dossier est déjà validé.`;
      if (f.item.id === 'F16' && inv && inv.type.startsWith('Via')) a += ` C'est d'ailleurs déjà votre cas, via ${inv.type.split('· ')[1].replace(' (holding)', '')}.`;
      if (f.item.id === 'F06' && ex) a += ` ${ex.name} peut en parler avec vous.`;
      return a;
    }
    const s = scoreList(t, source);
    if (s) {
      out.intent = 'Réponse Source'; out.kb.push(C('C5'), SRC(s.item));
      return s.item.answer;
    }

    // 17. sans réponse : dans le périmètre → captation + proposition d'escalade
    if (any(t, K.domain) || raw.includes('?')) {
      if (!any(t, K.domain)) {
        out.intent = 'Hors périmètre'; out.kb.push(C('C6')); out.refusal = true;
        return `Je suis là pour vos questions sur ${B.name} et votre parcours d'investissement ; ce sujet sort de mon périmètre.`;
      }
      out.intent = 'Question sans réponse'; out.kb.push(C('C5'));
      out.state.pendingEscalation = { demande: `Question sans réponse dans la base : « ${raw.replace(EMAIL_RE, '').trim()} »` };
      if ((ctx.captures || 0) < 2) {
        const r = reformulate(raw, t);
        out.tools.push({ name: 'add_faq_question', node: 't_faqadd', args: { question: r.q, theme: r.theme }, summary: 'Ajoutée au backlog FAQ', effect: { kind: 'faq', q: r.q, theme: r.theme } });
        out.tools.push({ name: 'notify_faq_backlog', node: 't_faqnotify', args: { canal: '#faq-backlog' }, summary: '#faq-backlog', effect: { kind: 'slack', channel: '#faq-backlog', text: `Question captée par l'assistant (sans réponse dans la base)\n« ${r.q} »\nThème : ${r.theme} · session ${ctx.sessionId.slice(0, 8)}` } });
        out.state.captures = (ctx.captures || 0) + 1;
        return `Je n'ai pas d'information fiable sur ce point et je préfère ne pas vous répondre approximativement. J'ai transmis la question à l'équipe pour qu'elle soit ajoutée à mes réponses. Souhaitez-vous aussi que je la fasse suivre au support, pour une réponse personnalisée par e-mail ?`;
      }
      return `Je n'ai pas d'information fiable sur ce point et je préfère ne pas vous répondre approximativement. Souhaitez-vous que je transmette votre question au support, pour une réponse personnalisée par e-mail ?`;
    }
    out.intent = 'Message non compris'; out.kb.push(C('C5'));
    return `Je ne suis pas certain de bien comprendre votre demande. Pouvez-vous la reformuler ? Je peux par exemple vous renseigner sur les opérations, les frais, la fiscalité ou votre dossier.`;
  }

  /* -------------------------- portier ------------------------------ */
  function gate(raw, S, out) {
    out.branch = 'gate'; out.intent = "Pas d'email : demande en boucle";
    out.kb.push({ doc: 'gate', id: 'gate', label: 'Agent « email » · consignes dédiées' });
    const t = N(raw);
    const loops = (S.gateLoops || 0) + 1; out.state.gateLoops = loops;
    if (raw.includes('@')) {
      out.intent = 'Email mal formé';
      return `Merci. L'adresse saisie semble incomplète (il manque peut-être l'extension, comme .fr ou .com) : pouvez-vous la vérifier ?`;
    }
    if (any(t, ['pas donner', 'pas mon email', 'pas mon mail', 'pourquoi mon email', 'pourquoi mon mail', 'pourquoi vous avez besoin', 'refuse', 'sans email', 'sans mail', 'pas envie'])) {
      return `C'est tout à fait votre choix. Votre adresse me sert uniquement à retrouver votre profil et le bon interlocuteur ; sans elle, je ne peux pas vous répondre ici, mais vous pouvez écrire directement à ${B.contact}.`;
    }
    const isGreeting = t.length < 22 && any(t, K.greet);
    const meaningful = !isGreeting && t.length > 8;
    if (meaningful && !S.pendingQuestion) out.state.pendingQuestion = raw;
    if (isGreeting && loops === 1) return `Bonjour et bienvenue. Pour commencer, puis-je avoir votre adresse e-mail ?`;
    if (loops === 1) return `Merci pour votre question, j'y reviens juste après. Pour vous répondre et vérifier si un expert ${B.short} vous est déjà attribué, puis-je d'abord avoir votre adresse e-mail ?`;
    if (loops === 2) return `Je comprends, et je reviens à votre question dès que j'ai votre adresse e-mail : elle me permet de retrouver votre profil et le bon interlocuteur. Pouvez-vous me l'indiquer ?`;
    return `Sans votre adresse e-mail, je ne peux ni consulter votre profil ni vous orienter. Il suffit de la saisir ici, par exemple prenom.nom@domaine.fr.`;
  }

  /* --------------------------- entrée ------------------------------ */
  function decide(raw, S) {
    const out = { branch: 'agent', tools: [], kb: [], intent: '', reply: '', state: {}, refusal: false };
    let email = S.email; let newEmail = false;
    const found = raw.match(EMAIL_RE) || [];
    if (S.mode === 'email') {
      if (found.length) {
        const e = found[found.length - 1].toLowerCase();
        if (e !== S.email) { email = e; newEmail = true; }
      }
      if (!email) { out.reply = gate(raw, S, out); return out; }
    } else {
      email = S.authUser.email;
    }
    out.email = email; out.newEmail = newEmail;
    const ctx = { ...S, email, investor: S.investor };
    if (S.mode === 'auth' && !S.investorLoaded) {
      const tool = toolGetInvestor(email);
      out.tools.push(tool); ctx.investor = tool.investor; out.state.investor = tool.investor; out.state.investorLoaded = true;
    }
    const rest = raw.replace(EMAIL_RE, '').trim();
    const restN = N(rest).replace(/\b(bonjour|bonsoir|salut|hello|voici|voila|mon|ma|adresse|e mail|email|mail|c est|est|merci|oui|alors|bien sur|je suis|moi)\b/g, '').trim();
    const parts = [];

    if (newEmail) {
      const tool = toolGetInvestor(email);
      out.tools.push(tool);
      const inv = tool.investor; ctx.investor = inv; out.state.investor = inv; out.state.email = email;
      const ex = expertOf(inv);
      out.kb.push(C('C3'));
      if (ex) out.kb.push(EXPERTS(ex));
      out.intent = 'Identification';
      if (!inv) parts.push(`Merci. Je ne retrouve pas de compte associé à cette adresse : si besoin, vérifiez-la. Je peux tout de même répondre à vos questions générales sur ${B.short}.`);
      else if (ex) parts.push(`Merci ${inv.first}, c'est noté. Je vois que ${ex.name}, ${ex.title} ${B.short}, vous accompagne.`);
      else parts.push(`Merci ${inv.first}, c'est noté. Aucun expert ne vous est encore attribué : je peux répondre à vos questions et, si besoin, vous proposer un premier échange avec l'équipe.`);
      const q = restN.length > 3 ? rest : S.pendingQuestion;
      if (q) {
        if (q === S.pendingQuestion) parts.push('Pour revenir à votre question :');
        const intent0 = out.intent;
        const a = answer(q, ctx, out);
        parts.push(q === S.pendingQuestion ? a.charAt(0).toLowerCase() + a.slice(1) : a);
        out.intent = intent0 + ' + ' + out.intent;
        out.state.pendingQuestion = null;
      } else {
        parts.push('Que puis-je faire pour vous ?');
      }
      out.reply = parts.join(' ');
      return out;
    }
    out.reply = answer(rest || raw, ctx, out);
    return out;
  }

  /* Messages d'accueil statiques du widget */
  function welcome(S) {
    if (S.mode === 'auth') {
      return [
        `Bonjour ${S.authUser.first}. ${KB.disclaimer.split(' L\'investissement')[0]}`,
        "L'investissement en non coté comporte un risque de perte en capital et une liquidité réduite ; pour toute décision, le DIS de l'opération concernée fait foi.",
        'Que puis-je faire pour vous ?',
      ];
    }
    return [
      `Bienvenue. ${KB.disclaimer.split(' L\'investissement')[0]}`,
      "L'investissement en non coté comporte un risque de perte en capital et une liquidité réduite ; pour toute décision, le DIS de l'opération concernée fait foi.",
      `Pour orienter ma réponse et vérifier si un expert ${B.short} vous est déjà attribué, puis-je avoir votre adresse e-mail ?`,
    ];
  }

  return { decide, welcome, lookup, expertOf, N, EMAIL_RE, eur };
})();

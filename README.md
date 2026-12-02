# Démo portfolio · Agent relation investisseurs

Rejoue un chatbot mis en production (relation investisseurs d'une maison d'investissement non coté) sur une **plateforme fictive**, avec ses **coulisses visibles** : workflow animé, documents de connaissance, CRM, journal et sorties (ticket mail, Slack, backlog FAQ, notes).

Tout est fictif (marque « Vauclair Partners », sociétés, personnes, emails), sauf les chiffres de l'onglet **Résultats**, qui sont ceux mesurés en production.

## Lancer

Site statique, sans build ni dépendance. Ouvrir `index.html` dans un navigateur, ou servir le dossier :

```bash
python3 -m http.server 8080
```

**Netlify** : « Add new site » → importer ce repo, *Build command* vide, *Publish directory* `.` (déjà défini dans `netlify.toml`).

## Ce qu'on voit

| Zone | Contenu |
|---|---|
| Gauche | Plateforme fictive + bulle du widget (look du widget officiel n8n, messages d'accueil statiques) |
| Le cas | Besoin, contraintes, principe (mécanique ≠ métier), circuits, ce qui est simulé, limite V1 → cible |
| Workflow | Schéma fidèle au workflow n8n, animé à chaque message, trace d'exécution, contexte mobilisé |
| Connaissance | Prompt système, Comportement (10 sections), FAQ, Source, table experts, agent portier, backlog FAQ ; l'entrée utilisée est surlignée |
| CRM | 4 fiches fictives + un email inconnu, surlignées quand `get_investor` les lit |
| Journal & sorties | Journal Sheets, tickets mail, Slack, backlog FAQ, notes |
| Résultats | Chiffres réels août–novembre 2026, lecture des tickets, leçons, méthode |

Barre du haut : **Identification** (email demandé = prod / session connectée = cible), **Vitesse**, **Scénarios** (messages pré-écrits), **Nouvelle session**, **Vue client / Coulisses**.

## Comptes de démo

| Email | Profil |
|---|---|
| `claire.martin@example.com` | Experte assignée (Camille Lefort), dossier validé, 2 souscriptions |
| `thomas.nguyen@example.com` | Nouveau membre, sans expert, justificatif manquant |
| `sophie.bernard@example.com` | Via holding, expert Julien Roche, virement Nimbus en attente |
| `marc.dubois@example.com` | Profil standard, expert Antoine Mercier |
| `jean.dupont@example.com` | Inconnu du CRM |

## Ce qui est simulé

En production, un agent LLM (Claude, orchestré dans n8n) lit les documents et rédige. Ici, `js/engine.js` est un moteur à règles qui rejoue la même logique de décision (ordre d'autorité Comportement > FAQ > Source, liste fermée de refus, outils) pour que la démo soit fiable et rejouable. La base de connaissance est dans `js/kb.js`.

## Fichiers

- `index.html` · structure de la page
- `css/style.css` · styles (plateforme sombre, coulisses claires/sombres)
- `js/kb.js` · base de connaissance fictive, CRM, experts, chiffres
- `js/engine.js` · moteur de réponse simulé
- `js/workflow.js` · schéma SVG du workflow et animation
- `js/app.js` · widget, orchestration de l'exécution, onglets

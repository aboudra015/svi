# Jaabi — l’accueil vocal des administrations maliennes

**Jaabi** (« réponse » en bambara) est une console SaaS de serveur vocal interactif (SVI) pour les administrations maliennes : chaque structure (mairie, INPS, centre d’état civil…) configure son menu vocal, ses annonces et ses langues, le teste dans un simulateur de téléphone, suit les demandes de rappel et consulte ses rapports. Les appels sont simulés : aucune ligne téléphonique n’est raccordée.

## Identité

Le symbole est une bulle de parole qui contient le j de Jaabi ; son point, couleur soleil, rappelle la touche 0 qui mène toujours à un agent. Couleurs : forêt `#102B24`, vert `#164B38`, menthe `#B9F4D0`, soleil `#F2B63C`. Titres en Bricolage Grotesque, texte en Atkinson Hyperlegible.

## Comptes, structures et rôles

| Rôle | Ce qu’il peut faire |
|---|---|
| **Super-administrateur** | Toutes les structures : création, renommage, désactivation ; comptes de toutes les structures ; journal complet ; bascule d’une structure à l’autre. |
| **Administrateur de structure** | Sa structure : parcours, audio, extensions, réglages, comptes (sauf super-administrateurs), rappels, journal. |
| **Superviseur** | Sa structure en lecture : parcours, rapports, rappels, et attribution des rappels aux agents. Peut tester le simulateur, sans rien enregistrer. |
| **Agent** | Les demandes de rappel de sa structure : prendre une demande libre, noter chaque appel (résultat et note), terminer ou libérer ses demandes. Pas d’action sur les demandes d’un collègue. |

Les droits sont appliqués par le serveur à chaque requête (`src/permissions.js`, partagé avec l’interface qui masque ce qu’un rôle ne peut pas faire).

## Sécurité

- Mots de passe : scrypt (sel aléatoire), 12 caractères et trois types minimum ; mot de passe provisoire à changer à la première connexion.
- Sessions : jeton aléatoire dans un cookie `HttpOnly`, `Secure`, `SameSite=Strict` ; seule son empreinte SHA-256 est stockée ; expiration après 2 h d’inactivité ou 12 h.
- Verrouillage 15 minutes après 5 échecs, limitation des tentatives par adresse IP, message d’erreur identique que le compte existe ou non.
- Double authentification TOTP (Google Authenticator, Microsoft Authenticator…) ; secrets chiffrés.
- Numéros de rappel et notes d’appel chiffrés en AES-256-GCM (`SVI_DATA_KEY`), effacés avec leur historique après 30 jours (7 jours une fois traités). Les notes de satisfaction ne sont liées à aucun numéro.
- Protection CSRF (cookie `SameSite=Strict` + en-tête obligatoire + contrôle de l’origine), CSP stricte, `frame-ancestors 'none'`, HSTS.
- Fichiers audio contrôlés par leur signature binaire côté serveur, servis avec `nosniff` et une CSP `sandbox`.
- Journal d’activité : connexions, échecs, verrouillages, comptes, structures, parcours, audio, rappels (conservé 1 an).

Avant d’utiliser de vrais numéros d’usagers, faire valider le traitement auprès de l’APDP.

## Déploiement

Service web Node.js (20 ou plus) et base PostgreSQL. Les migrations s’appliquent au démarrage.

| Variable | Rôle |
|---|---|
| `DATABASE_URL` | Connexion PostgreSQL (obligatoire). |
| `SVI_DATABASE_NAME` | Facultatif : base à utiliser à la place de celle de `DATABASE_URL` (instance partagée, URL collée telle quelle). |
| `SVI_CREATE_DATABASE` | Facultatif : `1` pour créer cette base si elle n’existe pas. |
| `SVI_DATA_KEY` | Clé de chiffrement : 32 octets en base64, par exemple `openssl rand -base64 32` (obligatoire, à conserver : sans elle les numéros chiffrés sont illisibles). |
| `SVI_SETUP_TOKEN` | Jeton à usage unique : à la première ouverture, il permet de créer le super-administrateur. Inutile ensuite. |
| `PORT` | Fourni par l’hébergeur. |

```sh
npm ci
npm start
```

Commande de build Render : `npm ci && npm test`. Commande de démarrage : `npm start`. Vérification de santé : `/healthz`.

## Tests

```sh
npm test                                              # tests métier et sécurité
TEST_DATABASE_URL=postgres://… npm test              # + tests d’intégration du serveur (la base est vidée)
```

## Fonctionnement du menu

- **Modèles de parcours**, rangés par type (Santé, Service administratif, État civil) et enregistrés en base. Six modèles sont fournis (hôpital ; mairie, centre des impôts, caisse de sécurité sociale, INPS ; centre d’état civil). Le super-administrateur crée, modifie, duplique, désactive ou réactive des modèles depuis la page « Modèles de parcours », y compris à partir du parcours d’une structure. Chaque structure est rattachée à un modèle dès sa création (ou à un parcours vierge) : son accueil, ses horaires et son menu sont prêts, à son nom. Modifier un modèle ne change pas les structures rattachées tant que « Mettre à jour les structures » n’est pas demandé ; un modèle désactivé n’est plus proposé, mais les structures qui le suivent gardent leur parcours. Les textes sont des exemples à faire valider par l’administration.
- **Menu à deux niveaux** : chaque touche 1 à 3 a un libellé, une destination de démonstration et une action (information avec message facultatif, transfert simulé, rappel, ou sous-menu de 1 à 3 choix). La touche 0 propose toujours un agent; `*` répète l’annonce et `#` revient au menu précédent.
- **Langues** : français, plus en option bambara, peul, soninké, songhaï et tamasheq. Avec plusieurs langues, l’appelant choisit d’abord sa langue, et chaque annonce peut avoir un fichier audio par langue. Les enregistrements doivent être réalisés et validés par des locuteurs natifs.
- **Simulateur vocal** : un téléphone avec clavier et tonalités DTMF. Sans fichier audio, le simulateur lit les textes en français avec la synthèse vocale du navigateur (bouton Voix / Muet). Il affiche la durée de l’appel, relance après un délai sans saisie réglable (5 à 30 s) et propose un agent après deux erreurs ou deux silences.
- **Horaires et jours fériés** : hors des horaires (lundi au vendredi) ou un jour férié, le simulateur joue l’annonce de fermeture et propose un rappel si une touche est configurée pour cela. La liste comprend les jours fériés à date fixe du Mali (dont la Journée de la Souveraineté retrouvée du 14 janvier), le lundi de Pâques (calculé) et les dates prévisionnelles 2027 des fêtes musulmanes (Nuit du Destin, Korité, Tabaski, Maouloud, Baptême du Prophète), à confirmer selon l’annonce officielle et à compléter chaque année. Le bouton « Rétablir la liste du Mali » (Réglages) recharge la liste par défaut.
- **Rapports** : période de 7, 14 ou 30 jours, carte des heures de pointe (jour × heure), répartition des choix, satisfaction (note moyenne, taux de réponse, répartition des notes, qualité par service), export CSV sans aucun numéro d’appelant.
- **Enquête de satisfaction** : en fin d’appel (après une information, un transfert ou une demande de rappel), l’appelant tape une note de 1 à 5, ou # pour passer. Activable et question modifiable dans les réglages de chaque structure.
- **Poste de travail des rappels** : files « Mes rappels », « Non attribués », « Tous à traiter » et « Terminés » ; attribution par le superviseur ou l’administrateur, prise en charge par l’agent ; chaque appel est noté avec son résultat (joint, ne répond pas, messagerie, occupé, numéro erroné…) et une note facultative ; historique complet de la demande.
- **Import / export** : la configuration complète s’exporte en JSON (format v2) et se réimporte dans une structure ; les annonces sont réassociées aux fichiers audio de même nom et taille. Les exports v1 restent importables.
- **Brouillon Asterisk** : la page Extensions & postes génère `extensions.conf` (accueil, choix de langue, menus, horaires, jours fériés, rappel, agent) et `pjsip.conf` (transport et extensions), **sans aucun mot de passe**. C’est un point de départ pour un intégrateur, ni chargé ni testé sur un PBX.

## Portée et limites

- Le SVI est une **console de configuration et de démonstration**, et non un PBX, un serveur SIP ou une plateforme d’appels.
- Aucun numéro, opérateur, trunk SIP, PBX, transfert réel ni SMS n’est configuré : les appels sont simulés.
- Seuls des messages audio approuvés peuvent être importés comme annonces statiques (WAV, MP3, OGG, AAC, M4A ou WebM; 10 Mo max. par fichier, 100 fichiers maximum). Les fichiers sont stockés sur le serveur, dans la bibliothèque de chaque structure. Aucun appel n’est enregistré, et aucun message n’est diffusé au téléphone. Les fichiers audio ne sont pas inclus dans les exports JSON; les noms, formats et associations le sont.
- Les profils « softphone » sont des fiches de préparation et des exemples de paramètres SIP (nom d’utilisateur, serveur, port, transport); ils ne créent pas un compte ou un secret sur un PBX et ne testent pas la connectivité. Créer le compte et son mot de passe séparément sur un PBX/PBXaaS sécurisé et remettre le secret par un canal protégé.
- Les postes analogiques sont descriptifs : ils documentent une passerelle FXS et un port sur site, mais ne configurent ni l’appareil ni la passerelle. Une ligne opérateur analogique aboutit à l’interface FXO du PBX/passerelle; FXS est la sortie vers le terminal, et un ATA adapte un terminal analogique à un compte SIP. L’accès Internet seul ne convertit pas une ligne PSTN ni ne pilote un téléphone analogique.
- Aucun renseignement sensible, résultat médical, identifiant ou donnée de paiement n’est demandé dans le menu. Le parcours de rappel n’accepte qu’un numéro et un motif général prédéfini.
- Le prototype ne pose aucun diagnostic et ne réalise aucun triage médical. L’option agent est simulée et ne constitue pas un transfert humain réel.
- Les horaires et messages sont des exemples à faire valider par l’organisation. Toute annonce en langue nationale doit être enregistrée et validée par des locuteurs natifs.

Une mise en production téléphonique exige notamment un opérateur agréé et son provisionnement, l’audit réseau/site, une plateforme PBX/SBC et un hébergement adaptés, ainsi que la validation métier, juridique et sécurité. Pour des lignes analogiques, l’architecture de pilote recommandée est un PBX/SVI local raccordé à l’opérateur par FXO : le menu peut alors continuer sans WAN si la ligne, le PBX et le LAN sont alimentés. Une UPS, les transferts, DTMF, pannes Internet/électriques, chemins de secours et retours arrière doivent être vérifiés sur site. L’export des paramètres ne déploie pas de PBX, ne configure aucun appareil ou ligne et ne vaut pas plan d’appel prêt à installer. Aucun de ces services n’est fourni ou présumé par ce dépôt.

Voir [l’architecture téléphonique de référence](docs/architecture-telephone.md) pour les différences FXO/FXS/ATA/SIP, le choix pilote local, les variantes possibles, les exigences de continuité et la recette à réaliser sur site.

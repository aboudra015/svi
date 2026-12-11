# SVI Mali — administrations maliennes

MVP SaaS de démonstration du serveur vocal interactif (SVI), conçu à partir des dossiers fonctionnel et d’architecture. L’application permet de configurer un court menu français, de simuler la navigation DTMF, de gérer des profils d’extensions SIP et des postes analogiques décrits sur site, de téléverser et associer des annonces audio et d’exporter les paramètres.

## Utiliser la démonstration

Ouvrir la démonstration publiée en HTTPS, ou servir le dossier avec un serveur HTTP statique sur `localhost` pour utiliser les fonctionnalités de stockage audio. L’ouverture directe en `file://` peut empêcher le navigateur d’accéder à IndexedDB. Aucun paquet tiers n’est nécessaire pour l’application; Node.js 20 ou plus récent est uniquement requis pour les tests.

```sh
npm test
```

Les réglages, rappels, extensions et événements de simulation sont stockés localement dans le navigateur. Les fichiers d’annonces audio restent dans IndexedDB sur l’appareil qui les a téléversés; ils ne sont ni téléversés vers un serveur ni inclus au dépôt. Une extension peut être exportée en JSON, ou la configuration peut l’être en un seul fichier. Les exports ne contiennent aucun secret SIP et signalent que le provisionnement matériel n’est pas réalisé. Les événements ne contiennent ni numéro d’appelant ni audio. Les numéros ne sont conservés que pour les demandes de rappel explicites. Les rapports et appels expirent après 30 jours; un rappel clôturé expire après 7 jours. « Effacer les données de démonstration » supprime immédiatement la configuration locale et les fichiers audio du navigateur.

## Fonctionnement du menu

- **Modèles de parcours** : mairie, centre d’état civil, centre des impôts, caisse de sécurité sociale, INPS, hôpital. Un clic charge l’organisation, l’accueil, les horaires et le menu; les textes sont des exemples à faire valider par l’administration.
- **Menu à deux niveaux** : chaque touche 1 à 3 a un libellé, une destination de démonstration et une action (information avec message facultatif, transfert simulé, rappel, ou sous-menu de 1 à 3 choix). La touche 0 propose toujours un agent; `*` répète l’annonce et `#` revient au menu précédent.
- **Langues** : français, plus en option bambara, peul, soninké, songhaï et tamasheq. Avec plusieurs langues, l’appelant choisit d’abord sa langue, et chaque annonce peut avoir un fichier audio par langue. Les enregistrements doivent être réalisés et validés par des locuteurs natifs.
- **Simulateur vocal** : sans fichier audio, le simulateur lit les textes en français avec la synthèse vocale du navigateur (bouton Voix / Muet). Il affiche la durée de l’appel, relance après un délai sans saisie réglable (5 à 30 s) et propose un agent après deux erreurs ou deux silences.
- **Horaires et jours fériés** : hors des horaires (lundi au vendredi, heure de l’appareil) ou un jour férié, le simulateur joue l’annonce de fermeture et propose un rappel si une touche est configurée pour cela. La liste comprend les jours fériés à date fixe du Mali (dont la Journée de la Souveraineté retrouvée du 14 janvier), le lundi de Pâques (calculé) et les dates prévisionnelles 2027 des fêtes musulmanes (Nuit du Destin, Korité, Tabaski, Maouloud, Baptême du Prophète), à confirmer selon l’annonce officielle et à compléter chaque année. Un navigateur qui a déjà une liste enregistrée la garde : le bouton « Rétablir la liste du Mali » charge la liste à jour.
- **Rapports** : période de 7, 14 ou 30 jours, carte des heures de pointe (jour × heure), répartition des choix, export CSV sans aucun numéro d’appelant.
- **Import / export** : la configuration complète s’exporte en JSON (format v2) et se réimporte; les annonces sont réassociées aux fichiers audio locaux de même nom et taille. Les exports v1 restent importables.
- **Brouillon Asterisk** : la page Extensions & postes génère `extensions.conf` (accueil, choix de langue, menus, horaires, jours fériés, rappel, agent) et `pjsip.conf` (transport et extensions), **sans aucun mot de passe**. C’est un point de départ pour un intégrateur, ni chargé ni testé sur un PBX.

## Sécurité de la démonstration

- Une politique de sécurité du contenu (CSP) limite l’exécution aux scripts du site et interdit tout script ou style en ligne.
- Le contenu réel des fichiers audio est contrôlé à partir de leur signature binaire : un fichier renommé (HTML, exécutable…) est refusé, et les fichiers acceptés sont conservés avec le type audio détecté.
- Le stockage local d’un navigateur est partagé par **toutes les pages d’un même domaine**. Sur `<compte>.github.io`, d’autres projets publiés sur le même compte peuvent lire ces données : utiliser un domaine ou un sous-domaine dédié pour toute démonstration publique.
- Le workflow de tests est épinglé par SHA et n’a qu’un droit de lecture sur le dépôt.

## Portée et limites

- Cette livraison est un **MVP web de démonstration**, et non un PBX, un serveur SIP ou une plateforme d’appels.
- Aucun numéro, opérateur, trunk SIP, PBX, transfert réel, agent, SMS, compte utilisateur ou service backend n’est configuré.
- Les données et fichiers audio locaux ne sont pas chiffrés, authentifiés ni synchronisés; ils sont accessibles depuis le profil de navigateur et peuvent être effacés par celui-ci. Ne pas saisir de données client, personnelles, confidentielles ou médicales.
- Seuls des messages audio approuvés peuvent être importés comme annonces statiques (WAV, MP3, OGG, AAC, M4A ou WebM; 10 Mo max. par fichier, 100 fichiers maximum). La lecture et les associations dans le simulateur sont locales. Aucun appel n’est enregistré, et aucun message n’est diffusé au téléphone. Les fichiers audio ne sont pas inclus dans les exports JSON; les noms, formats et associations le sont.
- Les profils « softphone » sont des fiches de préparation et des exemples de paramètres SIP (nom d’utilisateur, serveur, port, transport); ils ne créent pas un compte ou un secret sur un PBX et ne testent pas la connectivité. Créer le compte et son mot de passe séparément sur un PBX/PBXaaS sécurisé et remettre le secret par un canal protégé.
- Les postes analogiques sont descriptifs : ils documentent une passerelle FXS et un port sur site, mais ne configurent ni l’appareil ni la passerelle. Une ligne opérateur analogique aboutit à l’interface FXO du PBX/passerelle; FXS est la sortie vers le terminal, et un ATA adapte un terminal analogique à un compte SIP. L’accès Internet seul ne convertit pas une ligne PSTN ni ne pilote un téléphone analogique.
- Aucun renseignement sensible, résultat médical, identifiant ou donnée de paiement n’est demandé dans le menu. Le parcours de rappel n’accepte qu’un numéro et un motif général prédéfini.
- Le prototype ne pose aucun diagnostic et ne réalise aucun triage médical. L’option agent est simulée et ne constitue pas un transfert humain réel.
- Les horaires et messages sont des exemples à faire valider par l’organisation. Le français est l’unique langue proposée dans cette version; toute langue locale doit être validée par des locuteurs natifs.

Une mise en production téléphonique exige notamment un opérateur agréé et son provisionnement, l’audit réseau/site, une plateforme PBX/SBC et un hébergement adaptés, une authentification et des contrôles d’accès, ainsi que la validation métier, juridique et sécurité. Pour des lignes analogiques, l’architecture de pilote recommandée est un PBX/SVI local raccordé à l’opérateur par FXO : le menu peut alors continuer sans WAN si la ligne, le PBX et le LAN sont alimentés. Une UPS, les transferts, DTMF, pannes Internet/électriques, chemins de secours et retours arrière doivent être vérifiés sur site. L’export des paramètres ne déploie pas de PBX, ne configure aucun appareil ou ligne et ne vaut pas plan d’appel prêt à installer. Aucun de ces services n’est fourni ou présumé par ce dépôt.

Voir [l’architecture téléphonique de référence](docs/architecture-telephone.md) pour les différences FXO/FXS/ATA/SIP, le choix pilote local, les variantes possibles, les exigences de continuité et la recette à réaliser sur site.

## Publication

La démonstration est publiée sur Render comme site statique : https://svi-mali.onrender.com. Render redéploie automatiquement à chaque push sur `aboudra015-malian-svi-mvp`, avec :

- commande de build : `npm test && mkdir -p _site && cp index.html styles.css favicon.svg _site/ && cp -r src _site/src` (un test en échec bloque la mise en ligne) ;
- dossier publié : `_site` (ni tests, ni CI, ni documentation interne) ;
- en-têtes ajoutés dans le tableau de bord Render : `Content-Security-Policy: frame-ancestors 'none'`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`.

Le workflow `.github/workflows/tests.yml` exécute les tests sur chaque push et pull request, sous plusieurs fuseaux horaires. Il ne publie rien et ne requiert aucun secret. GitHub Pages n’est plus utilisé.

Le site est un hébergement public de fichiers statiques : les données de démonstration restent dans le navigateur de chaque visiteur. Ce déploiement n’active ni la téléphonie ni une collecte centralisée.

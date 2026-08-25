# Déploiement — Coolify + Railpack

Build pack : **Railpack**. Il sert les fichiers statiques avec Caddy.

## Le fichier qui compte : `Caddyfile.template` (à la racine)

Railpack cherche `Caddyfile.template` puis `Caddyfile` **à la racine du
projet** et, s'il en trouve un, **remplace le sien**. Il le traite comme un
template Go, avec `{{.DIST_DIR}}` = `path.Join("/app", outputDir)`, soit
`/app/dist` pour Vite.

Notre `Caddyfile.template` reprend le template Railpack à l'identique et n'y
ajoute que la politique de cache.

### Deux règles à ne jamais casser

1. **`auto_https off` et écoute sur `:{$PORT:80}`.** Le proxy Coolify parle
   au conteneur en HTTP sur un port interne. Un bloc de domaine
   (`compound.olm.re { … }`) réactive HTTPS automatique : Caddy tente un
   certificat ACME depuis le conteneur, échoue, n'écoute pas sur le bon
   port — et le proxy renvoie **502 Bad Gateway**. C'est exactement ce qui
   est arrivé au commit `c8f271e`, corrigé en `81e7614`.
2. **Servir depuis `{{.DIST_DIR}}`**, jamais un chemin de VPS type
   `/srv/compound` : il n'existe pas dans l'image.

## La politique de cache

L'app est une PWA installable **sans service worker**, donc sans cache
applicatif. La fraîcheur repose entièrement sur deux en-têtes :

| Chemin | Cache-Control | Pourquoi |
|---|---|---|
| `/assets/*` | `public, max-age=31536000, immutable` | Nom versionné par empreinte : jamais obsolète. |
| tout le reste | `no-cache` | Revalidation systématique (304, corps vide). |

`no-cache` ne veut pas dire « ne pas mettre en cache » : le fichier est
gardé mais revalidé avant chaque usage. Le HTML porte le nom du bundle
courant — tant qu'il est revalidé, la bonne version se charge.

Sans ces en-têtes, Safari applique un cache heuristique (≈10 % du temps
écoulé depuis `Last-Modified`) et un raccourci iOS peut servir une version
périmée pendant des jours. C'est ce qui obligeait à supprimer puis recréer
le raccourci sur l'écran d'accueil.

Le manifest doit aussi sortir en `application/manifest+json` : Caddy ne
connaît pas l'extension `.webmanifest` et n'enverrait aucun Content-Type ;
avec `nosniff`, le manifest serait rejeté et l'app cesserait d'être
installable.

## Bad Gateway pendant quelques instants à chaque déploiement

C'est le comportement normal d'un déploiement Coolify **sans rolling update** :
l'ancien conteneur est arrêté, le nouveau démarre, et pendant l'intervalle le
proxy n'a rien vers quoi router. D'où un 502 transitoire.

Le supprimer demande deux réglages, dans l'application Coolify :

1. **Health Check** — chemin `/health`, code attendu `200`. La sonde est
   servie par le `Caddyfile.template` et renvoie « OK » en 2 octets.
2. **Rolling Updates** — démarre le nouveau conteneur, attend que la sonde
   passe, puis arrête l'ancien.

Les rolling updates **exigent** une sonde valide et qui passe : sans elle,
Coolify ne peut pas vérifier que le conteneur est prêt et retombe sur un
déploiement classique, avec sa coupure. Trois autres conditions doivent être
réunies : nom de conteneur par défaut, pas de Docker Compose, et aucun port
mappé sur l'hôte — un port déjà pris empêche le nouveau conteneur de démarrer
en parallèle.

Attention à l'ordre des directives Caddy : il n'exécute pas le fichier de haut
en bas mais suit son ordre interne, où `try_files` passe avant `respond`. Un
`respond /health 200` posé au milieu du bloc se fait donc réécrire en
`/index.html` et renvoie la page entière. La sonde vit pour cette raison dans
un bloc `handle`, mutuellement exclusif et évalué dans l'ordre écrit.

## Vérifier après déploiement

```bash
curl -s  https://compound.olm.re/ | grep build-id                       # version servie
curl -sI https://compound.olm.re/ | grep -i cache-control               # no-cache
curl -sI https://compound.olm.re/assets/<bundle>.js | grep -i cache     # immutable
curl -sI https://compound.olm.re/manifest.webmanifest | grep -i type    # manifest+json
curl -s -w ' <- doit tenir en 2 octets\n' https://compound.olm.re/health   # OK
```

`deploy/Caddyfile` est une variante autonome (Caddy hors Railpack), gardée
pour référence. Elle n'est pas lue par le déploiement.

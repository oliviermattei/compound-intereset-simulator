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

## Vérifier après déploiement

```bash
curl -s  https://compound.olm.re/ | grep build-id                       # version servie
curl -sI https://compound.olm.re/ | grep -i cache-control               # no-cache
curl -sI https://compound.olm.re/assets/<bundle>.js | grep -i cache     # immutable
curl -sI https://compound.olm.re/manifest.webmanifest | grep -i type    # manifest+json
curl -s -o /dev/null -w '%{http_code}\n' https://compound.olm.re/health # 200
```

`deploy/Caddyfile` est une variante autonome (Caddy hors Railpack), gardée
pour référence. Elle n'est pas lue par le déploiement.

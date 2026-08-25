# Déploiement

Le build produit `dist/` : un `index.html`, des actifs versionnés par
empreinte dans `assets/`, le manifest PWA et les icônes.

## La règle qui compte

L'app est une PWA installable **sans service worker**, donc sans cache
applicatif. La fraîcheur repose entièrement sur deux en-têtes HTTP :

| Chemin | Cache-Control | Pourquoi |
|---|---|---|
| `/assets/*` | `public, max-age=31536000, immutable` | Nom versionné par empreinte : jamais obsolète. |
| tout le reste | `no-cache` | Revalidation systématique (304, corps vide). |

`no-cache` ne veut pas dire « ne pas mettre en cache » : le fichier est
gardé, mais revalidé avant chaque usage. Le HTML porte le nom du bundle
courant — tant qu'il est revalidé, la bonne version se charge.

Sans ces en-têtes, Safari applique un cache heuristique (≈10 % du temps
écoulé depuis `Last-Modified`) et un raccourci iOS peut servir une version
périmée pendant des jours. C'est ce qui obligeait à supprimer puis recréer
le raccourci sur l'écran d'accueil.

Le manifest doit aussi être servi en `application/manifest+json` : sans
Content-Type et avec `nosniff`, il est rejeté et l'app cesse d'être
installable.

## Selon le build pack Coolify

**Static** — sert avec Nginx sur le port 80. Colle `nginx.conf` dans
*Configuration -> Nginx Configuration*. Vérifie que `root` correspond au
*Publish Directory*.

**Nixpacks** (site statique) — sert avec Caddy. Nixpacks génère un
Caddyfile, et **un `Caddyfile` à la racine du dépôt le remplace**. C'est
pourquoi celui-ci vit dans `deploy/` : à la racine, son bloc de domaine
faisait tenter à Caddy son propre certificat TLS sur le port 443 alors
que le proxy lui parle en HTTP sur un port interne, et le conteneur ne
répondait plus (502).

Pour l'utiliser, copie `deploy/Caddyfile` à la racine **au moment du
build** — jamais tel quel avec un bloc de domaine.

## Vérifier après déploiement

```bash
curl -s https://compound.olm.re/ | grep build-id                       # version servie
curl -sI https://compound.olm.re/ | grep -i cache-control              # no-cache
curl -sI https://compound.olm.re/assets/<bundle>.js | grep -i cache    # immutable
curl -sI https://compound.olm.re/manifest.webmanifest | grep -i type   # manifest+json
```

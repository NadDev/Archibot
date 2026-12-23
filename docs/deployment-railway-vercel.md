# Déploiement Archibot : Railway + Vercel

Architecture retenue :
- Vercel sert le frontend React/Vite depuis `frontend`.
- Railway exécute l'API FastAPI depuis `backend` avec le Dockerfile fourni.
- Supabase reste le fournisseur d'authentification, de base de données et de stockage.

## Avant le premier déploiement

- Vérifier que les changements à déployer sont poussés sur le dépôt GitHub choisi.
- Dans Railway, vérifier le budget et configurer une limite de dépense adaptée. Une limite peut interrompre l'API lorsqu'elle est atteinte.
- Ne jamais copier de clé privée, de clé `service_role` ou de secret LLM dans le dépôt ou dans les variables `VITE_*`.

## Railway — API

Créer un projet Railway depuis le dépôt GitHub et configurer le service :

- Root Directory : `/backend`
- Builder : Dockerfile
- Healthcheck Path : `/health`

Variables d'environnement minimales :

| Variable | Valeur |
| --- | --- |
| `SUPABASE_URL` | URL du projet Supabase |
| `SUPABASE_PUBLISHABLE_KEY` | Clé publishable du projet Supabase |
| `ARCHIBOT_CORS_ORIGINS` | Origine HTTPS exacte du frontend Vercel, sans chemin |

Pour que l'assistant réponde aussi aux questions générales sans document pertinent, activer la génération côté serveur avec `ARCHIBOT_LLM_PROVIDER=openai-compatible`, `ARCHIBOT_LLM_BASE_URL`, `ARCHIBOT_LLM_MODEL` et `ARCHIBOT_LLM_API_KEY`. Sans ces variables, l'assistant reste en mode recherche de passages uniquement. Pour analyser des images, ajouter `ARCHIBOT_LLM_VISION_ENABLED=true` dans Railway ; le modèle doit accepter les images via `image_url` et les sorties JSON Schema. La clé reste exclusivement dans Railway, jamais dans Vercel.

Générer ensuite un domaine public Railway. Vérifier que `https://<domaine-api>/health` répond `{"status":"ok"}`.

## Vercel — frontend

Importer le même dépôt dans Vercel et choisir :

- Root Directory : `frontend`
- Framework Preset : Vite
- Build Command : `npm run build`
- Output Directory : `dist`

Variables de build :

| Variable | Valeur |
| --- | --- |
| `VITE_SUPABASE_URL` | URL du projet Supabase |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Clé publishable du projet Supabase |
| `VITE_API_URL` | URL HTTPS publique du service Railway |

Après le premier déploiement, remplacer l'origine dans `ARCHIBOT_CORS_ORIGINS` par le domaine Vercel exact (par exemple `https://nom-du-projet.vercel.app`), puis redéployer l'API.

## Après déploiement

- Vérifier `/health` sur l'API et tester la connexion, l'accès aux données privées et l'upload d'un document.
- Dans Supabase Auth, définir l'URL du site et les URL de redirection sur le domaine Vercel réel ; conserver les URL locales utiles au développement.
- Contrôler les journaux et la consommation Railway après un test d'extraction/OCR. Les modèles d'embedding/OCR peuvent augmenter le temps de démarrage et l'usage mémoire.
- Aucun secret ne doit apparaître dans le bundle frontend ; les variables préfixées `VITE_` sont intégrées au code envoyé au navigateur.

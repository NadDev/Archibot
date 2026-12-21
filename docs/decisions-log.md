# Journal des décisions

## Décisions actées
- 2026-10-19 : retenir un périmètre MVP large couvrant les parcours cours, projets, exercices, documents, Google Drive, RAG, LLM et mise en production ; le cycle front-driven est un incrément, pas le périmètre complet. Référence : `docs/mvp.md`.
- 2026-10-19 : embeddings exécutés localement via FastEmbed ; modèle multilingue initial `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` (384 dimensions), à évaluer sur nos documents français. Le fournisseur du LLM de génération reste à choisir.
 - 2026-10-21 : séparer les chunks privés (cours, documents et réglementation de l'utilisateur, limités au propriétaire/projet) du corpus d'architecture générale commun, lisible par tout compte authentifié et alimenté par l'administration uniquement. Les projets restent privés, sans partage entre comptes.
- RAG dès le départ
- cible : étudiant 1re / 2e année
- aide aux cours et à la production
- import via upload et Google Drive
- infra low-cost
- Trello piloté via MCP
- architecture prête à accueillir les sources externes
- réponse structurée : cours / règle générale / source réglementaire locale
- démarrage immédiat en local; configuration hébergeur Oracle reportée au moment utile
- 2026-10-30 : le premier raccordement du chat consomme l'API assistant v1 sans LLM. Le frontend présente les passages du retrieval lexical, les citations et les absences de sources; cette étape ne remplace pas la génération contextualisée prévue au MVP.
- 2026-10-30 : distinguer le nom du cours (`course`), le nom de fichier (`title`) et la matière (`subject`). Le nom est initialisé depuis le nom de fichier et reste modifiable; les matières viennent d'un catalogue partagé dans l'interface et des valeurs déjà utilisées; les années d'étude couvrent la 1re à la 6e. Pas de migration requise car les colonnes sont textuelles.
- 2026-10-30 : déplacer le choix de matière et d'année après l'upload, dans le tableau de bibliothèque. L'upload reste sans étape de classification obligatoire; chaque fichier d'un lot peut recevoir ses propres valeurs ensuite.

## Décisions à confirmer
- stack frontend
- stack backend
- base vectorielle
- fournisseur d'hébergement
- format exact des exports
- politique de mémoire long terme
- stratégie de versioning des documents

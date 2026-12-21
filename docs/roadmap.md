# Roadmap

## Phase 0 — Cadrage
- figer la vision
- figer la cible
- figer le MVP
- définir les règles de réponse
- définir la stratégie coût / infra
- définir la structure du workspace

## Phase 1 — Squelette du projet
- créer l'arborescence du repo
- créer le document maître
- créer le backlog initial
- créer le board Trello
- connecter Trello MCP

## Phase 2 — Socle technique
- authentification
- stockage
- base de données
- base vectorielle
- ingestion de fichiers
- ingestion Google Drive

## Phase 3 — RAG et assistant
- indexation documentaire
- retrieval
- génération contextualisée
- citations / provenance
- gestion des réponses par type de source

## Phase 4 — UX et pédagogie
- parcours étudiant
- création d'exercices
- mémoire de projet
- amélioration des prompts
- réduction des réponses génériques

## Phase 5 — Extensions
- sources externes
- PLU
- réglementation locale
- normes
- fonctionnalités avancées de suivi

## Règle de pilotage
Aucune phase suivante ne démarre avant validation du socle précédent.

## État du cycle documentaire (2026-10-28)
- Socle validé : Auth, projets et cours/fichiers privés avec RLS ; l'utilisateur a confirmé l'isolation entre deux comptes.
- Extraction initiale : PDF texte extrait page par page, chunking configurable et provenance `page_number`/`chunk_index` conservée dans les schémas, le store Supabase et le retrieval.
- Migration `chunk_page_provenance.sql` appliquée au projet Supabase ; `chunks.sql` inclut les colonnes pour les nouvelles installations.
- Incrément livré : upload de cours privé -> extraction PDF automatique -> chunks persistés -> retrieval des cours associés au projet, avec pages conservées. Statut et erreur consultables ; reprise uniquement en attente ou après échec.
- Migration `course_extraction.sql` appliquée à Supabase après validation sur PostgreSQL 18 local : sauvegarde atomique, RLS propriétaire, relance sans doublons et suppression en cascade.
- Parcours réel testé dans le navigateur avec un compte dédié, sur desktop/mobile : succès multipage, PDF invalide, image non prise en charge, rechargement, reprise, association à un projet et suppression.
- Organisation du nouveau code par fonctionnalité : `app/extraction/`, `app/upload/`, `frontend/src/features/extraction/` et `frontend/src/features/upload/`.
- Incrément multi-format livré : extraction automatique PDF/DOC/DOCX/PPT/PPTX/EPUB/images, provenance typée page/section/diapositive/chapitre/image, OCR local des pages scannées et des images. DOC/PPT nécessitent LibreOffice côté serveur.
- La feature 3.1.3 reste en cours : métriques de confiance OCR, rapports par page et traitement asynchrone sous limites CPU/mémoire restent à livrer. Le chat, les synthèses et les embeddings ne sont pas branchés par cet incrément.
- 2026-10-30 : le chat frontend est raccordé à l'endpoint assistant v1 existant. Une question authentifiée sur un projet retourne les trois rubriques et les extraits/citations disponibles; l'essai navigateur avec un cours associé et le build frontend passent.
- Correctif chat : la question utilisateur est conservée lorsque la réponse API est ajoutée. Tests backend ciblés : IDs de citations attendus, classement du document pertinent et exclusion des chunks d'un autre projet.
- 2026-10-30 : bibliothèque cours clarifiée : `course` (nom du cours) est distinct de `subject` (matière) et du nom de fichier. Le nom est prérempli depuis le fichier et modifiable; la matière utilise un catalogue réutilisable avec compatibilité des valeurs déjà présentes; les années vont de la 1re à la 6e. Champs existants de type texte, aucune migration de schéma requise.
- Décision UX : la matière et l’année ne sont plus demandées avant l’upload. Les valeurs provisoires restent « À classer » / « Non précisée » et le tableau permet le classement par document, y compris pour un lot de fichiers hétérogènes.
- Limite explicite : l'endpoint utilise un score lexical et des textes de repli déterministes. Aucun modèle génératif n'est branché; l'intégration UI ne clôt donc ni l'Epic 4.1 ni le RAG vectoriel/génératif prévu par le MVP.

## Harmonisation des documents de projet (en cours)
- Le parcours projet partage désormais les extracteurs de cours : extraction/lecture des textes et citations de projet dans une section dédiée du chat.
- L'instance Supabase Archibot a reçu `project_document_extraction` le 2026-12-21 : métadonnées d'extraction, chunks privés, politiques RLS et sauvegarde atomique.
- Les index de clés étrangères associés sont ajoutés par `backend/sql/project_document_fk_indexes.sql`.

## Proposition de lots multi-format
1. Finir 3.1.3 : mesurer la confiance et la qualité OCR, gérer orientation/langues et erreurs par page ; limiter les ressources et préparer le traitement asynchrone.
2. Déployer la conversion DOC/PPT avec LibreOffice isolé et sandboxé. Ne pas inventer de numéros de page pour un document reformatable.
3. Données structurées : tableaux et éléments métier avec schéma, provenance et tests propres ; ne pas assimiler extraction de texte et compréhension d'image.
4. Indexation : embeddings persistés et retrieval vectoriel sur le contrat documentaire commun.

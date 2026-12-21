# Cycle Next - Front-Driven Delivery

Date: 2026-09-28

## Objectif
Piloter la suite des features a partir des ecrans et parcours utilisateur, avec implementation back strictement alignee sur les besoins front.

Ce cycle est un premier incrément de livraison, pas une réduction du périmètre MVP. Le MVP complet inclut aussi l'ingestion et le RAG, l'assistant LLM, les parcours cours/projet/exercices, la persistance, Google Drive et la mise en production ; voir [MVP](mvp.md).

## Parcours cibles MVP
1. Ecran Chat: question utilisateur, reponse structuree 3 sections.
2. Bloc Citations: preuves source visibles et compréhensibles.
3. Historique session: retrouver une question/reponse recente.

## Tickets du cycle (ordre d'execution)
1. [UXUI] Spec ecrans Chat + Citations + Historique
- Livrable: wireframes low-fidelity + etats vides/erreur/chargement.
- DoD: flux complet valide PM/PO.

2. [PMPO+ARCHI] Contrat API v1.1 front-aligne
- Livrable: payloads request/response exacts pour les 3 ecrans.
- DoD: contrat versionne et signe PM/PO + ARCHI + DEV.

3. [DEV-FRONT] Shell UI React/Vite
- Livrable: pages/composants fonctionnels relies a mock data.
- DoD: navigation complete et rendu des 3 sections + citations.

4. [DEV-FRONT] Brancher le chat au retrieval existant
- Livrable: le chat appelle POST /v1/assistant/answer avec la session authentifiee et affiche les rubriques/citations renvoyees.
- DoD: build frontend et essai navigateur sur un projet avec cours associe; chargement, erreur et absence de source visibles.
- Limite: l'API v1 fait une recherche lexicale; aucun modele generatif n'est branche.

5. [DEV-BACK] Endpoints alignes contrat v1.1
- Livrable: adaptation endpoints reponse/citations/historique selon contrat.
- DoD: endpoints conformes + tests integration.

6. [QE+DEVEX] Validation e2e front->back
- Livrable: plan de tests + smoke e2e + preuve CI.
- DoD: Go/No-Go explicite, rollback planifie.

## Etat de l'increment chat retrieval (2026-10-30)
- Le frontend appelle l'endpoint assistant v1 existant avec le projet actif et la session authentifiee.
- Les trois rubriques sont affichees avec les extraits et titres de cours disponibles; les sources manquantes restent explicites.
- Le parcours a ete teste dans le navigateur sur un projet avec cours associe; la question reste visible apres la reponse; `npm run build` passe.
- Les tests backend verifient les `source_id` attendus, le classement d'un cours pertinent devant un leurre et l'exclusion d'un autre projet.
- C'est une recherche lexicale avec reponses de repli deterministes, pas une generation IA. Le fournisseur LLM, le prompting et la generation restent a decider et implementer dans une etape distincte.

## Regle de cadence
- Aucun dev back additionnel hors contrat front valide.
- Aucun passage Done sans preuve UX + API + tests.

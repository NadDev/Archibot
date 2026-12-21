# Next steps

## Incrément validé localement (2026-10-30)
- Le chat appelle `POST /v1/assistant/answer` avec la session authentifiée et le projet actif.
- L'API v1 retrouve lexicalement des chunks et renvoie trois rubriques avec citations et messages de repli.
- Le frontend affiche les extraits, le titre des cours connus, le chargement et les erreurs; le test navigateur confirme que question et réponse restent ensemble, y compris après un appel réussi.
- Les tests retrieval/API assertent le document attendu par `source_id`, le classement d'un résultat pertinent devant un leurre, l'isolation d'un autre projet et les IDs de citations. `npm run build` passe.
- Aucun LLM n'est connecté : le texte présenté est un extrait retrouvé ou une réponse de repli, jamais une génération ou une reformulation.

## Prochaines étapes
1. Choisir le fournisseur et le modèle de génération, les limites de coût et les règles de confidentialité; consigner la décision avant d'ajouter des secrets ou appels externes.
2. Ajouter la génération derrière une interface fournisseur, à partir des extraits retrouvés, en conservant le schéma cours / règle générale / source locale, les citations et le fallback prudent.
3. Évaluer retrieval et citations sur un jeu de questions françaises; le retrieval actuel est lexical et n'utilise pas d'embeddings.
4. Traiter séparément la persistance de l'historique, les synthèses/quiz et l'analyse d'images; ces capacités ne sont pas incluses dans l'incrément actuel.

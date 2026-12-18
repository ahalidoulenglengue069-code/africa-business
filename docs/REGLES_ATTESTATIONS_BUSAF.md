# Programme officiel des attestations BuSAF

**État : règles confirmées et première implémentation enregistrée dans Supabase et GitHub.**

## 1. Attestation de formation
- Le membre suit l’Académie BuSAF.
- Il réussit les cinq questions de l’évaluation initiale.
- Cette validation est obligatoire avant toute activité commerciale sur BuSAF.
- Tant que la formation n’est pas validée, l’activité commerciale reste bloquée.

## 2. Attestation commerciale – 10 ventes
- Seuil : 10 ventes de produits numériques confirmées et validées.
- Période : même mois civil.
- Résultat : attestation commerciale décorée de premier niveau.

## 3. Attestation commerciale – 100 ventes
- Seuil : 100 ventes de produits numériques confirmées et validées au total.
- Résultat : attestation plus prestigieuse, avec signature du fondateur.

## Règles de comptage
- Les ventes en attente, échouées, annulées ou non confirmées sont exclues.
- Le seuil de 10 ventes est mensuel; celui de 100 ventes est cumulatif.
- La source de vérité est Supabase, pas le navigateur.

## Conservation et sécurité
- Chaque attestation émise doit être conservée dans Supabase et consultable/téléchargeable par son propriétaire.
- Éviter les doublons pour un même membre, palier et période.
- Ne supprimer ni réinitialiser aucun compte, historique de vente, commission ou portefeuille existant.
- La signature du fondateur est réservée à l’attestation des 100 ventes.

## État technique constaté
- La table busaf_attestations_commerciales existe déjà, elle est actuellement vide et dispose d’une lecture limitée au propriétaire.
- La progression des ventes confirmées existe déjà via busaf_progression_ventes().
- La validation persistante de la formation, le blocage commercial côté serveur, l’émission automatique des attestations et leur téléchargement restent à développer et tester.

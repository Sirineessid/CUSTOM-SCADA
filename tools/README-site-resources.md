#Bibliothèque d'objets partagée avec les sites (custom-SCADA)

## Problème

La bibliothèque ajoutée dans **Ressources** du projet principal est lue dans :

- `server/_images/` → groupes `SVG Controls`, `User Images`, …
- `server/_widgets/` → widgets SVG (groupes de dossiers)

Un site créé avec **New Site** démarre avec son propre `userDir` (`server/sites/<nom>/`). La valeur de `settings.imagesFileDir` et `settings.widgetsFileDir` pointe alors vers `server/sites/<nom>/_images` et `.../_widgets`, qui étaient créés **vides**. D'où la bibliothèque vide dans le site.

## Solution appliquée

`server/runtime/sites/index.js` → `createSite()` copie maintenant récursivement `server/_images` et `server/_widgets` dans `server/sites/<nom>/` **avant** le démarrage de l'instance du site. Les fichiers sont ainsi aussi inclus dans les exports, sauvegardes et déploiements du site.

Pour un site déjà créé avant cette modification :

```bash
node tools/sync-site-resources.js --site <nom>
# synchroniser tous les sites existants :
node tools/sync-site-resources.js --all
# aperçu sans écrire :
node tools/sync-site-resources.js --site <nom> --dry-run
```

Le serveur doit être redémarré pour que la modification de `createSite()` soit active.

## Changer les couleurs des objets de la bibliothèque

Deux cas :

1. **Objet SVG importé comme widget** (`svg-ext-own_ctrl-image`) :
   - sélectionner l'objet → **Propriété** → section **Apparence du symbole SVG** :
     **Remplir**, **Contour**, **Épaisseur du contour**, **Rotation**, **Libellé**, **Couleur du libellé** ;
   - pour une couleur pilotée par un tag : dans la même fenêtre, onglet **Propriété**, tableau des plages
     **Min / Max / Remplir / Contour** (ex. `0 → bleu`, `1 → vert`, `2 → rouge`).
   - Les libellés français de ces champs ont été ajoutés dans `client/src/assets/i18n/fr.json` et `client/dist/assets/i18n/fr.json`.

2. **Forme SVG native** (pompe, réservoir, texte…) :
   - **Propriété** → onglet **Général** : **Couleur de bordure**, **Premier plan / Arrière-plan**, **Motif** ;
   - ou onglet **Avancé** pour les couleurs haut/bas d'un afficheur de valeur ;
   - ou plages **Remplir / Contour** de l'onglet **Propriété** pour une couleur selon un tag.

Les traductions manquantes du panneau d'apparence SVG en français ont été ajoutées ; le client compilé (`client/dist`) a été mis à jour sans reconstruction complète.

## 3. Groupe d'images « biliothéque »

Les 52 images PNG de `C:\Users\hamdi\Desktop\Travail Omnitech\biblio\biblio` ont été copiées dans `server/_images/biliothéque/` (sous-groupes : `Baches`, `Cadres`, `Fleches`, `Forages`, `Instruments`, `Logos`, `Pompes`, `Reservoirs`, `Tuyaux`) puis synchronisées dans le site `test`. Le groupe apparaît dans **Ressources → Images** du projet principal et des sites, et sera présent dans les sites créés avec **New Site**.

[Tiếng Việt](README.vi.md) · [English](README.md) · **Français**

<h1 align="center">Lilyzono</h1>

[![CI](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg)](https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml) [![License: Apache 2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE) [![Release](https://img.shields.io/github/v/release/lilyzono-world/lilyzono)](https://github.com/lilyzono-world/lilyzono/releases)

<p align="center">
  <a href="#companion"><img src="desktop/assets/pet/idle.webp" width="20%" align="middle" alt="Companion"><img src="docs/brand/tagline-en.svg" width="79%" align="middle" alt="Read translated comics from any platform right on your computer"></a>
</p>

[![Download for Windows](docs/brand/download-windows.svg)](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip)

Lilyzono est une application Windows pour traduire des mangas, manhwa et manhua. Utilisez **Studio** pour nettoyer, traduire et lettrer une page ou un chapitre entier. Vous voulez simplement lire ? Activez [**Companion**](#companion) pour voir les traductions directement par-dessus la bande dessinée, dans sa propre fenêtre.

![Une page dans le Studio : le texte japonais est trouvé, retiré et remplacé par de l'anglais](docs/images/example-demo-en.webp)

- **Fonctionne sur votre ordinateur.** Trouver, retirer et lettrer le texte n'envoie aucune image nulle part, et fonctionne hors ligne une fois les modèles téléchargés.
- **Aucune carte NVIDIA nécessaire.** Un ordinateur plus lent prend seulement plus de temps pour scanner et nettoyer ; la qualité est la même, car l'application utilise les mêmes modèles. Voir les [temps mesurés](#exemple-et-vitesse).
- **Traduisez à votre façon.** Google Translate, votre propre clé API, un modèle sur votre ordinateur, ou des répliques que vous avez écrites vous-même.
- **Depuis le japonais, le coréen ou le chinois** vers le vietnamien, l'anglais, l'espagnol, le portugais, l'indonésien, le français, l'allemand ou l'italien. [Quel traducteur fait quoi](#traducteurs).

## Companion

Depuis la v0.9.8, vous pouvez lire dans votre navigateur ou votre lecteur de bandes dessinées sans importer les pages dans Studio. La traduction disparaît pendant que vous faites défiler. Quand vous vous arrêtez, Lilyzono traduit la partie de la bande dessinée maintenant visible.

1. Dans Studio, choisissez Google Translate, votre clé API ou un modèle local, puis cliquez sur **Companion**.
2. Sélectionnez la fenêtre qui affiche la bande dessinée. Faites glisser sur l'aperçu pour marquer la page, ou gardez toute la fenêtre sélectionnée.
3. Cliquez sur **Start translating**. Vous pouvez réduire Studio et continuer à lire comme d'habitude.

**Cliquez sur le personnage** pour mettre la traduction en pause ou la reprendre. **Faites-le glisser** ailleurs s'il couvre du texte. **Faites un clic droit** pour afficher l'original, changer la zone ou la fenêtre, ou revenir à Studio.

Dans Companion, Google Translate et les fournisseurs API ne reçoivent que le texte que Lilyzono lit, jamais une image de la fenêtre.

## Installation

Il vous faut un ordinateur Windows 10 ou 11 en 64 bits. Aucun Node.js, Rust ou autre outil de programmation n'est nécessaire.

### Première installation

1. **Téléchargez l'application.** Cliquez sur [`Lilyzono-Windows-x64.zip`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip). Le fichier fait environ 46 Mo et arrive habituellement dans votre dossier **Downloads** (**Téléchargements**).
2. **Extrayez-le.** Faites un clic droit sur le fichier ZIP, choisissez **Extract All…** (Windows en français : **Extraire tout…**), puis cliquez sur **Extract** (**Extraire**). Windows crée un dossier `Lilyzono-Windows-x64` à côté du ZIP.
   - Extrayez d'abord. Si vous double-cliquez sur `Lilyzono.exe` à l'intérieur du ZIP, il manque à l'application les fichiers qui l'accompagnent (`studio.pack`, `onnxruntime.dll`, `DirectML.dll`) et elle ne fonctionne pas.
   - Gardez le dossier dans un endroit à vous, comme **Documents** ou **Desktop** (**Bureau**), pas dans `C:\Program Files`. Sous `Program Files`, l'application ne peut pas installer ses propres mises à jour.
3. **Ouvrez l'application.** Allez dans le dossier extrait et double-cliquez sur **`Lilyzono.exe`**.
4. **Si Windows vous avertit.** Les versions ne sont pas signées numériquement, donc au premier démarrage Windows peut afficher une fenêtre bleue **« Windows protected your PC »** (**« Windows a protégé votre ordinateur »**). Cliquez sur **More info** (**Informations complémentaires**), puis sur **Run anyway** (**Exécuter quand même**). Pour être sûr que le fichier n'a pas été modifié, vérifiez son SHA-256 par rapport à celui de la [page de la version](https://github.com/lilyzono-world/lilyzono/releases/latest) avant de l'ouvrir.
5. **Première utilisation.** L'application ouvre son **Quick guide** avec une page d'entraînement. La première fois que vous scannez une page, l'application télécharge les modèles qui trouvent, lisent et retirent le texte ; ceux qui trouvent et retirent font environ 380 Mo, donc cette première fois nécessite une connexion. Ensuite, ces étapes fonctionnent hors ligne.

### Créer un raccourci

Faites un clic droit sur `Lilyzono.exe` et choisissez **Send to → Desktop (create shortcut)** (**Envoyer vers → Bureau (créer un raccourci)**). Sous Windows 11, choisissez d'abord **Show more options** (**Afficher plus d'options**) pour voir cette entrée. Ouvrez ensuite l'application depuis l'icône sur votre bureau. Ne déplacez pas `Lilyzono.exe` tout seul : il doit rester dans le même dossier que les fichiers qui l'accompagnaient.

### Si l'application ne s'ouvre pas

- **« Lilyzono could not start… »** : il manque à l'ordinateur le [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/). Windows 11 l'a ; Windows 10 l'a habituellement si Edge est à jour. Sinon, téléchargez l'**Evergreen Bootstrapper** depuis cette page, installez-le et rouvrez l'application.
- **Rien ne se passe au double-clic** : vérifiez que vous avez extrait le ZIP (étape 2) et que `Lilyzono.exe` se trouve à côté de `studio.pack`.
- Toujours bloqué ? [Signalez-le](https://github.com/lilyzono-world/lilyzono/issues/new/choose) avec votre version de Windows et le message que vous avez vu.

### Mettre à jour et désinstaller

- **Mettre à jour** : quand une nouvelle version sort, l'application affiche un avis. Appuyez sur **Update** et l'application la télécharge, la vérifie et l'installe, puis propose de redémarrer. Si le bouton dit **Download** (le dossier de l'application n'est pas inscriptible), téléchargez le nouveau ZIP et extrayez-le par-dessus l'ancien dossier.
- **Désinstaller** : fermez l'application et supprimez le dossier extrait. Les brouillons, les réglages et les modèles téléchargés sont dans `%LOCALAPPDATA%\Lilyzono` ; supprimez aussi ce dossier pour tout effacer. Sauvegardez d'abord vos projets ou exportez vos pages.

Comment l'utiliser, étape par étape : [guide d'utilisation](docs/guides/user-guide.md). Les changements de chaque version : [CHANGELOG.md](CHANGELOG.md).

## Exemple et vitesse

| Original | Texte retiré | Lettré |
| --- | --- | --- |
| ![Page originale avec des dialogues en japonais](docs/images/example-raw.webp) | ![La même page avec le texte retiré](docs/images/example-clean.webp) | ![La même page avec des dialogues en anglais](docs/images/example-lettered-en.webp) |

**Remove SFX** est sélectionné, donc les effets sonores sont aussi effacés. La page nettoyée, la page lettrée et l'enregistrement en haut de cette page ont été faits avec le Studio en développement après la v0.9.9, dans un navigateur : les répliques anglaises ont été saisies au clavier et tracées avec des polices fournies avec l'application, et les zones des deux légendes placées sur le dessin ont été élargies à la main. L'attente est coupée dans l'enregistrement : environ 4 minutes pour détecter et lire et environ 1 minute pour nettoyer sur 4 cœurs CPU sans le moteur natif de l'application. La page est montrée avec autorisation et n'est pas couverte par la licence de ce dépôt.

Temps pour cette page (1411 × 2000, 7 répliques de dialogue, effets sonores gardés) :

| Étape | Avec NVIDIA | Sans NVIDIA |
| --- | --- | --- |
| Detect & OCR (trouver et lire le texte) | 7,4 s | 26,5 s |
| Clean text | 2,1 s | 8,7 s |
| Typeset | 0,2 s | 0,2 s |
| **Les trois** | **9,8 s** | **35,3 s** |
| Première page après l'ouverture de l'application | 12,0 s | 47,2 s |

La traduction avec une clé API n'est pas incluse : elle dépend du fournisseur, du modèle et de la connexion.

Mesuré dans l'application Windows 0.9.3 sur un portable avec une RTX 4060 8 Go, un Core i7-13650HX et 24 Go de RAM. Le tableau donne la médiane des trois pages après la première. La colonne NVIDIA utilise DirectML, sans le pack CUDA. L'autre colonne est le même ordinateur avec **Without NVIDIA** sélectionné et le GPU désactivé, sans le pack d'accélération CPU.

La quantité de texte que l'application trouve, lit et retire correctement est mesurée sur des [pages de test dessinées](tests/page-quality/README.md) : les 13 bulles qui s'y trouvent ont toutes été lues et nettoyées sans erreur, alors que les effets sonores dessinés sont souvent mal lus.

## Ce qu'elle fait

1. **Open** des images, CBZ, ZIP, PDF, PSD/PSB ou un projet Lilyzono (LZP). Les longues bandes de webtoon sont découpées en pages dans les espaces entre les cases.
2. **Detect & OCR** : trouve les bulles, le texte libre et les effets sonores, et lit le texte source.
3. **Clean text** : retire le texte original et restaure le dessin derrière.
4. **Translate**, ou saisissez et collez vos propres répliques (TXT, DOCX, XLSX).
5. **Typeset** la traduction dans la page et ajustez-la.
6. **Export** en PNG, PSD avec des calques séparés, CBZ, PDF ou ZIP, ou enregistrez le projet en LZP et continuez plus tard.

Lancez les étapes une par une, ou laissez **Translate** lancer toute la chaîne pour une page ou pour toutes. **Batch** met plusieurs chapitres en file d'attente.

Ajustements à la main dans le Studio :

- **Dialogue** : le texte source et la traduction de chaque réplique, avec des numéros qui correspondent aux zones sur la page.
- **Names and terms** : comment les noms s'écrivent dans cette série, un par ligne. Google Translate, une clé API et les modèles sur votre ordinateur suivent la liste, et elle est enregistrée avec le projet.
- **Find and replace** (Ctrl+F) : liste chaque occurrence sur toutes les pages ouvertes, en remplace une ou toutes, et une seule annulation rétablit le texte.
- **Past lines** : garde sur votre ordinateur les répliques traduites d'une série et les propose quand le même texte source revient dans un chapitre suivant.
- **Barre de style du texte**, juste sous la zone sélectionnée : police, taille, couleurs, contour, direction, alignement et espacement.
- **Zones de texte** : elles se déplacent et se redimensionnent sur la page, et le texte suit sa zone.
- **Layers** : les calques d'image, avec pinceau, gomme et tampon de duplication.
- **Read** : les pages en plein écran sur fond noir.
- **Compare** : l'original et le résultat sur la même page, avec un séparateur à faire glisser, et un PNG des deux à enregistrer.

## Traducteurs

| Traducteur | Langues | Fonctionne | Nécessite |
| --- | --- | --- | --- |
| Google Translate | Japonais, coréen, chinois → les huit langues | En ligne | Rien, aucune clé |
| Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude ou tout serveur compatible OpenAI | Japonais, coréen, chinois → les huit langues | En ligne | Votre propre clé API |
| JVR 7 Lite, JVR 9 Quality, JVR 7 | Japonais → vietnamien | Sur votre appareil | Téléchargement de 4,2, 6,7 ou 15,8 Go ; 8, 12 ou 24 Go de RAM |
| Hy-MT3 1.8B | Japonais → vietnamien ou anglais | Sur votre appareil | Environ 1,4 Go de téléchargement, 8 Go de RAM |
| Index-Translate 9B | Japonais, coréen, chinois → vietnamien ou anglais | Sur votre appareil | 5,8 Go de téléchargement, 16 Go de RAM |

Les huit langues sont le vietnamien, l'anglais, l'espagnol, le portugais (Brésil), l'indonésien, le français, l'allemand et l'italien. Choisissez le traducteur en haut de la fenêtre. Les modèles se téléchargent une fois, à la première utilisation ; avec moins de RAM, choisissez un modèle plus léger ou traduisez en ligne.

Quand vous traduisez des pages en ligne dans Studio, le service que vous choisissez reçoit les dialogues. Avec une clé API pour un modèle qui peut lire les images, l'image de la page est aussi envoyée.

## Compiler depuis les sources

Installez Node.js 22.18 ou plus récent et Rust stable via rustup.

```sh
git clone https://github.com/lilyzono-world/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build        # Rust to WASM, then Studio into dist/site/
node tools/build_desktop.ts   # target/release/Lilyzono.exe and studio.pack
```

### Comment le code est organisé

Rust fait le traitement ; TypeScript dessine l'interface et lui passe les données. Studio et le moteur de l'application partagent le même code Rust.

| Chemin | Contenu |
| --- | --- |
| [crates/pipeline](crates/pipeline/) | Traitement des pages : résultats de détection, OCR, nettoyage, lettrage, PDF et projets |
| [crates/wasm-editor](crates/wasm-editor/) | Le code Rust compilé en WebAssembly pour le Studio |
| [crates/engine](crates/engine/) | Modèles de détection et de nettoyage dans l'application Windows, avec ONNX Runtime |
| [crates/](crates/) | Autres bibliothèques : règles de traduction, PSD, scripts, tâches de compilation |
| [desktop/](desktop/) | L'application Windows |
| [frontend/](frontend/), [site/](site/) | L'interface du Studio en TypeScript, et ses fichiers statiques |
| [tests/](tests/), [tools/](tools/) | Tests et scripts de compilation |

La carte complète est dans [docs/architecture/repository-layout.md](docs/architecture/repository-layout.md), et les autres documents techniques sont listés dans [docs/](docs/README.md).

## Contribuer

Les questions et les pages terminées vont dans les [Discussions](https://github.com/lilyzono-world/lilyzono/discussions) ou sur [Discord](https://discord.gg/H8TKBS5xdZ). Les rapports de bogues, les idées et les pull requests sont les bienvenus, en anglais ou en vietnamien. Commencez par [CONTRIBUTING.md](CONTRIBUTING.md) et les [formulaires d'issue](https://github.com/lilyzono-world/lilyzono/issues/new/choose). Signalez les vulnérabilités en privé comme décrit dans [SECURITY.md](SECURITY.md). Toutes les personnes qui participent respectent le [code de conduite](CODE_OF_CONDUCT.md).

## Licence

[Apache License 2.0](LICENSE) pour le code original de Lilyzono. Le code tiers, les modèles, les polices et les marques gardent leurs propres conditions : voir [NOTICE.md](NOTICE.md) et [site/licenses](site/licenses/). Ce projet indépendant n'est parrainé ni par NVIDIA ni par aucun éditeur. Ne traitez que des œuvres que vous avez le droit d'utiliser.

## Version web

Une version qui fonctionne dans le navigateur, sans rien à installer : [lilyzono.pages.dev](https://lilyzono.pages.dev/). Ce dépôt développe seulement l'application Windows.

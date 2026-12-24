<p align="center"><a href="README.vi.md">Tiếng Việt</a> · <a href="README.md">English</a> · <b>Français</b></p>

<h1 align="center">Lilyzono</h1>

<p align="center"><b>Dites « translate page 2 », et LilyDive le fait.</b><br>Une application Windows gratuite et open source pour traduire des mangas, manhwa et manhua.</p>

<p align="center">
  <a href="https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml"><img src="https://github.com/lilyzono-world/lilyzono/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="https://github.com/lilyzono-world/lilyzono/releases"><img src="https://img.shields.io/github/v/release/lilyzono-world/lilyzono" alt="Release"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-blue.svg" alt="License: Apache 2.0"></a>
</p>

<p align="center"><a href="https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip"><img src="docs/brand/download-windows.svg" alt="Download for Windows"></a></p>

<p align="center">Environ 125 Mo, pour Windows 10 et 11 en 64 bits. Pas d'installateur : extrayez le ZIP et ouvrez l'application. <a href="#installation">Comment installer</a></p>

![LilyDive entend « Translate page two to English », ouvre la page 2 et la traduit ; la bulle passe du japonais à l'anglais](docs/images/lilydive-demo-en.webp)

<p align="center"><a href="#lilydive">LilyDive</a> · <a href="#studio">Studio</a> · <a href="#companion">Companion</a> · <a href="#traducteurs">Traducteurs</a> · <a href="#installation">Installation</a> · <a href="#ce-qui-quitte-votre-ordinateur">Ce qui quitte votre ordinateur</a> · <a href="#compiler-depuis-les-sources">Compiler depuis les sources</a></p>

- [**LilyDive**](#lilydive) utilise l'application à votre place quand vous dites ou tapez ce que vous voulez.
- [**Studio**](#studio) retire le texte, le traduit et le remet en place, pour une page ou un chapitre entier.
- [**Companion**](#companion) affiche la traduction par-dessus la fenêtre où votre bande dessinée est ouverte, sans importer de page.

L'application trouve, retire et lettre le texte sur votre ordinateur et n'envoie aucune image pour cela. Une fois les modèles téléchargés, ces étapes fonctionnent hors ligne. Une carte NVIDIA n'est pas nécessaire. Les bandes dessinées en japonais, en coréen ou en chinois peuvent être traduites en vietnamien, anglais, espagnol, portugais, indonésien, français, allemand ou italien, selon le [traducteur](#traducteurs). L'interface existe en vietnamien et en anglais ; les noms des boutons sont donnés ici en anglais.

Si Lilyzono vous est utile, une étoile sur cette page aide d'autres lecteurs et traducteurs à le trouver.

## LilyDive

Appuyez sur **LilyDive** dans la barre du haut. Une fleur apparaît en haut de la fenêtre et le micro s'allume : vous pouvez parler tout de suite, en anglais ou en vietnamien. Pour taper, cliquez sur la fleur.

| Vous dites | LilyDive |
| --- | --- |
| « translate page 2 to English and open the layers tab » | choisit l'anglais, ouvre la page 2, la traduit, puis ouvre **Layers** |
| « switch to Google Translate and translate page 2 into French » | choisit le traducteur et la langue, puis traduit la page |
| « translate all pages » | choisit **All pages** et les traduit |
| « detect text, clean text and typeset » | lance les trois étapes sur la page ouverte |
| « open find and replace », « hide boxes overlay », « turn on light mode » | le fait aussitôt |
| « pause », « continue », « stop » | obéit même au milieu de son travail |

**Ces demandes n'ont besoin d'aucun modèle d'IA.** LilyDive les comprend sur votre ordinateur, d'après les noms des boutons, menus, pages, traducteurs et langues de Studio. Une demande peut avoir plusieurs étapes. La langue doit être une de celles du traducteur : JVR 9 Quality, choisi par défaut, n'écrit que le vietnamien.

**Une demande qui contient autre chose**, comme « translate every page except the cover », va au modèle connecté dans l'onglet **Agent** : ChatGPT, Ollama, LM Studio, Claude Code ou Gemini CLI. Le modèle choisit les étapes, et Studio vérifie chacune avant de la faire.

**C'est vous qui décidez.**

- Changer l'affichage, trouver et retirer le texte, le lettrer et traduire avec ChatGPT ou sur votre ordinateur se font sans question.
- Exporter, traduire avec Google ou une clé API et tout bouton dont on ne sait pas qu'il est sans risque attendent que vous cliquiez sur **Allow**. Dire « allow » ne suffit pas, car une vidéo dans la pièce pourrait le dire aussi.
- **Auto** évite la plupart de ces questions. LilyDive demande toujours avant de retirer des pages, de supprimer des données enregistrées, de lancer un gros téléchargement ou de choisir des fichiers.
- Un clic, un défilement ou une touche vous rend la main aussitôt. LilyDive reprend quand vous n'avez pas touché à l'application pendant 5 secondes.
- `Esc` arrête la demande, et un second `Esc` ferme LilyDive.

**La reconnaissance vocale fait partie de l'application** : rien à télécharger, et aucune carte graphique n'est nécessaire. Elle distingue d'elle-même le vietnamien et l'anglais. Le son est traité sur votre ordinateur, n'est pas enregistré et n'est envoyé nulle part. Le micro reste allumé jusqu'à ce que vous appuyiez sur **Turn microphone off** ou fermiez LilyDive, et ce qu'il entend entre deux demandes compte comme la suivante : éteignez-le pour parler à quelqu'un. Sur un i7-13650HX, une commande courte a été reconnue en 0,1 seconde environ et une phrase de 11 secondes en 0,3 seconde. Il y a des erreurs : sur 80 enregistrements de personnes lisant du vietnamien, 8,7 % des mots étaient faux, et sur 60 en anglais, 13,1 %.

LilyDive n'agit que dans Studio et ne contrôle aucun autre programme.

<sub>L'enregistrement en haut de cette page est en temps réel, sur un ordinateur portable avec une RTX 4060 et les modèles déjà chargés. La demande est dite par une voix de synthèse, et la ligne sous l'image est un sous-titre. **Auto** est activé : LilyDive n'attend donc pas **Allow**. Il a été fait avec une version postérieure à la v0.10.1, une page d'exemple fournie avec l'application et Google Translate.</sub>

## Studio

![Une page dans Studio : le texte japonais est trouvé, retiré et remplacé par de l'anglais](docs/images/example-demo-en.webp)

| Original | Texte retiré | Lettrage |
| --- | --- | --- |
| ![Page originale avec des dialogues en japonais](docs/images/example-raw.webp) | ![La même page sans le texte](docs/images/example-clean.webp) | ![La même page avec des dialogues en anglais](docs/images/example-lettered-en.webp) |

<p align="center"><sub>L'application a trouvé et retiré le texte, puis lettré la page. Les répliques anglaises ont été tapées à la main, et les cadres des deux légendes sur le dessin ont été élargis à la main.<br>La page est montrée avec autorisation et n'est pas couverte par la licence de ce dépôt.</sub></p>

1. **Ouvrez** des images, un CBZ, ZIP, PDF, PSD/PSB ou un projet Lilyzono (LZP), jusqu'à 120 pages à la fois. Les longues bandes webtoon sont découpées en pages dans les espaces entre les cases.
2. **Detect & OCR** trouve les bulles, le texte hors des bulles et les effets sonores, puis lit l'original.
3. **Clean text** retire le texte original et redessine ce qui se trouve derrière.
4. **Traduisez** avec le traducteur de votre choix, tapez les répliques vous-même ou chargez une traduction déjà faite (TXT, DOCX, XLSX).
5. **Typeset** place la traduction sur la page ; vous pouvez ensuite l'ajuster.
6. **Exportez** un dossier de pages PNG ou PSD avec des calques séparés, un PDF ou un CBZ, ou enregistrez un projet LZP pour continuer plus tard.

Lancez les étapes une par une, ou laissez **Translate page** les faire toutes pour une page ou pour toutes. **Batch** traite plusieurs chapitres à la suite.

Pour ajuster à la main :

- **Dialogue** montre l'original à côté de la traduction, avec des numéros qui correspondent aux cadres sur la page. **Find and replace** (`Ctrl+F`) porte sur toutes les pages ouvertes.
- **Names and terms** garde les mêmes noms dans toute une série. **Past lines** propose votre ancienne traduction quand un chapitre suivant contient exactement le même original.
- La barre sous le cadre sélectionné change la police, la taille, les couleurs, le contour, le sens, l'alignement et l'espacement. Déplacez un cadre et son texte suit.
- **Layers** a un pinceau, une gomme et un tampon de clonage. **Compare** place l'original à côté du résultat. **Read** affiche les pages en plein écran.

Le [guide d'utilisation](docs/guides/user-guide.md) (en anglais) explique chaque partie.

**Est-ce fiable ?** Sur des [pages dessinées pour la mesure](tests/page-quality/README.md), l'application a trouvé et retiré les 22 lignes placées dans des bulles et lu correctement 98 % de leurs caractères. Pour le texte posé sur le dessin, c'est 82 %, mais seulement 33 % pour les effets sonores : vérifiez-les.

**Est-ce rapide ?** Sur un portable avec une RTX 4060, trouver, retirer et lettrer le texte d'une page comme celle de l'enregistrement a pris environ 10 secondes, ou 35 avec la carte graphique désactivée. Mesuré dans la version 0.9.3, sans le temps de traduction.

<sub>L'enregistrement montre la page du tableau, avec les mêmes répliques tapées et les mêmes cadres élargis, sans les temps d'attente. Les deux ont été faits avec une version postérieure à la v0.9.9 et des polices fournies avec l'application.</sub>

## Companion

<p align="center"><img src="desktop/assets/pet/idle.webp" width="20%" align="middle" alt="Le personnage de Companion"><img src="docs/brand/tagline-en.svg" width="79%" align="middle" alt="Read translated comics from any platform right on your computer"></p>

Lisez dans votre navigateur ou votre lecteur de bandes dessinées comme d'habitude. Quand vous arrêtez de défiler, Lilyzono traduit la partie visible ; quand vous reprenez, la traduction disparaît.

1. Dans Studio, choisissez Google Translate, ChatGPT, une clé API ou un modèle sur votre ordinateur, puis cliquez sur **Companion**.
2. Choisissez la fenêtre où la bande dessinée est ouverte. Faites glisser sur l'aperçu pour la délimiter, ou gardez toute la fenêtre.
3. Cliquez sur **Start translating**. Vous pouvez réduire Studio.

**Cliquez sur le personnage** pour mettre en pause ou reprendre, **faites-le glisser** s'il gêne, et **faites un clic droit** pour voir l'original, changer la zone ou la fenêtre, ou revenir à Studio. L'aperçu **Fast** couvre le texte original avec la couleur du fond ; **Quality** redessine le fond et prend plus de temps.

**Scan chapter** capture un chapitre entier depuis cette fenêtre sous forme de pages à travailler dans Studio, et n'appelle aucun traducteur :

1. Allez au début du chapitre, choisissez la fenêtre, délimitez la bande dessinée au plus près, puis choisissez **Auto-scroll**, le défilement à la main ou les pages tournées à la main.
2. Cliquez sur **Start scan** et gardez la fenêtre visible. Si vous défilez à la main, laissez une partie de la vue précédente à l'écran pour que l'application puisse joindre les images.
3. Cliquez sur **Finish** avant que le site passe au chapitre suivant. Vérifiez les coupes signalées, puis importez les pages dans Studio, 120 au plus par lot.

## Traducteurs

| Traducteur | Langues | Fonctionne | Il faut |
| --- | --- | --- | --- |
| Google Translate | Japonais, coréen, chinois → les huit langues | En ligne | Aucune clé |
| ChatGPT | Japonais, coréen, chinois → les huit langues | En ligne | Vous connecter à votre compte ChatGPT. Il utilise votre abonnement, sans clé API |
| Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude ou un serveur compatible OpenAI | Japonais, coréen, chinois → les huit langues | En ligne | Votre propre clé API |
| JVR 9 Quality (choisi par défaut) | Japonais → vietnamien | Sur votre ordinateur | 6,7 Go à télécharger, 12 Go de RAM |
| JVR 7 Lite | Japonais → vietnamien | Sur votre ordinateur | 4,2 Go à télécharger, 8 Go de RAM |
| JVR 7 | Japonais → vietnamien | Sur votre ordinateur | 15,8 Go à télécharger, 24 Go de RAM |
| Hy-MT3 1.8B | Japonais → vietnamien ou anglais | Sur votre ordinateur | 1,4 Go à télécharger, 8 Go de RAM |
| Index-Translate 9B | Japonais, coréen, chinois → vietnamien ou anglais | Sur votre ordinateur | 5,8 Go à télécharger, 16 Go de RAM |

Les huit langues sont le vietnamien, l'anglais, l'espagnol, le portugais (Brésil), l'indonésien, le français, l'allemand et l'italien. Les modèles sur votre ordinateur se téléchargent une seule fois, à la première utilisation.

## Installation

Il vous faut Windows 10 ou 11 en 64 bits.

1. **Téléchargez** [`Lilyzono-Windows-x64.zip`](https://github.com/lilyzono-world/lilyzono/releases/latest/download/Lilyzono-Windows-x64.zip) (environ 125 Mo).
2. **Extrayez-le** : clic droit sur le fichier ZIP, puis **Extract All…** (**Extraire tout…**). N'ouvrez pas l'application à l'intérieur du ZIP. Gardez le dossier dans **Documents** ou sur le **Bureau**, pas dans `C:\Program Files`, où l'application ne peut pas se mettre à jour.
3. **Ouvrez** `Lilyzono.exe` dans le dossier extrait. Les fichiers du dossier doivent rester ensemble ; pour y accéder plus vite, créez un raccourci au lieu de déplacer `Lilyzono.exe`.
4. Les versions ne sont pas signées, donc Windows peut afficher **« Windows protected your PC »** (**« Windows a protégé votre ordinateur »**) la première fois. Cliquez sur **More info** (**Informations complémentaires**), puis sur **Run anyway** (**Exécuter quand même**). Pour être sûr que le fichier n'a pas été modifié, comparez son SHA-256 avec celui de la [page de la version](https://github.com/lilyzono-world/lilyzono/releases/latest) avant de l'ouvrir.

Au premier démarrage, l'application ouvre son **Quick guide** avec une page d'entraînement. La première détection de texte demande une connexion pour télécharger les modèles ; ceux qui trouvent et retirent le texte font environ 380 Mo, et ceux qui le lisent, plus petits, s'y ajoutent.

**L'application ne s'ouvre pas ?**

- Elle affiche « Lilyzono could not start… » : installez le [Microsoft Edge WebView2 Runtime](https://developer.microsoft.com/microsoft-edge/webview2/) (**Evergreen Bootstrapper**) et rouvrez l'application. Windows 11 l'a déjà.
- Rien ne se passe au double-clic : vérifiez que vous avez extrait le ZIP et que `Lilyzono.exe` se trouve à côté de `studio.pack`.
- Toujours bloqué ? [Signalez-le](https://github.com/lilyzono-world/lilyzono/issues/new/choose) avec votre version de Windows et le message affiché.

**Mettre à jour :** l'application affiche un avis quand une nouvelle version existe ; appuyez sur **Update** et elle la télécharge, la vérifie et l'installe. Si le bouton dit **Download**, prenez le nouveau ZIP et extrayez-le par-dessus l'ancien dossier. [CHANGELOG.md](CHANGELOG.md) indique, en anglais, ce qui a changé dans chaque version.

**Désinstaller :** enregistrez vos projets et exportez vos pages, puis supprimez le dossier extrait. Les brouillons, les réglages et les modèles sont dans `%LOCALAPPDATA%\Lilyzono` ; supprimez aussi ce dossier pour tout effacer.

## Ce qui quitte votre ordinateur

| Quand vous utilisez | Ce qui est envoyé |
| --- | --- |
| Detect & OCR, Clean text, Typeset, la reconnaissance vocale, un modèle de traduction sur votre ordinateur | Rien |
| Google Translate | Les dialogues |
| ChatGPT ou une clé API | Les dialogues. Dans Studio, un modèle capable de lire les images reçoit aussi l'image de la page ; dans Companion, non |
| Le chat de l'onglet Agent | Votre message et le chat récent, au modèle que vous avez connecté |
| LilyDive, quand une demande a besoin d'un modèle | Votre demande, les noms des boutons et le texte des champs à l'écran, y compris les dialogues. Ni images ni clés API |

Avec Ollama et LM Studio, ces données vont à ce programme sur votre ordinateur. Les modèles viennent de Hugging Face. L'application demande à GitHub s'il existe une nouvelle version au démarrage et toutes les six heures. Elle n'envoie aucune statistique d'utilisation.

## Compiler depuis les sources

Installez Node.js 22.18 ou plus récent, Rust stable avec rustup, et Visual Studio Build Tools avec **Desktop development with C++**.

```sh
git clone https://github.com/lilyzono-world/lilyzono.git
cd lilyzono
rustup target add wasm32-unknown-unknown
npm ci
npm run build                 # Rust vers WASM, puis Studio dans dist/site/
node tools/build_desktop.ts   # target/release/Lilyzono.exe et studio.pack
```

Rust fait le traitement ; TypeScript dessine l'interface et lui passe les données.

| Dossier | Contenu |
| --- | --- |
| [crates/pipeline](crates/pipeline/) | Traitement partagé : détection du texte, OCR, nettoyage, lettrage, projets, compréhension des demandes pour LilyDive |
| [crates/wasm-editor](crates/wasm-editor/) | Apporte ce traitement dans Studio en WebAssembly |
| [crates/engine](crates/engine/) | Exécute les modèles de détection, de nettoyage et de reconnaissance vocale avec ONNX Runtime |
| [desktop/](desktop/) | L'application Windows : fenêtre, Companion, Scan chapter, Agent, mises à jour |
| [frontend/](frontend/), [site/](site/) | L'interface de Studio, un dossier par fonction, comme [LilyDive](frontend/lily-dive/), et ses fichiers statiques |
| [tests/](tests/), [tools/](tools/) | Tests unitaires et dans le navigateur, et scripts de compilation |

En savoir plus : [plan du dépôt](docs/architecture/repository-layout.en.md), [fonctionnement de l'application Windows](desktop/README.md), [autres documents](docs/README.md).

## Contribuer

Posez vos questions et montrez vos pages terminées dans [Discussions](https://github.com/lilyzono-world/lilyzono/discussions) ou sur [Discord](https://discord.gg/H8TKBS5xdZ). [Signalez les bugs et proposez des idées](https://github.com/lilyzono-world/lilyzono/issues/new/choose) en anglais ou en vietnamien. Lisez [CONTRIBUTING.md](CONTRIBUTING.md) avant de modifier le code. Signalez les failles de sécurité en privé, comme indiqué dans [SECURITY.md](SECURITY.md). Toute personne qui participe suit le [code de conduite](CODE_OF_CONDUCT.md).

## Sur quoi repose Lilyzono

Lilyzono s'appuie sur le travail d'autres personnes, avant tout sur [Koharu](https://github.com/koharu-rs/koharu) de Mayo Takanashi et de ses contributeurs : son modèle de mise en page trouve le texte et les bulles, et des parties de son code de mise en page, de nettoyage et de PSD sont adaptées ici. Le dessin est réparé avec [LaMa Manga](https://huggingface.co/mayocream/lama-manga-onnx), et le japonais est lu avec [Manga OCR](https://huggingface.co/kha-white/manga-ocr-base) de Maciej Budyś et [Baberu OCR](https://huggingface.co/genshiai-daichi/baberu-ocr). [NOTICE.md](NOTICE.md) liste chaque modèle et chaque bibliothèque avec sa licence.

## Licence

[Apache License 2.0](LICENSE) pour le code original de Lilyzono. Le code, les modèles, les polices et les marques de tiers gardent leurs propres conditions : voir [NOTICE.md](NOTICE.md) et [site/licenses](site/licenses/). Projet indépendant, non parrainé par NVIDIA ni par un éditeur. Ne traitez que des œuvres que vous avez le droit d'utiliser.

La version qui fonctionne dans un navigateur, sur [lilyzono.pages.dev](https://lilyzono.pages.dev/), n'est pas développée dans ce dépôt.

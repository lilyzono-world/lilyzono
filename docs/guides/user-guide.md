# Lilyzono user guide

**English** · [Tiếng Việt](huong-dan-su-dung.md)

Lilyzono translates, cleans and letters your own comic files on a Windows computer. It has no comic catalogue of its own; the [bookshelf](#bookshelf) shows your comics and what your sources offer.

[Download for Windows](https://github.com/lilyzono-world/lilyzono/releases/latest) · [Installing the app](../../README.md#install) · [Report a problem](https://github.com/lilyzono-world/lilyzono/issues/new/choose)

New here? The **Quick guide** opens on the first start and walks through a practice page: detect the dialogue, clean the text, type a translation, letter it, move a box, save and read. Open it again with **Help → Quick guide**.

## Translate a chapter

1. **Open the pages.** Choose **Pick images / CBZ**, drop files on the window or paste a picture with `Ctrl+V`. Studio opens images, PDF, CBZ and ZIP, up to 120 pages at a time.
2. **Choose the translator** by clicking the model name at the top of the window. In the **Config** tab, set **Translate to** and the reading order. **From** is on **Auto**: the app tells Japanese, Korean, Chinese and English pages apart by reading them. Choose the language yourself when it is wrong about a page, for example one with very little text.
3. **Try one page.** With **All pages** off, choose **Translate & Typeset**. Studio finds and reads the text, removes it, translates it and letters the page.
4. **Do the rest.** Turn on **All pages** and choose **Translate & Typeset** again. Finished pages are skipped.
5. **Read** shows the pages full screen on black. `Esc` returns to the Studio.

To work in steps, use **Edit → Detect dialogue**, **Clean text** and **Typeset** instead, and type or correct lines in between.

### Choose the speed

This choice is at the top of the **Config** tab. The app remembers it and uses it for **Batch** too.

- **Ultra** is the default: it separates the strokes of the letters and redraws the background behind them. About 4 seconds a page.
- **Fast** finds text and covers it as the **Companion** does. One page takes about 1 second, and several in a row about 0.6 seconds each. Balloons and captions on plain paper come out clean; text on the drawing leaves a blur, and text around a title may be missed or covered too widely.

This was measured on a laptop with an RTX 4060 and pages of 800 × 1149, without the time for translating. Without the graphics card, Fast still takes about 1 second and Ultra about 20. **Cleanup strategy** can only be chosen with Ultra; sound effects, reading order and keeping screentone work with both. When Fast does not do a page well, choose Ultra and run that page again. The app scans it from the start, so do this before you correct its text.

### Long webtoon strips

An image taller than 3,000 px and more than 2.5 times as tall as it is wide is split into pages when you add it. The cuts go through the gaps between panels. If a strip has a stretch without any gap, Studio tells you how many cuts cross artwork; check those pages first. No pixel is changed, so the exported pages can be stacked again.

## Languages and translators

| Translator | Reads | Translates to |
| --- | --- | --- |
| Google Translate, ChatGPT, API key | Japanese, Korean, Chinese, English | Vietnamese, English, Spanish, Portuguese (Brazil), Indonesian, French, German, Italian |
| Index-Translate 9B | Japanese, Korean, Chinese, English | Vietnamese, English |
| Hy-MT3 1.8B | Japanese; English for → Vietnamese | Vietnamese or English |
| JVR 7 Lite, JVR 9 Quality, JVR 7 | Japanese | Vietnamese |
| Your own translation | Japanese, Korean, Chinese, English | The same eight languages as Google Translate |

- **Google Translate** needs no key. It receives the text.
- **ChatGPT** needs no key: choose it in the list, or press **Continue with ChatGPT** in the **Agent** tab, and sign in on OpenAI's page. It uses your ChatGPT plan. Signing in makes it the translator; the list at the top of the window changes that at any time. If OpenAI's page says that your organization restricts this app or does not let you agree, choose a personal account or workspace there; for a work or school account an administrator allows it under **Global Admin Console → External access → All Open Source Software (OSS) → Use ChatGPT plan**.
- **API key** works with Gemini, OpenAI, OpenRouter, DeepSeek, Groq, Claude and any OpenAI-compatible server. Choose the provider, press **Get API Key**, paste the key and press **Test connection**. A model that can read pictures also receives the page picture; DeepSeek receives only text. Tick **Session only** if the app should forget the key when it closes. Check the provider's prices before you translate many pages.
- **On this computer**: Index-Translate 9B, Hy-MT3 and JVR download once and then run offline. The [README](../../README.md#translators) lists their size and the memory they need. If the graphics driver stops during a translation, Studio tries the page again on the processor, which is slower.
- **Your own translation**: load a TXT, DOCX or XLSX file, or paste one line per balloon.

### Names and terms

Open **Dialogue → Names and terms** and write one `original = translation` per line, for example `凪 = Nagi`, up to 150 lines. Two columns copied from Excel or Google Sheets can be pasted as they are. Google Translate, an API key and the models on this computer use the list for every page you translate afterwards, also in **Batch**; Companion does not. Lines that cannot be used are named under the list. **Project quality** then points out dialogue that does not follow it.

The list is saved in the LZP project. To use it again for the next chapter, type a series name and choose **Save for this series**, then **Add the saved list** in the other project. Those lists stay on this computer.

## Find and replace

Press `Ctrl+F` or open **Dialogue → Find and replace**. It searches the dialogue of every open page: the translations, the original text, or both, as set in **Search in**. The matches are listed with their page and line, and with the new text once you type one in **Replace with**.

- Click a match to go to its line with the text selected. `Enter` and `Shift+Enter` in the **Find** field step through the matches.
- **Replace** changes one match and goes on to the next. **Replace all** changes every match and draws the pages again.
- **Match case** tells `Anh` from `anh`. **Whole word** finds `anh` but not `Thanh`; next to Japanese, Chinese and Korean letters it needs no space.
- `e` does not find `ế`: a letter with its marks is a letter of its own.
- One **Undo** (`Ctrl+Z`) takes **Replace all** back on all pages. A page edited after it keeps the replaced text, and Studio says how many did. Undo the newer edits on that page first.

## Past lines of a series

A catchphrase or a sound effect should read the same in every chapter. Open **Dialogue → Past lines**, type the series name and press **Keep these lines** when the open pages are finished. Their originals and translations are kept on this computer.

In a later chapter, open **Past lines** and choose the series again. Every line with the same original but another translation, or none, is listed with its earlier one, and the button shows how many there are. **Use** takes it for that line and **Use all** for every line in the list; one **Undo** takes that back. Nothing is changed until you press one of them.

- The original has to be the same, apart from spaces around it. Lines without words, such as `……`, and hidden lines are left out.
- Each language you translate into has its own lines.
- A line keeps its three latest translations. `×` forgets one of them, and **Delete** removes everything kept for the series.
- Up to 5,000 lines are kept per series, for up to 50 series. When a series is full, the lines not seen for the longest time go first.
- The lines are not part of the LZP project.

## Adjust a page

- **Dialogue** lists the source text and the translation of every balloon. The numbers match the boxes on the page. Double-click a balloon to edit it in place.
- **The style bar** at the top of the **Dialogue** tab changes the selected line: font, size, colours, outline, alignment and spacing. Drag a box to move it, or its corner to resize it together with its text. The crossed-out eye in the bar hides the text of the box; **Show text** at the line in the list below brings it back.
- **Default dialogue font** in **Settings** is the font automatic translation and the Companion put on plain dialogue. **Automatic** is WildWords, or a free handwriting font when it is not on the computer. Fonts you added are in the list too.
- **Click beside the page** to clear the selection. The boxes go away with it, and the style bar waits for the next line. Click a balloon to select it again, or press `H` to show all boxes.
- **Undo** and **Redo** are at the end of the tools on the left, and on `Ctrl+Z` and `Ctrl+Y`. With a brush or in the mask view they take back strokes, otherwise edits of the dialogue and its boxes.
- **Edit text boxes** changes the area the letters may fill. **Brush** paints on a layer of its own, and **Eraser** removes only that paint.
- **Mask** (key `5`) shows what **Clean text** removes. Paint or erase the mask, then clean the page again.
- **Compare** (key `4`) shows the original left of a divider and the result right of it. Drag the divider, or move it with `←` and `→` (`Shift` for bigger steps). On a zoomed page it stays within the view while you scroll. `Escape`, an edit or another page ends it. Hold `O` to see the original for a moment in any view.
- **Edit layers** opens the layer editor, which also reads PSD and PSB files. It works in 8-bit RGB; some effects and clipping layers may look different from Photoshop.

Press `?` for all keyboard shortcuts.

## Save and export

- **File → Save LZP project** keeps the pictures, text boxes, masks and translation, so you can continue later. Studio also saves a draft while you work and offers it at the next start. The draft holds only the pages you have worked on; the LZP project holds every page.
- **File → Save comparison picture** writes the original and the result of the page side by side as one PNG, both at full size. While comparing, **Split at the line** saves one page that changes from the original to the result at the divider.
- **File → Export** writes a folder of PNG or PSD pages, or one PDF, with every page of the chapter. The folder is made in **Downloads**, and **Open folder** in the status line shows it; an earlier export with the same name is kept. Pages you did nothing on, such as those without dialogue, go along as they are. The PSD files keep the cleaned picture and the lettering on separate layers. Export commands wait while a page is being processed.

## Bookshelf

**Bookshelf** is the tab beside **Read** and **Edit**. It has two sides, **On this PC** and **Find online**.

### On this PC

Press **Choose comic folder…** the first time. The app remembers the folder and reads it again each time you open the tab, so new chapters are there.

- Each folder in it is a series. A chapter is a folder of pictures or a CBZ, ZIP or PDF file, also inside volume folders. A folder with nothing but pages is a one-shot with a cover of its own. If you choose the folder of a single series, its chapters are shown under the name of that folder.
- The cover is a picture named `cover`, `folder` or `poster` beside the chapters, or else the first page. A series of PDF files shows its first letter.
- The search takes words from the series and the chapter, with or without accents: `moon 12`. The lists beside it show only translated or untranslated chapters, and sort by name or newest first.
- **Read** and **Edit** open the chapter in that tab. If other pages with work on them are open, the app asks first.
- To translate several chapters, tick them, or press **Select chapters not translated yet**, then add them to **Batch**.
- A chapter is marked **Translated** when you export it as PNG, PSD or PDF from the Studio with every page done, or export it from Batch after **Translate and typeset**. Click the mark to change it yourself.
- **Add files…**, **Add folder…** or dropping them on the tab copies comics into the folder. The originals stay as they are, and a chapter whose name is taken gets a number: nothing is replaced.

### Find online

Type a title and press Enter.

**About the comic** comes first: the comics with that name, with their authors, genres, year and status. Open one for a short summary and links to the sites where its publisher shows it, such as Shonen Jump+ or MANGA Plus. When the publisher has single chapters online, they are listed by language. The links open in your browser, and nothing is downloaded from there.

For chapters in Japanese, Korean, Chinese or English, click **Read translated**: the app opens that page in your browser, and the **Companion** finds the window and translates the text on the page, also when you go to another chapter in the same window. If it has not found the window after 30 seconds, it shows the list of windows for you to choose from. The Companion does not read English, so English chapters only have a link.

Official sites with chapters to read come first, with their languages; sites that only sell volumes or tell about the comic are listed apart, below. The facts and links come from [MangaDex](https://mangadex.org) and [AniList](https://anilist.co), and the summary from Wikipedia (CC BY-SA 4.0). The app passes on only links to publishers and shops it knows. Some chapters have to be paid for or do not open in every country, and many comics have no link to single chapters.

**Search on Google** opens Google's results for the title in your browser. Google shows every site it knows; the app does not check them. Choose one and call the **Companion** to translate the text in that window.

Below that, each source shows the series it has; open one to see how many chapters there are. For each chapter:

- **Read** or **Edit** downloads it to the shelf and opens it.
- **Download** only downloads it. Tick several, or press **Select chapters not on the shelf**, to download them one after another. The list at the bottom shows how far each one is and can cancel it.

The sources are:

- [Pepper&Carrot](https://www.peppercarrot.com) by David Revoy, a comic under the CC BY 4.0 licence, in Japanese, Chinese, Korean and English. It is always there.
- OPDS catalogs you add with **Add source…**: your own Komga, Kavita or Calibre server, or any other OPDS 1.2 address. A name and password are kept on this computer, encrypted by Windows, and sent only to that server.
- **From a link…** takes a link that leads straight to a CBZ, ZIP or PDF file.

The app does not take pictures out of web pages, so the address of a reading site does not work here. CBR, RAR and EPUB files cannot be opened. A file can have up to 384 MB. Your search goes only to MangaDex, AniList and the sources searched, and to MangaDex, AniList and Wikipedia when you open a comic. This happens only when you press Enter or open **Find online**. Choose one source beside the search to search only that one. Download what you have the right to use.

## Several chapters

**Batch** takes CBZ, ZIP and PDF files or chapter folders, works through them one at a time and can pause after a page. It uses the translator and languages set in the Studio, and does not touch the project you have open. When a page fails, the chapter shows which one and why; retry goes on from that page, and skipping the chapter keeps its finished pages for the export. Save the results before you close the app: the queue is not saved. PNG and PSD become a folder of pages, with a folder for each chapter when there are several; PDF and CBZ become one file for each chapter. **Save to Downloads** puts them in Downloads, **Choose where to save…** in a place you pick. A chapter saved as CBZ can hold 512 MiB.

## Type or say it: LilyDive

Press **LilyDive** in the top bar, then type a request and press `Enter`, or say it. LilyDive waits for the next request until you press **LilyDive** again.

- **Without a model** it does requests that only name what is in Studio, one or several in a row: "open page 3 and show the layers", "switch to Google Translate and translate page 2 into French", "translate this page with ChatGPT". One word that means something else, such as "if" or "except", and the whole request needs a model.
- **With a model** it can also do the rest. Open the **Agent** tab, choose ChatGPT, Ollama, LM Studio, Claude Code or Gemini CLI, connect it and pick a model. You can do this while LilyDive is open. The model gets the names of the buttons and the text in the fields on screen, including the dialogue, but no pictures and no API keys.
- **To speak**, just talk, in Vietnamese or English. For another language, pick it in the list beside the microphone button; its model is downloaded once. The microphone goes on with LilyDive, shown by a red dot, until you press **Turn microphone off**. Everything it hears is then taken as a request, so turn it off to talk to others. "Stop", "pause", "go on", "turn off the microphone" and "close LilyDive" work at any time.
- **The flower** opens and folds the message field when you click it. Drag it to move it.
- **Allow** is asked before exporting, translating with Google or an API key and every button not known to be harmless. It takes a click or a key press; saying yes does not count. **Auto** does without most of these questions.
- **To take over**, click, scroll or press a key. LilyDive goes on 5 seconds after your last input; with **Pause** it waits until you let it go on. `Esc` stops the request, and a second `Esc` closes LilyDive.

## Read without importing

**Companion** translates the comic in another window as you scroll. See [Companion](../../README.md#companion) in the README.

## What leaves the computer

Finding, removing and lettering text happen on your computer. Only the translator you choose may send something: Google Translate, ChatGPT and API providers receive the text, and a model that reads pictures receives the page picture in the Studio. With a model on this computer nothing is sent. What you write in the **Agent** tab goes to the model you connected there, and so do the requests LilyDive cannot do by itself. Speech is recognized on your computer. The models themselves are downloaded once from Hugging Face; [NOTICE.md](../../NOTICE.md#models) lists them with their licenses.

Only process works you have the right to use.

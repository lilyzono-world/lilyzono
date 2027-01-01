# Release history

## Unreleased

- Studio and batch PNG and PSD exports keep the original page names, adding a suffix only to distinguish duplicates. CBZ pages still use numbers to keep their reading order.
- Dialogue over artwork gets a contrasting outline scaled to the final text size, including lines dragged out of a balloon. A stroke width or colour set by hand still takes priority.
- Joined caption boxes and round balloons cut off by panel edges now use their own fonts more consistently. Outside text in a script uses the effect font. Changing the default dialogue font leaves other roles alone even when they share the old font.

## [v0.18.0](https://github.com/lilyzono-world/lilyzono/tree/v0.18.0) — Your own dialogue font, and a light interface

- Default dialogue font in Settings, also for the Companion
- Pale blue light interface, with its switch at the top
- The box of a line no longer shrinks after an edit

### In detail

- **The default dialogue font can be changed.** Automatic translation always put WildWords on plain dialogue. **Settings** now has **Default dialogue font**, with every font Studio has, and the font list of the style bar ends with a way there. The Companion uses it too. Pages that are open change with it, one undo step on each. Thoughts, captions and sound effects keep their fonts. Lines in the chosen font are set in capitals, as WildWords draws them; **TT** in the style bar turns that off.
- **The light interface is pale blue throughout.** The canvas and **Read** stayed black in it, and buttons came in two blues. The sun or moon button at the top switches between light and dark; before, only the **View** menu did. The dark interface looks as before. To make room, **Quick guide** at the top is an icon in windows narrower than 1480 pixels.
- **The box of a line stays the size of its balloon after an edit.** Changing the text or its style used to shrink the box on the page until the page was opened again.

## [v0.17.0](https://github.com/lilyzono-world/lilyzono/tree/v0.17.0) — Speech in 78 languages

- LilyDive hears Vietnamese and English better
- 76 more languages to speak to LilyDive
- Word, Excel and PDF files load more completely

### In detail

- **LilyDive hears better.** Speech is recognized with [TinyASR](https://github.com/dkaraush/tinyasr) now. On the same 120 recordings each, 7.5% of the Vietnamese words came out wrong instead of 9.7%, and 8.5% of the English ones instead of 17.1%. The models that come with the app take 76 MB instead of 103 MB.
- **LilyDive can be spoken to in 78 languages.** Vietnamese and English are recognized without a choice, as before. Any other is picked in the list beside the microphone button, and its model is downloaded once, 30 to 40 MB. Requests in these languages need a connected model.
- **XLSX translations keep all lines on a page.** A blank or merged Page cell now continues the previous page. Labels such as `Page 1` and `Trang 1` also work.
- **XLSX translations leave out phonetic guides.** Japanese readings (furigana) are no longer appended to the original text.
- **Tables in a Word translation stay on their page.** With a table under each page heading, all lines used to load onto the last page.
- **Text added with Track Changes in Word is loaded.** Words and lines added to a translation this way were left out until the changes were accepted. Paragraphs in a content control are loaded as well.
- **A line that is only a number stays in the dialogue** of a TXT or Word translation whose page headings have a word, such as `Page 1` or `Trang 1`. Before, it was taken for a page number. A file with only numbers as headings loads as before.
- **Pages of a PDF are no longer left out without a message.** Pictures with a colour profile, which PyMuPDF writes for an ordinary PNG, are read now. When a page cannot be read, Studio and **Batch** say which one and add the rest.

## [v0.16.0](https://github.com/lilyzono-world/lilyzono/tree/v0.16.0) — Lettering edited in the Dialogue tab

- Style bar at the top of the Dialogue tab, with Hide text
- Undo and Redo on the tool bar on the left
- A click beside the page clears the selection
- Check for updates in the Help menu

### In detail

- **A click beside the page clears the selection** in Studio. The boxes go away with it; click a balloon to select it again, or press `H` for all boxes.
- **Undo and Redo are on the tool bar on the left.** They do what `Ctrl+Z` and `Ctrl+Y` do: strokes with a brush or in the mask view, otherwise edits of the dialogue and its boxes. They replace the two small buttons that only showed with a brush.
- **The style bar is at the top of the Dialogue tab** and stays there while the lines scroll. It no longer floats over the page.
- **Hide text**, the crossed-out eye, is in the style bar. A hidden line stays in the **Dialogue** tab, marked as hidden, with a **Show text** button of its own.
- **Check for updates** is in the **Help** menu. The app asks GitHub at once instead of at the next six-hour check, and says so when there is no newer version. A version you skipped is offered again here.
- The update notice always shows the version it offers. Long notes used to push its title out of the window.

## [v0.15.0](https://github.com/lilyzono-world/lilyzono/tree/v0.15.0) — Comics in English, and a source language that finds itself

- **English can be translated**, in Studio and the Companion, into Vietnamese and the other languages of the translator. The small model that reads it comes with the app. On 15 pages lettered in English for this test, 91 of 92 lines were found and 73 read without a mistake; most others differ in a capital, a space or a dot. Google Translate, ChatGPT, API keys and Index-Translate take English, and Hy-MT3 does when translating into Vietnamese; JVR reads only Japanese.
- **From** is now on **Auto**. The app reads a page and tells whether it is Japanese, Korean, Chinese or English. On 51 Japanese pages of 800 × 1149, Auto gave the same texts and the same pictures to the pixel as choosing Japanese, in the same time: 0.5 seconds a page with Fast on an i7-13650HX with an RTX 4060 Laptop, without the time for translating. English, Korean and Chinese were told apart on 15, 9 and 18 pages made for the test. A language you chose earlier stays. Choose it yourself when Auto is wrong about a page, for example one with very little text.
- **The Companion letters an English page in under a second** as well: 21 views of 1233 × 987 took 0.24 to 0.90 seconds on the same computer, without the time for translating; the first took 1.1.
- **Ultra no longer fails on some pages** with "Could not refine the HighRes mask". It tried such a page three ways, for up to five minutes, and then gave up. It happened where the app had found faint letters inside a line it was already sure of.
- With Ultra, a line of English on a coloured page can keep a word or two of the original. Fast found those lines whole on the same pages.

## [v0.14.0](https://github.com/lilyzono-world/lilyzono/tree/v0.14.0) — A page in about a second in Studio too

- **Choose the speed** at the top of the **Config** tab. **Ultra** is the default and works as before. **Fast** finds text and covers it as the Companion does, and boxes, text and lettering stay editable. On 51 pages of 800 × 1149, with an i7-13650HX and an RTX 4060 Laptop and without the time for translating, Fast took 0.5 seconds a page and Ultra 3.7 when they were translated in a row; one page alone took about 1 and 4.5 seconds. On the processor alone it was 1.0 and 20 seconds, on 10 and 4 pages. Fast leaves a blur where text stood on the drawing. **Cleanup strategy** can only be chosen with Ultra.
- The **Companion** button in the top bar has a colour of its own and shows the character that comes up when you press it.

## [v0.13.0](https://github.com/lilyzono-world/lilyzono/tree/v0.13.0) — A bookshelf, and a Companion that keeps up

- **Bookshelf** is a third tab beside **Read** and **Edit**. It shows the comics in a folder on your computer: series with covers, their chapters, and which ones you have translated. Search, filter and sort them, open a chapter to read or to edit, or add several to **Batch** at once. It reads folders of pictures and CBZ, ZIP and PDF files. Files and folders you add or drop on it are copied into the folder; nothing there is replaced.
- **Find online** in the bookshelf searches for a title, shows how many chapters a series has, and downloads the ones you choose, or opens them to read or edit. It searches Pepper&Carrot (CC BY 4.0) and the OPDS 1.2 catalogs you add, such as a Komga, Kavita or Calibre server, and takes direct links to CBZ, ZIP and PDF files. It does not take pictures out of web pages, and CBR and RAR files are not supported.
- **About the comic** in the same search tells the authors, genres, year and status of a comic, with a summary from Wikipedia, and links to its chapters on the sites of publishers such as MANGA Plus and Shonen Jump+. The links open in your browser. Facts and links come from MangaDex and AniList, and links to any other site are left out. Sites with chapters to read come first, with their languages; those that only sell volumes or tell about the comic are listed apart. **Search on Google** opens Google's results for the title in your browser, where you can choose any site and call the Companion.
- **Read translated** opens a Japanese, Korean or Chinese original on the site of its publisher, and the **Companion** finds that browser window and translates it, in the language of the comic whatever Studio is set to. When it does not find the window within 30 seconds, it shows the list of windows as before.
- The **Companion** leaves out the tabs and the address bar when you keep the whole window of Chrome, Edge or another Chromium browser.
- **The Companion shows a Japanese page in less than a second, without the time the translator takes.** On an RTX 4060 Laptop with an i7-13650HX, 14 views of 1233 × 987 were lettered 0.56 to 0.90 seconds after the page had changed; reading the text alone took 1 to 3 seconds before. The Windows app now finds and reads the text itself, on the graphics card, in Studio too: on 51 pages this took 0.3 seconds a page instead of 3.3 (medians). 332 of 410 texts are the same as before and 32 nearly the same; the others are mostly sound effects that neither reads well. The app downloads the models for this once, about 130 MB; the checks while cleaning a page in Studio still use the copy in WebView2. Korean and Chinese are read as before.
- **The Companion is twice as fast in a wide window.** With two pages side by side in a window of 2403 × 986 and sound effects removed, 13 views were lettered 0.68 seconds after the page had changed instead of 1.36 (means; the slowest took 0.82 instead of 1.55), on an RTX 4060 Laptop with an i7-13650HX and without the time the translator takes. The pictures are the same to the pixel. In a window of 1233 × 987 that keeps sound effects it took 0.32 to 0.63 seconds. Finding text starts when the page changes, not when it has come to rest; reading goes on from what it has worked out instead of starting again at each letter; and lettering is prepared while the translator is at work. On 51 whole pages 390 of 393 texts are the same as before; the other three are ones the model was unsure of.
- While you read with the Companion on mains power, the app keeps the graphics card awake for 30 seconds after each page, which draws about 9 watts more. A card that has slowed down needs 0.2 seconds longer for the next page. On battery it may rest.
- **Without a usable graphics card the Companion takes a little over half the time.** With two pages in a window of 2403 × 986 and sound effects removed, 13 views were lettered 1.9 seconds after the page had changed instead of 3.3 (means; the slowest took 2.4 instead of 4.0), on the processor of an i7-13650HX and without the time the translator takes. The pictures of 14 such views are the same to the pixel. On 51 whole pages finding and reading the text took 0.8 seconds instead of 1.7, and 388 of 396 texts are the same as before. Processors without VNNI, mostly from before 2020, gain less.
- The app asks Windows for full speed while another window is in front, as when the Companion translates a browser. Before, Windows could keep it on the efficient cores of the processor, where reading a view took up to six times as long.
- **Vietnamese lettering stands closer together**, in Studio and the Companion. The space between lines was one figure for every font, 1.31 times the size, more than twice the height of the capitals in WildWords2. It now follows from the letters: as close as the marks above and below allow, 1.0 to 1.08 in that font. The text gets larger where the balloon has room. A spacing chosen by hand stays.
- **Dialogue on the picture is set in blocks** instead of a column with a word on each line, at a size closer to that in the balloons.
- **A balloon cut off by the edge of the page or window** no longer gets tiny lettering when the edge runs through its printed text.
- **The Companion translates Japanese lines outside balloons** also when sound effects are kept, which is the default. Before, thoughts and narration on the drawing were taken for sound effects and stayed in Japanese; now the app reads them and leaves out only what is a sound effect. On 51 pages 51 more lines are translated. **Fast** covers only the printed letters and leaves the drawing around them; **Quality** redraws the picture behind them. In Korean and Chinese they are still left out.
- **With Google Translate, the Companion** sends the lines of a page in one request instead of one for each balloon. Google sometimes refuses a request for a moment; the Companion then asks again, and the page takes one to two seconds longer. ChatGPT, API and on-device models take as long as they need to answer.
- **Read translated** no longer follows a small bubble of the browser, such as the one that offers to restore pages, in place of the page.
- The **Fast** preview of the Companion no longer paints over the outline of a balloon and the drawing beside it.

## [v0.12.0](https://github.com/lilyzono-world/lilyzono/tree/v0.12.0) — Exports are folders, not ZIP files

- **PNG and PSD exports are saved as a folder**, one file for each page, not as a ZIP. The folder is made in Downloads, and **Open folder** shows it. An earlier export with the same name is kept.
- **Batch** saves a folder as well, with a folder for each chapter when there are several, and PNG is chosen first. PDF and CBZ are one file for each chapter. **Choose where to save…** works for all formats, and a large batch no longer has to be exported chapter by chapter.
- When an export fails, the message gives the reason Windows reports, and nothing half-finished is left behind.
- Text set to **Comic Neue** is drawn in Comic Neue. Before, it came out as Arial, unless Studio had already used that font by itself for dialogue on a computer without a WildWords font.

## [v0.11.0](https://github.com/lilyzono-world/lilyzono/tree/v0.11.0) — Faster chapters, and corrections that stay

- **LilyDive does many more everyday requests at once** and without a model: "compare", "next page", "translate the next page", "exit fullscreen", "clean this page", "export it as PDF", "keep the sound effects", "read from left to right", "the comic is in Korean", "change the interface to English", "check the translation", "names and terms", and the same in Vietnamese. "Turn off the microphone", "close LilyDive", "open Companion" and "open the Agent tab" work too, while it is busy as well.
- **Scanning and cleaning a chapter takes less than half the time with the window hidden.** **Detect & OCR** and **Clean text** on 50 pages of 800 × 1149 took 272 seconds instead of 623 on an i7-13650HX with an RTX 4060 Laptop. With the window in view less is saved.
- **Your corrections stay.** Translating, reading or cleaning a page goes on from what an earlier step found. Before, **Translate** after **Detect & OCR** scanned the page again, and text you had corrected, boxes you had removed and the cleaned background were lost.
- **A page that fails no longer stops the others.** At the end Studio says which pages failed and why, and pressing the button again does only those. Two failures in a row still end the run, as when the connection is lost, and so does one failure when lettering from a script, whose lines follow the pages in order.
- **PNG ZIP**, **PSD ZIP**, **PDF** and **LZP** hold every page of the chapter. Before, a page on which no step was used, such as one without dialogue, was left out without a word.
- **Help** has **Star on GitHub**, which opens the page of the project in your browser.
- LilyDive names the right page when it is done. After “translate page 2” with page 1 open, it did translate page 2 but said that it had pressed “Translate page 01”.
- **Names and terms** takes two columns copied from Excel or Google Sheets. Before, a line with a tab between the original and the translation was reported as not used ([#79](https://github.com/lilyzono-world/lilyzono/issues/79)).
- "Translate page 2 and page 3" translates both pages. Before, LilyDive translated page 2 and then only opened page 3. "Translate pages 2 to 5" works as well, for up to 10 pages.
- In **Read**, LilyDive goes back to **Edit** by itself for what needs the tools. Before, "open the layers" or "translate page 2" needed a model there.
- Choosing a drawing tool or a layer through LilyDive no longer asks for **Allow**; it changes nothing on the page.
- Dialogue printed on the picture without a balloon is lettered at about the size of the print in every language, in a box that can be wider than the printed column. Before, only Vietnamese was; English and the other languages stayed inside the narrow Japanese column, often too small to read.
- Studio, the layer editor and Companion use the Windows engine to erase text when it is available. WebView2 no longer downloads a second copy of LaMa for those actions.
- The check for leftover lettering uses LaMa if the Windows engine has it ready, even on pages that did not need LaMa on the first pass. The check does not download another copy.
- On a page where JVR fails to load, Studio shows the error in the selected interface language and keeps the model's error details.
- Erasing a note that overlaps a speech balloon's tail restores the missing outline without closing the tail opening.
- White-outlined text on dark artwork no longer takes its fill from a nearby white balloon.
- Cleanup covers more of the white rim and its blended edge on shaded artwork, reducing the visible traces of erased letters. Nearby panel divisions stay visible to the repair model.
- Vietnamese and Japanese page names in exported ZIP and CBZ files are readable in Windows Explorer. Before, `—` showed as `ΓÇö`.
- Batch exports keep Vietnamese and Japanese chapter and page names in PNG ZIP, PSD ZIP and CBZ files. Page numbers still set the order.
- Studio opens up to 120 pages at a time instead of 50, as many as a **Batch** chapter.
- Studio compresses its pictures in a worker. Chromium puts that work off until the page is idle, for up to a second per picture, and while the window is covered or minimized it always takes that second. On 50 pages of 800 × 1149 with the window hidden, **Clean text** took 53 seconds instead of 172 on an i7-13650HX with an RTX 4060 Laptop, and the files are the same byte for byte. With the window in view the wait was shorter, so less is saved.
- While Studio reads and cleans a page, the graphics card already finds the text on the next one.
- Studio keeps the text areas found on the last 120 pages instead of 6, so working through a chapter a second time does not detect them again.
- Pages that are closed or processed again release their memory. Before, their pictures stayed in memory until the app was closed.
- The automatic draft is saved while a chapter is processed, and can hold 384 MB instead of 120. When it cannot be saved, Studio says so and asks you to save the project. Before, it said nothing.
- When the graphics driver restarts or another program takes the memory of the card, Lilyzono opens its models again. Before, every page failed until the app was restarted.
- A model download that breaks off goes on from where it stopped, also after the app was closed, and one on a silent connection is started again after 30 seconds. After a failure the app tries again by itself, at most once a minute. Before, one lost connection left it without its models until it was restarted.
- Dialogue printed on the picture without a balloon stays readable when the translation is longer than 24 words. A line of 33 words over a column of 46 × 370 pixels is lettered at 16 pixels instead of 8.
- **Export OCR Project (.lzp)** takes the pages as they are in Studio, with your corrections, and scans only those that have not been scanned. Pages without original text that hold your own work are left out, and Studio says how many. Before, it scanned all of them again, and one page that failed left you without a file.
- **Batch** shows which page of a chapter failed and why, and a skipped chapter keeps its finished pages for the export. Before, they were discarded.
- **Detect & OCR**, **Clean text** and **Translate** wait until Studio's service worker is running, and register it again when a reload lost it. Before, they then stopped at 52% or with “Could not start Layout HighRes” until the app was restarted.
- Finding the text of a page takes 3.3 seconds instead of 4.1 and 4.0 GB of graphics memory instead of 6.3 on an i7-13650HX with an RTX 4060 Laptop, and 17 seconds instead of 22 on the processor alone. The result differs in the last digits, as between two graphics cards: 43 of the 50 pages came out the same, and most others differ in a few pixels.

## [v0.10.1](https://github.com/lilyzono-world/lilyzono/tree/v0.10.1) — ChatGPT and speech without a download

- **ChatGPT needs no download any more.** **Continue with ChatGPT** opens OpenAI's page in your browser, and that is all. The app talks to OpenAI itself, through its [Sign in with ChatGPT](https://developers.openai.com/siwc/token-sharing-open-source), instead of the Codex component of 172 MB (420 MB installed). Since npm changed its certificate on 20 December 2026 that component could not be downloaded at all. You have to sign in once more. The folders `codex-…` and `chatgpt-profile` in `%LOCALAPPDATA%\Lilyzono\agent` are no longer used and can be deleted.
- **ChatGPT translates pages.** It is one of the translators now, for Studio, **Batch**, **Companion** and lines translated again, on your ChatGPT plan and without an API key. Until now the Agent chat refused to translate while Google Translate was chosen, and LilyDive had Google do it. Signing in to ChatGPT chooses it, whichever translator was chosen before, and keeps the language you translate into. LilyDive does not ask for **Allow** before translating with it.
- **Speech recognition is part of the app.** LilyDive listens as soon as it is on, without a download of 567 MB (252 MB without a graphics card) and without a connection. It uses two small models, for Vietnamese and English, on the processor instead of Whisper on the graphics card, and tells the two languages apart by itself. On an i7-13650HX a short command takes about 0.1 seconds instead of 0.31 to 0.45. Of 80 recordings of people reading Vietnamese it got 8.7% of the words wrong; on 30 of them it made about as many mistakes as the large Whisper model did (10.6% and 9.3%). In English it mishears more than Whisper did: 10.2% instead of 3.7% on 30 recordings. The ZIP grows from 47 to about 126 MB. The folder `%LOCALAPPDATA%\Lilyzono\engine\models\speech` of earlier versions is no longer used and can be deleted.
- Translating, scanning or removing text keeps the boxes you put on a page yourself. Before, a new scan dropped every box it did not find, with the text in it. Where the scan finds the same text, its box is used.
- When Windows refuses the microphone, the message field of LilyDive keeps the cursor.
- A first ChatGPT sign-in, and one with another account, starts with OpenAI's list of accounts. Before, OpenAI took the account the browser had used last, which could be a work or school account that does not allow Lilyzono.
- When OpenAI refuses the code of a first ChatGPT sign-in after you agreed, the same browser tab leads to one more sign-in, as OpenAI's documentation says to. If that is refused as well, the app says so, that the Free plan is often the reason, and lets you choose another account the next time. Before, it said only that the request could not be completed.
- While you sign in to ChatGPT, the app says what to do when OpenAI's page refuses, as it can for work and school accounts. OpenAI does not tell the app about such a refusal, so before, it waited five minutes and then said only that the time was up.
- **Usage** for ChatGPT leads to the page of ChatGPT that shows how much of your plan is used and holds a limit for Lilyzono, instead of two bars in the app. OpenAI does not let apps read that percentage, and the tab says so.
- Asked to translate, the Agent chat has ChatGPT do it when ChatGPT is what you are talking to, also when another translator was chosen, and says which one it was. When it fails, the chat shows Studio's own reason instead of a general message.
- Studio says so when it translated pages on which it could read no dialogue, and when it left pages alone because they were translated before. The Agent chat used to say in both cases that the pages had been translated.
- LilyDive no longer translates a page again and then stops with “repeated a step without any change” when the new translation reads the same as the old one.
- The Agent chat works on the pages you name: this page, all pages or one by its number, and otherwise on those chosen by **This page** and **All pages**. Before, "translate this page" went through every open page and left out the ones that already had text, often the very page on screen.
- LilyDive does requests that name the translator, such as "translate this page with ChatGPT", at once and without an AI model.
- The Agent's **Chat** tab has a button to sign in or connect. Before, it only said that nothing was connected.
- A page translated or scanned right after the app opens uses the app's own models. Before, when they were not loaded yet, Studio downloaded a second copy of the detection model (175 MB) and ran it in the page. The page no longer waits for the model that removes text either: scanning the 1411 × 2000 sample page right after the start took 5.1 seconds instead of 12.3 on an i7-13650HX with an RTX 4060 Laptop, with the same result.
- Slow connections can finish the model downloads. The model that reads Japanese (117 MB) had 90 seconds and the detection model 120, after which the download started again from the beginning, so on a connection of about 1 MB/s or less the first page never came. Now a download ends only when nothing has arrived for 30 seconds.
- Studio shows how much of a model has been downloaded, for example "Downloading the model, only the first time: 40/117 MB". Before, it stood at "Thinking 52%" until the download was over.
- When the graphics card is slow, Studio says so while it scans a page. With another program holding 5.5 of the 8 GB of an RTX 4060, a page of 1411 × 2000 took 67 seconds, and Studio showed only "Thinking 10%".
- The sample comic has Japanese dialogue in its balloons, so that it can be scanned and translated like any other page, and no Vietnamese text in the drawings ([#84](https://github.com/lilyzono-world/lilyzono/issues/84)).
- **Translate to** follows the language of the interface until you pick another one. On a computer with English Windows, switching a new Lilyzono to Vietnamese used to leave the translation in English.
- The page list no longer says **Typeset** for a page that was only opened for editing and has no text on it, such as three of the four sample pages.
- Opening the sample in Vietnamese no longer changes the translator to JVR, which is a download of several GB.
- The app downloads its updates with the certificates Windows trusts instead of a list of its own.

## [v0.10.0](https://github.com/lilyzono-world/lilyzono/tree/v0.10.0) — LilyDive, Agent and six more languages

- Added **LilyDive**, which works in Studio for you. Press **LilyDive** in the top bar, then type or say what you want. Requests that name what is in Studio, such as “mở lớp rồi dịch trang 2” or “switch to Google Translate and translate page 2 into French”, are done at once on this computer, without a model and also when typed without Vietnamese tone marks. For the rest, the model chosen in the Agent tab presses buttons, fills in fields and checks the result of each step, for up to 40 steps a request. LilyDive then waits for the next request. A flower at the top of the window shows that it is on, with what it hears or does and a stop button right below. Click the flower to open or fold the message field, and drag it to move it. A click, scroll or key press takes over at once, and LilyDive goes on 5 seconds after your last input unless you pressed **Pause**. Esc breaks off the request, and a second Esc closes LilyDive. Removing pages, exporting, translating with Google or an API key, and any other button not known to be harmless wait for a click on **Allow**. The model gets the names of the buttons and the text in the fields on screen, including the dialogue, but no images and no API keys. LilyDive works only inside Studio, not in other programs. It opens without a connected model, and says so when a request needs one; you can connect it while LilyDive is open.
- LilyDive takes spoken requests in Vietnamese or English. The microphone turns on with it, shown by a red dot under the flower, until you press **Turn microphone off** or close LilyDive. Speak to make a request, add something or change direction, or say “stop”, “pause” or “go on”. While paused, only “go on” and “stop” count. Allowing a step still takes a mouse or keyboard press on **Allow**; saying yes does not count. Speech recognition is an optional download: 567 MB on a computer with a graphics card the app can use, or 252 MB for a smaller and less accurate model without one. Sound is processed on this computer, is not saved and is not sent anywhere. The connected model gets the recognized words as text. On an i7-13650HX with an RTX 4060 Laptop a short command is recognized in 0.31 to 0.45 seconds.
- **Auto** in LilyDive, off by default, exports, translates over the network and edits pages without asking each time. Press it beside the message field or at a question. It still asks before removing pages, deleting or replacing saved data, large downloads and choosing files.
- The new **Agent** tab in Studio chats with a model of your choice and does supported actions on the open pages. Connect ChatGPT, Ollama or LM Studio, or use Claude Code or Gemini CLI if they are set up on this computer, then choose a model from the list. With ChatGPT, **Usage** shows the 5-hour and weekly limits when they are reported. Downloads show their progress, sign-ins and downloads can be cancelled, and Agent remembers the provider and model.
- Studio no longer loses the app's own engine for the rest of a session when the models take more than 3 seconds to load or download at the start. The engine did not answer Studio until they were loaded, and Studio then went on without it.
- **API key** translation works with Claude again. All three Claude models Studio offered had been shut down, and newer ones refused the request because of a setting it always sent. Studio now offers Claude Sonnet 5.6, Haiku 5.5 and Opus 5.6, and says so when Claude declines a page or stops early.
- The model lists for Gemini, OpenAI, OpenRouter, DeepSeek and Groq contain only models still offered on 21 December 2026. A saved model that was shut down, or shuts down by January 2027 (GPT-4o and GPT-4.1), is replaced by its successor when Studio opens, so check the model name in **API key** settings if you chose one yourself.
- On its first start Studio uses the system's language: Vietnamese when Vietnamese is among the system's languages, English otherwise. Anyone who used Studio before keeps the language they had, and **Language** still changes it.
- With the interface in English, errors, progress lines, tooltips, edit history and the layer names of exported PSD files are in English too. Many of them used to stay in Vietnamese.
- **Translate to** also offers Spanish, Portuguese (Brazil), Indonesian, French, German and Italian with Google Translate, an API key or your own translation file. Dialogue is lettered the way English is: Spanish, Portuguese, French and Italian words can be split at their own syllables, and a French `!` or `?` never starts a line. Models on this computer still translate into Vietnamese or English only.
- Dialogue in English, Spanish, Portuguese, Indonesian, French, German and Italian is lettered larger in balloons with room to spare, most of all when a long word comes early in the line. The line breaks assumed text that fills the balloon from top to bottom; they now also try the width the balloon really has at each line. Vietnamese dialogue aligned left or right gains the same way, and centred Vietnamese stays as it was.
- On a first start in English, **Translate to** is set to English instead of Vietnamese.
- **Open sample page** shows the sample in English when the interface is in English. Its page names, layer names and dialogue used to be Vietnamese for everyone.
- **Names and terms** in the Dialogue tab holds one `original = translation` per line, up to 150. Google Translate, an API key and the models on this computer use the list, for the open pages, for one line translated again and in **Batch**, and **Project quality** points out lines that do not follow it. The list is saved in the LZP project and in the autosaved draft, and can be kept under a series name for the next chapter. A line that cannot be used is named under the list. Lists saved by versions before 0.9.3 can be added by their series name.
- Long webtoon strips are split into pages when you add them, in Studio and in **Batch**. Any image taller than 3,000 px and more than 2.5 times as tall as it is wide is cut in the gaps between panels. Until now the whole strip was shrunk to 3,000 px before it was read, which left an 800 × 20,000 px strip 120 px wide. No pixel is changed, so the pages stacked again are the same strip. Studio says when it found no gap and a cut crosses artwork.
- **Remove text** takes out white words printed on black art as a whole. Open characters such as を or た used to stay on the page, because the black around them was taken for a drawing to keep. A page scanned before the update has to be scanned again.
- Plain dialogue uses the 000 WildWords installed on Windows or added in Studio whatever its name is, for example **000 Wildword** or **000 WildWords TB**. Until now only a font named exactly **000 WildWords2 TB** counted, and with any other version the dialogue was drawn in Shantell Sans or Comic Neue. The font list under a selected box names the font that automatic lettering uses, and says so when this computer has no 000 WildWords.
- Large text outside balloons uses the 000 ObelixPro installed on Windows or added in Studio whatever its name is, for example **000 Obelix Pro**. Until now only **000 ObelixPro TB** counted. Without it this text is drawn in Bangers, a comic font that comes with the app, instead of bold Arial. Small sound effects use Bangers in every language when **MTO augie** is missing; only Vietnamese did so before.
- **Scan**, **Typeset** and a page lettered by hand now follow the language in **Translate to**. They used to read the setting of **Use your own translation** instead, and a page lettered by hand was always Vietnamese, so Vietnamese lines could be lettered with the English font and line breaks, and the other way round.
- **Remove text** no longer leaves a blank square on speed lines behind a large sound effect. The step that continues dot patterns took white paper with a few thin lines for a pattern. A page cleaned before the update has to be cleaned again.
- The page list says what has been done to a page: text found, cleaned or typeset. Until now a page that had only been scanned already read **Typeset**.
- **JVR 9 Quality** is now the JVR version Studio selects first, instead of JVR 7 Lite. It downloads 6.7 GB instead of 4.2 GB and needs 12 GB of RAM instead of 8. A version you chose yourself stays selected, and so does JVR 7 Lite if it is the one already installed.
- **JVR 9 Quality** is given the nearest lines of the pages already translated, so names and forms of address carry over from page to page. Until now it translated every page on its own.
- **JVR 7** works out who speaks to whom before it writes, within a limit of 768 tokens, the way JVR 9 Quality already did. A page takes longer than before.
- **JVR 7 Lite** no longer reasons at length before a page. It sums up the scene and names the speaker of every balloon instead, which took 3,998 tokens instead of 25,609 on 32 test pages, with translations of about the same quality.
- Prompts for a translation into English no longer carry Vietnamese notes about the characters and the numbered boxes.
- **Companion** has a fast flat-fill preview and an optional background restoration mode. It reuses matching views and lines within a session, sends a shorter text-only translation request, and retries only missing or invalid lines. Right-click the character for timings and reported token counts.
- **Scan chapter** captures the selected area of another window without calling a translator. Scroll automatically or manually, or turn pages by hand. Studio can review cuts, split and join pages, and translate the newly imported pages only if requested.
- The bar with font, size and colour no longer covers the corners of the selected box. It goes under the box, above it, or beside it where there is room, and is a single row that scrolls in a window less than 560 px tall. ([#78](https://github.com/lilyzono-world/lilyzono/issues/78))
- **Remove text** redraws the speed lines, focus lines and panel frames behind a sound effect as straight strokes with clean edges that end in a point. They used to come out grey, stepped or broken off.
- **Remove text** covers only the strokes of words on art and their white rim, instead of a wide band around them, so more of the drawing stays exactly as it was. On the sample page 24% fewer pixels are redrawn, and the arc of the sword slash behind the sound effect stays as drawn. A title printed in colour on a grey picture is still covered as a whole. A short word that trails off in dots, such as `お……`, is followed the same way; the hair or shelf line behind it used to be redrawn bent. A page scanned before the update has to be scanned again.
- **Scan** finds small handwritten notes beside a balloon or over its outline, such as えっ or てへっ, that it used to miss or take for part of the dialogue next to them. A page scanned before the update has to be scanned again. ([#56](https://github.com/lilyzono-world/lilyzono/issues/56))
- **Remove text** draws the balloon outline again where a handwritten note was written over it, along the curve of the balloon and as wide as the line on both sides, for breaks of up to 110 px. The dots or speed lines around the balloon are no longer painted white there. A page scanned before the update has to be scanned again. ([#55](https://github.com/lilyzono-world/lilyzono/issues/55))
- **Remove text** paints text outside balloons that stands on plain paper with that paper. A balloon outline, a panel frame or a line of the drawing that passes such text, or a label beside it, stays exactly as drawn. The model that redraws art used to redraw them too, and could break a line or draw a label on across the margin.
- **Remove text** no longer leaves the outer stroke of a letter behind where the detector drew the box of a line too narrow.
- **Scan** no longer reads a drawn-out sound such as じー… as a line of up to 190 `ー`. It stops when the same characters keep coming back, which also saves the time it took to write them.
- **Fullscreen** fills the window with the page again. In a window wider than 760 px it kept the columns of the side panels, which left the page about 30 px wide.
- **Compare** works on a zoomed page: the divider and its handle stay in view while you scroll, and it moves by mouse, by touch and with the arrow keys. Escape, an edit or another page ends it. Before, the handle could be scrolled out of reach, and only the handle could be dragged. The original and the result of a page can be saved as one PNG at full size, side by side or split at the divider. Holding `O` shows the original until you let go; a tap still switches to it and back.
- **Remove text** spends less time around the model that redraws art: 1.4 to 1.9 seconds on a page with sound effects where it took 5.3 (1200 × 1700 px, 4-core Xeon at 2.1 GHz, Chromium). The model itself takes as long as before, and the cleaned page is the same.
- In a window up to 900 px wide the buttons above the page stay in two rows, and **Translate & Typeset** no longer covers the **Layers** tab.
- **Find and replace** in the Dialogue tab, or Ctrl+F, searches the translations of all open pages, the original text, or both. Every match is listed with its page and line. Click one to go to it, replace it alone, or replace all of them; one undo takes a replacement back on every page, except on pages edited since then. **Match case** and **Whole word** know Vietnamese letters, and a word is found whether its marks are composed or decomposed. It takes the place of the two fields under **Tools**, which replaced without showing the matches and had to be undone page by page.
- **Past lines** in the Dialogue tab keeps the translated lines of a series on this computer. When a later chapter has a line with exactly the same original, the earlier translation is offered, to use for one line or for all of them; no line changes by itself. Up to 5,000 lines are kept for each of up to 50 series. One earlier translation, or everything kept for a series, can be deleted there.

## [v0.9.9](https://github.com/lilyzono-world/lilyzono/tree/v0.9.9) — Reliable Studio exports

- Dragging a dialogue box corner resizes its text with the box. Hold Shift to keep the box's original aspect ratio.

- Studio lists fonts already installed on Windows alongside its built-in and imported fonts. Projects save the family name, not the font file, so the same font must be installed on another computer to reproduce the layout.

- Studio exports and autosaves all edited pages in order, including projects that mix automatic processing and manual edits. Export commands are disabled while Studio is busy, empty text exports show a message, and the progress bar no longer reaches 100% while the file is still being prepared.
- Exporting or saving from **File** (PNG ZIP, PSD ZIP, PDF, LZP project, text) or the layer editor in the Windows desktop app now opens WebView2's download dialog with progress and **Open file** / **Show in folder** actions instead of saving silently in the background. Studio also shows export progress in the status bar while packing pages.
- Gemini now has 180 seconds by default to translate a page or a sample line during the connection check. Your own timeout still takes precedence. The check no longer reports success for an empty or incomplete answer, and Studio explains when Gemini blocks or cuts off a reply.
- **Remove text** can now join short gaps in a balloon outline where a white-edged note crosses it.
- **Scan** picks up more small handwritten marks and white lettering on coloured labels. **Remove text** can now follow a sound effect through its last long stroke and dots.
- **Remove text** leaves miniature dialogue alone when the repair margin could cover its entire balloon, even if the detector missed the balloon. Its text box stays editable.

## [v0.9.8](https://github.com/lilyzono-world/lilyzono/tree/v0.9.8) — A companion on the screen that translates as you scroll

- **Translate window** is now called **Companion** and is done by the app itself, without a browser sharing dialog. The button in Studio calls a small character onto the screen, in front of all windows. Choose the comic's window from its list, mark part of it if you like, and press **Start translating**; Studio can stay minimized from then on. The translation is laid right over the comic's window. It goes away when you scroll, and the new place is translated about a third of a second after you stop. Scrolling and clicking still reach the comic.
- The companion shows whether it is reading, translating, done or in trouble. Click it to pause or go on, drag it out of the way, and right-click it to see the original, change the area or the window, or go back to Studio.
- The companion uses the translator chosen in Studio: Google Translate, an API key or a model on this computer. Google and the API get the text read from the window, never its picture.
- With **All** selected, Studio skips pages already finished for the chosen step: translate, scan, remove text or typeset. Leave **All** off to run the step again on the current page.
- When Google Translate cannot be reached or refuses requests because it got too many, the message now says so instead of "Failed to fetch".
- **Remove text** no longer erases four kinds of drawn marks it took for text: the circles that trail from a thought balloon, strain lines beside a word, a broken line running along a tall sound effect, and a small piece of a drawing on clean paper. The rules added for this in v0.9.7 did not recognise them on real pages.
- **Remove text** now repairs only the letters and their white edge where a drawing touches them, instead of a wider patch. Stairs, hatching and frame lines beside a caption stay as drawn, and so does the outline of most small balloons that are hardly larger than their words.

## [v0.9.7](https://github.com/lilyzono-world/lilyzono/tree/v0.9.7) — Translate another window, cleaner coloured titles

- Translate window: choose another application window, drag over the comic and use **Auto translate**, **Translate this page** or **Pause**. The translation shows in the Studio and is not saved to a project. It uses the translator, languages and cleanup chosen in Settings, and only models on this computer. This is its first version: choosing a window and translating it has not been tried from start to finish in the packaged app yet.
- The app no longer sends usage statistics to Google Analytics. Until now, opening the Studio contacted Google and reported that it was opened, which buttons and features were used, how many pages were processed, the languages, the translator and the export format. Pictures, text and API keys were not part of these reports. The app's content policy no longer allows Google's script either. **v0.9.6 and earlier keep sending them until you update.**
- The library, the chapter reader and the chapter scanner (tab capture, screenshots and screen recordings) are removed. The app is now the Studio alone: it opens there, and the logo leads back to it. **Chapters saved in the library can no longer be opened in the app**, and neither can its reading progress, notes or backup codes. Keep the previous version if you still need them. The picture and archive files on your computer and saved LZP projects are not touched.
- **Remove text** takes away coloured titles with their white edge and a coloured badge as a whole, without leaving coloured pieces, and keeps the pattern behind a coloured heading instead of painting a blank strip.
- A translation typed by hand into a black balloon is now white with a black outline, as an automatic translation already was. Before, it was black on black. A colour you picked is kept.
- Sound effects and text on artwork are no longer sometimes left on a page. When the cleanup's working memory grew just as it was checking what it had read, that check failed and the rest of such text on the page was skipped.
- Studio now marks Japanese sound effects that read like sentences so you can check them against the page before translating.
- API translation now waits up to 10 minutes for a local model, 3 minutes for a custom remote server and 90 seconds for a built-in provider, instead of 45 seconds. Set a different timeout (30–1800 seconds) in API settings, then resume without translating completed pages again. Local OCR requests are sent in groups of at most 16 regions.
- New rules for **Remove text** are meant to spare the circles of thought balloons, strain lines and lines beside sound effects, to take a short ellipsis along with its effect, and to join thin straight lines across a repair. They work on drawn test pictures, but changed nothing on the 27 manga pages we tried, so such marks can still be erased or left.
- **Read** in the Studio is unchanged: it shows the open pages full screen on black.
- Fonts are added from **File → Add fonts**.
- Two API key options that only the chapter reader's settings could change are removed. The page picture is now always sent along with the text to a model that can read pictures, **also if you had turned that off**; text-only models such as DeepSeek still get the text alone. The extra request that read the whole chapter first to list its characters is gone; names and forms of address are still carried over from earlier pages.

## [v0.9.6](https://github.com/lilyzono-world/lilyzono/tree/v0.9.6) — Glasses and black backgrounds are kept

- Solid black behind outlined text stays black also where only a small gap of it shows between the letters. In v0.9.5 such a place could still be repaired with a grey patch. Pages the library cleaned with an older version are cleaned again.
- A pair of glasses or another thick line in the drawing is no longer taken for a faint sound effect and erased. A faint effect is now used only to complete one the detector is sure of.

## [v0.9.5](https://github.com/lilyzono-world/lilyzono/tree/v0.9.5) — Cleaner repairs and better placed text

- Text in a small balloon is painted over with the balloon's own paper. Before, the repair model redrew the whole area and could leave dots and specks where the letters were. It now only repairs a line that the letters touch.
- When the graphics card stops responding while a page is scanned, the app tries again another way. Before, it could take the failed scan for a page without text, remember that, and leave the page uncleaned every time.
- A sound effect or note on a speckled or dotted background no longer leaves a dark smudge with rays when it is removed. Where filling in from the edges goes darker or lighter than anything around the text, the repair model redraws the spot instead.
- The white outline printed around text on a picture is removed with the text. Before, it was left behind and copied into the repaired background as white patches. Pages cleaned by an older version are cleaned again.
- Repaired artwork takes the ink colour and tone of the page around it. Before, the repair was drawn in neutral grey and pure black, which showed as faint marks on a screen tone and as a shaded patch on solid black. Black background that shows between outlined letters is left in place, so the repair no longer draws a lighter shape over it, and a background that fades from black to white keeps its fade.
- Thoughts and asides printed straight on the picture stay beside the original text at its size, instead of growing over a face. This also holds when the Japanese text has not been read: the size of the characters is then measured in the picture. They get a white outline, so they can be read on dark artwork; an outline or colour chosen by hand is kept.
- In a balloon joined to another, each line is lettered in the middle of its own lobe, away from the neck and the tail. Before, the lines were centred on a rectangle around the Japanese text and could sit across the join or on the spikes of a shout. Balloons drawn with strokes that do not touch, and balloons cut by the edge of the page, are followed the same way.
- A text box moves with the first press and drag on it; before, the first press only opened the editor. Where boxes overlap, the selected one is taken, otherwise the smallest. The pointer shows a move cursor over a box.
- The text style bar sits right under the selected box, or above it when there is no room below, follows it when the page is scrolled or zoomed, and is hidden while a box is dragged.
- Moving a balloon's text box keeps the size and line breaks of its text. Before, a box dragged partly out of the balloon had its text refitted to the part still inside, which could make it tiny. A box that was also resized is not shrunk by the edge either.
- After Remove text, the cleaned pages are shown without lettering. Before, a translation already on the page was drawn over the cleaned picture.
- Choose Tiếng Việt or English from the Language menu beside Quick guide in the Windows editor. The app remembers the interface language separately from the translation language. Keyboard shortcuts are still available under Help or by pressing `?`.
- Dragging the page's own picture over the canvas no longer adds it as a new page, and the page list keeps the open page highlighted after a command has run.
- The guide is practiced in Studio itself instead of on a drawing of it. It adds a practice page, rings the button for each of seven steps (detect, clean, type, typeset, move a box, save, read) and moves on when the step is done. Open pages are kept, and a waiting draft is asked about first. The separate lessons on opening files and on the library are gone.
- The note under the text removal mode in Settings says the app works without an NVIDIA card, that the card only adds speed and not quality, and gives measured times. The browser version keeps its own note about choosing the GPU for Chrome or Edge. Both are now translated to English.

## [v0.9.4](https://github.com/lilyzono-world/lilyzono/tree/v0.9.4) — Captions at their printed size

- Large text printed outside balloons, such as skill names, is lettered at the size of the original characters and centred on them. Before, it was squeezed into the width of the Japanese column. Lines may reach past the column but stay inside the panel and off other text. Several such texts in one panel share the size of the smallest.
- Moving such a text box keeps its font and size.

## [v0.9.3](https://github.com/lilyzono-world/lilyzono/tree/v0.9.3) — Two-tab Settings and full-screen reading

- Read, pressed in Studio, shows the page alone on black instead of opening the library: the panels and tools are hidden, and the file name, page number and page buttons are in the middle of the header. Edit or Esc goes back. The library is opened from the logo or File → Library.
- Settings has two tabs. API Key holds the provider, the key with three setup steps, the connection test, the model and the languages; choosing JVR, an on-device model or your own translation in the header shows that setup there instead. Text removal holds the sound effect, reading direction and cleanup choices.
- Removed from Studio settings: the names and terms field, saved glossaries, the pronoun table and genre rules, and the font section. Studio no longer sends names and terms to the translator. The library keeps its glossary field, and fonts are added from the chapter reader's options. The two options for sending page images and reading a whole chapter's context are in the library's API settings and keep the saved choice.
- Project quality check moved from Settings to the Dialogue tab.
- Muse Glimmer 1.5 30B can be chosen as a translation model with an OpenRouter key.
- The license is now Apache 2.0 instead of MIT. Releases up to v0.9.2 stay under MIT; third-party code, models and fonts keep their own licenses.

## [v0.9.2](https://github.com/lilyzono-world/lilyzono/tree/v0.9.2) — Dialogue list and text style bar

- The Dialogue tab is now the list of lines on the page: number, source text and translation, both edited in place. Sound effects are labelled. Text style and page tools are behind one closed row below the list.
- Removed series memory (the form, and the notes it added to translation prompts). Notes saved earlier stay in the app's storage but are no longer read. The guide field and the glossary still reach the translator.
- Text style is edited in a bar over the canvas, next to the selected line: preset, font, size, leading, bold, italic, capitals, colours, outline, direction, alignment and spacing. The less common options open from its last button. Boxes on the canvas show the same numbers as the list.
- Choosing another translation model keeps the lettered page. Before, picking a JVR or on-device model cleared the results.
- The translation model is chosen from the header, with search. The Assistant tab is now Settings and holds provider, API key and the other options; the translation check is shown there.
- Text moves with its box while the box is dragged, instead of jumping there after the drop.
- A box dragged out of its balloon keeps its text. Before, the text was still limited to the old balloon and disappeared.

## [v0.9.1](https://github.com/lilyzono-world/lilyzono/tree/v0.9.1) — Scanned text is kept

- Removing text after a scan keeps the text that was read, its translation and corrected regions. Before, the page was detected again and only empty regions were left; this also happened on a reopened draft. Pages scanned with another reading order, language or sound-effect setting are still detected again.
- Lettering right after a scan keeps the text that was read when nothing is translated yet.

## [v0.9.0](https://github.com/lilyzono-world/lilyzono/tree/v0.9.0) — Studio works offline in the Windows app

- The Windows app opens Studio without an internet connection. Studio is now part of the package (`studio.pack`, 26.5 MB) instead of being loaded from the website at every start, so it changes only when the app is updated.
- Projects, drafts, fonts, settings and downloaded models are kept. AI models still download once, on first use. Google Translate and API keys always need a connection.
- Japanese OCR works without a connection once its model is downloaded. The library asked for one file outside the saved model at every start, so a scan stopped with "Failed to fetch" offline.
- Text removal has two modes, With NVIDIA and Without NVIDIA. Both use HighRes detection and LaMa cleanup; the first runs on the NVIDIA card, the second on the CPU. The light mode with the older detector ("Lilyzono Medium") is gone: saved settings and chapters that chose it now use Without NVIDIA. The default follows the graphics card the browser or app reports, so phones and machines without NVIDIA start in Without NVIDIA.
- The app's engine now runs all of HighRes detection itself and returns finished text areas, balloons and masks, instead of passing about 900 KB of scores per text area to Studio.
- Moved the remaining page-processing and chapter-scan logic from TypeScript to Rust (`crates/pipeline`, `crates/wasm-editor`, `crates/reader-core`, `crates/wasm-reader`): PDF 1.4 JPEG export and unencrypted image-PDF import (FlateDecode via `flate2`/`zlib-rs`, fixing multi-digit indirect reference backtracking and truncated TIFF predictor 2 streams), balloon paper sampling, line continuation and mask sizing, project quality checks, lettering paint geometry, layer bounds, SFX room expansion and mask alpha normalization (shared between Studio and `frontend/core`), LZP project manifest/archive/legacy-region/PSD layer math, and chapter scan capture, video extraction and live-frame trimming. Re-verified against the prior TypeScript across 182,762 cases (plus 65,536 CMYK grid pairs and 3 lone-surrogate checks) with 0 diffs and 279/279 threshold perturbations caught.
- Moved four more rule sets from TypeScript to Rust: assigning the browser's own text detection to regions (`crates/pipeline`), the scan review and saved scan profiles (`crates/reader-core`), series memory and its guide text (`crates/translation-core`), and font names read from imported fonts (`crates/pipeline`). Results match the previous TypeScript on 8,000, 11,200, 9,600 and 2,200 generated cases, plus a sweep of every Unicode code point where text is classified. With the changes above, `koharu-page.wasm` is 2,965,817 bytes (limit 3,120,000) and `reader-core.wasm` is 533,862 bytes (limit 550,000).
- Removed the code of two reader features that were switched off earlier: the public comic catalogue (AniList search, publisher feeds, `/api/official`) and live tab translation. Neither was part of the built site.
- Importing two PDFs at the same time, for example one in Studio and one in the reader, no longer mixes their pages. This affected the website for a few hours after PDF import moved to Rust; no released app had it.
- Release builds no longer contain paths from the computer that built them, and a release is published only after its Git history passes a secret scan.

## [v0.8.0](https://github.com/lilyzono-world/lilyzono/tree/v0.8.0) — Updates install themselves

- Update in the app's update notice now downloads the new version, checks it against the SHA-256 published with the release and installs it next to `Lilyzono.exe`, then offers a restart. Projects, settings and downloaded models are kept. If the app folder is not writable (for example under Program Files) or a step fails, the app keeps the current version and the notice offers the download page. This works from v0.8.0 on; v0.7.x still opens the download page for this update.
- Feedback in the Studio header opens the repository's GitHub Issues and is shown in the app too.
- Vietnamese lettering after HighRes detection uses the whole speech balloon again. The detector labels dialogue 0, but room assignment only opened a balloon for label 1, so every line was fitted into the narrow box of the original vertical Japanese column: one or two words per line at 4 to 10 px on real pages. Text now spreads across the balloon at a readable size.

- A line whose share of a double balloon is too awkward to fill (for example the lower half of the box around an upper-right lobe) is now lettered in its own room instead of being dropped. Before, the original text was erased and the balloon stayed empty.

- Dialogue sizes on a page are more even: a short line in a large balloon can now be at most 10% larger than the page's typical dialogue size, down from 22%. On a reconstruction of chapter 10 page 7 (same boxes, oval balloons) the sizes outside the smallest balloon went from 19–35 px to 19–31 px.

- Vietnamese dialogue falls back to Shantell Sans SemiBold instead of Patrick Hand when WildWords is not installed. Its heavier strokes stay readable on a phone screen; it is wider, so text in narrow balloons is a little smaller. The bundled file is subset to Latin and Vietnamese (207 KB). Patrick Hand stays in the font list, loaded from Google Fonts like Pangolin.

## [v0.7.1](https://github.com/lilyzono-world/lilyzono/tree/v0.7.1) — Faster on machines without a graphics card

- On a machine where no GPU works with the engine, the cleanup settings offer a CPU speed-up pack (about 80 MB). It is used after the app restarts.
- Windows app: machines without a usable GPU can download an OpenVINO pack (ONNX Runtime 1.24.1 with OpenVINO 2025.4.1, 9 files, 79 MB). HighRes then runs on the CPU in 18.8 s instead of 30.9 s on an i7-13650HX. OpenVINO miscomputes the first decoder self-attention when it fuses it, so the engine declares that Softmax as an extra graph output before loading, which keeps the results identical to the CPU reference (IoU 0.9997 to 1.0 on three pages).

## [v0.7.0](https://github.com/lilyzono-world/lilyzono/tree/v0.7.0) — Detection and cleanup run in the app

- The Windows app runs HighRes text detection and LaMa cleanup itself, with ONNX Runtime and DirectML, instead of inside WebView2. On an RTX 4060 laptop detection takes about 4.3 s per page and LaMa about 0.2 s per 512 px window. The web Studio is unchanged and still uses WebGPU or WASM; the app falls back to that path when the engine is unavailable.
- The first time the engine is used, the app downloads about 380 MB of models into `%LOCALAPPDATA%\Lilyzono`. Each file is checked against a pinned SHA-256.
- On a machine with an NVIDIA card, the cleanup settings offer an optional CUDA pack (about 1.5 GB to download, 2.2 GB on disk, from the official ONNX Runtime, CUDA 12.9 and cuDNN 9.10 wheels on PyPI). It is used after the app restarts and brings detection down to about 2.6 s. If CUDA fails, the app notes it and goes back to DirectML.
- The Windows package now includes ONNX Runtime 1.24.4 with DirectML (`onnxruntime.dll`, `DirectML.dll`, licenses in `licenses/`), about 15 MB more.
- Engine details (`crates/engine`): Studio talks to it at `https://lilyzono-engine.localhost`, an address that only exists inside the app. Detection sends the page's RGB bytes, which the engine resizes with the same Rust code as Studio, instead of a 44 MB tensor. DirectML runs HighRes with graph fusion off; CUDA runs with TF32 off and shrinks the GPU arena after each page. LaMa's 5-D DFT MatMuls fail on DirectML, so the engine rewrites them before loading (same output). Requests are logged to `%LOCALAPPDATA%\Lilyzono\engine\engine.log`.
- The 7,300-line frontend test file was split by topic (analytics, cleanup and OCR, Studio, reader, browser models, translation services, library and backup, site pages) with its shared setup in `tests/helpers/frontend-harness.cts`.

## [v0.6.1](https://github.com/lilyzono-world/lilyzono/tree/v0.6.1) — Faster on laptops with two GPUs

- The app asks Windows for the high-performance GPU, so WebGPU detection and cleanup run on the NVIDIA or AMD card instead of the integrated one. On a test laptop, HighRes detection took 7 s on its RTX 4060 and 160 s on its Intel UHD graphics.
- The window title shows the open chapter and page.
- Rust code is formatted with rustfmt and CI checks it. The `psd` and `script-core` crates use the standard `src/` layout, and every package declares the MIT license. Added `.editorconfig`.
- Removed the unused Studio client for the Native backend and the outdated Qt plan in `docs/archive`.
- Text detection (Layout HighRes) runs on the GPU again. Since the switch to GPU mask output it failed on every page and quietly fell back to the CPU, so a page took about 55 s on an RTX 4060; it now takes about 6.6 s from detection to lettering.
- Vietnamese lettering keeps common two-syllable words such as "chiến đấu" on one line when the balloon has room.
- Added `tests/pipeline_benchmark.browser.cts` to time each pipeline stage on a folder of pages, and `tools/ort-bench`, a native ONNX Runtime timer for the layout and LaMa models.

## [v0.6.0](https://github.com/lilyzono-world/lilyzono/tree/v0.6.0) — Studio layout for the app

- Studio opens in a layout made for the app: one toolbar from scanning to typesetting, a clear This page / All pages switch and the Ctrl+Enter shortcut on the main button.
- Rendered, clean, original, compare and mask views are always one click away, and each tool shows its shortcut key.
- Progress and errors appear as a small card over the page instead of pushing it down. The web Studio in a browser is unchanged.
- The web Studio, server, native backend and engine moved here from `lilyzono-web`, replacing the hand-copied engine subset. The engine API now lives in `frontend/core/` and builds on the same modules as the Studio. Core fixes kept: lettering presets accept RGB arrays, the LaMa worker only loads the pinned model.
- Website sources moved to `site/`; builds go to `dist/` and are no longer committed. Pushes to `main` deploy the website to Cloudflare Pages. Download packages are served from GitHub Releases.
- Removed Lilyzono for Photoshop: the plug-in, its local bridge (`lilyzono-web photoshop`, port 16343), `package-photoshop`, the download link and "Send to Photoshop". PSD import and export in the Studio are unchanged.
- Removed unused code: the withdrawn Accelerator build helper, the Vercel sandbox backend, `render.yaml` and a duplicate Python dev server. Tests use snake_case names; helpers and fixtures live in `tests/helpers` and `tests/fixtures`. Brand artwork moved to `docs/brand`.
- Tests, test helpers and the benchmark script are TypeScript (`.cts`, run directly by Node 22.18+), and the engine demo is `demo/demo.ts`, type-checked against `frontend/core`. The repository no longer contains hand-written JavaScript.
- Lilyzono Native is no longer a separate download: the web Studio needs nothing installed, and Native is moving into the Windows app as an optional component. Removed the `native.html` page and its download links; old links redirect to the home page.
- Developer docs moved to `docs/`; new English README, contributing guide, notices and engine guide.

## [v0.5.0](https://github.com/lilyzono-world/lilyzono/tree/v0.5.0) — Smoother desktop app

- A start-up screen is shown while Studio loads, so the window no longer opens blank. It says when you are offline and keeps retrying.
- Update notices: the app checks GitHub Releases at start and every six hours, then shows what's new with Download, Later and Skip this version. It never downloads or installs anything by itself.
- The window reopens at its last size, position and maximized state, and never off-screen after a monitor is unplugged.
- Project health files: issue and pull request templates, security policy, code of conduct and monthly Dependabot updates. `package.json` now reports the same version as the desktop release.

## [v0.4.0](https://github.com/lilyzono-world/lilyzono/tree/v0.4.0) — Lilyzono Desktop

- Windows x64 application written in Rust, using WebView2 to open the live Studio with a dedicated user profile. The Studio UI and model downloads require network access.
- Windows builds, tests and GitHub Releases for version tags, including a SHA-256 checksum. The accompanying Studio update was deployed at revision `3e81183`; the hosted UI can change independently.

## [v0.3.0](https://github.com/lilyzono-world/lilyzono/tree/v0.3.0) — Display lettering

- Detect large freestanding effects and titles independently of the dialogue preset. Prefer 000 ObelixPro TB and scale the white outline to the final size. Preserve explicit edits and balloon dialogue.

## [v0.2.0](https://github.com/lilyzono-world/lilyzono/tree/v0.2.0) — Canvas typesetting

- Studio glyph painting, local font loading, Vietnamese balloon fitting, PNG export, synthetic sample page and bilingual usage guides.

## [v0.1.0](https://github.com/lilyzono-world/lilyzono/tree/v0.1.0) — Open-source core

- Browser-based HighRes detection, mask inspection, WebGPU/CPU restoration and Rust/WASM layout.

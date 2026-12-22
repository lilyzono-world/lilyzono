# Source and third-party notices

Lilyzono. Copyright 2026 Lilyzono contributors.

The Apache License 2.0 ([LICENSE](LICENSE)) applies to the original Lilyzono contributions in this repository. Releases up to v0.9.2 were published under the MIT license and stay under it. The license does not cover third-party code, model weights, training data, user files, fonts or trademarks. License texts shipped with Studio are in [site/licenses](site/licenses/) and listed on its [software licenses page](site/software-licenses.html).

## Code

- HighRes postprocessing, PSD text encoding and portions of the layout and cleanup pipeline are adapted from or depend on [Koharu](https://github.com/koharu-rs/koharu/tree/3fb220a6c3e265e765d95dfd14d155b0a2f23779) by Mayo Takanashi and contributors ([MIT notice](site/licenses/koharu-mit.txt), [crates/psd notice](crates/psd/LICENSE-KOHARU)). See also the [Leptonica notices](site/licenses/leptonica.txt) for image-processing routines.
- Browser inference uses [ONNX Runtime Web](https://github.com/microsoft/onnxruntime) ([MIT](site/licenses/ort.txt)); on-device translation uses [wllama](https://github.com/ngxson/wllama) / llama.cpp (MIT) and [Bergamot](https://github.com/browsermt/bergamot-translator) ([MPL-2.0](site/assets/bergamot/LICENSE)). Hashing uses [hash-wasm](site/licenses/hash-wasm.txt). PSD parsing is informed by [PhotoCraft](site/licenses/photocraft.txt).
- Reading aloud (`crates/engine/src/speech/say.rs`) follows the Python example of [Supertonic](https://github.com/supertone-inc/supertonic/tree/1e9799e964ea4c0dad7cde993b65c3c813a7b373) by Supertone Inc. ([MIT](site/licenses/supertonic.txt)). The input of the speech recognition model (`crates/engine/src/speech/mel.rs`) follows `WhisperFeatureExtractor` in [Transformers](https://github.com/huggingface/transformers) by Hugging Face (Apache-2.0).
- Line breaking in English, Spanish, Portuguese, French and Italian uses [Hypher](https://github.com/typst/hypher) ([code and pattern notices](site/licenses/hypher.txt); [LGPL text](site/licenses/lgpl-3.0.txt)). Review applicable dependency terms, including hyphenation data, when distributing compiled builds.
- Dependency versions and sources are locked in [package-lock.json](package-lock.json) and [Cargo.lock](Cargo.lock).
- The Windows app uses [Tao](https://github.com/tauri-apps/tao) (Apache-2.0), [Wry](https://github.com/tauri-apps/wry) (MIT or Apache-2.0) and [webview2-com](licenses/webview2-rs.txt). Microsoft Edge WebView2 and its loader are subject to [Microsoft's terms](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution).

## Models

Models are downloaded at run time from pinned revisions and are never stored in this repository.

| Used for | Model | License on its model card |
| --- | --- | --- |
| Finding text and balloons | [Koharu Layout HighRes ONNX](https://huggingface.co/erdeneetemp/koharu-layout-highres-onnx/tree/a5818861f184f496c2e45063c9542ffb7abccd37), from the [original model](https://huggingface.co/mayocream/koharu-layout-highres) | Apache-2.0 ([license](site/licenses/koharu-highres-license.txt), [notice](site/licenses/koharu-highres-notice.txt)) |
| Finding text and balloons | [comic-text-and-bubble-detector](https://huggingface.co/ogkalu/comic-text-and-bubble-detector) by ogkalu | Apache-2.0 |
| Balloons, panels and sound effects | [hayai-yolo26l-segmentation](https://huggingface.co/JustANormalTinkerer/hayai-yolo26l-segmentation/tree/b9e00a9d1f95c408f6f42f2d10949f1c524d2345) by JustANormalTinkerer | **AGPL-3.0** |
| Letter shapes for cleanup | [Comic Text Detector ONNX](https://huggingface.co/mayocream/comic-text-detector-onnx/tree/a5d67ec772adef819ef5b0e7aa701fcf4c8bf74a), from [Comic Text Detector](https://github.com/dmMaze/comic-text-detector) by dmMaze | The export says Apache-2.0; the original is **GPL-3.0** ([text](site/licenses/comic-text-detector.txt)) |
| Reading Japanese | [manga-ocr-onnx-q8](https://huggingface.co/kimchireader/manga-ocr-onnx-q8/tree/8e15f1319f1ed70b9560a39f42340dd19ee49f92), from [Manga OCR](https://huggingface.co/kha-white/manga-ocr-base) by Maciej Budyś | Apache-2.0 |
| Reading Japanese in the scene | [Baberu OCR](https://huggingface.co/genshiai-daichi/baberu-ocr/tree/b9868433dbda3ed9ba1357d008599ff4ada873d5) by genshiai-daichi | Apache-2.0 |
| Reading Korean | [PP-OCR, Korean](https://huggingface.co/monkt/paddleocr-onnx/tree/7b02d0a30a07ba2b92ad1ff5a8941ae2c633de65), exported by monkt from [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) | Apache-2.0 |
| Reading Chinese | [PP-OCRv4](https://huggingface.co/deepghs/paddleocr/tree/e7bd63d9c674c96bd4fdab435af0efb383919c18), exported by DeepGHS from [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR) | DeepGHS's [redistribution disclaimer](https://huggingface.co/spaces/deepghs/RDLicence); PaddleOCR is Apache-2.0 |
| Repairing the drawing | [LaMa Manga ONNX](https://huggingface.co/mayocream/lama-manga-onnx/tree/b55497aadbfcb9740e1ed16f008268d71b4f3f79) by Mayo Takanashi | Apache-2.0 |
| Recognizing speech, with a graphics card | [Whisper large-v3-turbo ONNX](https://huggingface.co/onnx-community/whisper-large-v3-turbo/tree/360ebcde2559d60bb474678be3c1de9ef347d01a), exported by onnx-community from the [original model](https://huggingface.co/openai/whisper-large-v3-turbo) by OpenAI | The export names no license; the original is MIT |
| Recognizing speech, without one | [Whisper small ONNX](https://huggingface.co/onnx-community/whisper-small/tree/36050c46d777d46dc4b5f43f6d90574fc38f8732), exported by onnx-community from the [original model](https://huggingface.co/openai/whisper-small) by OpenAI | The export names no license; the original is Apache-2.0 |
| Telling speech from silence | [Silero VAD ONNX](https://huggingface.co/onnx-community/silero-vad/tree/e71cae966052b992a7eca6b17738916ce0eca4ec), exported by onnx-community from [Silero VAD](https://github.com/snakers4/silero-vad) | MIT |
| Reading aloud | [Supertonic 3](https://huggingface.co/Supertone/supertonic-3/tree/3cadd1ee6394adea1bd021217a0e650ede09a323) by Supertone | **OpenRAIL-M** ([text](https://huggingface.co/Supertone/supertonic-3/blob/3cadd1ee6394adea1bd021217a0e650ede09a323/LICENSE)). Its Attachment A forbids some uses, among them harming or impersonating others and spreading generated content without saying that a machine made it. These terms also bind the app's users |
| Translating | Index-Translate 9B, Hy-MT3 1.8B, JVR and Bergamot | See [site/model-licenses](site/model-licenses/local-translation-notice.md) |

A license named here is what the model's page states; it was last checked on 21 December 2026, and on 22 December 2026 for the speech models. Consult the model cards and their upstream terms, training data included, before you use the models commercially or pass them on.

## Fonts and assets

Studio bundles Comic Neue ([OFL](site/licenses/comic-neue.txt)) and Shantell Sans SemiBold, subset to Latin and Vietnamese ([OFL](site/licenses/shantell-sans.txt)). The Windows app also carries Bangers, Be Vietnam Pro, Bricolage Grotesque, JetBrains Mono, Lora, Pangolin and Patrick Hand from Google Fonts, subset to Latin and Vietnamese ([OFL](desktop/offline/licenses/)). Other font names identify local typefaces only; no proprietary fonts are distributed and users are responsible for their own font licenses. Test and sample pages are original, code-drawn illustrations. The manga page in the README (`docs/images/example-*.webp`) is shown with permission; it is not under the Apache License 2.0 and may not be reused from here.

The Lilyzono name and icon are the project's brand assets, not a grant of trademark rights. NVIDIA is a trademark of NVIDIA Corporation; this independent project is not sponsored, approved or maintained by NVIDIA.

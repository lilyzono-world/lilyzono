# Local translation and supplemental source OCR

The optional weights are downloaded separately, are unmodified, and are not included in this repository.

The browser uses Bergamot 0.4.9 and the Japanese–English and English–Vietnamese models published by Mozilla under MPL 2.0. The browser checks the uncompressed model sizes and hashes against the Rust catalog. [Bergamot source](https://github.com/browsermt/bergamot-translator/tree/8cc5d0495479c9ec56eafafd6bcd7fb5b929ca98) · [Mozilla registry and model license](https://github.com/mozilla/translations) · [MPL 2.0 text](../assets/bergamot/LICENSE)

* **NLLB-200 distilled 600M** — Meta AI, [original model card](https://huggingface.co/facebook/nllb-200-distilled-600M),
  licensed under [CC BY-NC 4.0](https://creativecommons.org/licenses/by-nc/4.0/).
  The pinned int8 CTranslate2 conversion is distributed by
  [JustFrederik](https://huggingface.co/JustFrederik/nllb-200-distilled-600M-ct2-int8).
  These weights are restricted to noncommercial use under that license. Lilyzono's code license does not replace it.
* **PP-OCRv5 detection and recognition** — PaddlePaddle/PaddleOCR contributors,
  [PaddleOCR](https://github.com/PaddlePaddle/PaddleOCR), Apache License 2.0.
  The unmodified ONNX distributions come from [RapidAI/RapidOCR](https://github.com/RapidAI/RapidOCR)
  via its pinned v3.10.0 static model distribution. The source OCR adapter runs them directly with ONNX Runtime;
  the RapidOCR Python package and its download machinery are not required at runtime.

The optional Rust installer validates the SHA-256 values in `server/src/model_files.json`.
These weights belong to the earlier local desktop workflow. The browser workflow documents its active model downloads in the project README.

# Local translation

The optional weights are downloaded separately, are unmodified except where noted below, and are not included in this repository.

Studio uses Bergamot 0.4.9 and the Japanese–English and English–Vietnamese models published by Mozilla under MPL 2.0. It checks the uncompressed model sizes and hashes against the Rust catalog. [Bergamot source](https://github.com/browsermt/bergamot-translator/tree/8cc5d0495479c9ec56eafafd6bcd7fb5b929ca98) · [Mozilla registry and model license](https://github.com/mozilla/translations) · [MPL 2.0 text](../assets/bergamot/LICENSE)

The larger models come from Hugging Face, from the revisions pinned in the source. Their pages state the Apache License 2.0:

- [Index-Translate 9B](https://huggingface.co/IndexTeam/Index-Translate-9B-GGUF/tree/645939fbab839a656f1bc39975a872bc8ad749f8) by IndexTeam.
- [Hy-MT3 1.8B](https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/tree/02969629feae5b30a9c084179517a5de188f8862) by Tencent ([license](https://huggingface.co/tencent/Hy-MT3-1.8B-GGUF/blob/02969629feae5b30a9c084179517a5de188f8862/LICENSE.txt)).
- [JVR 7, JVR 7 Lite and JVR 9 Quality](https://huggingface.co/surinatheworld/JVR), based on Google's Gemma 4 ([license](https://huggingface.co/surinatheworld/JVR/blob/main/LICENSE), [Gemma 4 license](https://ai.google.dev/gemma/docs/gemma_4_license)). JVR 9 Quality also loads [Gemma 4 12B QAT](https://huggingface.co/unsloth/gemma-4-12B-it-qat-GGUF/tree/980b060c40a8539ac159e0501a3e0f66a6365af3) as exported by Unsloth. In the Windows app JVR 7 is Unsloth's [Gemma 4 26B A4B QAT](https://huggingface.co/unsloth/gemma-4-26B-A4B-it-qat-GGUF/tree/7b92b5b28818151e8669af2e45e88d6086f490dd), changed by the app while it downloads: 96 of the 128 experts in each layer are kept and the other 32 left out.

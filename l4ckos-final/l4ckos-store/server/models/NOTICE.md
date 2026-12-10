# U2NETP model notice

- Model: U2NETP ONNX, the compact U²-Net salient-object model.
- Upstream project: https://github.com/xuebinqin/U-2-Net
- Model source: https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx
- SHA-256: `309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8`
- License: Apache-2.0; see [U-2-Net-LICENSE.txt](./U-2-Net-LICENSE.txt).

The model file is the unchanged U²-Net small model distributed by `rembg`; its SHA-256 matches the Apache-2.0 model artifact documented by the U²-Net project mirror at https://huggingface.co/nfa04/u2netp-onnx.

Inference runs locally in the backend with ONNX Runtime Web's WASM execution provider. Images are not sent to a third-party image-processing service.

"""Modal Serverless vLLM deployment for Mission Control.

Serves ``Qwen/Qwen3-Coder-30B-A3B-Instruct`` via an OpenAI-compatible vLLM
server, tuned for Modal's $30/month free credit (scale-to-zero after 180s idle,
persistent volumes for Hugging Face and vLLM caches to minimize cold starts).

Deployment instructions:
    1. Install and authenticate Modal CLI:
           pip install modal
           modal setup

    2. (Optional) Create a secret to protect the endpoint with a Bearer token:
           modal secret create mission-control-vllm MODAL_VLLM_API_KEY=<your-token>

    3. Deploy:
           modal deploy modal_vllm.py

    4. Copy the printed HTTPS endpoint URL into your `.env`:
           MODAL_VLLM_URL=https://<workspace>--mission-control-vllm-serve.modal.run/v1/chat/completions
           MODAL_VLLM_API_KEY=<your-token>

Environment variables (optional):
    MODAL_GPU:          GPU type for the container (default: "L40S").
    MODAL_VLLM_API_KEY: Bearer API key passed to `vllm serve --api-key`.
"""

from __future__ import annotations

import os
import subprocess

import modal

MODEL_NAME = "Qwen/Qwen3-Coder-30B-A3B-Instruct"
MODEL_REVISION = os.environ.get("MODAL_MODEL_REVISION", "main")
GPU_TYPE = os.environ.get("MODAL_GPU", "L40S")
VLLM_PORT = 8000
SCALEDOWN_WINDOW_SECONDS = 180
MAX_MODEL_LEN = 32768

app = modal.App("mission-control-vllm")

# Persistent caches so weights and compiled kernels survive scale-to-zero.
hf_cache_vol = modal.Volume.from_name("hf-cache", create_if_missing=True)
vllm_cache_vol = modal.Volume.from_name("vllm-cache", create_if_missing=True)

vllm_image = (
    modal.Image.debian_slim(python_version="3.12")
    .pip_install(
        "vllm>=0.8.0",
        "huggingface_hub[hf_transfer]>=0.28.0",
    )
    .env(
        {
            "HF_HUB_ENABLE_HF_TRANSFER": "1",
            "HF_HOME": "/root/.cache/huggingface",
            "VLLM_CACHE_ROOT": "/root/.cache/vllm",
        }
    )
)


@app.function(
    image=vllm_image,
    gpu=GPU_TYPE,
    scaledown_window=SCALEDOWN_WINDOW_SECONDS,
    timeout=10 * 60,
    volumes={
        "/root/.cache/huggingface": hf_cache_vol,
        "/root/.cache/vllm": vllm_cache_vol,
    },
    # Uncomment if you created the Modal secret above:
    # secrets=[modal.Secret.from_name("mission-control-vllm")],
)
@modal.concurrent(max_inputs=16)
@modal.web_server(port=VLLM_PORT, startup_timeout=10 * 60)
def serve() -> None:
    """Launch the OpenAI-compatible vLLM server."""
    cmd = [
        "vllm",
        "serve",
        MODEL_NAME,
        "--revision",
        MODEL_REVISION,
        "--host",
        "0.0.0.0",
        "--port",
        str(VLLM_PORT),
        "--served-model-name",
        MODEL_NAME,
        "--max-model-len",
        str(MAX_MODEL_LEN),
        "--enable-auto-tool-choice",
        "--tool-call-parser",
        "hermes",
    ]

    api_key = os.environ.get("MODAL_VLLM_API_KEY", "").strip()
    if api_key:
        cmd.extend(["--api-key", api_key])

    subprocess.Popen(cmd)

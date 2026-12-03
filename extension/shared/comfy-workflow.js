/**
 * UltraQuota — Pure ComfyUI FastH3 (MiniMax H3 OmniRef / FL2VA) workflow builder & HTTP client.
 * Uses optional_host_permissions (trycloudflare.com / ngrok-free.app / 127.0.0.1 / localhost)
 * requested on demand via chrome.permissions.request() when the user runs ComfyUI jobs.
 */

export const H3_MODELS = Object.freeze({
  omnirefDiffusion: "fasth3_omniref_8step_pruned_int8_convrot.safetensors",
  fl2vaDiffusion: "minimax_h3_fl2va_pruned_int8_convrot.safetensors",
  textEncoder: "qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors",
  videoVaeInt8: "minimax_h3_video_vae_int8_convrot.safetensors",
  videoVaeFp16: "minimax_h3_video_vae_fp16.safetensors",
  audioVae: "minimax_h3_audio_vae_fp32.safetensors",
  fl2vaTurboLora: "minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors",
});

export const FAST_PRESETS = Object.freeze([
  {
    id: "dual_ref_vertical",
    name: "角色 + 场景双参考（9:16 · 5s）",
    mode: "omniref",
    aspectRatio: "9:16 (Vertical)",
    megapixels: 0.4,
    durationSeconds: 5,
    prompt:
      "subject_definitions:\n<Subject 1> is the character in <Picture 1>: keep face, hair, outfit, and proportions faithful.\n<Subject 2> is the setting in <Picture 2>: preserve lighting, architecture, and color palette.\n\ndetailed_description:\n[Shot 1] Medium cinematic tracking shot: <Subject 1> turns toward the camera inside <Subject 2>, natural breathing and subtle cloth motion, warm rim light, shallow depth of field.",
  },
  {
    id: "triple_ref_interaction",
    name: "双角色互动 + 场景三参考（9:16 · 5s）",
    mode: "omniref",
    aspectRatio: "9:16 (Vertical)",
    megapixels: 0.4,
    durationSeconds: 5,
    prompt:
      "subject_definitions:\n<Subject 1> is the first character in <Picture 1>.\n<Subject 2> is the second character in <Picture 2>.\n<Subject 3> is the environment in <Picture 3>.\n\ndetailed_description:\n[Shot 1] Close-to-medium two-shot: <Subject 1> gently interacts with <Subject 2> inside <Subject 3>, soft eye contact and natural ambient motion.",
  },
  {
    id: "fl2va_transition",
    name: "首尾帧平滑转场（8 步 Turbo · 5s）",
    mode: "fl2va",
    aspectRatio: "9:16 (Vertical)",
    megapixels: 0.4,
    durationSeconds: 5,
    prompt:
      "Smooth cinematic camera push-in transitioning seamlessly from the opening frame to the closing frame, consistent golden-hour lighting, gentle parallax depth and natural ambient breeze.",
  },
]);

export function snapFrameLength(seconds, fps = 24) {
  const raw = Math.max(22, Math.round((Number(seconds) || 5) * fps));
  const k = Math.max(1, Math.round((raw - 5) / 17));
  return 17 * k + 5;
}

export function normalizeComfyUrl(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  const url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  return `${url.protocol}//${url.host}`;
}

/**
 * Maps a ComfyUI base URL to the exact optional_host_permissions pattern declared in manifest.json.
 * Rejects arbitrary external domains to uphold strict privacy boundaries.
 */
export function optionalOriginPatternForComfyUrl(raw) {
  const normalized = normalizeComfyUrl(raw);
  if (!normalized) return "";
  const url = new URL(normalized);
  const host = url.hostname.toLowerCase();
  if (url.protocol === "https:" && (host === "trycloudflare.com" || host.endsWith(".trycloudflare.com"))) {
    return "https://*.trycloudflare.com/*";
  }
  if (url.protocol === "https:" && (host === "ngrok-free.app" || host.endsWith(".ngrok-free.app"))) {
    return "https://*.ngrok-free.app/*";
  }
  if (url.protocol === "http:" && host === "127.0.0.1") {
    return "http://127.0.0.1/*";
  }
  if (url.protocol === "http:" && host === "localhost") {
    return "http://localhost/*";
  }
  throw new Error("为保障隐私边界，仅支持 trycloudflare.com / ngrok-free.app 隧道或本机 127.0.0.1 / localhost ComfyUI 地址");
}

function randomSeed() {
  return Math.floor(Math.random() * 2_000_000_000) + 1;
}

export function buildOmniRefWorkflow({
  prompt,
  refImageNames = [],
  durationSeconds = 5,
  aspectRatio = "9:16 (Vertical)",
  megapixels = 0.4,
  seed,
  videoVae = H3_MODELS.videoVaeInt8,
}) {
  const finalSeed = Number.isFinite(Number(seed)) && Number(seed) > 0 ? Math.floor(Number(seed)) : randomSeed();
  const frameLength = snapFrameLength(durationSeconds, 24);
  const refs = refImageNames.filter(Boolean).slice(0, 9);
  const refInputs = {};
  const graph = {
    "132": { class_type: "CLIPLoader", inputs: { clip_name: H3_MODELS.textEncoder, type: "minimax_h3", device: "default" } },
    "133": { class_type: "VAELoader", inputs: { vae_name: videoVae } },
    "134": { class_type: "VAELoader", inputs: { vae_name: H3_MODELS.audioVae } },
    "135": { class_type: "UNETLoader", inputs: { unet_name: H3_MODELS.omnirefDiffusion, weight_dtype: "default" } },
    "137": { class_type: "MiniMaxH3SigmaShift", inputs: { model: ["135", 0], shift: 12, shift_audio: 3 } },
    "138": { class_type: "ModelAttentionBackend", inputs: { model: ["137", 0], attention_backend: "comfy kitchen attention" } },
    "139": { class_type: "BlockSparseAttention", inputs: { model: ["138", 0], algorithm: "vsa", keep_percent: 10 } },
    "140": { class_type: "ImageResolutionFromAspectRatio", inputs: { aspect_ratio: aspectRatio, megapixels: Number(megapixels) || 0.4, multiple_of: 32 } },
    "136": {
      class_type: "MiniMaxH3ReferenceToVideo",
      inputs: {
        clip: ["132", 0],
        vae: ["133", 0],
        audio_vae: ["134", 0],
        prompt: String(prompt || ""),
        width: ["140", 0],
        height: ["140", 1],
        length: frameLength,
        ref_image_size: "match",
      },
    },
    "141": { class_type: "RandomNoise", inputs: { noise_seed: finalSeed } },
    "142": { class_type: "KSamplerSelect", inputs: { sampler_name: "euler" } },
    "143": { class_type: "BasicScheduler", inputs: { model: ["139", 0], scheduler: "simple", steps: 8, denoise: 1 } },
    "144": { class_type: "BasicGuider", inputs: { model: ["139", 0], conditioning: ["136", 0] } },
    "145": {
      class_type: "SamplerCustomAdvanced",
      inputs: {
        noise: ["141", 0],
        guider: ["144", 0],
        sampler: ["142", 0],
        sigmas: ["143", 0],
        latent_image: ["136", 1],
      },
    },
    "146": { class_type: "SplitVideoAudioLatents", inputs: { samples: ["145", 0] } },
    "147": { class_type: "VAEDecode", inputs: { samples: ["146", 0], vae: ["133", 0] } },
    "148": { class_type: "VAEDecodeAudio", inputs: { samples: ["146", 1], audio_vae: ["134", 0] } },
    "149": { class_type: "CreateVideo", inputs: { images: ["147", 0], audio: ["148", 0], fps: 24 } },
    "150": { class_type: "SaveVideo", inputs: { video: ["149", 0], filename_prefix: "video/FastH3_OmniRef", format: "auto", codec: "auto" } },
  };
  refs.forEach((name, idx) => {
    const id = String(200 + idx);
    graph[id] = { class_type: "LoadImage", inputs: { image: name } };
    refInputs[`ref_images.ref_image_${idx}`] = [id, 0];
  });
  Object.assign(graph["136"].inputs, refInputs);
  return { prompt: graph, meta: { seed: finalSeed, frameLength } };
}

export function buildFl2vaWorkflow({
  prompt,
  firstFrameName = "",
  lastFrameName = "",
  durationSeconds = 5,
  aspectRatio = "9:16 (Vertical)",
  megapixels = 0.4,
  seed,
  videoVae = H3_MODELS.videoVaeInt8,
}) {
  const finalSeed = Number.isFinite(Number(seed)) && Number(seed) > 0 ? Math.floor(Number(seed)) : randomSeed();
  const frameLength = snapFrameLength(durationSeconds, 24);
  const graph = {
    "127": { class_type: "CLIPLoader", inputs: { clip_name: H3_MODELS.textEncoder, type: "minimax_h3", device: "default" } },
    "128": { class_type: "VAELoader", inputs: { vae_name: videoVae } },
    "129": { class_type: "VAELoader", inputs: { vae_name: H3_MODELS.audioVae } },
    "130": { class_type: "UNETLoader", inputs: { unet_name: H3_MODELS.fl2vaDiffusion, weight_dtype: "default" } },
    "134": { class_type: "LoraLoaderModelOnly", inputs: { model: ["130", 0], lora_name: H3_MODELS.fl2vaTurboLora, strength_model: 1 } },
    "132": { class_type: "MiniMaxH3SigmaShift", inputs: { model: ["134", 0], shift: 12, shift_audio: 3 } },
    "133": { class_type: "ModelAttentionBackend", inputs: { model: ["132", 0], attention_backend: "comfy kitchen attention" } },
    "135": { class_type: "ImageResolutionFromAspectRatio", inputs: { aspect_ratio: aspectRatio, megapixels: Number(megapixels) || 0.4, multiple_of: 32 } },
    "131": {
      class_type: "MiniMaxH3ImageToVideo",
      inputs: {
        clip: ["127", 0],
        vae: ["128", 0],
        audio_vae: ["129", 0],
        prompt: String(prompt || ""),
        width: ["135", 0],
        height: ["135", 1],
        length: frameLength,
      },
    },
    "136": { class_type: "RandomNoise", inputs: { noise_seed: finalSeed } },
    "137": { class_type: "KSamplerSelect", inputs: { sampler_name: "euler" } },
    "138": { class_type: "BasicScheduler", inputs: { model: ["133", 0], scheduler: "simple", steps: 8, denoise: 1 } },
    "139": { class_type: "BasicGuider", inputs: { model: ["133", 0], conditioning: ["131", 0] } },
    "140": {
      class_type: "SamplerCustomAdvanced",
      inputs: {
        noise: ["136", 0],
        guider: ["139", 0],
        sampler: ["137", 0],
        sigmas: ["138", 0],
        latent_image: ["131", 1],
      },
    },
    "141": { class_type: "SplitVideoAudioLatents", inputs: { samples: ["140", 0] } },
    "142": { class_type: "VAEDecode", inputs: { samples: ["141", 0], vae: ["128", 0] } },
    "143": { class_type: "VAEDecodeAudio", inputs: { samples: ["141", 1], audio_vae: ["129", 0] } },
    "144": { class_type: "CreateVideo", inputs: { images: ["142", 0], audio: ["143", 0], fps: 24 } },
    "145": { class_type: "SaveVideo", inputs: { video: ["144", 0], filename_prefix: "video/MiniMax_H3", format: "auto", codec: "auto" } },
  };
  if (firstFrameName) {
    graph["200"] = { class_type: "LoadImage", inputs: { image: firstFrameName } };
    graph["131"].inputs.first_frame = ["200", 0];
  }
  if (lastFrameName) {
    graph["201"] = { class_type: "LoadImage", inputs: { image: lastFrameName } };
    graph["131"].inputs.last_frame = ["201", 0];
  }
  return { prompt: graph, meta: { seed: finalSeed, frameLength } };
}

export async function checkComfyHealth(rawUrl) {
  const base = normalizeComfyUrl(rawUrl);
  if (!base) throw new Error("请先填写 ComfyUI 隧道地址");
  optionalOriginPatternForComfyUrl(base);
  const [diffResp, vaeResp] = await Promise.all([
    fetch(`${base}/models/diffusion_models`),
    fetch(`${base}/models/vae`),
  ]);
  if (!diffResp.ok) throw new Error(`ComfyUI 连接失败（HTTP ${diffResp.status}）`);
  const diffusionModels = await diffResp.json();
  const vaes = vaeResp.ok ? await vaeResp.json() : [];
  return {
    ok: true,
    comfyUrl: base,
    hasOmniRef: Array.isArray(diffusionModels) && diffusionModels.includes(H3_MODELS.omnirefDiffusion),
    hasFl2va: Array.isArray(diffusionModels) && diffusionModels.includes(H3_MODELS.fl2vaDiffusion),
    preferredVideoVae:
      Array.isArray(vaes) && vaes.includes(H3_MODELS.videoVaeInt8) ? H3_MODELS.videoVaeInt8 : H3_MODELS.videoVaeFp16,
  };
}

export async function uploadBlobToComfy(baseUrl, blob, filename) {
  const base = normalizeComfyUrl(baseUrl);
  optionalOriginPatternForComfyUrl(base);
  const form = new FormData();
  form.append("image", blob, filename || "ref.png");
  form.append("overwrite", "true");
  const resp = await fetch(`${base}/upload/image`, { method: "POST", body: form });
  if (!resp.ok) throw new Error(`上传参考图失败（HTTP ${resp.status}）`);
  const data = await resp.json();
  return data.subfolder ? `${data.subfolder}/${data.name}` : data.name;
}

export async function pollComfyPrompt(baseUrl, promptId) {
  const base = normalizeComfyUrl(baseUrl);
  optionalOriginPatternForComfyUrl(base);
  const [qResp, hResp] = await Promise.all([
    fetch(`${base}/queue`),
    fetch(`${base}/history/${encodeURIComponent(promptId)}`),
  ]);
  if (!qResp.ok) throw new Error(`查询 ComfyUI 队列失败（HTTP ${qResp.status}）`);
  const queue = await qResp.json();
  const history = hResp.ok ? await hResp.json() : {};
  if (history && history[promptId]) {
    const entry = history[promptId];
    const statusStr = entry?.status?.status_str || "success";
    const files = [];
    for (const nodeOut of Object.values(entry.outputs || {})) {
      for (const bucket of ["videos", "gifs", "images"]) {
        for (const item of nodeOut?.[bucket] || []) {
          if (!item?.filename) continue;
          const qs = new URLSearchParams({
            filename: item.filename,
            subfolder: item.subfolder || "",
            type: item.type || "output",
          });
          files.push({
            filename: item.filename,
            subfolder: item.subfolder || "",
            type: bucket === "images" ? "image" : "video",
            url: `${base}/view?${qs.toString()}`,
          });
        }
      }
    }
    return { state: statusStr === "error" ? "error" : "completed", files };
  }
  const running = (queue.queue_running || []).some((row) => row?.[1] === promptId);
  const pendingIdx = (queue.queue_pending || []).findIndex((row) => row?.[1] === promptId);
  return {
    state: running ? "running" : pendingIdx >= 0 ? "queued" : "pending",
    pendingPosition: pendingIdx >= 0 ? pendingIdx + 1 : 0,
  };
}

const path = require("node:path");

const repoRoot = path.resolve(__dirname, "..");

function runner(profile, port, killTimeout) {
  return {
    name: `comfyui-${profile}`,
    cwd: repoRoot,
    script: path.join(__dirname, "start-comfyui-idream.cjs"),
    interpreter: process.execPath,
    exec_mode: "fork",
    instances: 1,
    autorestart: true,
    restart_delay: 5_000,
    kill_timeout: killTimeout,
    env: {
      COMFYUI_PROFILE: profile,
      COMFYUI_PORT: port,
      // INVARIANT: PM2 merges saved env on restart. The image code and Python
      // must come from the same Qwen21 install, even after a legacy override.
      ...(profile === "image" ? {
        COMFYUI_VENV_PYTHON: "/Users/kk/ComfyUI-Installs/idream-image-qwen21/ComfyUI/.venv/bin/python3",
      } : {}),
      // Source stays fixed while the video-only Torch/MPSGraph dependencies
      // and native extension cache are isolated from image and H3 runtimes.
      ...(profile === "video" ? {
        COMFYUI_ROOT: "/Users/kk/ComfyUI-Installs/idream-ltx25-v0342/ComfyUI",
        COMFYUI_VENV_PYTHON: "/Users/kk/ComfyUI-Installs/idream-ltx25-mpsgraph/.venv/bin/python3",
        MPS_SDPA_SKIP_CALIBRATION: "1",
        TORCH_EXTENSIONS_DIR: "/Users/kk/ComfyUI-Installs/idream-ltx25-mpsgraph/torch_extensions",
      } : {}),
    },
  };
}

module.exports = {
  apps: [
    runner("video", "8188", 35 * 60 * 1_000),
    runner("image", "8189", 10 * 60 * 1_000),
    // H3 Mystic is explicit-only and its profile is published disabled since
    // 2026-11-29 (RedGraft LTX is the default video route). Its runner pins a
    // second resident video model, so it starts only when explicitly opted in.
    ...(process.env.COMFYUI_ENABLE_H3 === "1"
      ? [runner("video-h3", "8190", 35 * 60 * 1_000)]
      : []),
  ],
};
